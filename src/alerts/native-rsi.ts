/**
 * Motor nativo (TypeScript puro) do "Multi Alerts RSI" revisado — roda em paralelo ao motor vivo do PineTS só para
 * comparar resultado e consumo (não manda Telegram/push). Reproduz o script:
 *  - RSI de Wilder (ta.rsi) de cada ativo × tempo, por request.security sem lookahead;
 *  - travas OB/OS separadas e cooldown por vela do tempo da série (varip: valem na hora, dentro da vela);
 *  - cruzamento medido contra o valor no fechamento da vela anterior do tempo gráfico do alerta (ta.crossover/crossunder);
 *  - ao iniciar, refaz o estado pelo histórico (como o TradingView ao criar/editar o alerta).
 * O cálculo do RSI é compartilhado: regras com os mesmos ativos/tempos (SC e SV) usam a mesma série e o mesmo estado.
 */
import { Bar } from './indicators';
import { bucket, ivMs } from './market';

/* ---------------- leitura do script/inputs ---------------- */
export interface NrCfg {
  src: string;
  rsiLen: number;
  syms: { sym: string; on: boolean }[]; // 10
  tfs: { tf: string; on: boolean }[]; // 4
  topOn: boolean;
  botOn: boolean;
  top: number;
  bot: number;
  buf: number;
  resetbool: boolean;
  closeOnly: boolean;
}

