/**
 * Lógica dos alertas, igual à do app (TradingMiu v5/17.js e v5/24.js), sem dependência de Nest/banco — testável isolada.
 */

export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/** RSI de Wilder (ta.rsi do Pine): médias com RMA, primeira média = média simples dos `n` primeiros. */
export function rsiArr(c: number[], n: number): number[] {
  const out = Array(c.length).fill(NaN);
  if (c.length <= n) return out;
  let up = 0,
    dn = 0;
  for (let i = 1; i <= n; i++) {
    const d = c[i] - c[i - 1];
    up += Math.max(d, 0);
    dn += Math.max(-d, 0);
  }
  up /= n;
  dn /= n;
  out[n] = dn === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / dn);
  for (let i = n + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    up = (up * (n - 1) + Math.max(d, 0)) / n;
    dn = (dn * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = dn === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / dn);
  }
  return out;
}

export type Src = 'close' | 'open' | 'high' | 'low' | 'hl2' | 'hlc3' | 'ohlc4';
export const srcVal = (b: Bar, s: Src | string): number =>
  s === 'open'
    ? b.o
    : s === 'high'
      ? b.h
      : s === 'low'
        ? b.l
        : s === 'hl2'
          ? (b.h + b.l) / 2
          : s === 'hlc3'
            ? (b.h + b.l + b.c) / 3
            : s === 'ohlc4'
              ? (b.o + b.h + b.l + b.c) / 4
              : b.c;

/* ---------------- alerta de preço ---------------- */
/* RSI da última vela, calculado uma vez por mudança de preço e compartilhado por todos os alertas da mesma série.
   A chave é a própria lista de velas; a última vela é trocada por outra a cada atualização (Market.applyBar). */
const rsiMemo = new WeakMap<Bar[], Map<string, { last: Bar; n: number; c: number; h: number; l: number; v: number }>>();
export function lastRsi(bars: Bar[], src: Src | string, len: number): number {
  const last = bars[bars.length - 1]; if (!last) return NaN;
  let m = rsiMemo.get(bars); if (!m) rsiMemo.set(bars, (m = new Map()));
  const k = src + '|' + len, e = m.get(k);
  if (e && e.last === last && e.n === bars.length && e.c === last.c && e.h === last.h && e.l === last.l) return e.v;
  const r = rsiArr(bars.map((x) => srcVal(x, src)), len), v = r[r.length - 1];
  m.set(k, { last, n: bars.length, c: last.c, h: last.h, l: last.l, v });
  return v;
}

export type PriceCond = 'cross' | 'up' | 'down';
/** Cruzou o nível entre a cotação anterior e a atual? Devolve 'up' | 'down' | null (como checkAlerts do app). */
export function priceCross(
  cond: PriceCond,
  level: number,
  prev: number,
  now: number,
): 'up' | 'down' | null {
  if (!isFinite(prev) || !isFinite(now) || prev === now) return null;
  const upX = prev < level && now >= level,
    dnX = prev > level && now <= level;
  if ((cond === 'cross' || cond === 'up') && upX) return 'up';
  if ((cond === 'cross' || cond === 'down') && dnX) return 'down';
  return null;
}

/* ---------------- Multi Alerts RSI ---------------- */
export interface MultiRsiParams {
  src: Src;
  rsiLen: number;
  symbols: { sym: string; on: boolean }[]; // até 10
  tfs: { tf: string; on: boolean }[]; // até 4
  rsitop: number;
  rsibot: number;
  rsitopbool: boolean;
  rsibotbool: boolean;
  resetLevel: number;
  resetbool: boolean;
  alertbool: boolean;
  chartTf: string; // tempo gráfico em que o cruzamento é medido (o do gráfico onde o alerta foi criado)
}
/** Estado de uma combinação ativo × tempo (os arrays rsiResetStates/rsiReturnStates do script). */
export interface KeyState {
  prev: number;
  rst: number;
  ret: number;
  firedBar: number;
}
export const newKeyState = (): KeyState => ({
  prev: NaN,
  rst: 0,
  ret: 0,
  firedBar: -1,
});

/** formatTf do script: 15 → 15m, 60 → 1h, 720 → 12h; D/W/M ficam como estão. */
export const formatTf = (tf: string) =>
  /^\d+$/.test(tf) ? (+tf % 60 === 0 ? +tf / 60 + 'h' : tf + 'm') : tf;
