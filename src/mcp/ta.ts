import { Bar } from '../alerts/indicators';

/* ======================================================================
   Indicadores e "nota técnica" para o MCP.
   Fórmulas iguais às do Pine (ta.rsi/ta.ema/ta.sma/ta.macd/ta.stoch/ta.cci/ta.dmi/ta.wpr…).
   A nota segue o método publicado do "Technical Ratings" do TradingView (médias móveis + osciladores,
   cada um vale +1 compra / −1 venda / 0 neutro; resumo = média das duas notas) — é uma aproximação.
   ====================================================================== */
const N = NaN;
const last = (a: number[], k = 0) => a[a.length - 1 - k];
const r = (x: number, d = 6) => (isFinite(x) ? Number(x.toPrecision(d)) : null);

export function sma(a: number[], n: number): number[] {
  const o = new Array(a.length).fill(N); let s = 0;
  for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) o[i] = s / n; }
  return o;
}
export function ema(a: number[], n: number): number[] {
  const o = new Array(a.length).fill(N), k = 2 / (n + 1); let p = N;
  for (let i = 0; i < a.length; i++) {
    if (i === n - 1) { let s = 0; for (let j = 0; j < n; j++) s += a[j]; p = s / n; }
    else if (i >= n) p = a[i] * k + p * (1 - k);
    o[i] = i >= n - 1 ? p : N;
  }
  return o;
}
export function rma(a: number[], n: number): number[] {
  const o = new Array(a.length).fill(N); let p = N, s = 0, c = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]; if (!isFinite(x)) continue;
    if (!isFinite(p)) { s += x; c++; if (c === n) { p = s / n; o[i] = p; } continue; }
    p = (p * (n - 1) + x) / n; o[i] = p;
  }
  return o;
}
const wma = (a: number[], n: number) => a.map((_, i) => {
  if (i < n - 1) return N; let s = 0, w = 0;
  for (let j = 0; j < n; j++) { const x = a[i - j]; if (!isFinite(x)) return N; s += x * (n - j); w += n - j; }
  return s / w;
});
export function rsi(c: number[], n = 14): number[] {
  const up = c.map((x, i) => (i ? Math.max(x - c[i - 1], 0) : N)), dn = c.map((x, i) => (i ? Math.max(c[i - 1] - x, 0) : N));
  const u = rma(up, n), d = rma(dn, n);
  return c.map((_, i) => (!isFinite(u[i]) ? N : d[i] === 0 ? 100 : u[i] === 0 ? 0 : 100 - 100 / (1 + u[i] / d[i])));
}
const hh = (a: number[], n: number) => a.map((_, i) => (i < n - 1 ? N : Math.max(...a.slice(i - n + 1, i + 1))));
const ll = (a: number[], n: number) => a.map((_, i) => (i < n - 1 ? N : Math.min(...a.slice(i - n + 1, i + 1))));

