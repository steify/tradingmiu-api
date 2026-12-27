import { Bar } from './indicators';
import * as path from 'path';

/* corretoras e DEX do módulo compartilhado com o app (cópia de tradingmiu/shared/exchanges.js; manter iguais) */
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const EX: any = require(path.join(__dirname, 'exchanges.js'));
/* 0.46.0: as outras corretoras do CCXT (fonte "cx"): histórico pelo REST e tempo real pelo CCXT Pro (WebSocket).
   A biblioteca só é carregada quando algum alerta usa uma dessas corretoras. */
EX.useCcxt(async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const c = require('ccxt');
  return new Proxy({}, { get: (_t, id: string) => (c.pro && c.pro[id]) || c[id] });
});

/**
 * Fontes de dados dos alertas na nuvem — as mesmas do app (v5/03.js):
 * Binance (perpétuos, à vista, Binance.US), Bybit, OKX, Bitget, BingX, Coinbase, Hyperliquid,
 * Yahoo Finance (ações, índices, forex, juros), Polymarket, Kalshi, Banco Central (SGS) e Medo e Ganância.
 * Binance e Bybit chegam por WebSocket (market.ts); as outras pelo Hub do módulo compartilhado. Sem canal ao vivo público:
 * Kalshi (exige chave) e PrimeXBT, por consulta curta (POLL_MS); BCB e Medo e Ganância são dados diários.
 */
type BaseSrc =
  | 'bf' | 'bs' | 'bu' | 'yl' | 'ys' | 'ok' | 'oks' | 'bg' | 'bgs' | 'bx' | 'cb' | 'hl' | 'yh' | 'pm' | 'ks' | 'bc' | 'fg';
/** fontes próprias + as do módulo compartilhado (Upbit, Gate, KuCoin, MEXC, HTX, Crypto.com, Bitfinex, Kraken, Gemini, Deepcoin, Poloniex, Foxbit, Mercado Bitcoin, XT, Deribit, PancakeSwap, Uniswap, Meteora) */
export type Src = BaseSrc | (string & { __ex?: true });
export interface Feed {
  src: Src;
  s: string;
}
export const SRCS: Src[] = ['bf', 'bs', 'bu', 'yl', 'ys', 'ok', 'oks', 'bg', 'bgs', 'bx', 'cb', 'hl', 'yh', 'pm', 'ks', 'bc', 'fg', ...(EX.srcs as string[])];
/** WebSocket próprio do market.ts (Binance/Bybit) */
export const WS_SRCS = new Set<Src>(['bf', 'bs', 'yl', 'ys']);
/** WebSocket pelo Hub do módulo compartilhado (OKX, Bitget, BingX, Hyperliquid, Coinbase e as corretoras novas que têm canal público) */
export const EX_WS = new Set<Src>(['bu', 'ok', 'oks', 'bg', 'bgs', 'bx', 'hl', 'cb', 'yh', 'pm', 'cx', ...(EX.srcs as string[]).filter((k) => EX.SPEC[k].ws || EX.SPEC[k].live)]);
/** além do canal ao vivo, confere pelo histórico de tempos em tempos: corrige a vela montada por cotação */
export const CHECK_MS: Record<string, number> = { yh: 60000, cb: 60000, fx: 60000, mb: 60000, up: 60000, pm: 120000 };
/** intervalo da consulta das fontes sem WebSocket aqui: cripto ~tempo real; Yahoo e mercados de previsão mais espaçados */
export const POLL_MS: Record<Src, number> = {
  bf: 0, bs: 0, yl: 0, ys: 0, bu: 3000, ok: 2000, oks: 2000, bg: 2000, bgs: 2000, bx: 3000, cb: 3000, hl: 2000,
  yh: 15000, pm: 30000, ks: 5000, bc: 600000, fg: 600000,
  ...Object.fromEntries((EX.srcs as string[]).map((k) => [k, EX.SPEC[k].poll || 3000])),
};

