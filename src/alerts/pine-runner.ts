import { Logger } from '@nestjs/common';
import { ChildProcess, fork } from 'child_process';
import { cpus } from 'os';
import { dirname, join } from 'path';
import { Bar } from './indicators';
import { feedOf } from './market';

export interface PineAlert { id: string; type: string; title: string; message: string; time: number }
/** script vivo (modo ao vivo do PineTS): avisos do processo do Pine */
export interface PineStreamHandlers {
  /** histórico carregado; a partir daqui só a última vela é refeita a cada atualização */
  ready: (ms: number) => void;
  alert: (a: PineAlert) => void;
  error: (msg: string) => void;
  /** quantas vezes a última vela foi refeita desde o aviso anterior (a cada 30 s) */
  beat?: (n: number) => void;
}
export interface PineJob {
  src: string;
  /** código das bibliotecas importadas (caminho → código) */
  libs?: Record<string, string>;
  inputs: Record<string, unknown>;
  sym: string;
  tf: string;
  n: number;
  /** velas de um ativo/tempo (o próprio gráfico ou request.security) */
  bars: (sym: string, tf: string) => Promise<Bar[]>;
  info: (sym: string) => { mintick: number } | Promise<{ mintick: number }>;
}
const TIMEOUT = 45000;   /* scripts com muitos request.security (ex.: 40 no Multi Alerts RSI) na 1ª execução */

/**
 * Roda os scripts Pine dos alertas num processo separado e restrito (pine-child.js):
 * sem variáveis de ambiente, só leitura do código do PineTS, sem processos filhos nem workers,
 * memória limitada e tempo máximo por execução (passou disso, o processo é encerrado e recriado).
 * Uma execução por vez, em fila (por processo; o PineRunner abaixo reparte entre vários).
 */
