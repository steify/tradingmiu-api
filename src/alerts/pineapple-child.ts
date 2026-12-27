/* Processo isolado dos alertas de Pine (Pineapple Compiler). Iniciado por pineapple-host.ts com o modelo de permissões do
   Node (--permission: sem rede, sem escrita, leitura só do próprio código, sem processos filhos nem workers), sem nenhuma
   variável de ambiente e com memória limitada. Aqui não existe segredo do servidor: se um script escapar das travas do
   compilador, só encontra as velas públicas e os scripts deste processo. Só importa pineapple-rule.ts e tf.ts. */
import type { Bar } from './indicators';
import { PmcParams, PmcRuleCore, pmcCompile } from './pineapple-rule';

const proc = process;
const send = (m: unknown) => { try { proc.send!(m); } catch { /* sem canal: a API encerra este processo */ } };

interface Ser { bars: Bar[]; cbs: Set<() => void>; ok: () => void; ready: Promise<void> }
const series = new Map<number, Ser>();
const subs = new Map<number, { link: Ser | null; cb: () => void; open: (s: Ser) => void }>();
const jobs = new Map<number, PmcRuleCore>();
let qseq = 0;
const MAX = 600;

const serOf = (sid: number): Ser => {
  let s = series.get(sid);
  if (!s) { let ok!: () => void; const ready = new Promise<void>((r) => (ok = r)); series.set(sid, (s = { bars: [], cbs: new Set(), ok, ready })); }
  return s;
};
/** "Market" deste processo: pede a série à API e devolve a cópia local */
const marketOf = (job: number) => ({
  subscribe(f: { sym: string }, tf: string, cb: () => void) {
    const q = ++qseq;
    let open!: (s: Ser) => void;
    const linked = new Promise<Ser>((r) => (open = r));
    const sub = { link: null as Ser | null, cb, open };
    subs.set(q, sub);
    send({ t: 'sub', job, q, sym: f.sym, tf });
    return {
      s: { get bars() { return sub.link ? sub.link.bars : []; }, ready: linked.then((s) => s.ready) },
      off: () => { subs.delete(q); sub.link?.cbs.delete(cb); send({ t: 'unsub', job, q }); },
    };
  },
});

const bar = (a: number[]): Bar => ({ t: a[0], o: a[1], h: a[2], l: a[3], c: a[4], v: a[5] }) as Bar;
function onBars(m: { sid: number; full: boolean; bars: number[][] }) {
  const s = serOf(m.sid);
  if (m.full) s.bars = m.bars.map(bar);
  else {
    for (const a of m.bars) {
      const L = s.bars[s.bars.length - 1];
      if (!L || a[0] > L.t) s.bars.push(bar(a));
      else { let i = s.bars.length - 1; while (i >= 0 && s.bars[i].t > a[0]) i--; if (i >= 0 && s.bars[i].t === a[0]) s.bars[i] = bar(a); }
    }
    if (s.bars.length > MAX + 50) s.bars = s.bars.slice(-MAX);
  }
  s.ok();
  s.cbs.forEach((f) => f());
}

function start(m: { job: number; p: PmcParams; tf: string; vp: unknown }) {
  const c = pmcCompile(m.p);
  if (!c.prog) { send({ t: 'err', job: m.job, msg: c.err }); return; }
  const rule = new PmcRuleCore(marketOf(m.job), c.prog, m.p, m.tf, {
    alert: (a) => send({ t: 'alert', job: m.job, time: a.time, msg: String(a.msg ?? '').slice(0, 4000) }),
    started: (i) => { send({ t: 'started', job: m.job, ...i }); stat(m.job); },
    error: (msg) => { send({ t: 'err', job: m.job, msg }); stat(m.job); },
    saveVarip: (snap) => send({ t: 'vp', job: m.job, snap }),
    loadVarip: async () => m.vp ?? null,
  }, (sym) => ({ sym }));
  /* "ocupado": se o processo morrer (memória) ou travar, a API sabe em qual script foi */
  const wrap = (k: 'doTick') => { const f = (rule as any)[k].bind(rule); (rule as any)[k] = () => { send({ t: 'busy', job: m.job }); f(); }; };
  wrap('doTick');
  jobs.set(m.job, rule);
  send({ t: 'busy', job: m.job });
  void rule.start();
}
const stat = (job: number) => { const r = jobs.get(job); if (r) send({ t: 'stat', job, d: r.diag() }); };
setInterval(() => {
  jobs.forEach((_r, j) => stat(j));
  const u = proc.memoryUsage(), c = proc.cpuUsage();
  send({ t: 'mem', heap: u.heapUsed, rss: u.rss, cpu: c.user + c.system });
}, 10000);

proc.on('message', (m: any) => {
  if (!m) return;
  if (m.t === 'bars') onBars(m);
  else if (m.t === 'subd') { const s = subs.get(m.q); if (s) { const x = serOf(m.sid); s.link = x; x.cbs.add(s.cb); s.open(x); } }
  else if (m.t === 'gone') series.delete(m.sid);
  else if (m.t === 'ping') send({ t: 'pong' });
  else if (m.t === 'start') { try { start(m); } catch (e: any) { send({ t: 'err', job: m.job, msg: String(e?.message ?? e).slice(0, 200) }); } }
  else if (m.t === 'stop') { const r = jobs.get(m.job); jobs.delete(m.job); try { r?.stop(); } catch { /* já parado */ } }
});
proc.on('disconnect', () => proc.exit(0));
proc.on('uncaughtException', (e) => { send({ t: 'log', msg: String(e?.message ?? e).slice(0, 200) }); });
proc.on('unhandledRejection', (e: any) => { send({ t: 'log', msg: String(e?.message ?? e).slice(0, 200) }); });

/* o código gerado dos scripts roda no escopo global: tira dali o que ele não precisa */
for (const k of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'Request', 'Response', 'Headers', 'navigator', 'process', 'Buffer', 'WebAssembly', 'SharedArrayBuffer', 'BroadcastChannel', 'MessageChannel', 'MessagePort', 'crypto', 'localStorage', 'sessionStorage']) {
  try { delete (globalThis as any)[k]; } catch { /* */ }
  if ((globalThis as any)[k] !== undefined) try { Object.defineProperty(globalThis, k, { value: undefined, configurable: false, writable: false }); } catch { /* */ }
}
send({ t: 'up' });