export function technicals(bars: Bar[]) {
  const c = bars.map((b) => b.c), h = bars.map((b) => b.h), l = bars.map((b) => b.l), v = bars.map((b) => b.v);
  const px = last(c), n = c.length;
  /* ---------- médias móveis ---------- */
  const mas: Record<string, number> = {};
  for (const p of [10, 20, 30, 50, 100, 200]) { mas['EMA' + p] = last(ema(c, p)); mas['SMA' + p] = last(sma(c, p)); }
  const vw = sma(c.map((x, i) => x * v[i]), 20), vv = sma(v, 20); mas.VWMA20 = last(vv) ? last(vw) / last(vv) : N;
  const w9 = wma(c, 9), hma = wma(wma(c, 4).map((x, i) => 2 * x - w9[i]), 3); mas.HMA9 = last(hma);
  const l9 = ll(l, 9), l26 = ll(l, 26), conv = hh(h, 9).map((x, i) => (x + l9[i]) / 2), base = hh(h, 26).map((x, i) => (x + l26[i]) / 2);
  const ichiBase = last(base);
  const maVotes: Record<string, number> = {};
  for (const [k, m] of Object.entries(mas)) maVotes[k] = !isFinite(m) ? 0 : m < px ? 1 : m > px ? -1 : 0;
  /* Ichimoku: compra se base < linha de conversão < preço (e o inverso para venda) */
  maVotes.Ichimoku = !isFinite(ichiBase) ? 0 : ichiBase < last(conv) && last(conv) < px ? 1 : ichiBase > last(conv) && last(conv) > px ? -1 : 0;
  /* ---------- osciladores ---------- */
  const R = rsi(c, 14);
  const H14 = hh(h, 14), L14 = ll(l, 14);
  const k14 = c.map((x, i) => { const H = H14[i], L = L14[i]; return H === L ? N : (100 * (x - L)) / (H - L); });
  const K = sma(k14, 3), D = sma(K, 3);
  const tp = bars.map((b) => (b.h + b.l + b.c) / 3), tpS = sma(tp, 20);
  const cci = tp.map((x, i) => { if (i < 19) return N; let md = 0; for (let j = i - 19; j <= i; j++) md += Math.abs(tp[j] - tpS[i]); md /= 20; return md ? (x - tpS[i]) / (0.015 * md) : N; });
  const tr = bars.map((b, i) => (i ? Math.max(b.h - b.l, Math.abs(b.h - c[i - 1]), Math.abs(b.l - c[i - 1])) : b.h - b.l));
  const pdm = bars.map((b, i) => { if (!i) return 0; const u = b.h - h[i - 1], d = l[i - 1] - b.l; return u > d && u > 0 ? u : 0; });
  const mdm = bars.map((b, i) => { if (!i) return 0; const u = b.h - h[i - 1], d = l[i - 1] - b.l; return d > u && d > 0 ? d : 0; });
  const atr = rma(tr, 14), pdi = rma(pdm, 14).map((x, i) => (100 * x) / atr[i]), mdi = rma(mdm, 14).map((x, i) => (100 * x) / atr[i]);
  const adx = rma(pdi.map((p, i) => { const s = p + mdi[i]; return s ? (100 * Math.abs(p - mdi[i])) / s : 0; }), 14);
  const hl2 = bars.map((b) => (b.h + b.l) / 2), s34 = sma(hl2, 34), ao = sma(hl2, 5).map((x, i) => x - s34[i]);
  const mom = c.map((x, i) => (i >= 10 ? x - c[i - 10] : N));
  const e26 = ema(c, 26), macdL = ema(c, 12).map((x, i) => x - e26[i]), sig = ema(macdL.map((x) => (isFinite(x) ? x : 0)).slice(25), 9);
  const macdSig = [...new Array(25).fill(N), ...sig];
  const wpr = c.map((x, i) => { const H = H14[i], L = L14[i]; return H === L ? N : (-100 * (H - x)) / (H - L); });
  const bp = c.map((x, i) => (i ? x - Math.min(l[i], c[i - 1]) : N)), trU = c.map((x, i) => (i ? Math.max(h[i], c[i - 1]) - Math.min(l[i], c[i - 1]) : N));
  const avg = (p: number) => { const a = sma(bp, p), b = sma(trU, p); return a.map((x, i) => x / b[i]); };
  const a14 = avg(14), a28 = avg(28), uo = avg(7).map((x, i) => (100 * (4 * x + 2 * a14[i] + a28[i])) / 7);
  const e13 = ema(c, 13), bull = h.map((x, i) => x - e13[i]), bear = l.map((x, i) => x - e13[i]);
  const rising = (a: number[]) => last(a) > last(a, 1), falling = (a: number[]) => last(a) < last(a, 1);
  const osc: Record<string, number> = {
    RSI: last(R) < 30 && rising(R) ? 1 : last(R) > 70 && falling(R) ? -1 : 0,
    Stoch: last(K) < 20 && last(K) > last(D) ? 1 : last(K) > 80 && last(K) < last(D) ? -1 : 0,
    CCI: last(cci) < -100 && rising(cci) ? 1 : last(cci) > 100 && falling(cci) ? -1 : 0,
    ADX: last(adx) > 20 && rising(adx) ? (last(pdi) > last(mdi) ? 1 : -1) : 0,
    AO: (last(ao) > 0 && rising(ao)) || (last(ao, 1) < 0 && last(ao) > 0) ? 1 : (last(ao) < 0 && falling(ao)) || (last(ao, 1) > 0 && last(ao) < 0) ? -1 : 0,
    Momentum: rising(mom) ? 1 : falling(mom) ? -1 : 0,
    MACD: last(macdL) > last(macdSig) ? 1 : last(macdL) < last(macdSig) ? -1 : 0,
    WilliamsR: last(wpr) < -80 && rising(wpr) ? 1 : last(wpr) > -20 && falling(wpr) ? -1 : 0,
    UO: last(uo) > 70 ? 1 : last(uo) < 30 ? -1 : 0,
    BullBearPower: last(e13) < px && last(bear) < 0 && rising(bear) ? 1 : last(e13) > px && last(bull) > 0 && falling(bull) ? -1 : 0,
  };
  const score = (o: Record<string, number>) => { const xs = Object.values(o); return xs.reduce((s, x) => s + x, 0) / xs.length; };
  const label = (x: number) => (x > 0.5 ? 'Strong Buy' : x > 0.1 ? 'Buy' : x >= -0.1 ? 'Neutral' : x >= -0.5 ? 'Sell' : 'Strong Sell');
  const count = (o: Record<string, number>) => ({ buy: Object.values(o).filter((x) => x > 0).length, sell: Object.values(o).filter((x) => x < 0).length, neutral: Object.values(o).filter((x) => x === 0).length });
  const maS = score(maVotes), oscS = score(osc), all = (maS + oscS) / 2;
  return {
    bars: n, close: r(px), time: new Date(last(bars.map((b) => b.t))).toISOString(),
    rsi14: r(last(R), 4),
    macd: { macd: r(last(macdL)), signal: r(last(macdSig)), hist: r(last(macdL) - last(macdSig)) },
    ema: { 20: r(mas.EMA20), 50: r(mas.EMA50), 100: r(mas.EMA100), 200: r(mas.EMA200) },
    sma: { 50: r(mas.SMA50), 200: r(mas.SMA200) },
    stoch: { k: r(last(K), 4), d: r(last(D), 4) },
    cci20: r(last(cci), 4), adx14: r(last(adx), 4), atr14: r(last(atr)), williamsR: r(last(wpr), 4),
    aboveEma200: isFinite(mas.EMA200) ? px > mas.EMA200 : null,
    rating: { summary: label(all), value: r(all, 3), movingAverages: { label: label(maS), ...count(maVotes) }, oscillators: { label: label(oscS), ...count(osc) } },
    warning: n < 200 ? `só ${n} velas: EMA/SMA 200 e a nota podem ficar incompletas` : undefined,
  };
}
