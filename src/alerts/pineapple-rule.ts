/* Alertas de Pine pelo compilador próprio (pineapple), sem interpretador, poucos MB por script. Roda no processo isolado
 * (pineapple-child.ts, comandado por pineapple-host.ts); este arquivo não importa nada da API de propósito.
 *
 * - Compila o script; se usar algo que o Pineapple ainda não cobre, devolve null e o alerta continua no PineTS (modo vivo).
 * - As velas vêm do mesmo Market dos outros alertas (assinatura WebSocket, compartilhada entre regras).
 * - Histórico até a última vela fechada; depois um "tick" por atualização (no máximo 1/s), com volta do estado a cada tick e
 *   execução de fechamento quando a vela vira, como no TradingView.
 * - As travas varip (ex.: a do Multi Alerts RSI) são guardadas no Redis e restauradas num reinício.
 * Proteções para código de terceiros: ver compiler/src (limite de laços/tempo, tamanhos, nomes de campo). */
import type { Bar } from './indicators';
import { ivMs, normTf } from './tf';

/** o que a regra precisa do Market (na API, o próprio; no processo isolado, as velas que chegam pela IPC) */
export interface BarSource { subscribe(f: any, tf: string, cb: () => void): { s: { bars: Bar[]; ready: Promise<unknown> }; off: () => void } }
export type FeedOf = (sym: string, feed?: any) => any;
/* eslint-disable @typescript-eslint/no-var-requires */
const { Run, compile } = require('./pineapple/run');
const proc = process;   /* no processo isolado o "process" global some depois da carga */

export interface PmcHooks {
  alert: (a: { time: number; msg: string }) => void;
  started: (info: { loadMs: number; feeds: number; restored: number }) => void;
  error: (msg: string) => void;
  saveVarip: (snap: unknown) => void;
  loadVarip: () => Promise<unknown>;
}
export interface PmcParams { src: string; libs?: Record<string, string>; inputs?: Record<string, unknown>; symbol: string; feed?: unknown; feeds?: Record<string, unknown> }

const decOf = (bars: Bar[]) => { let d = 0; for (const b of bars.slice(-200)) for (const x of [b.o, b.h, b.l, b.c]) { const s = String(x), i = s.indexOf('.'); if (i >= 0) d = Math.max(d, Math.min(8, s.length - i - 1)); } return d; };

/** tenta compilar: null + motivo quando o Pineapple ainda não cobre o script */
export function pmcCompile(p: PmcParams): { prog: unknown; err: null } | { prog: null; err: string } {
  try {
    const prog = compile(p.src, { libResolver: libResolverOf(p) });
    return { prog, err: null };
  } catch (e: any) {
    return { prog: null, err: String(e?.message ?? e).slice(0, 200) };
  }
}
function libResolverOf(p: PmcParams) {
  const libs = p.libs ?? {};
  return (path: string) => {
    if (libs[path]) return libs[path];
    const [own, name] = path.split('/');
    const k = Object.keys(libs).find((x) => { const [o, n] = x.split('/'); return o?.toLowerCase() === own?.toLowerCase() && n?.toLowerCase() === name?.toLowerCase(); });
    return k ? libs[k] : null;
  };
}

export class PmcRuleCore {
  /** limite da cópia só-de-acréscimo das velas (por série): ~20 dias no 15m */
  static maxOwn = 2500;
  stats = { ready: false, loadMs: 0, startedAt: 0, ticks: 0, cpuUs: 0, cpuWin: [] as { at: number; us: number }[], alerts: 0, err: '', errAt: 0, feeds: 0, restored: 0, recycles: 0 };
  private run: any = null;
  private feedMap = new Map<string, { bars: Bar[]; ms: number; ready: Promise<void>; reset?: () => void }>();
  private pending: Promise<void>[] = [];
  private offs: Array<() => void> = [];
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastTick = 0;
  private saveT: ReturnType<typeof setInterval> | null = null;
  private lastSnap = '';
  constructor(private market: BarSource, private prog: unknown, private p: PmcParams, private tf: string, private hooks: PmcHooks, private feedOf: FeedOf) {}

