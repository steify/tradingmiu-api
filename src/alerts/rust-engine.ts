import type Redis from 'ioredis';

/**
 * Lado do Node quando o motor em Rust decide os alertas de preço e Multi Alerts RSI (API_ENGINE=primary, o padrão).
 * O Rust avisa que está vivo pelo canal `alerts:rust` (com as regras que deixa para cá) e põe os disparos na fila `alerts:fire`.
 * Aqui o cálculo continua de reserva: sem aviso de vida, este processo assume, sem perder o que cruzou nesse intervalo.
 */
const ALIVE_MS = 6000;
/** até quanto dois disparos iguais, um de cada motor, são o mesmo cruzamento. Cada disparo forma um par só: quem cruza duas vezes em 2 s avisa duas vezes */
const SAME_MS = 1500;
/** ao iniciar no modo principal, espera o primeiro aviso do Rust antes de assumir */
const START_MS = 6000;
const HOLD_MS = 20000;
/** preço: um por regra; RSI: um por ativo, nível e tempo gráfico (o preço no fim do texto pode variar) */
export const fireKey = (id: string, text: string) => id + '|' + (text.startsWith('📈') ? text.split(' | ').slice(0, 3).join(' | ') : '');

interface Ev<R> { at: number; rust: boolean; h?: { r: R; text: string } }

export class RustEngine<R> {
  private at = 0;
  private born: number;
  private skip = new Set<string>();
  /** disparos ainda sem par no outro motor. `h` = visto aqui e guardado, sem enviar */
  private open = new Map<string, Ev<R>[]>();
  private n = { fromRust: 0, dup: 0, takeover: 0 };
  /** `late` entrega o que ficou guardado quando o Rust para de responder */
  constructor(private late: (r: R, text: string, at: number) => void, private now = () => Date.now(), private expect = process.env.API_FRONT === 'axum' && !['shadow', 'off'].includes((process.env.API_ENGINE || '').trim())) { this.born = this.now(); }
  beat(m: { skip?: unknown }) { this.at = this.now(); if (Array.isArray(m.skip)) this.skip = new Set(m.skip.map(String)); }
  get alive() { return this.now() - this.at < ALIVE_MS || (!this.at && this.expect && this.now() - this.born < START_MS); }
  /** tira da lista o disparo do outro motor mais perto deste */
  private pair(key: string, rust: boolean, t: number): Ev<R> | null {
    const l = this.open.get(key) ?? [];
    let i = -1;
    l.forEach((o, k) => { const d = Math.abs(t - o.at); if (o.rust !== rust && d < SAME_MS && (i < 0 || d < Math.abs(t - l[i].at))) i = k; });
    return i < 0 ? null : l.splice(i, 1)[0];
  }
  private add(key: string, e: Ev<R>) { const l = this.open.get(key); if (l) l.push(e); else this.open.set(key, [e]); }
  /** cruzou aqui: é este processo que avisa? Se não, guarda por alguns segundos, para o caso de o Rust ter parado */
  mine(id: string, text: string, r: R): boolean {
    const key = fireKey(id, text), at = this.now(), hold = this.alive && !this.skip.has(id);
    if (this.pair(key, false, at)) { if (!hold) this.n.dup++; return false; }   /* o Rust já enviou este */
    this.add(key, { at, rust: false, h: hold ? { r, text } : undefined });
    return !hold;
  }
  /** chegou um disparo do Rust: envia? */
  take(id: string, text: string, at = this.now()): boolean {
    const key = fireKey(id, text), o = this.pair(key, true, at);
    if (o && !o.h) { this.n.dup++; return false; }   /* já saiu daqui */
    if (!o) this.add(key, { at, rust: true });
    this.n.fromRust++;
    return true;
  }
  /** a cada segundo */
  sweep() {
    const t = this.now(), late: Ev<R>[] = [];
    for (const [k, l] of this.open) {
      if (!this.alive) for (const e of l) if (e.h && e.at > this.at - 1000) late.push(e);
      const n = l.filter((e) => t - e.at < (e.h && !late.includes(e) ? HOLD_MS : 60000));
      if (n.length) this.open.set(k, n); else this.open.delete(k);
    }
    for (const e of late.sort((a, b) => a.at - b.at)) { const { r, text } = e.h!; e.h = undefined; this.n.takeover++; this.late(r, text, e.at); }
  }
  diag() { return this.at ? { decides: this.alive, beatAgoMs: this.now() - this.at, leftToNode: this.skip.size, ...this.n } : null; }
}

/** fila de disparos do Rust. Cada um só sai da lista de andamento depois de enviado: se este processo cair no meio, volta para a fila */
export class FireQueue {
  static readonly KEY = 'alerts:fire';
  private busy = 'alerts:fire:now';
  private stop = false;
  private c: Redis;
  private chain = new Map<string, Promise<void>>();
  private done: Promise<void>;
  constructor(private redis: Redis, private on: () => boolean, private send: (m: { r: string; x: string; at: number }) => Promise<void>, private warn: (e: string) => void) {
    this.c = redis.duplicate();
    this.c.on('error', () => undefined);
    this.done = this.loop();
  }
  private async loop() {
    let back = false;
    while (!this.stop) {
      try {
        if (!this.on()) { back = false; await new Promise((r) => setTimeout(r, 200)); continue; }
        if (!back) { while (await this.redis.lmove(this.busy, FireQueue.KEY, 'LEFT', 'RIGHT')); back = true; }
        const raw = await this.c.blmove(FireQueue.KEY, this.busy, 'RIGHT', 'LEFT', 2);
        if (raw) this.run(raw);
        if (this.chain.size > 100) await Promise.race(this.chain.values());
      } catch (e: any) { if (this.stop) return; this.warn(`fila de disparos: ${e.message}`); await new Promise((r) => setTimeout(r, 1000)); }
    }
  }
  /** em ordem dentro da mesma regra; regras diferentes não esperam umas pelas outras */
  private run(raw: string) {
    let m: { r: string; x: string; at: number };
    try { m = JSON.parse(raw); } catch { m = { r: '', x: '', at: 0 }; }
    const ok = typeof m.r === 'string' && /^[0-9a-f-]{36}$/.test(m.r) && typeof m.x === 'string' && Date.now() - m.at < 300000;   /* mais de 5 min: velho demais para avisar */
    const p = (this.chain.get(m.r) ?? Promise.resolve())
      .then(() => (ok ? this.send(m) : undefined))
      .catch((e) => this.warn(`disparo: ${e.message}`))
      .then(() => this.redis.lrem(this.busy, 1, raw)).then(() => undefined, () => undefined)
      .finally(() => { if (this.chain.get(m.r) === p) this.chain.delete(m.r); });
    this.chain.set(m.r, p);
  }
  async close() { this.stop = true; this.c.disconnect(); await this.done; await Promise.race([Promise.all(this.chain.values()), new Promise((r) => setTimeout(r, 5000))]); }
}
