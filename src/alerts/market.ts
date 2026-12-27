import { IV_SEC, ivMs, normTf } from './tf';
import { Logger } from '@nestjs/common';
import { Bar } from './indicators';

import { gunzipSync, inflateRawSync } from 'zlib';
import { CHECK_MS, EX, EX_WS, Feed, Fetch as SrcFetch, POLL_MS, Src, TF_SEC, WS_SRCS, feedOf, nativeFor, restBars } from './sources';
export { feedOf };
export type { Feed, Src };

/**
 * Dados de mercado para os alertas no servidor: histórico pela API REST + velas ao vivo.
 * Todas as fontes do app (sources.ts). Binance e Bybit chegam pelo WebSocket público daqui; OKX, Bitget, BingX,
 * Hyperliquid, Coinbase e as corretoras do módulo compartilhado (exchanges.js) pelo Hub dele, o mesmo do app.
 * As sem canal público (PrimeXBT, Kalshi e os dados diários do BCB e do Medo e Ganância) são consultadas (POLL_MS). Tempos gráficos que a fonte não tem são montados
 * juntando velas menores (ex.: 2h na Bitget = 2 velas de 1h).
 */
const BN: Record<string, string> = {
  '1': '1m',
  '3': '3m',
  '5': '5m',
  '15': '15m',
  '30': '30m',
  '60': '1h',
  '120': '2h',
  '240': '4h',
  '360': '6h',
  '480': '8h',
  '720': '12h',
  D: '1d',
  W: '1w',
};
const BY: Record<string, string> = {
  '1': '1',
  '3': '3',
  '5': '5',
  '15': '15',
  '30': '30',
  '60': '60',
  '120': '120',
  '240': '240',
  '360': '360',
  '720': '720',
  D: 'D',
  W: 'W',
};
/** código de tempo gráfico do app ("15", "60", "240", "D", "W"; aceita também "1D"/"1W" do Pine) → código normalizado, ou null */
/** início da vela que contém `ms` (semana começa na segunda-feira, como nas corretoras) */
export function bucket(tf: string, ms: number) {
  const len = ivMs(tf);
  if (tf === 'W') {
    const MON = 4 * 86400000;
    return Math.floor((ms - MON) / len) * len + MON;
  }
  return Math.floor(ms / len) * len;
}

export { ivMs, normTf };
export type Fetch = SrcFetch;
export type WsFactory = (url: string) => WebSocket;

interface Series {
  feed: Feed;
  tf: string;
  bars: Bar[];
  ready: Promise<void>;
  refs: number;
  cbs: Set<() => void>;
  /** última mensagem ao vivo recebida (WebSocket/consulta) — diagnóstico de série parada */
  upd?: number;
  /** última cotação ao vivo (fontes que montam a vela aqui) */
  tickAt?: number;
}

export class Market {
  private log = new Logger('Market');
  private series = new Map<string, Series>();
  private sockets = new Map<
    Src,
    { ws: WebSocket | null; keys: Set<string>; open: boolean; retry: number }
  >();
  private polls = new Map<string, ReturnType<typeof setInterval>>();
  private exOff = new Map<string, () => void>();
  private exHub: any = null;
  /** última mensagem do canal ao vivo de cada fonte */
  private liveAt = new Map<string, number>();
  /** diagnóstico por fonte: última mensagem, último erro (GET /health/alerts) */
  private dg = new Map<string, { msgAt: number; err: string; errAt: number; closes: number }>();
  private dgOf(src: string) {
    let d = this.dg.get(src);
    if (!d) { d = { msgAt: 0, err: '', errAt: 0, closes: 0 }; this.dg.set(src, d); }
    return d;
  }
  private note(src: string, err?: string) {
    const d = this.dgOf(src);
    if (err) { d.err = err.slice(0, 160); d.errAt = Date.now(); } else d.msgAt = Date.now();
  }
  diag() {
    const now = Date.now(), ago = (t: number) => (t ? Math.round((now - t) / 1000) : null);
    const src: Record<string, unknown> = {};
    const all = new Set([...this.dg.keys(), ...this.sockets.keys(), ...[...this.series.values()].map((x) => x.feed.src)]);
    for (const k of all) {
      const d = this.dgOf(k), h = this.sockets.get(k as Src);
      src[k] = {
        series: [...this.series.values()].filter((x) => x.feed.src === k).length,
        ws: h ? { open: h.open, keys: h.keys.size, retry: h.retry } : null,
        lastDataAgoS: ago(d.msgAt),
        lastError: d.err || null,
        lastErrorAgoS: ago(d.errAt),
        wsCloses: d.closes,
      };
    }
    /* séries sem nenhuma mensagem ao vivo há mais de 2 min (assinatura perdida após queda/1008): o RSI delas fica velho */
    const stale = [...this.series.entries()].filter(([, x]) => x.refs > 0 && now - (x.upd ?? 0) > 120000).map(([k, x]) => k + ' ' + (x.upd ? ago(x.upd) + 's' : 'nunca'));
    return { series: this.series.size, stale: stale.length, staleKeys: stale.slice(0, 40), sources: src };
  }
  constructor(
    private fetcher: Fetch = (u, init) =>
      fetch(u, { method: init?.method, body: init?.body, headers: { 'User-Agent': 'tradingmiu-alerts', ...(init?.headers ?? {}) } }),
    private wsf: WsFactory = (u) => new WebSocket(u),
  ) {}