  private feeds = (sym: string, tf: string) => {
    const ntf = normTf(String(tf)) ?? normTf(this.tf)!;
    const same = !sym || sym === this.p.symbol || sym.split(':').pop() === this.p.symbol.split(':').pop();
    const key = (same ? this.p.symbol : sym) + '|' + ntf;
    let f = this.feedMap.get(key);
    if (!f) {
      const ff = this.feedOf(same ? this.p.symbol : sym, same ? this.p.feed : this.p.feeds?.[sym]);
      if (!ff) { f = { bars: [], ms: ivMs(ntf), ready: Promise.resolve() }; this.feedMap.set(key, f); return f; }
      const x = this.market.subscribe(ff, ntf, () => this.schedule());
      this.offs.push(x.off);
      /* o compilador guarda posições de vela (bar_index, velas já processadas, valores do request.security);
         a série do Market corta o começo (máx. 600 velas) e é trocada inteira quando o WebSocket reconecta —
         isso deslocava as posições: a vela fechada deixava de ser processada (RSI calculado sobre velas velhas → disparo falso)
         e o request.security de outro tempo ficava congelado no último valor (19/11). Aqui o compilador lê uma cópia
         só-de-acréscimo, casada pelo horário das velas. */
      const own: Bar[] = [];
      let seenRef: Bar | undefined, seenLen = -1, seenC = NaN, seenH = NaN, seenL = NaN, seenV = NaN;
      const view = () => {
        const M = x.s.bars as Bar[], last = M[M.length - 1];
        if (last === seenRef && M.length === seenLen && last && last.c === seenC && last.h === seenH && last.l === seenL && last.v === seenV) return own;
        seenRef = last; seenLen = M.length;
        if (last) { seenC = last.c; seenH = last.h; seenL = last.l; seenV = last.v; }
        if (!own.length) { for (const b of M) own.push(b); return own; }
        const lt = own[own.length - 1].t;
        let j = M.length;
        while (j > 0 && M[j - 1].t >= lt) j--;
        for (let k = j; k < M.length; k++) {
          const b = M[k], L = own[own.length - 1];
          if (b.t === L.t) own[own.length - 1] = b;
          else if (b.t > L.t) own.push(b);
        }
        return own;
      };
      const obj = { get bars() { return view(); }, ms: ivMs(ntf), ready: x.s.ready as Promise<void>, reset: () => { own.length = 0; seenRef = undefined; seenLen = -1; } };
      f = obj;
      this.feedMap.set(key, f);
      this.pending.push(x.s.ready as Promise<void>);
    }
    return f;
  };
  private symInfo = (sym: string) => {
    const f = this.feeds(sym || this.p.symbol, this.tf);
    const d = decOf(f.bars);
    const tk = String(sym || this.p.symbol), ticker = tk.split(':').pop()!;
    const root = ticker.replace(/USDT(\.P)?$/, '').replace(/\.P$/, '');
    return { mintick: 1 / 10 ** d, ticker, tickerid: tk, prefix: tk.includes(':') ? tk.split(':')[0] : '', description: root, currency: 'USDT', basecurrency: root, type: 'crypto', root };
  };

