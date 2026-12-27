/* Comanda os processos isolados do Pineapple (pineapple-child.ts): reparte os scripts entre eles, manda só as velas que cada
   um pediu, recebe alertas/estado, vigia travamentos e memória e religa. O processo da API não executa mais código de usuário.
   PINEAPPLE_WORKERS: quantidade de processos (padrão: núcleos − 1, de 1 a 4). PINEAPPLE_HEAP_MB: memória de cada um (384). */
import { Logger } from '@nestjs/common';
import { ChildProcess, fork } from 'child_process';
import { cpus } from 'os';
import { join } from 'path';
import type { Bar } from './indicators';
import { feedOf } from './market';
import { normTf } from './tf';
import type { BarSource, PmcHooks, PmcParams } from './pineapple-rule';

const MAX_SUBS = 80, MAX_VP = 256 * 1024, FLUSH_MS = 120, STRIKES = 3;

interface Series { sid: number; key: string; s: { bars: Bar[]; ready: Promise<unknown> }; off: () => void; refs: Set<string>; ref: Bar[] | null; lastT: number; sig: string; timer: ReturnType<typeof setTimeout> | null; sent: boolean }
class Job {
  w: Worker | null = null; stopped = false; tries = 0; strikes = 0; startedOk = false; quarantined = false; subs = 0;
  timer: ReturnType<typeof setTimeout> | null = null; stat: Record<string, unknown> | null = null; lastErr = ''; vp: unknown = undefined; hits: number[] = [];
  constructor(readonly id: number, readonly p: PmcParams, readonly tf: string, readonly hooks: PmcHooks, readonly owner: string) {}
}

class Worker {
  ch: ChildProcess | null = null; jobs = new Map<number, Job>(); ending = new Map<number, Job>(); up = false; busy = 0; pongAt = 0;
  series = new Map<string, Series>(); q = new Map<string, Series>(); seq = 0;
  mem: { heapMB: number; rssMB: number; cpuPct: number | null } | null = null; private cpuPrev: { us: number; at: number } | null = null;
  exits: { at: number; code: number | null; signal: string | null; job: number; err: string }[] = [];
  constructor(readonly host: PmcHost, readonly n: number) {}

  send(m: unknown) { try { if (this.ch?.connected) this.ch.send(m as any); } catch { /* caiu: o "exit" religa */ } }
  ensure() {
    if (this.ch) return;
    let tail = '';
    const c = fork(this.host.opt.child, [], {
      env: {},
      execArgv: ['--permission', `--allow-fs-read=${this.host.opt.dir}`, `--max-old-space-size=${this.host.opt.heapMB}`],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced',
    });
    this.ch = c; this.up = false; this.busy = 0; this.pongAt = Date.now();
    c.stderr?.on('data', (d: Buffer) => { tail = (tail + d.toString()).slice(-500); });
    c.on('error', (e) => this.host.log.error(`processo do Pineapple: ${e.message}`));
    c.on('message', (m: any) => { try { this.onMsg(m); } catch (e: any) { this.host.log.warn(`mensagem do Pineapple: ${e?.message}`); } });
    c.on('exit', (code, signal) => {
      if (this.ch !== c) return;
      const jobs = [...this.jobs.values()], culprit = this.busy;
      this.exits.push({ at: Date.now(), code, signal, job: culprit, err: tail.trim().split('\n').slice(-2).join(' | ').slice(0, 300) });
      if (this.exits.length > 5) this.exits.shift();
      this.ch = null; this.dropSeries(); this.jobs.clear();
      if (this.host.closed) return;
      this.host.log.warn(`processo ${this.n} do Pineapple saiu (${signal ?? code}) com ${jobs.length} script(s)${tail ? ': ' + tail.trim().split('\n').pop()?.slice(0, 160) : ''}`);
      for (const j of jobs) { j.w = null; this.host.retry(j, j.id === culprit); }
    });
  }
  private dropSeries() { this.series.forEach((x) => { if (x.timer) clearTimeout(x.timer); x.off(); }); this.series.clear(); this.q.clear(); }