/* tempos gráficos nativos de cada fonte (os outros são montados juntando velas menores) */
export const NATIVE: Record<Src, string[]> = {
  bf: ['W', 'D', '720', '480', '360', '240', '120', '60', '30', '15', '5', '3', '1'],
  bs: ['W', 'D', '720', '480', '360', '240', '120', '60', '30', '15', '5', '3', '1'],
  bu: ['W', 'D', '720', '480', '360', '240', '120', '60', '30', '15', '5', '3', '1'],
  yl: ['W', 'D', '720', '360', '240', '120', '60', '30', '15', '5', '3', '1'],
  ys: ['W', 'D', '720', '360', '240', '120', '60', '30', '15', '5', '3', '1'],
  ok: ['W', 'D', '720', '360', '240', '120', '60', '30', '15', '5', '3', '1'],
  oks: ['W', 'D', '720', '360', '240', '120', '60', '30', '15', '5', '3', '1'],
  bg: ['W', 'D', '720', '360', '240', '60', '30', '15', '5', '3', '1'],
  bgs: ['W', 'D', '720', '360', '240', '60', '30', '15', '5', '3', '1'],
  bx: ['W', 'D', '720', '480', '360', '240', '120', '60', '30', '15', '5', '3', '1'],
  hl: ['W', 'D', '720', '480', '240', '120', '60', '30', '15', '5', '3', '1'],
  yh: ['W', 'D', '60', '30', '15', '5', '1'],
  cb: ['D', '360', '120', '60', '30', '15', '5', '1'],
  pm: ['D', '60', '15', '5', '1'],
  ks: ['D', '60', '1'],
  bc: ['D'],
  fg: ['D'],
  ...Object.fromEntries((EX.srcs as string[]).map((k) => [k, EX.SPEC[k].nat as string[]])),
};
const BN: Record<string, string> = { '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', '120': '2h', '240': '4h', '360': '6h', '480': '8h', '720': '12h', D: '1d', W: '1w' };
const BY: Record<string, string> = { '1': '1', '3': '3', '5': '5', '15': '15', '30': '30', '60': '60', '120': '120', '240': '240', '360': '360', '720': '720', D: 'D', W: 'W' };
const OK: Record<string, string> = { '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '60': '1H', '120': '2H', '240': '4H', '360': '6Hutc', '720': '12Hutc', D: '1Dutc', W: '1Wutc' };
const BG: Record<string, string> = { '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '60': '1H', '240': '4H', '360': '6Hutc', '720': '12Hutc', D: '1Dutc', W: '1Wutc' };
const BGS: Record<string, string> = { '1': '1min', '3': '3min', '5': '5min', '15': '15min', '30': '30min', '60': '1h', '240': '4h', '360': '6Hutc', '720': '12Hutc', D: '1Dutc', W: '1Wutc' };
const HL: Record<string, string> = { '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', '120': '2h', '240': '4h', '480': '8h', '720': '12h', D: '1d', W: '1w' };
const CB: Record<string, string> = { '1': 'ONE_MINUTE', '5': 'FIVE_MINUTE', '15': 'FIFTEEN_MINUTE', '30': 'THIRTY_MINUTE', '60': 'ONE_HOUR', '120': 'TWO_HOUR', '360': 'SIX_HOUR', D: 'ONE_DAY' };
const YH: Record<string, string> = { '1': '1m', '5': '5m', '15': '15m', '30': '30m', '60': '60m', D: '1d', W: '1wk' };
const YH_RANGE: Record<string, string> = { '1': '5d', '5': '1mo', '15': '1mo', '30': '1mo', '60': '6mo', D: '5y', W: '10y' };
export const TF_SEC: Record<string, number> = { '1': 60, '3': 180, '5': 300, '15': 900, '30': 1800, '60': 3600, '120': 7200, '240': 14400, '360': 21600, '480': 28800, '720': 43200, D: 86400, W: 604800 };

/* ativos que o app mostra por outra fonte (ouro, prata, índices) — mesma tabela do app */
const PROXIES: Record<string, Feed> = {
  'TVC:GOLD': { src: 'bf', s: 'XAUUSDT' }, 'OANDA:XAUUSD': { src: 'bf', s: 'XAUUSDT' },
  'TVC:SILVER': { src: 'bf', s: 'XAGUSDT' }, 'OANDA:XAGUSD': { src: 'bf', s: 'XAGUSDT' },
  'SP:SPX': { src: 'hl', s: 'xyz:SP500' }, 'FX:SPX500': { src: 'hl', s: 'xyz:SP500' }, 'OANDA:SPX500USD': { src: 'hl', s: 'xyz:SP500' },
  'OANDA:NAS100USD': { src: 'hl', s: 'xyz:XYZ100' }, 'NASDAQ:NDX': { src: 'hl', s: 'xyz:XYZ100' },
  'TVC:UKOIL': { src: 'hl', s: 'xyz:BRENTOIL' }, 'TVC:USOIL': { src: 'hl', s: 'xyz:CL' },
  'BMFBOVESPA:IBOV': { src: 'hl', s: 'xyz:IBOV' }, 'TVC:VIX': { src: 'hl', s: 'xyz:VIX' },
};
const YH_MAP: Record<string, string> = { 'TVC:DXY': 'DX-Y.NYB', 'TVC:US10Y': '^TNX', 'TVC:US05Y': '^FVX', 'TVC:US30Y': '^TYX', 'TVC:US02Y': '2YY=F',
  'TVC:RUT': '^RUT', 'TVC:DJI': '^DJI', 'DJ:DJI': '^DJI', 'TVC:NI225': '^N225', 'TVC:DEU40': '^GDAXI', 'TVC:UKX': '^FTSE', 'TVC:HSI': '^HSI' };
const BCB: Record<string, number> = { SELIC: 432, CDI: 4389, IPCA12M: 13522 };
const QUOTES = ['USDT', 'USDC', 'FDUSD', 'BUSD', 'USD', 'EUR', 'BRL', 'BTC', 'ETH'];
function splitPair(core: string): [string, string] | null {
  for (const q of QUOTES) if (core.length > q.length && core.endsWith(q)) return [core.slice(0, -q.length), q];
  return null;
}
function yahooOf(ex: string, t: string): string | null {
  if (ex === 'YAHOO') return t;
  if (/^(FX|FX_IDC|OANDA|FOREXCOM|SAXO|PEPPERSTONE|ICMARKETS|FXCM|CAPITALCOM)$/.test(ex) && /^[A-Z]{6}$/.test(t)) return t + '=X';
  if (/^(NASDAQ|NYSE|AMEX|CBOE|ARCA|NYSEARCA|BATS|OTC)$/.test(ex) && /^[A-Z]{1,5}(\.[A-Z])?$/.test(t)) return t.replace('.', '-');
  if (ex === 'BMFBOVESPA' && /^[A-Z]{4}\d{1,2}$/.test(t)) return t + '.SA';
  if (ex === 'HKEX' && /^\d{1,5}$/.test(t)) return t.padStart(4, '0') + '.HK';
  return null;
}
const SAFE = /^[A-Za-z0-9:._=^@/\-]{1,100}$/;

/** fonte de um símbolo no formato do app (BINANCE:BTCUSDT.P, OKX:BTCUSDT.P, NASDAQ:AAPL, YAHOO:^VIX, POLYMARKET:…) */
export function feedOf(sym: string, hint?: unknown): Feed | null {
  const h = hint as Partial<Feed> | undefined;
  if (h && SRCS.includes(h.src as Src) && typeof h.s === 'string' && SAFE.test(h.s)) return { src: h.src as Src, s: h.s };
  const S = String(sym || '').trim();
  if (PROXIES[S]) return PROXIES[S];
  if (YH_MAP[S]) return { src: 'yh', s: YH_MAP[S] };
  if (S === 'TM:FEARGREED') return { src: 'fg', s: 'FNG' };
  const i = S.indexOf(':');
  if (i < 0 || S.includes('/')) return null;
  const ex = S.slice(0, i).toUpperCase(), t = S.slice(i + 1);
  if (ex === 'POLYMARKET' && /^\d{5,90}$/.test(t)) return { src: 'pm', s: t };
  if (ex === 'KALSHI' && SAFE.test(t)) return { src: 'ks', s: t };
  if (ex === 'BCB' && BCB[t]) return { src: 'bc', s: t };
  const x = EX.feedOf(S);
  if (x) return x as Feed;
  if (ex === 'PANCAKESWAP' || ex === 'UNISWAP' || ex === 'METEORA') return null;
  const T = t.toUpperCase(), perp = /\.P$|PERP$/.test(T), core = T.replace(/\.P$/, '').replace(/PERP$/, '');
  if (!/^[A-Z0-9]{2,30}$/.test(core) && ex !== 'YAHOO') return yahooOf(ex, t) ? { src: 'yh', s: yahooOf(ex, t)! } : null;
  if (ex === 'BINANCE') return { src: perp ? 'bf' : 'bs', s: core };
  if (ex === 'BYBIT') return { src: perp ? 'yl' : 'ys', s: core };
  if (ex === 'BINANCEUS' && !perp) return { src: 'bu', s: core };
  if (ex === 'BITGET') return { src: perp ? 'bg' : 'bgs', s: core };
  const pr = splitPair(core);
  if (pr && ex === 'OKX') return { src: perp ? 'ok' : 'oks', s: pr[0] + '-' + pr[1] + (perp ? '-SWAP' : '') };
  if (pr && ex === 'BINGX' && perp) return { src: 'bx', s: pr[0] + '-' + pr[1] };
  if (pr && ex === 'COINBASE') return { src: 'cb', s: perp ? pr[0] + '-PERP-INTX' : pr[0] + '-' + pr[1] };
  if (ex === 'HYPERLIQUID') return { src: 'hl', s: pr ? pr[0] : core };
  const y = yahooOf(ex, t);
  return y ? { src: 'yh', s: y } : null;
}

/** maior tempo nativo da fonte que divide o tempo pedido (ex.: 2h na Bitget = 1h juntando 2 velas) */
export function nativeFor(src: Src, tf: string): string | null {
  if (NATIVE[src].includes(tf)) return tf;
  const want = TF_SEC[tf];
  if (!want) return null;
  const ok = NATIVE[src].filter((n) => TF_SEC[n] && want % TF_SEC[n] === 0 && TF_SEC[n] < want);
  return ok.sort((a, b) => TF_SEC[b] - TF_SEC[a])[0] ?? null;
}

export type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;
const clean = (rows: Bar[]) => {
  const m = new Map<number, Bar>();
  rows.forEach((r) => { if (isFinite(r.t) && isFinite(r.c)) m.set(r.t, r); });
  return [...m.values()].sort((a, b) => a.t - b.t);
};
const row6 = (k: any[], vi = 5): Bar => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[vi] || 0 });