  private key(f: Feed, tf: string) {
    return f.src + '|' + f.s + '|' + tf;
  }

  /** Assina uma série (ativo × tempo gráfico). `cb` é chamado a cada atualização. Devolve a série e a função de cancelar. */
  subscribe(
    f: Feed,
    tf: string,
    cb: () => void,
  ): { s: Series; off: () => void } {
    const k = this.key(f, tf);
    let s = this.series.get(k);
    if (!s) {
      s = {
        feed: f,
        tf,
        bars: [],
        refs: 0,
        cbs: new Set(),
        ready: Promise.resolve(),
      };
      const ser = s, nat = nativeFor(f.src, tf);
      if (nat && nat !== tf) this.derive(k, s, nat);
      else s.ready = this.history(f, tf)
        .then((b) => {
          ser.bars = b;
        })
        .catch((e) => { this.note(f.src, `histórico: ${e.message}`); this.log.warn(`histórico ${k}: ${e.message}`); });
      this.series.set(k, s);
      if (this.kids.has(k)) { /* montada com a série menor */ }
      else if (this.wsOk(f, tf)) this.wsAdd(f.src, this.streamKey(f, tf));
      else if (this.exOk(f, tf)) { this.exStart(k, s); if (f.src !== 'cx') this.pollStart(k, s, Math.max(5000, POLL_MS[f.src]), true); }
      else this.pollStart(k, s);
    }
    s.refs++;
    s.cbs.add(cb);
    const ser = s;
    return {
      s,
      off: () => {
        ser.cbs.delete(cb);
        if (--ser.refs > 0) return;
        this.series.delete(k);
        const kid = this.kids.get(k);
        if (kid) { this.kids.delete(k); kid(); }
        else if (this.wsOk(f, tf)) this.wsDel(f.src, this.streamKey(f, tf));
        else if (this.exOff.has(k)) { this.exOff.get(k)!(); this.exOff.delete(k); this.pollStop(k); }
        else this.pollStop(k);
      },
    };
  }
  /** tempo gráfico que a fonte não tem: segue ao vivo a série menor e junta as velas dela (2h na Bitget = 2 × 1h) */
  private kids = new Map<string, () => void>();
  private derive(k: string, s: Series, nat: string) {
    const { s: kid, off } = this.subscribe(s.feed, nat, () => {
      if (this.series.get(k) !== s || !kid.bars.length) return;
      s.upd = kid.upd;
      const from = bucket(s.tf, kid.bars[kid.bars.length - 1].t), now = aggregate(kid.bars.filter((b) => b.t >= from), s.tf);
      if (now.length && this.applyBar(s, now[0])) s.cbs.forEach((cb) => cb());
    });
    this.kids.set(k, off);
    s.ready = kid.ready.then(() => { s.bars = aggregate(kid.bars, s.tf); });
  }
  get size() {
    return this.series.size;
  }
  /** último preço conhecido do ativo (qualquer tempo gráfico já assinado) — usado no {{close}} dos webhooks */
  lastClose(f: Feed): number {
    let best: Series | null = null;
    for (const x of this.series.values())
      if (x.feed.src === f.src && x.feed.s === f.s && x.bars.length && (!best || (x.upd ?? 0) > (best.upd ?? 0))) best = x;
    const b = best?.bars[best.bars.length - 1];
    return b ? b.c : NaN;
  }