  start(j: Job) {
    this.ensure(); j.w = this; j.subs = 0; this.jobs.set(j.id, j);
    this.send({ t: 'start', job: j.id, p: j.p, tf: j.tf, vp: j.vp ?? null });
  }
  stop(j: Job) {
    if (!this.jobs.has(j.id)) return;
    this.send({ t: 'stop', job: j.id }); this.jobs.delete(j.id);
    this.ending.set(j.id, j); setTimeout(() => this.ending.delete(j.id), 5000).unref?.();   /* ainda manda as travas (varip) ao parar */
    for (const k of [...this.q.keys()]) if (k.startsWith(j.id + ':')) this.unsub(k);
  }
  private unsub(k: string) {
    const x = this.q.get(k); if (!x) return;
    this.q.delete(k); x.refs.delete(k);
    if (!x.refs.size) { if (x.timer) clearTimeout(x.timer); x.off(); this.series.delete(x.key); this.send({ t: 'gone', sid: x.sid }); }
  }
  /** o processo só pede velas de ativo/tempo válidos, com teto por script; o resto recebe uma série vazia */
  private sub(j: Job, m: any) {
    const sym = String(m.sym ?? '').slice(0, 120), tf = normTf(String(m.tf ?? '')), q = j.id + ':' + Number(m.q);
    if (this.q.has(q)) return;
    const same = sym === j.p.symbol;
    const f = tf && ++j.subs <= MAX_SUBS * 6 && [...this.q.keys()].filter((k) => k.startsWith(j.id + ':')).length < MAX_SUBS ? feedOf(sym, same ? j.p.feed : (j.p.feeds as any)?.[sym]) : null;
    const key = f ? JSON.stringify(f) + '|' + tf : 'vazia:' + q;
    let x = this.series.get(key);
    const isNew = !x;
    if (!x) {
      const sid = ++this.seq;
      const src = f ? this.host.market.subscribe(f, tf!, () => this.touch(y)) : { s: { bars: [] as Bar[], ready: Promise.resolve() }, off: () => undefined };
      const y: Series = { sid, key, s: src.s, off: src.off, refs: new Set(), ref: null, lastT: 0, sig: '', timer: null, sent: false };
      x = y; this.series.set(key, x);
    }
    x.refs.add(q); this.q.set(q, x);
    this.send({ t: 'subd', q: Number(m.q), sid: x.sid });
    if (isNew) { const y = x; void Promise.resolve(x.s.ready).catch(() => undefined).then(() => { y.sent = true; this.flush(y); }); }
  }
  private touch(x: Series) { if (x?.sent && !x.timer) x.timer = setTimeout(() => { x.timer = null; this.flush(x); }, FLUSH_MS); }
  private flush(x: Series) {
    if (this.series.get(x.key) !== x) return;
    const B = x.s.bars, L = B[B.length - 1], row = (b: Bar) => [b.t, b.o, b.h, b.l, b.c, (b as any).v ?? 0];
    if (x.ref !== B || !x.lastT) { x.ref = B; x.lastT = L?.t ?? 0; x.sig = L ? row(L).join() : ''; this.send({ t: 'bars', sid: x.sid, full: true, bars: B.map(row) }); return; }
    if (!L) return;
    const sig = row(L).join(); if (L.t === x.lastT && sig === x.sig) return;
    let i = B.length - 1; while (i > 0 && B[i - 1].t >= x.lastT) i--;   /* inclui a última enviada: ela pode ter fechado com outro valor */
    x.lastT = L.t; x.sig = sig;
    this.send({ t: 'bars', sid: x.sid, full: false, bars: B.slice(i).map(row) });
  }
  /* o que vem do processo não é confiável: tipos, tamanhos e dono conferidos */
  private onMsg(m: any) {
    if (!m || typeof m !== 'object') return;
    this.pongAt = Date.now();
    if (m.t === 'up') { this.up = true; return; }
    if (m.t === 'pong') return;
    if (m.t === 'log') { this.host.log.warn(`Pineapple: ${String(m.msg).slice(0, 200)}`); return; }
    if (m.t === 'mem') {
      const now = Date.now(), us = Number(m.cpu) || 0;
      this.mem = { heapMB: Math.round(Number(m.heap) / 1048576), rssMB: Math.round(Number(m.rss) / 1048576), cpuPct: this.cpuPrev ? +(((us - this.cpuPrev.us) / 1000 / Math.max(1, now - this.cpuPrev.at)) * 100).toFixed(2) : null };
      this.cpuPrev = { us, at: now }; return;
    }
    const j = this.jobs.get(Number(m.job)) ?? (m.t === 'vp' ? this.ending.get(Number(m.job)) : undefined); if (!j) return;
    switch (m.t) {
      case 'busy': this.busy = j.id; break;
      case 'sub': this.sub(j, m); break;
      case 'unsub': this.unsub(j.id + ':' + Number(m.q)); break;
      case 'stat': if (m.d && typeof m.d === 'object') j.stat = m.d; break;
      case 'started': j.startedOk = true; j.tries = 0; j.lastErr = ''; j.hooks.started({ loadMs: Number(m.loadMs) || 0, feeds: Number(m.feeds) || 0, restored: Number(m.restored) || 0 }); break;
      case 'err': j.lastErr = String(m.msg ?? 'erro').slice(0, 200); j.hooks.error(j.lastErr); break;
      case 'vp': { let n = 0; try { n = JSON.stringify(m.snap).length; } catch { n = Infinity; } if (n <= MAX_VP) { j.vp = m.snap; j.hooks.saveVarip(m.snap); } break; }
      case 'alert': {
        const now = Date.now(); j.hits = j.hits.filter((t) => now - t < 60000);
        if (typeof m.msg !== 'string' || !Number.isFinite(m.time) || j.hits.length >= 60) break;
        j.hits.push(now); j.hooks.alert({ time: m.time, msg: m.msg.slice(0, 4000) }); break;
      }
    }
  }
}