/** Reconhece o script pelo título e lê os inputs na ordem do código (in_0, in_1… = ordem do app). */
export function parseMultiRsi(
  src: string,
  inputs: Record<string, unknown> = {},
): NrCfg | null {
  if (!/indicator\(\s*['"]Multi Alerts RSI/.test(src || '')) return null;
  const re = /^\s*(\w+)\s*=\s*input(?:\.(\w+))?\(\s*([^,)]+)/gm;
  const vals: Record<string, unknown> = {};
  let m: RegExpExecArray | null,
    k = 0;
  while ((m = re.exec(src))) {
    let d: unknown = m[3].trim();
    const s = String(d);
    if (/^['"]/.test(s)) d = s.slice(1, -1);
    else if (s === 'true' || s === 'false') d = s === 'true';
    else if (isFinite(Number(s))) d = Number(s);
    else if (/^position\./.test(s)) d = s;
    const ov = inputs['in_' + k];
    vals[m[1]] = ov === undefined || ov === null || ov === '' ? d : ov;
    k++;
  }
  const b = (n: string, d: boolean) =>
    vals[n] === undefined ? d : vals[n] === true || vals[n] === 'true';
  const n = (n: string, d: number) =>
    isFinite(Number(vals[n])) ? Number(vals[n]) : d;
  const syms = [],
    tfs = [];
  for (let i = 1; i <= 10; i++)
    syms.push({
      sym: String(vals['s' + i] ?? ''),
      on: b('m' + i, true) && !!vals['s' + i],
    });
  for (let j = 1; j <= 4; j++)
    tfs.push({
      tf: String(vals['tf' + j] ?? ''),
      on: b('tp' + j, true) && !!vals['tf' + j],
    });
  return {
    src: String(vals.src ?? 'close'),
    rsiLen: Math.max(1, Math.round(n('rsiLen', 14))),
    syms,
    tfs,
    topOn: b('rsitopbool', true),
    botOn: b('rsibotbool', true),
    top: n('rsitop', 70),
    bot: n('rsibot', 30),
    buf: n('resetLevel', 5),
    resetbool: b('resetbool', false),
    closeOnly: b('closeOnly', false),
  };
}

/* ---------------- formatação igual ao script ---------------- */
export const nrFormatTf = (tf: string) =>
  /^\d+$/.test(tf) ? (+tf % 60 === 0 ? +tf / 60 + 'h' : tf + 'm') : tf;
export const nrSymTxt = (s: string) =>
  s
    .slice(s.indexOf(':') + 1)
    .replace('.P', '')
    .replace('USDT', '');
/** str.tostring(price, str.tostring(mintick)) como no TradingView: "0.1" → inteiro + ".1"; "0.01" → 1 casa + "1" */
export function nrPrice(price: number, dec: number): string {
  if (!isFinite(price)) return 'NaN';
  if (dec <= 0) return String(Math.round(price));
  if (dec === 1) return String(Math.round(price)) + '.1';
  return price.toFixed(dec - 1) + '1';
}

/* ---------------- RSI compartilhado ---------------- */
const srcOf = (b: Bar, s: string) =>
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
const rsiOf = (up: number, dn: number) =>
  dn === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / dn);

/** Estado do RSI de uma série (ativo × tempo × fonte × período): médias até a última vela fechada + RSI de cada vela fechada. */
export class RsiSeries {
  /** RSI de cada vela fechada (mesmo índice de bars), recalculado só quando fecha vela nova */
  closed: number[] = [];
  private up = NaN;
  private dn = NaN;
  private lastClosedT = -1;
  private lastClosedN = -1;
  evals = 0;
  constructor(
    public readonly key: string,
    public readonly tf: string,
    private readonly bars: () => Bar[],
    private readonly src: string,
    private readonly len: number,
  ) {}
  /** recalcula o histórico fechado (todas menos a última, que está em formação) se mudou */
  private sync() {
    const b = this.bars(),
      nc = b.length - 1;
    if (nc < 1) return;
    if (b[nc - 1].t === this.lastClosedT && nc === this.lastClosedN) return;
    const n = this.len,
      out = new Array<number>(nc).fill(NaN);
    let up = 0,
      dn = 0;
    if (nc > n) {
      for (let i = 1; i <= n; i++) {
        const d = srcOf(b[i], this.src) - srcOf(b[i - 1], this.src);
        up += Math.max(d, 0);
        dn += Math.max(-d, 0);
      }
      up /= n;
      dn /= n;
      out[n] = rsiOf(up, dn);
      for (let i = n + 1; i < nc; i++) {
        const d = srcOf(b[i], this.src) - srcOf(b[i - 1], this.src);
        up = (up * (n - 1) + Math.max(d, 0)) / n;
        dn = (dn * (n - 1) + Math.max(-d, 0)) / n;
        out[i] = rsiOf(up, dn);
      }
      this.up = up;
      this.dn = dn;
    } else this.up = this.dn = NaN;
    this.closed = out;
    this.lastClosedT = b[nc - 1].t;
    this.lastClosedN = nc;
  }
  /** RSI agora (vela em formação) e horário de abertura dela */
  now(): { rsi: number; t: number; price: number } {
    this.sync();
    this.evals++;
    const b = this.bars(),
      L = b[b.length - 1];
    if (!L || b.length < 2 || !isFinite(this.up))
      return { rsi: NaN, t: L?.t ?? NaN, price: L ? srcOf(L, this.src) : NaN };
    const n = this.len,
      d = srcOf(L, this.src) - srcOf(b[b.length - 2], this.src);
    const up = (this.up * (n - 1) + Math.max(d, 0)) / n,
      dn = (this.dn * (n - 1) + Math.max(-d, 0)) / n;
    return { rsi: rsiOf(up, dn), t: L.t, price: srcOf(L, this.src) };
  }
  /** valor que o request.security (sem lookahead) mostra no histórico na vela do gráfico que fecha em `closeT`:
   *  a última vela desta série já fechada até lá */
  histAt(closeT: number): { rsi: number; t: number } {
    this.sync();
    const b = this.bars(),
      len = ivMs(this.tf);
    let lo = 0,
      hi = this.closed.length - 1,
      j = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (b[mid].t + len <= closeT) {
        j = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return j < 0 ? { rsi: NaN, t: NaN } : { rsi: this.closed[j], t: b[j].t };
  }
}

/* ---------------- avaliação de uma regra ---------------- */
export interface NrKey {
  i: number; // índice do script (0..39)
  sym: string;
  tfLab: string;
  ser: RsiSeries;
  price: RsiSeries; // série do tf1 do ativo (o preço da mensagem vem dela)
  dec: () => number;
  /* travas e cooldown (varip) */
  lockOB: number;
  lockOS: number;
  lastOB: number;
  lastOS: number;
  prev: number; // valor no fechamento da vela anterior do gráfico
  cur: number; // último valor visto (vira prev na virada da vela)
}

export interface NrFire {
  bar: number;
  msg: string;
  key: number;
}

export class NativeMultiRsi {
  chartBar = -1;
  fired = 0;
  constructor(
    public readonly cfg: NrCfg,
    public readonly chartTf: string,
    public readonly keys: NrKey[],
  ) {}

  private msg(k: NrKey, lvl: number) {
    const p = k.price.now().price;
    return `${nrSymTxt(k.sym)} | RSI ${Math.round(lvl)} | ${k.tfLab} | ${nrPrice(p, k.dec())}`;
  }

  /** updateRsiState + alarm de uma chave com o valor `rsi` (cur) e `prev` (valor na vela anterior do gráfico) */
  private step(
    k: NrKey,
    rsi: number,
    barTime: number,
    out: NrFire[],
    bar: number,
  ) {
    const c = this.cfg;
    if (isFinite(rsi)) {
      if (!c.resetbool) {
        if (rsi < c.top - c.buf) k.lockOB = 0;
        if (rsi > c.bot + c.buf) k.lockOS = 0;
      } else {
        if (rsi > c.top + c.buf) k.lockOB = 0;
        if (rsi < c.bot - c.buf) k.lockOS = 0;
      }
    }
    const pv = k.prev;
    if (!isFinite(rsi) || !isFinite(pv)) return;
    const up = (l: number) => rsi > l && pv <= l,
      dn = (l: number) => rsi < l && pv >= l;
    const obX = c.resetbool ? dn(c.top) : up(c.top),
      osX = c.resetbool ? up(c.bot) : dn(c.bot);
    if (
      c.topOn &&
      obX &&
      k.lockOB === 0 &&
      (!isFinite(k.lastOB) || barTime !== k.lastOB)
    ) {
      out.push({ bar, key: k.i, msg: this.msg(k, c.top) });
      k.lastOB = barTime;
      k.lockOB = 1;
    }
    if (
      c.botOn &&
      osX &&
      k.lockOS === 0 &&
      (!isFinite(k.lastOS) || barTime !== k.lastOS)
    ) {
      out.push({ bar, key: k.i, msg: this.msg(k, c.bot) });
      k.lastOS = barTime;
      k.lockOS = 1;
    }
  }

  /** refaz travas/cooldown pelo histórico: uma avaliação por vela fechada do gráfico (as últimas `n`) */
  replay(chartBars: Bar[], n = 500) {
    const len = ivMs(this.chartTf),
      closed = chartBars.slice(0, -1).slice(-n),
      sink: NrFire[] = [];
    for (const k of this.keys) {
      k.prev = NaN;
      k.lockOB = k.lockOS = 0;
      k.lastOB = k.lastOS = NaN;
    }
    for (const cb of closed) {
      const T = cb.t + len;
      for (const k of this.keys) {
        const h = k.ser.histAt(T);
        this.step(k, h.rsi, h.t, sink, cb.t);
        k.prev = h.rsi;
        k.cur = h.rsi;
      }
    }
    const L = chartBars[chartBars.length - 1];
    this.chartBar = L ? L.t : bucket(this.chartTf, Date.now());
    return sink.length;
  }

  /** avaliação ao vivo em `now` (ms). Na virada da vela do gráfico, o último valor visto vira o "valor anterior". */
  live(now: number): NrFire[] {
    const out: NrFire[] = [],
      cb = bucket(this.chartTf, now);
    const turned = cb !== this.chartBar;
    if (turned && this.cfg.closeOnly) {
      /* "só no fechamento": avalia uma vez com o valor de fechamento (o último visto) */
      for (const k of this.keys)
        this.step(k, k.cur, k.ser.now().t, out, this.chartBar);
    }
    if (turned) {
      for (const k of this.keys) k.prev = k.cur;
      this.chartBar = cb;
    }
    for (const k of this.keys) {
      const v = k.ser.now();
      k.cur = v.rsi;
      if (!this.cfg.closeOnly) this.step(k, v.rsi, v.t, out, cb);
    }
    this.fired += out.length;
    return out;
  }
}