  /* ---------- REST ---------- */
  async history(f: Feed, tf: string, recent = false): Promise<Bar[]> {
    const nat = nativeFor(f.src, tf);
    if (!nat) throw new Error(`tempo gráfico ${tf} indisponível nesta fonte`);
    /* consulta periódica: só as velas da vela atual (no tempo montado, todas as menores que a formam) */
    const n = recent ? (nat === tf ? 3 : Math.ceil(TF_SEC[tf] / TF_SEC[nat]) + 2) : false;
    const rows = (await restBars(this.fetcher, f, nat, n)).filter((b) => isFinite(b.t) && isFinite(b.c));
    return nat === tf ? rows : aggregate(rows, tf);
  }
  /** WebSocket só para Binance/Bybit no tempo nativo; o resto é consultado periodicamente */
  private wsOk(f: Feed, tf: string) {
    return WS_SRCS.has(f.src) && nativeFor(f.src, tf) === tf;
  }
  /* ---------- WebSocket do módulo compartilhado ---------- */
  private exOk(f: Feed, tf: string) {
    return EX_WS.has(f.src) && nativeFor(f.src, tf) === tf;
  }
  private hub() {
    if (!this.exHub)
      this.exHub = EX.Hub({
        WebSocket: (globalThis as any).WebSocket,
        fetchJSON: async (u: string, o?: { method?: string }) => {
          const r = await this.fetcher(u, o?.method ? { method: o.method } : undefined);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        },
        inflate: async (d: any, kind: string) => {
          const b = Buffer.from(d instanceof ArrayBuffer ? d : typeof d?.arrayBuffer === 'function' ? await d.arrayBuffer() : d);
          return (kind === 'gzip' ? gunzipSync(b) : kind === 'deflate' ? inflateRawSync(b) : b).toString('utf8');
        },
      });
    return this.exHub;
  }
  private exStart(k: string, s: Series) {
    const tick = EX.isTick(s.feed.src, s.tf);
    const off = this.hub().sub(s.feed.src, s.feed.s, s.tf, (bar: Bar) => {
      if (this.series.get(k) !== s) return;
      this.note(s.feed.src);
      s.upd = Date.now();
      this.liveAt.set(s.feed.src, s.upd);
      let b: Bar | null = bar;
      if (tick && (bar as any).px != null) { b = EX.tickApply(s.feed.src, s.tf, s.bars[s.bars.length - 1], (bar as any).px, (bar as any).ts); s.tickAt = Date.now(); }
      if (!b) return;
      if (this.applyBar(s, b)) s.cbs.forEach((cb) => cb());
    });
    this.exOff.set(k, off);
  }
  /** backup = a fonte tem canal ao vivo: só consulta se ele estiver mudo há 30 s, ou para conferir a vela montada por cotação (CHECK_MS) */
  private pollStart(k: string, s: Series, ms = POLL_MS[s.feed.src] || 3000, backup = false) {
    let busy = false, checked = Date.now();
    const every = CHECK_MS[s.feed.src] ?? Infinity;
    const run = async () => {
      if (busy) return;
      const now = Date.now();
      /* o canal está vivo: só confere de tempos em tempos (e uma vez por minuto se este ativo não recebe nada) */
      if (backup && now - (this.liveAt.get(s.feed.src) ?? 0) < 30000 && now - checked < (now - (s.upd ?? 0) > 60000 ? 60000 : every)) return;
      busy = true;
      checked = now;
      try {
        const fresh = await this.history(s.feed, s.tf, true);
        if (this.series.get(k) !== s || !fresh.length) return;
        let ch = false;
        this.note(s.feed.src);
        s.upd = Date.now();
        for (let bar of fresh.slice(-3)) {
          /* conferência de uma fonte ao vivo: a cotação que já chegou é mais nova que a do histórico */
          const last = s.bars[s.bars.length - 1];
          if (last && last.t === bar.t && Date.now() - (s.tickAt ?? 0) < 90000) bar = { ...bar, h: Math.max(bar.h, last.h), l: Math.min(bar.l, last.l), c: last.c };
          ch = this.applyBar(s, bar) || ch;
        }
        if (ch) s.cbs.forEach((cb) => cb());
      } catch (e: any) {
        this.note(s.feed.src, `consulta: ${e?.message ?? e}`);
        /* falha momentânea da fonte: tenta na próxima */
      } finally {
        busy = false;
      }
    };
    this.polls.set(k, setInterval(() => void run(), ms));
  }
  private pollStop(k: string) {
    const t = this.polls.get(k);
    if (t) clearInterval(t);
    this.polls.delete(k);
  }
  /** junta/atualiza uma vela na série; devolve se mudou algo */
  private applyBar(s: Series, bar: Bar) {
    const B = s.bars,
      last = B[B.length - 1];
    if (last && last.t === bar.t) {
      if (last.c === bar.c && last.h === bar.h && last.l === bar.l && last.v === bar.v) return false;
      B[B.length - 1] = bar;
    } else if (!last || bar.t > last.t) {
      B.push(bar);
      if (B.length > 600) B.splice(0, B.length - 600);
    } else {
      const i = B.findIndex((x) => x.t === bar.t);
      if (i < 0) return false;
      B[i] = bar;
    }
    return true;
  }