  /** carga: assina o que o script pede (pode levar algumas voltas, porque os ativos/tempos vêm dos inputs), roda o histórico */
  async start() {
    const t0 = Date.now();
    this.stats.startedAt = t0;
    try {
      let run: any = null;
      for (let pass = 0; pass < 6; pass++) {
        this.pending = [];
        this.feeds(this.p.symbol, this.tf);
        await Promise.all(this.pending);
        this.pending = [];
        run = new Run(this.prog, { feeds: this.feeds, symInfo: this.symInfo, sym: this.p.symbol, tf: this.tf, inputs: this.p.inputs ?? {}, maxSecs: 64, untrusted: true, noPlots: true });
        const n = run.main.bars.length;
        if (n < 2) throw new Error(`sem velas para ${this.p.symbol}`);
        run.runHistory(n - 1);
        if (!this.pending.length) break;   /* nenhum ativo/tempo novo nesta volta: pronto */
        await Promise.all(this.pending);
        if (this.stopped) return;
      }
      if (this.stopped) return;
      /* travas varip da sessão anterior */
      let restored = 0;
      try { const snap = await this.hooks.loadVarip(); if (snap) restored = run.importVarip(snap); } catch { /* sem travas guardadas */ }
      run.alertSink = (a: { time: number; msg: string }) => { this.stats.alerts++; this.hooks.alert(a); };
      this.run = run;
      this.stats.ready = true;
      this.stats.loadMs = Date.now() - t0;
      this.stats.feeds = this.feedMap.size;
      this.stats.restored = restored;
      this.hooks.started({ loadMs: this.stats.loadMs, feeds: this.feedMap.size, restored });
      this.saveT = setInterval(() => this.save(), 30000);
      this.schedule();
    } catch (e: any) {
      this.fail(e);
    }
  }
  private save() {
    if (!this.run) return;
    try { const snap = this.run.exportVarip(); const j = JSON.stringify(snap.vp); if (j !== this.lastSnap) { this.lastSnap = j; this.hooks.saveVarip(snap); } } catch { /* ignora */ }
  }
  private fail(e: any) {
    this.stats.err = String(e?.message ?? e).slice(0, 200);
    this.stats.errAt = Date.now();
    this.hooks.error(this.stats.err);
  }
  /** no máximo uma execução por segundo (como o TradingView e o PineTS) */
  private schedule() {
    if (this.stopped || !this.run || this.timer) return;
    this.timer = setTimeout(() => this.doTick(), Math.max(0, 1000 - (Date.now() - this.lastTick)));
  }
  private doTick() {
    this.timer = null;
    if (this.stopped || !this.run) return;
    this.lastTick = Date.now();
    const c0 = proc.cpuUsage();
    try {
      this.run.tick(Date.now());
      this.stats.ticks++;
      /* a cópia só cresce: passou de maxOwn velas, recomeça a partir das velas atuais do Market (travas varip mantidas).
         Depois do tick: as velas fechadas já deram seus alertas; a nova carga só refaz o histórico, sem avisar. */
      if (this.run.main.bars.length > (this.constructor as typeof PmcRuleCore).maxOwn) this.recycle();
      if (this.stats.err && Date.now() - this.stats.errAt > 60000) this.stats.err = '';
    } catch (e: any) {
      this.fail(e);
    } finally {
      const u = proc.cpuUsage(c0), us = u.user + u.system;
      this.stats.cpuUs += us;
      this.stats.cpuWin.push({ at: this.lastTick, us });
      if (this.stats.cpuWin.length > 400) this.stats.cpuWin.splice(0, 200);
    }
  }
  /** recomeço síncrono (logo depois de um tick): as velas fechadas já deram seus alertas; a nova carga só refaz o histórico
      com as velas atuais do Market e as travas varip da carga anterior. Síncrono para nenhuma vela fechar no meio. */
  private recycle() {
    try {
      const snap = this.run.exportVarip();
      for (const f of this.feedMap.values()) f.reset?.();
      this.pending = [];
      const run = new Run(this.prog, { feeds: this.feeds, symInfo: this.symInfo, sym: this.p.symbol, tf: this.tf, inputs: this.p.inputs ?? {}, maxSecs: 64, untrusted: true, noPlots: true });
      run.runHistory(run.main.bars.length - 1);
      run.importVarip(snap);
      run.tick(Date.now());   /* sem aviso: marca a vela em formação, para o fechamento dela sair no próximo tick */
      run.alertSink = this.run.alertSink;
      this.run = run;
      this.stats.recycles = (this.stats.recycles ?? 0) + 1;
    } catch (e: any) {
      this.fail(e);
    }
  }
  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.saveT) clearInterval(this.saveT);
    this.save();
    this.offs.forEach((f) => f());
    this.offs = [];
    this.run = null;
  }
  diag() {
    const now = Date.now(), win = this.stats.cpuWin.filter((x) => now - x.at < 60000);
    const us60 = win.reduce((a, x) => a + x.us, 0);
    return {
      ready: this.stats.ready, loadMs: this.stats.loadMs, upS: this.stats.startedAt ? Math.round((now - this.stats.startedAt) / 1000) : null,
      ticks: this.stats.ticks, recycles: this.stats.recycles, alerts: this.stats.alerts, feeds: this.stats.feeds, restoredVarip: this.stats.restored,
      cpuMsLast60s: Math.round(us60 / 1000), cpuPctLast60s: +(us60 / 600000).toFixed(3), cpuMsTotal: Math.round(this.stats.cpuUs / 1000),
      secContexts: this.run ? this.run.secs.size : 0, lastError: this.stats.err || null, lastErrorAgoS: this.stats.errAt ? Math.round((now - this.stats.errAt) / 1000) : null,
    };
  }
}