export class RemoteRule {
  constructor(private host: PmcHost, private j: Job) {}
  start() { return this.host.begin(this.j); }
  stop() { this.host.end(this.j); }
  diag() {
    const j = this.j;
    return { ...(j.stat ?? { ready: false, loadMs: 0, upS: null }), process: j.w?.n ?? null, ...(j.quarantined ? { quarantined: true } : {}), lastError: j.lastErr || (j.stat as any)?.lastError || null };
  }
}

export class PmcHost {
  readonly log = new Logger('Pineapple');
  readonly opt: { workers: number; heapMB: number; child: string; dir: string; hangMs: number; pingMs: number };
  closed = false;
  private ws: Worker[]; private seq = 0; private watch: ReturnType<typeof setInterval>;
  constructor(readonly market: BarSource, o: Partial<PmcHost['opt']> = {}) {
    const env = Number(process.env.PINEAPPLE_WORKERS), heap = Number(process.env.PINEAPPLE_HEAP_MB);
    this.opt = { workers: Math.max(1, Math.min(16, env || Math.min(4, cpus().length - 1))), heapMB: heap >= 128 ? heap : 384, child: join(__dirname, 'pineapple-child.js'), dir: __dirname, hangMs: 45000, pingMs: 10000, ...o };
    this.ws = Array.from({ length: this.opt.workers }, (_, i) => new Worker(this, i + 1));
    this.watch = setInterval(() => this.ws.forEach((w) => {
      if (!w.ch) return;
      if (Date.now() - w.pongAt > this.opt.hangMs) { this.log.warn(`processo ${w.n} do Pineapple sem resposta: encerrando`); w.ch.kill('SIGKILL'); } else w.send({ t: 'ping' });
    }), this.opt.pingMs);
    this.watch.unref?.();
  }
  rule(p: PmcParams, tf: string, hooks: PmcHooks, owner = '') { return new RemoteRule(this, new Job(++this.seq, p, tf, hooks, owner)); }

  async begin(j: Job) {
    if (j.vp === undefined) { try { j.vp = (await j.hooks.loadVarip()) ?? null; } catch { j.vp = null; } }
    if (!j.stopped && !this.closed) this.pick(j.owner).start(j);
  }
  /** menos carregado; os scripts da mesma conta ficam juntos quando dá (um script ruim atinge primeiro o próprio dono) */
  private pick(owner: string): Worker {
    const min = this.ws.reduce((a, b) => (b.jobs.size < a.jobs.size ? b : a));
    const own = owner ? this.ws.find((w) => [...w.jobs.values()].some((j) => j.owner === owner)) : undefined;
    return own && own.jobs.size <= min.jobs.size + 5 ? own : min;
  }
  retry(j: Job, culprit: boolean) {
    if (j.stopped || this.closed) return;
    if (culprit && ++j.strikes >= STRIKES) {
      j.quarantined = true; j.lastErr = 'script desligado: passou do limite de memória ou de tempo';
      this.log.warn(`script ${j.id} desligado após ${j.strikes} quedas`); j.hooks.error(j.lastErr); j.hooks.error(j.lastErr); return;
    }
    const wait = Math.min(300000, 1000 * 2 ** Math.min(j.tries++, 8)) * (culprit ? 5 : 1) + Math.random() * 1000;
    j.timer = setTimeout(() => { j.timer = null; void this.begin(j); }, wait);
  }
  end(j: Job) { j.stopped = true; if (j.timer) clearTimeout(j.timer); j.w?.stop(j); }
  diag() { return this.ws.map((w) => ({ n: w.n, alive: !!w.ch, scripts: w.jobs.size, series: w.series.size, ...(w.mem ?? {}), exits: w.exits.map((e) => ({ agoS: Math.round((Date.now() - e.at) / 1000), code: e.code, signal: e.signal, err: e.err })) })); }
  /** encerra: espera um instante as últimas travas dos scripts parados */
  async close() {
    this.closed = true; clearInterval(this.watch);
    if (this.ws.some((w) => w.ch && w.ending.size)) await new Promise((ok) => setTimeout(ok, 700));
    this.ws.forEach((w) => { w.ch?.kill('SIGKILL'); });
  }
}