  /* ---------- WebSocket ---------- */
  private streamKey(f: Feed, tf: string) {
    return f.src === 'bf' || f.src === 'bs'
      ? `${f.s.toLowerCase()}@kline_${BN[tf]}`
      : `kline.${BY[tf]}.${f.s}`;
  }
  private wsUrl(src: Src) {
    return ({
      bf: 'wss://fstream.binance.com/market/stream',   /* klines ficam em /market desde 23/04/2026; o endereço antigo só entrega /public */
      bs: 'wss://stream.binance.com:9443/stream',
      yl: 'wss://stream.bybit.com/v5/public/linear',
      ys: 'wss://stream.bybit.com/v5/public/spot',
    } as Record<string, string>)[src];
  }
  private send(src: Src, op: 'add' | 'del', keys: string[]) {
    const h = this.sockets.get(src);
    if (!h?.ws || !h.open || !keys.length) return;
    const chunk = src === 'yl' || src === 'ys' ? 10 : 100;
    for (let i = 0; i < keys.length; i += chunk) {
      const c = keys.slice(i, i + chunk);
      h.ws.send(
        JSON.stringify(
          src === 'bf' || src === 'bs'
            ? {
                method: op === 'add' ? 'SUBSCRIBE' : 'UNSUBSCRIBE',
                params: c,
                id: Date.now() % 1e9,
              }
            : { op: op === 'add' ? 'subscribe' : 'unsubscribe', args: c },
        ),
      );
    }
  }
  private wsAdd(src: Src, key: string) {
    let h = this.sockets.get(src);
    if (!h) {
      h = { ws: null, keys: new Set(), open: false, retry: 0 };
      this.sockets.set(src, h);
    }
    if (h.keys.has(key)) return;
    h.keys.add(key);
    if (!h.ws) this.connect(src);
    else {
      /* junta as assinaturas que chegam juntas numa mensagem só: a Binance derruba a conexão com mais de 10 mensagens
         por segundo ("1008 Too many requests"), e um script com 40 request.security assinava um por um */
      const q = (this.pendAdd.get(src) ?? new Set<string>()).add(key);
      this.pendAdd.set(src, q);
      if (q.size === 1)
        setTimeout(() => {
          const keys = [...(this.pendAdd.get(src) ?? [])].filter((k) => h!.keys.has(k));
          this.pendAdd.delete(src);
          this.send(src, 'add', keys);
        }, 250);
    }
  }
  private pendAdd = new Map<Src, Set<string>>();
  private wsDel(src: Src, key: string) {
    const h = this.sockets.get(src);
    if (!h || !h.keys.delete(key)) return;
    this.send(src, 'del', [key]);
    if (!h.keys.size && h.ws) {
      const w = h.ws;
      h.ws = null;
      h.open = false;
      try {
        w.close();
      } catch {
        /* já fechado */
      }
    }
  }
  private connect(src: Src) {
    const h = this.sockets.get(src)!;
    const ws = this.wsf(this.wsUrl(src));
    h.ws = ws;
    h.open = false;
    let ping: ReturnType<typeof setInterval> | undefined;
    ws.onopen = () => {
      h.open = true;
      h.retry = 0;
      this.send(src, 'add', [...h.keys]);
      if (src === 'yl' || src === 'ys')
        ping = setInterval(
          () => ws.readyState === 1 && ws.send('{"op":"ping"}'),
          20000,
        );
    };
    ws.onmessage = (e: MessageEvent) => {
      try {
        this.onMsg(src, JSON.parse(String(e.data)));
      } catch {
        /* mensagem que não é JSON */
      }
    };
    ws.onclose = (ev?: any) => {
      if (ping) clearInterval(ping);
      if (h.ws === ws) { const d = this.dgOf(src); d.closes++; this.note(src, `WebSocket fechou${ev?.code ? ' (' + ev.code + (ev.reason ? ' ' + ev.reason : '') + ')' : ''}${h.open ? '' : ' antes de abrir'}`); }
      if (h.ws !== ws) return; // fechado de propósito
      h.ws = null;
      h.open = false;
      if (!h.keys.size) return;
      const wait = Math.min(60000, 2000 * 2 ** h.retry++);
      this.log.warn(`WebSocket ${src} caiu; reconectando em ${wait / 1000}s`);
      setTimeout(() => {
        if (!h.ws && h.keys.size) {
          this.connect(src);
          this.resync(src);
        }
      }, wait);
    };
    ws.onerror = () => {
      /* o onclose cuida da reconexão */
    };
  }
  /** depois de reconectar, recarrega o histórico (pode ter perdido velas) */
  private resync(src: Src) {
    for (const s of this.series.values())
      if (s.feed.src === src)
        this.history(s.feed, s.tf)
          .then((b) => {
            if (b.length) {
              s.bars = b;
              s.cbs.forEach((cb) => cb());
            }
          })
          .catch(() => undefined);
  }
  /** aplica uma vela recebida (pública para os testes) */
  onMsg(src: Src, m: any) {
    this.note(src);
    let f: Feed | null = null,
      tf: string | null = null,
      bar: Bar | null = null;
    if (src === 'bf' || src === 'bs') {
      const k = m?.data?.k;
      if (!k) return;
      tf = Object.keys(BN).find((x) => BN[x] === k.i) ?? null;
      f = { src, s: String(k.s) };
      bar = { t: +k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v };
    } else {
      if (!m?.topic || !Array.isArray(m.data) || !m.data.length) return;
      const [, iv, s] = String(m.topic).split('.');
      tf = Object.keys(BY).find((x) => BY[x] === iv) ?? null;
      f = { src, s };
      const d = m.data[m.data.length - 1];
      bar = {
        t: +d.start,
        o: +d.open,
        h: +d.high,
        l: +d.low,
        c: +d.close,
        v: +d.volume,
      };
    }
    if (!f || !tf || !bar) return;
    const s = this.series.get(this.key(f, tf));
    if (!s) return;
    s.upd = Date.now();
    if (this.applyBar(s, bar)) s.cbs.forEach((cb) => cb());
  }
  close() {
    for (const k of [...this.polls.keys()]) this.pollStop(k);
    this.exOff.forEach((off) => off());
    this.exOff.clear();
    this.exHub?.close();
    this.exHub = null;
    for (const [, h] of this.sockets) {
      const w = h.ws;
      h.ws = null;
      h.keys.clear();
      try {
        w?.close();
      } catch {
        /* ok */
      }
    }
    this.series.clear();
  }
}

/** junta velas menores no tempo gráfico `tf` */
export function aggregate(rows: Bar[], tf: string): Bar[] {
  const out: Bar[] = [];
  for (const b of rows) {
    const t = bucket(tf, b.t),
      l = out[out.length - 1];
    if (l && l.t === t) {
      l.h = Math.max(l.h, b.h);
      l.l = Math.min(l.l, b.l);
      l.c = b.c;
      l.v += b.v || 0;
    } else out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 });
  }
  return out;
}