/** symboltxt do script: tira a corretora, ".P" e "USDT". */
export const symbolTxt = (s: string) =>
  s
    .slice(s.indexOf(':') + 1)
    .replace('.P', '')
    .replace('USDT', '');

/**
 * alarm() do script para uma combinação. `cur` = RSI agora, `k.prev` = RSI no fechamento da vela anterior do gráfico.
 * Devolve o nível cruzado (para o texto do alerta) quando a condição vale e o estado está liberado.
 */
export function multiRsiHit(
  p: MultiRsiParams,
  k: KeyState,
  cur: number,
): number | null {
  if (!isFinite(cur) || !isFinite(k.prev)) return null;
  const st = p.resetbool ? k.ret : k.rst,
    prev = k.prev,
    top = p.rsitop,
    bot = p.rsibot;
  if (st !== 0) return null;
  if (!p.resetbool) {
    if (cur > top && prev <= top && p.rsitopbool) return top; // ta.crossover(rsi, rsitop)
    if (cur < bot && prev >= bot && p.rsibotbool) return bot; // ta.crossunder(rsi, rsibot)
  } else {
    if (cur < top && prev >= top && p.rsitopbool) return top; // ta.crossunder(rsi, rsitop)
    if (cur > bot && prev <= bot && p.rsibotbool) return bot; // ta.crossover(rsi, rsibot)
  }
  return null;
}

/**
 * Um passo de avaliação.
 *  - durante a vela do gráfico (atClose=false): dispara no máximo uma vez por vela (alert.freq_once_per_bar), estado não muda
 *  - no fechamento (atClose=true): updateRsiState (libera pelo buffer) → alarm (trava se cruzou no fechamento) → prev = valor do fechamento
 * Devolve o nível para alertar agora, ou null.
 */
export function multiRsiStep(
  p: MultiRsiParams,
  k: KeyState,
  cur: number,
  chartBar: number,
  atClose: boolean,
): number | null {
  if (!isFinite(cur)) return null;
  let fire: number | null = null;
  if (atClose) {
    const top = p.rsitop,
      bot = p.rsibot,
      buf = p.resetLevel;
    if (!p.resetbool) {
      if (cur < top - buf && cur > bot + buf) k.rst = 0;
    } else if (cur > top + buf || cur < bot - buf) k.ret = 0;
    const hit = multiRsiHit(p, k, cur);
    if (hit != null) {
      if (k.firedBar !== chartBar) {
        fire = hit;
        k.firedBar = chartBar;
      }
      if (p.resetbool) k.ret = 1;
      else k.rst = 1;
    }
    k.prev = cur;
  } else if (!p.alertbool) {
    const hit = multiRsiHit(p, k, cur);
    if (hit != null && k.firedBar !== chartBar) {
      fire = hit;
      k.firedBar = chartBar;
    }
  }
  return fire;
}

/** Converte os parâmetros do indicador do app (m1..m10, s1..s10, tp1..tp4, tf1..tf4…) para MultiRsiParams. */
export function multiRsiFromApp(a: Record<string, unknown>): MultiRsiParams {
  const b = (k: string, d: boolean) => (a[k] === undefined ? d : !!a[k]);
  const n = (k: string, d: number) =>
    isFinite(Number(a[k])) ? Number(a[k]) : d;
  const symbols = [],
    tfs = [];
  for (let i = 1; i <= 10; i++) {
    const s = String(a['s' + i] ?? '').trim();
    if (s) symbols.push({ sym: s, on: b('m' + i, true) });
  }
  for (let j = 1; j <= 4; j++) {
    const tf = String(a['tf' + j] ?? '').trim();
    if (tf) tfs.push({ tf, on: b('tp' + j, true) });
  }
  return {
    src: String(a.src ?? 'close') as Src,
    rsiLen: Math.max(1, Math.min(200, Math.round(n('rsiLen', 14)))),
    symbols,
    tfs,
    rsitop: n('rsitop', 70),
    rsibot: n('rsibot', 30),
    rsitopbool: b('rsitopbool', true),
    rsibotbool: b('rsibotbool', true),
    resetLevel: n('resetLevel', 5),
    resetbool: b('resetbool', false),
    alertbool: b('alertbool', false),
    chartTf: String(a.chartTf ?? '15'),
  };
}
