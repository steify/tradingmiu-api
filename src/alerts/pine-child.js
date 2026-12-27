/* Processo isolado que roda os scripts Pine dos alertas na nuvem (PineTS).
   Iniciado por pine-runner.ts com o modelo de permissões do Node (--permission: sem escrita em disco,
   sem processos filhos, sem workers) e sem variáveis de ambiente (nenhum segredo do servidor aqui dentro).
   As velas vêm do processo pai pela IPC; este processo não consulta nada por conta própria. */
'use strict';
/* PineTS com as mesmas correções do app (pine-patch.js): carrega o pacote "browser" (o mesmo do app) já corrigido;
   se algo falhar, usa o pacote normal sem as correções. */
const L = (() => {
  try {
    const fs = require('fs');
    const { pinePatchSrc } = require('./pine-patch.js');
    const code = pinePatchSrc(fs.readFileSync(process.argv[3], 'utf8'));
    new Function(code)();   /* escopo global: o pacote se registra em globalThis.PineTSLib, como no app */
    const lib = globalThis.PineTSLib;
    if (lib && lib.PineTS) { lib.__tmPatched = true; return lib; }
  } catch (e) { /* segue sem as correções */ }
  return require(process.argv[2]);
})();
const PATCHED = !!L.__tmPatched;
/* defesa extra (revisão de 21/12/2026): além do --permission, o script não tem rede nem acesso a módulos */
for (const k of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'Request', 'Response', 'Headers']) { try { delete globalThis[k]; } catch (e) { /* */ } }
/* scripts vivos (modo ao vivo do PineTS): o histórico roda uma vez; depois só a última vela é refeita a cada atualização */
const live = new Map();
setInterval(() => { try { const m = process.memoryUsage(), c = process.cpuUsage(); process.send({ t: 'mem', heap: m.heapUsed, rss: m.rss, cpu: c.user + c.system }); } catch (e) { /* sem canal */ } }, 30000).unref();
const resolverOf = (m) => (path) => {
  const libs = m.libs || {};
  if (typeof libs[path] === 'string') return libs[path];
  const base = String(path).split('/').slice(0, 2).join('/').toLowerCase();
  const k = Object.keys(libs).find((x) => typeof libs[x] === 'string' && x.split('/').slice(0, 2).join('/').toLowerCase() === base);
  return k ? libs[k] : undefined;
};
const alertOf = (a) => ({ id: String(a.id || ''), type: String(a.type || ''), title: a.title == null ? '' : String(a.title), message: a.message == null ? '' : String(a.message), time: +a.time || 0 });
function startStream(m) {
  try {
    const prov = { configure() {}, getSymbolInfo: (tk) => ask(m.job, 'sym', [tk]), getMarketData: (tk, tf, limit, s, e) => ask(m.job, 'bars', [tk, tf, limit, s, e]) };
    const pt = new L.PineTS(prov, m.sym, m.tf, m.n);
    if (pt.setImportResolver) pt.setImportResolver(resolverOf(m));
    const t0 = Date.now();
    let ready = false, n = 0;
    /* pageSize explícito: sem ele o PineTS usava o tamanho dos dados antes de carregar (0) e ficava em laço */
    const h = pt.stream(new L.Indicator(m.src, m.inputs || {}), { live: true, interval: 500, pageSize: 1e6 });
    const beat = setInterval(() => { if (live.get(m.job) !== h) { clearInterval(beat); return; } process.send({ t: 'sbeat', job: m.job, n }); n = 0; }, 30000);
    h.on('data', () => { n++; if (!ready) { ready = true; process.send({ t: 'sready', job: m.job, ms: Date.now() - t0 }); } });
    /* avisos que chegam junto com a carga do histórico são da vela já existente: só valem os que vierem depois */
    h.on('alert', (a) => { if (ready && live.get(m.job) === h) process.send({ t: 'salert', job: m.job, alert: alertOf(a) }); });
    h.on('error', (err) => { if (live.get(m.job) !== h) return; live.delete(m.job); clearInterval(beat); process.send({ t: 'serr', job: m.job, err: String((err && err.message) || err).slice(0, 300) }); });
    live.set(m.job, h);
  } catch (err) {
    process.send({ t: 'serr', job: m.job, err: String((err && err.message) || err).slice(0, 300) });
  }
}
const pend = new Map();
let seq = 0;
const ask = (job, kind, args) => new Promise((ok) => { const id = ++seq; pend.set(id, ok); process.send({ t: 'ask', job, id, kind, args }); });
console.log = console.info = console.warn = console.error = () => {};
process.on('message', async (m) => {
  if (!m) return;
  if (m.t === 'ans') { const f = pend.get(m.id); if (f) { pend.delete(m.id); f(m.v); } return; }
  if (m.t === 'sstop') { const h = live.get(m.job); if (h) { live.delete(m.job); try { h.stop(); } catch (e) { /* já parado */ } } return; }
  if (m.t === 'stream') { startStream(m); return; }
  if (m.t !== 'run') return;
  try {
    const prov = { configure() {}, getSymbolInfo: (tk) => ask(m.job, 'sym', [tk]), getMarketData: (tk, tf, limit, s, e) => ask(m.job, 'bars', [tk, tf, limit, s, e]) };
    const pt = new L.PineTS(prov, m.sym, m.tf, m.n);
    pt.setAlertMode('all');
    if (pt.setImportResolver) pt.setImportResolver((path) => {
      const libs = m.libs || {};
      if (typeof libs[path] === 'string') return libs[path];
      /* mesma biblioteca com outra versão no import (o app inclui uma versão de cada) */
      const base = String(path).split('/').slice(0, 2).join('/').toLowerCase();
      const k = Object.keys(libs).find((x) => typeof libs[x] === 'string' && x.split('/').slice(0, 2).join('/').toLowerCase() === base);
      return k ? libs[k] : undefined;
    });
    const r = await pt.run(new L.Indicator(m.src, m.inputs || {}));
    const al = (r.alerts || []).map((a) => ({ id: String(a.id || ''), type: String(a.type || ''), title: a.title == null ? '' : String(a.title), message: a.message == null ? '' : String(a.message), time: +a.time || 0 }));
    const ind = r.indicator || {};
    process.send({ t: 'res', job: m.job, alerts: al, title: String(ind.title || ind.shorttitle || ''), patched: PATCHED });
  } catch (err) {
    process.send({ t: 'res', job: m.job, err: String((err && err.message) || err).slice(0, 300), patched: PATCHED });
  }
});