/** velas no tempo nativo `nat` (recent = só as últimas, para a consulta periódica) */
export async function restBars(fetcher: Fetch, f: Feed, nat: string, recent: boolean | number = false): Promise<Bar[]> {
  const lim = (n: number) => (typeof recent === 'number' ? Math.max(2, Math.min(n, recent)) : recent ? 3 : n);
  const get = async (u: string, init?: Parameters<Fetch>[1]) => { const r = await fetcher(u, init); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
  const s = encodeURIComponent(f.s);
  switch (f.src) {
    case 'bf': return clean((await get(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=${BN[nat]}&limit=${lim(499)}`)).map((k: any[]) => row6(k)));
    case 'bs': return clean((await get(`https://api.binance.com/api/v3/klines?symbol=${s}&interval=${BN[nat]}&limit=${lim(500)}`)).map((k: any[]) => row6(k)));
    case 'bu': return clean((await get(`https://api.binance.us/api/v3/klines?symbol=${s}&interval=${BN[nat]}&limit=${lim(500)}`)).map((k: any[]) => row6(k)));
    case 'yl': case 'ys': {
      const j = await get(`https://api.bybit.com/v5/market/kline?category=${f.src === 'yl' ? 'linear' : 'spot'}&symbol=${s}&interval=${BY[nat]}&limit=${lim(500)}`);
      if (j.retCode !== 0) throw new Error(j.retMsg);
      return clean((j.result?.list ?? []).map((k: any[]) => row6(k)));
    }
    case 'ok': case 'oks': {
      const j = await get(`https://www.okx.com/api/v5/market/candles?instId=${s}&bar=${OK[nat]}&limit=${lim(300)}`);
      if (j.code !== '0') throw new Error(j.msg);
      return clean((j.data ?? []).map((k: any[]) => row6(k, f.src === 'ok' ? 6 : 5)));
    }
    case 'bg': case 'bgs': {
      const fut = f.src === 'bg', base = fut ? 'https://api.bitget.com/api/v2/mix/market/' : 'https://api.bitget.com/api/v2/spot/market/';
      const j = await get(`${base}candles?symbol=${s}${fut ? '&productType=usdt-futures' : ''}&granularity=${fut ? BG[nat] : BGS[nat]}&limit=${lim(500)}`);
      if (j.code !== '00000') throw new Error(j.msg);
      return clean((j.data ?? []).map((k: any[]) => row6(k)));
    }
    case 'bx': {
      const j = await get(`https://open-api.bingx.com/openApi/swap/v3/quote/klines?symbol=${s}&interval=${BN[nat]}&limit=${lim(500)}`);
      if (j.code !== 0) throw new Error(j.msg);
      return clean((j.data ?? []).map((k: any) => Array.isArray(k) ? row6(k) : { t: +(k.time ?? k.openTime), o: +k.open, h: +k.high, l: +k.low, c: +k.close, v: +k.volume || 0 }));
    }
    case 'cb': {
      const g = TF_SEC[nat], e = Math.floor(Date.now() / 1000), st = e - lim(349) * g;
      const j = await get(`https://api.coinbase.com/api/v3/brokerage/market/products/${s}/candles?start=${st}&end=${e}&granularity=${CB[nat]}&limit=350`);
      return clean((j.candles ?? []).map((k: any) => ({ t: +k.start * 1000, o: +k.open, h: +k.high, l: +k.low, c: +k.close, v: +k.volume || 0 })));
    }
    case 'hl': {
      const end = Date.now(), start = end - lim(500) * TF_SEC[nat] * 1000;
      const j = await get('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'candleSnapshot', req: { coin: f.s, interval: HL[nat], startTime: start, endTime: end } }) });
      return clean((j ?? []).map((k: any) => ({ t: +k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v || 0 })));
    }
    case 'yh': {
      const j = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${s}?interval=${YH[nat]}&range=${recent ? (nat === 'D' || nat === 'W' ? '1mo' : '1d') : YH_RANGE[nat]}&includePrePost=false&events=`);
      const r = j?.chart?.result?.[0];
      if (!r?.timestamp) return [];
      const q = r.indicators.quote[0], n = (v: any) => (v == null ? NaN : +v);
      return EX.yhFix(clean(r.timestamp.map((t: number, i: number) => ({ t: t * 1000, o: n(q.open[i]), h: n(q.high[i]), l: n(q.low[i]), c: n(q.close[i]), v: +(q.volume?.[i]) || 0 }))), nat);
    }
    case 'pm': {
      const fid = ({ '1': 1, '5': 5, '15': 15, '60': 60, D: 1440 } as Record<string, number>)[nat] ?? 60;
      const j = await get(`https://clob.polymarket.com/prices-history?market=${s}&interval=${recent ? '1d' : 'max'}&fidelity=${fid}`);
      const g = TF_SEC[nat] ?? 3600;   /* os pontos vêm com segundos: a vela começa no início do minuto/hora/dia */
      return pointsToBars((j.history ?? []).map((x: any) => [Math.floor(x.t / g) * g * 1000, x.p * 100]));
    }
    case 'ks': {
      const per = ({ '1': 1, '60': 60, D: 1440 } as Record<string, number>)[nat] ?? 60, end = Math.floor(Date.now() / 1000), st = end - Math.max(5, lim(500)) * per * 60;
      const mk = await get(`https://api.elections.kalshi.com/trade-api/v2/markets/${s}`);
      const ser = mk?.market?.series_ticker || f.s.split('-')[0];
      const j = await get(`https://api.elections.kalshi.com/trade-api/v2/series/${encodeURIComponent(ser)}/markets/${s}/candlesticks?start_ts=${st}&end_ts=${end}&period_interval=${per}`);
      return clean((j.candlesticks ?? []).map((c: any) => {
        const p = c.price || {}, b = c.yes_bid || {}, a = c.yes_ask || {};
        const mid = (k: string) => (p[k] != null ? +p[k] : b[k] != null && a[k] != null ? (+b[k] + +a[k]) / 2 : NaN);
        const cl = mid('close');
        return { t: (c.end_period_ts - per * 60) * 1000, o: isFinite(mid('open')) ? mid('open') : cl, h: isFinite(mid('high')) ? mid('high') : cl, l: isFinite(mid('low')) ? mid('low') : cl, c: cl, v: +c.volume || 0 };
      }));
    }
    case 'bc': {
      const code = BCB[f.s], d = (x: Date) => `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}/${x.getUTCFullYear()}`;
      const fim = new Date(), ini = new Date(fim.getTime() - (recent ? 30 : 3650) * 86400000);
      const j = await get(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${code}/dados?formato=json&dataInicial=${d(ini)}&dataFinal=${d(fim)}`);
      return pointsToBars((Array.isArray(j) ? j : []).map((x: any) => { const [dd, mm, yy] = String(x.data).split('/'); return [Date.UTC(+yy, +mm - 1, +dd), parseFloat(String(x.valor).replace(',', '.'))]; }));
    }
    case 'fg': {
      const j = await get(`https://api.alternative.me/fng/?limit=${recent ? 5 : 0}&format=json`);
      return pointsToBars((j.data ?? []).map((x: any) => [+x.timestamp * 1000, +x.value]));
    }
    default:
      if (!EX.SPEC[f.src]) throw new Error('fonte desconhecida');
      return clean(await EX.bars((u: string, o?: { method?: string }) => get(u, o?.method ? { method: o.method } : undefined), f.src, f.s, nat, lim(1000)));
  }
}
function pointsToBars(pts: [number, number][]): Bar[] {
  const p = pts.filter((x) => isFinite(x[0]) && isFinite(x[1])).sort((a, b) => a[0] - b[0]);
  return clean(p.map((x, i) => { const o = i ? p[i - 1][1] : x[1]; return { t: x[0], o, h: Math.max(o, x[1]), l: Math.min(o, x[1]), c: x[1], v: 0 }; }));
}