class PineWorker {
  constructor(private readonly heapMB = 1024) {}
  /** execuções na fila deste processo (inclui a que está rodando) */
  pending = 0;
  private log = new Logger('Pine');
  private ch: ChildProcess | null = null;
  private seq = 0;
  private jobs = new Map<number, { job: PineJob; ok: (v: { alerts: PineAlert[]; title: string }) => void; ko: (e: Error) => void; timer: ReturnType<typeof setTimeout> | null; st?: PineStreamHandlers }>();
  /** scripts vivos neste processo */
  streams = 0;
  /** memória informada pelo processo (a cada 30 s) e as últimas quedas, para o diagnóstico */
  mem: { heapMB: number; rssMB: number; at: number; cpuPct?: number } | null = null;
  private cpuPrev: { us: number; at: number } | null = null;
  exits: { at: number; code: number | null; signal: string | null; streams: number; heapMB: number | null; err: string }[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private warnedPatch = false;
  /** o último resultado veio do motor com as correções do app */
  patched = false;

  private child(): ChildProcess {
    if (this.ch && this.ch.connected) return this.ch;
    const lib = require.resolve('pinets');
    const childJs = join(__dirname, 'pine-child.js');
    const libDir = dirname(dirname(dirname(lib)));   /* node_modules (o PineTS usa acorn/astring) */
    const browser = join(dirname(lib), 'pinets.min.browser.js');   /* o mesmo pacote do app, corrigido por pine-patch.js */
    const c = fork(childJs, [lib, browser], {
      env: {},
      execArgv: ['--permission', `--allow-fs-read=${libDir}`, `--allow-fs-read=${__dirname}`, `--max-old-space-size=${this.heapMB}`   /* 40 request.security com 600 velas passavam de 256 MB e o processo caía */],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    /* fim do stderr guardado: se o processo cair (falta de memória etc.), o motivo aparece no diagnóstico */
    let errTail = '';
    c.stderr?.on('data', (d: Buffer) => { errTail = (errTail + d.toString()).slice(-600); });
    c.on('message', (m: any) => { if (m && m.t === 'mem') {
      const now = Date.now();
      /* CPU do processo entre duas medições (% de um núcleo), para comparar com o compilador próprio */
      const pct = typeof m.cpu === 'number' && this.cpuPrev && now > this.cpuPrev.at ? +(((m.cpu - this.cpuPrev.us) / 1000 / (now - this.cpuPrev.at)) * 100).toFixed(2) : undefined;
      if (typeof m.cpu === 'number') this.cpuPrev = { us: m.cpu, at: now };
      this.mem = { heapMB: Math.round(m.heap / 1048576), rssMB: Math.round(m.rss / 1048576), at: now, cpuPct: pct }; return; } void this.onMsg(m); });
    c.on('exit', (code, signal) => {
      this.exits.push({ at: Date.now(), code, signal, streams: this.streams, heapMB: this.mem?.heapMB ?? null, err: errTail.trim().split('\n').slice(-3).join(' | ').slice(0, 300) });
      if (this.exits.length > 5) this.exits.shift();
      if (this.ch === c) this.ch = null;
      for (const [id, j] of this.jobs) {
        if (j.timer) clearTimeout(j.timer);
        if (j.st) { this.streams--; j.st.error('o motor do Pine parou'); } else j.ko(new Error('o motor do Pine parou'));
        this.jobs.delete(id);
      }
    });
    this.ch = c;
    return c;
  }
  private async onMsg(m: any) {
    const J = this.jobs.get(m?.job);
    if (!J) return;
    if (m.t === 'ask') {
      let v: unknown = null;
      try {
        if (m.kind === 'sym') {
          const sym = pineSym(J.job.sym, m.args[0]), mt = (await J.job.info(sym)).mintick;
          v = { ticker: sym.split(':').pop(), tickerid: sym, prefix: sym.split(':')[0], root: sym, description: sym, type: 'crypto', currency: 'USD', timezone: 'Etc/UTC', session: '24x7', mintick: mt, minmove: 1, pricescale: Math.round(1 / mt), pointvalue: 1, volumetype: 'base' };
        } else {
          const [tk, tf, lim, s, e] = m.args;
          const iv = pineToTf(String(tf || J.job.tf)) ?? J.job.tf;
          let out = (await J.job.bars(pineSym(J.job.sym, tk), iv)).map((b) => ({ openTime: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v || 0, closeTime: b.t + 1 }));
          if (s) out = out.filter((b) => b.openTime >= s);
          if (e) out = out.filter((b) => b.openTime <= e);
          /* script vivo: respeita o limite pedido (calc_bars_count / n) — sem isso cada request.security levava o
             histórico inteiro guardado no servidor e um Multi Alerts RSI chegava a ~450 MB */
          if (J.st && Number(lim) > 0 && out.length > Number(lim)) out = out.slice(-Number(lim));
          v = out;
        }
      } catch {
        v = m.kind === 'bars' ? [] : null;
      }
      this.ch?.send({ t: 'ans', id: m.id, v });
      return;
    }
    if (J.st) {
      if (m.t === 'sready') J.st.ready(+m.ms || 0);
      else if (m.t === 'salert') J.st.alert(m.alert);
      else if (m.t === 'sbeat') J.st.beat?.(+m.n || 0);
      else if (m.t === 'serr') { this.jobs.delete(m.job); this.streams--; J.st.error(String(m.err || 'erro no script')); }
      return;
    }
    if (m.t === 'res') {
      if (m.patched === false && !this.warnedPatch) { this.warnedPatch = true; this.log.warn('PineTS sem as correções do app (pine-patch.js não se aplicou)'); }
      this.patched = m.patched !== false;
      if (J.timer) clearTimeout(J.timer);
      this.jobs.delete(m.job);
      if (m.err) J.ko(new Error(m.err));
      else J.ok({ alerts: m.alerts || [], title: m.title || '' });
    }
  }
  /** roda o script (na fila) e devolve os alertas gerados (alert() e alertcondition()) */
  run(job: PineJob): Promise<{ alerts: PineAlert[]; title: string }> {
    this.pending++;
    const p = this.queue.then(() => new Promise<{ alerts: PineAlert[]; title: string }>((ok, ko) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.jobs.delete(id);
        this.log.warn('script Pine passou do tempo; reiniciando o motor');
        this.ch?.kill('SIGKILL');
        this.ch = null;
        ko(new Error('o script demorou demais'));
      }, TIMEOUT);
      this.jobs.set(id, { job, ok, ko, timer });
      try {
        this.child().send({ t: 'run', job: id, src: job.src, libs: job.libs || {}, inputs: job.inputs, sym: job.sym, tf: tfToPine(job.tf), n: job.n });
      } catch (e: any) {
        clearTimeout(timer);
        this.jobs.delete(id);
        ko(e);
      }
    }));
    this.queue = p.catch(() => undefined);
    void p.then(() => this.pending--, () => this.pending--);
    return p;
  }
  /** liga o script vivo; devolve a função que o desliga */
  stream(job: PineJob, st: PineStreamHandlers): () => void {
    const id = ++this.seq;
    this.jobs.set(id, { job, ok: () => undefined, ko: () => undefined, timer: null, st });
    this.streams++;
    try {
      this.child().send({ t: 'stream', job: id, src: job.src, libs: job.libs || {}, inputs: job.inputs, sym: job.sym, tf: tfToPine(job.tf), n: job.n });
    } catch (e: any) {
      this.jobs.delete(id); this.streams--;
      setTimeout(() => st.error(String(e?.message || e)), 0);
    }
    return () => {
      if (!this.jobs.delete(id)) return;
      this.streams--;
      try { this.ch?.send({ t: 'sstop', job: id }); } catch { /* processo já parou */ }
    };
  }
  close() {
    this.ch?.kill('SIGKILL');
    this.ch = null;
  }
}

/**
 * Vários processos do Pine em paralelo (PINE_WORKERS, padrão: núcleos − 1, de 1 a 3). Com um processo só, 6 scripts do
 * Multi Alerts RSI (40 request.security cada) esperavam em fila e cada um só era recalculado a cada 40–75 s: toques no
 * nível escapavam e os disparos saíam minutos depois do TradingView.
 * Cada processo usa até 1 GB de memória.
 */
/** limite de memória de cada processo de script vivo (folga sobre os ~450 MB de um Multi Alerts RSI com 40 séries) */
const STREAM_HEAP_MB = Math.max(512, Number(process.env.PINE_STREAM_HEAP_MB) || 1536);

export class PineRunner {
  /** processos para as execuções completas (modo antigo) */
  private ws: PineWorker[];
  /** processos só para os scripts vivos: uma execução completa (20–40 s de CPU) no mesmo processo travava os scripts vivos
   *  dele e, se passasse do tempo limite, derrubava o processo junto com eles ("o motor do Pine parou") */
  private sw: PineWorker[];
  constructor(n?: number, ns?: number) {
    const env = Number(process.env.PINE_WORKERS), envS = Number(process.env.PINE_STREAM_WORKERS);
    const k = n ?? (env > 0 ? env : Math.max(1, Math.min(2, cpus().length - 2)));
    const kS = ns ?? (envS > 0 ? envS : 1);
    this.ws = Array.from({ length: Math.max(1, Math.min(8, k)) }, () => new PineWorker());
    this.sw = Array.from({ length: Math.max(1, Math.min(8, kS)) }, () => new PineWorker(STREAM_HEAP_MB));
  }
  get workers() { return this.ws.length + this.sw.length; }
  get patched() { return [...this.ws, ...this.sw].some((w) => w.patched); }
  /** fila de cada processo do modo antigo (diagnóstico) */
  get pending() { return this.ws.map((w) => w.pending); }
  run(job: PineJob): Promise<{ alerts: PineAlert[]; title: string }> {
    const w = this.ws.reduce((a, b) => (b.pending < a.pending ? b : a));
    return w.run(job);
  }
  /** script vivo: no máximo PINE_STREAM_PER_WORKER (2) por processo; abre outro processo quando precisar (até
   *  PINE_STREAM_WORKERS_MAX, 8). Cada Multi Alerts RSI vivo ocupa ~200 MB: 4 num processo de 1 GB estouravam a memória e o
   *  processo caía em laço levando todos junto ("o motor do Pine parou", 8 alertas) */
  stream(job: PineJob, st: PineStreamHandlers): () => void {
    const per = Math.max(1, Number(process.env.PINE_STREAM_PER_WORKER) || 1);   /* 1 por processo: no servidor cada Multi Alerts RSI vivo usa ~450 MB (2 = 911 MB de 1 GB) */
    const max = Math.max(1, Number(process.env.PINE_STREAM_WORKERS_MAX) || 8);
    let w = this.sw.filter((x) => x.streams < per).sort((a, b) => a.streams - b.streams)[0];
    if (!w && this.sw.length < max) { w = new PineWorker(STREAM_HEAP_MB); this.sw.push(w); }
    if (!w) w = this.sw.reduce((a, b) => (b.streams < a.streams ? b : a));
    return w.stream(job, st);
  }
  get streams() { return this.sw.map((w) => w.streams); }
  /** diagnóstico por processo dos scripts vivos */
  get procs() {
    return this.sw.map((w) => ({ streams: w.streams, heapMB: w.mem?.heapMB ?? null, rssMB: w.mem?.rssMB ?? null, cpuPct: w.mem?.cpuPct ?? null,
      exits: w.exits.map((e) => ({ agoS: Math.round((Date.now() - e.at) / 1000), code: e.code, signal: e.signal, streams: e.streams, heapMB: e.heapMB, err: e.err || null })) }));
  }
  close() { this.ws.forEach((w) => w.close()); this.sw.forEach((w) => w.close()); }
}
/**
 * O PineTS pede os outros ativos do request.security sem a corretora ("ETHUSDT.P" em vez de "BINANCE:ETHUSDT.P").
 * Como no app (pineSym): usa a corretora do gráfico, ou outra que tenha o ativo. Sem isso o servidor não achava a fonte
 * e todo request.security de outro ativo vinha vazio (Multi Alerts RSI sem valores e sem alertas na nuvem).
 */
export function pineSym(main: string, tk: unknown): string {
  const t = String(tk || '');
  if (!t || t === main || main.endsWith(':' + t)) return main;
  if (t.includes(':')) return t;
  for (const ex of [main.split(':')[0], 'BINANCE', 'BYBIT', 'COINBASE', 'OKX']) if (feedOf(ex + ':' + t)) return ex + ':' + t;
  return main.split(':')[0] + ':' + t;
}
/* tempo gráfico do app ↔ do Pine ("60" ↔ "60", "D" ↔ "D"/"1D") */
export const tfToPine = (tf: string) => tf;
export function pineToTf(tf: string): string | null {
  const t = String(tf).toUpperCase().replace(/^1([DW])$/, '$1');
  if (/^\d+$/.test(t) || t === 'D' || t === 'W') return t;
  if (/^\d+S$/.test(t)) return '1';
  return null;
}
