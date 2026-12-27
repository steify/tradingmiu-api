/* ======================================================================
   Corretoras e DEX — módulo compartilhado pelo app (v5) e pelo servidor (tradingmiu-api/src/alerts/exchanges.js).
   Mesma definição nos dois lados: símbolo do app → símbolo da corretora, histórico (REST), lista de ativos e
   tempo real por WebSocket (vela pronta, ou negócios/ticker montando a vela). Sem WebSocket público: consulta curta.
   Manter os dois arquivos iguais (o build do app injeta este; a API tem uma cópia).
   ====================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TM_EX = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  const SEC = {"1":60, "3":180, "5":300, "15":900, "30":1800, "60":3600, "120":7200, "240":14400, "360":21600, "480":28800, "720":43200, "D":86400, "W":604800};
  const MON = 4 * 86400000;
  const bucket = (tf, ms) => { const len = SEC[tf] * 1000; return tf === "W" ? Math.floor((ms - MON) / len) * len + MON : Math.floor(ms / len) * len; };
  const num = v => (v == null || v === "" ? NaN : +v);
  const clean = rows => { const m = new Map(); rows.forEach(r => { if (r && isFinite(r.t) && isFinite(r.c)) m.set(r.t, {t:r.t, o:isFinite(r.o) ? r.o : r.c, h:isFinite(r.h) ? r.h : r.c, l:isFinite(r.l) ? r.l : r.c, c:r.c, v:isFinite(r.v) ? r.v : 0}); }); return [...m.values()].sort((a, b) => a.t - b.t); };
  const QUOTES = ["USDT", "USDC", "FDUSD", "USD1", "BUSD", "TUSD", "USD", "EUR", "BRL", "KRW", "BTC", "ETH", "BNB", "TRY"];
  function pair(core){ for (const q of QUOTES) if (core.length > q.length && core.endsWith(q)) return [core.slice(0, -q.length), q]; return null; }
  const tfMap = (o, n) => o[n];
  /* MEXC à vista e Bitfinex aceitam perto de 30 velas por conexão: os ativos se dividem em 4 conexões */
  const shard = (src, s) => { let n = 0; for (let i = 0; i < s.length; i++) n += s.charCodeAt(i); return src + (n % 4 || ""); };
  /* cotação → vela do tempo gráfico, a partir da última vela (null = não muda nada). As velas do Yahoo seguem a abertura do pregão
     (13:30, 08:00…), não a hora cheia: contam a partir da última, e a vela nova do dia/semana vem do histórico */
  function tickApply(src, tf, last, px, ts){
    if (!last || !isFinite(px)) return null; let t;
    if (src === "yh"){ const len = SEC[tf] * 1000, k = Math.floor((ts - last.t) / len); if (k < 0 || (k && SEC[tf] >= 86400)) return null; t = last.t + k * len; } else t = bucket(tf, ts);
    if (t < last.t) return null;
    return t === last.t ? Object.assign({}, last, {h:Math.max(last.h, px), l:Math.min(last.l, px), c:px}) : {t, o:px, h:px, l:px, c:px, v:0};
  }
  /* Yahoo: a última linha traz a hora da cotação (10:27:07), não a do início da vela: junta com a vela a que pertence */
  function yhFix(rows, tf){
    const n = rows.length; if (n < 2 || !SEC[tf]) return rows; const a = rows[n - 2], b = rows[n - 1], len = SEC[tf] * 1000, day = SEC[tf] >= 86400, d = b.t - a.t;
    if (d % (day ? 3600000 : len) === 0) return rows; const k = Math.floor((d + (day ? 3600000 : 0)) / len);
    return rows.slice(0, -2).concat(k < 1 ? [{t:a.t, o:a.o, h:Math.max(a.h, b.h, b.c), l:Math.min(a.l, b.l, b.c), c:b.c, v:a.v + (b.v || 0)}] : [a, Object.assign({}, b, {t:a.t + k * len})]);
  }
  /* protobuf mínimo (MEXC à vista e Yahoo): lê os campos de uma mensagem → {número: [valores]} */
  const f32 = (b, i) => new DataView(b.buffer, b.byteOffset + i, 4).getFloat32(0, true);
  function pbuf(b){
    const o = {}; let i = 0;
    const vi = () => { let v = 0, m = 1, x; do { if (i >= b.length) throw new Error("protobuf"); x = b[i++]; v += (x & 127) * m; m *= 128; } while (x & 128); return v; };
    while (i < b.length){ const t = vi(), f = Math.floor(t / 8), w = t & 7; let v;
      if (w === 0) v = vi(); else if (w === 1){ v = null; i += 8; } else if (w === 5){ v = f32(b, i); i += 4; }
      else if (w === 2){ const n = vi(); if (i + n > b.length) throw new Error("protobuf"); v = b.subarray(i, i + n); i += n; } else throw new Error("protobuf");
      (o[f] = o[f] || []).push(v); }
    return o;
  }
  const utf = b => { let t = ""; for (let i = 0; i < b.length; i++) t += String.fromCharCode(b[i]); return t; };
  const pbs = (o, f) => (o[f] && typeof o[f][0] === "object" ? utf(o[f][0]) : "");

  /* -------- especificações por fonte -------- */
  const S = {};

  /* Upbit (Coreia): KRW, BTC e USDT. App UPBIT:BTCKRW ↔ KRW-BTC. WebSocket: velas (candle.1m…) em binário. */
  const UP_MIN = {"1":1, "3":3, "5":5, "15":15, "30":30, "60":60, "240":240};
  S.up = {code:"UPBIT", name:"Upbit", nat:["W", "D", "240", "60", "30", "15", "5", "3", "1"], spot:true,
    sym:(core, perp) => { if (perp) return null; const p = pair(core); return p ? p[1] + "-" + p[0] : null; },
    app:s => { const [q, b] = s.split("-"); return "UPBIT:" + b + q; },
    rest:(s, n, lim) => ({url:"https://api.upbit.com/v1/candles/" + (UP_MIN[n] ? "minutes/" + UP_MIN[n] : n === "D" ? "days" : "weeks") + "?market=" + s + "&count=" + Math.min(200, lim)}),
    rows:j => (Array.isArray(j) ? j : []).map(k => ({t:Date.parse(k.candle_date_time_utc + "Z"), o:num(k.opening_price), h:num(k.high_price), l:num(k.low_price), c:num(k.trade_price), v:num(k.candle_acc_trade_volume)})),
    list:{url:"https://api.upbit.com/v1/market/all", parse:j => (j || []).map(x => S.up.app(x.market))},
    ws:{url:"wss://api.upbit.com/websocket/v1", full:true, bin:"text", tick:n => !UP_MIN[n],
      key:(s, n) => (UP_MIN[n] ? "candle." + UP_MIN[n] + "m" : "ticker") + "|" + s,
      subs:keys => { const by = {}; keys.forEach(k => { const [t, c] = k.split("|"); (by[t] = by[t] || []).push(c); }); return [JSON.stringify([{ticket:"tm" + Date.now()}].concat(Object.keys(by).map(t => ({type:t, codes:by[t]}))).concat([{format:"DEFAULT"}]))]; },
      parse:m => { if (!m || !m.type) return [];
        if (String(m.type).startsWith("candle.")) return [[m.type + "|" + m.code, {t:Date.parse(m.candle_date_time_utc + "Z"), o:num(m.opening_price), h:num(m.high_price), l:num(m.low_price), c:num(m.trade_price), v:num(m.candle_acc_trade_volume)}]];
        if (m.type === "ticker") return [["ticker|" + m.code, {tick:num(m.trade_price), ts:+m.trade_timestamp || Date.now()}]];
        return []; },
      ping:{msg:"PING", ms:60000}}};

  /* Gate (à vista e perpétuos USDT): GATE:BTCUSDT ↔ BTC_USDT; GATE:BTCUSDT.P ↔ futuros BTC_USDT */
  const GT = {"1":"1m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "240":"4h", "480":"8h", "D":"1d", "W":"7d"};
  const gateSym = (core, perp) => { const p = pair(core); return p ? p[0] + "_" + p[1] : null; };
  S.gt = {code:"GATE", name:"Gate", nat:["W", "D", "480", "240", "60", "30", "15", "5", "1"], spot:true,
    sym:(core, perp) => perp ? null : gateSym(core), app:s => "GATE:" + s.replace("_", ""),
    rest:(s, n, lim) => ({url:"https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=" + s + "&interval=" + GT[n] + "&limit=" + Math.min(1000, lim)}),
    rows:j => (Array.isArray(j) ? j : []).map(k => ({t:+k[0] * 1000, o:num(k[5]), h:num(k[3]), l:num(k[4]), c:num(k[2]), v:num(k[6])})),
    list:{url:"https://api.gateio.ws/api/v4/spot/currency_pairs", parse:j => (j || []).filter(x => x.trade_status === "tradable" && /^(USDT|USDC|BTC|ETH)$/.test(x.quote)).map(x => "GATE:" + x.base + x.quote)},
    ws:{url:"wss://api.gateio.ws/ws/v4/", key:(s, n) => GT[n] + "_" + s,
      subs:(keys, op) => keys.map(k => { const i = k.indexOf("_"); return JSON.stringify({time:Math.floor(Date.now() / 1000), channel:"spot.candlesticks", event:op === "add" ? "subscribe" : "unsubscribe", payload:[k.slice(0, i), k.slice(i + 1)]}); }),
      parse:m => { if (m.channel !== "spot.candlesticks" || m.event !== "update" || !m.result) return []; const r = m.result;
        return [[r.n, {t:+r.t * 1000, o:num(r.o), h:num(r.h), l:num(r.l), c:num(r.c), v:num(r.a)}]]; },
      ping:{msg:() => JSON.stringify({time:Math.floor(Date.now() / 1000), channel:"spot.ping"}), ms:20000}}};
  S.gtf = {code:"GATE", name:"Gate", nat:["D", "480", "240", "60", "30", "15", "5", "1"], perp:true,
    sym:(core, perp) => perp ? gateSym(core) : null, app:s => "GATE:" + s.replace("_", "") + ".P",
    rest:(s, n, lim) => ({url:"https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=" + s + "&interval=" + GT[n] + "&limit=" + Math.min(1999, lim)}),
    rows:j => (Array.isArray(j) ? j : []).map(k => ({t:+k.t * 1000, o:num(k.o), h:num(k.h), l:num(k.l), c:num(k.c), v:num(k.v)})),
    list:{url:"https://api.gateio.ws/api/v4/futures/usdt/contracts", parse:j => (j || []).filter(x => !x.in_delisting).map(x => "GATE:" + x.name.replace("_", "") + ".P")},
    ws:{url:"wss://fx-ws.gateio.ws/v4/ws/usdt", key:(s, n) => GT[n] + "_" + s,
      subs:(keys, op) => keys.map(k => { const i = k.indexOf("_"); return JSON.stringify({time:Math.floor(Date.now() / 1000), channel:"futures.candlesticks", event:op === "add" ? "subscribe" : "unsubscribe", payload:[k.slice(0, i), k.slice(i + 1)]}); }),
      parse:m => { if (m.channel !== "futures.candlesticks" || m.event !== "update" || !Array.isArray(m.result)) return [];
        return m.result.map(r => [r.n, {t:+r.t * 1000, o:num(r.o), h:num(r.h), l:num(r.l), c:num(r.c), v:num(r.v)}]); },
      ping:{msg:() => JSON.stringify({time:Math.floor(Date.now() / 1000), channel:"futures.ping"}), ms:20000}}};

  /* KuCoin à vista: KUCOIN:BTCUSDT ↔ BTC-USDT. WebSocket pede um token (POST bullet-public) antes de conectar. */
  const KC = {"1":"1min", "3":"3min", "5":"5min", "15":"15min", "30":"30min", "60":"1hour", "120":"2hour", "240":"4hour", "360":"6hour", "480":"8hour", "720":"12hour", "D":"1day", "W":"1week"};
  S.kc = {code:"KUCOIN", name:"KuCoin", nat:["W", "D", "720", "480", "360", "240", "120", "60", "30", "15", "5", "3", "1"], spot:true,
    sym:(core, perp) => { if (perp) return null; const p = pair(core); return p ? p[0] + "-" + p[1] : null; }, app:s => "KUCOIN:" + s.replace("-", ""),
    rest:(s, n, lim) => { const e = Math.floor(Date.now() / 1000); return {url:"https://api.kucoin.com/api/v1/market/candles?type=" + KC[n] + "&symbol=" + s + "&startAt=" + (e - Math.min(1500, lim) * SEC[n]) + "&endAt=" + e}; },
    rows:j => ((j && j.data) || []).map(k => ({t:+k[0] * 1000, o:num(k[1]), c:num(k[2]), h:num(k[3]), l:num(k[4]), v:num(k[5])})),
    list:{url:"https://api.kucoin.com/api/v2/symbols", parse:j => ((j && j.data) || []).filter(x => x.enableTrading && /^(USDT|USDC|BTC|ETH)$/.test(x.quoteCurrency)).map(x => "KUCOIN:" + x.baseCurrency + x.quoteCurrency)},
    ws:{token:{url:"https://api.kucoin.com/api/v1/bullet-public", method:"POST"}, url:j => { const d = j.data, sv = d.instanceServers[0]; return {url:sv.endpoint + "?token=" + d.token + "&connectId=tm" + Date.now(), ping:sv.pingInterval}; },
      key:(s, n) => s + "_" + KC[n],
      subs:(keys, op) => keys.map(k => JSON.stringify({id:"" + Date.now() + Math.random(), type:op === "add" ? "subscribe" : "unsubscribe", topic:"/market/candles:" + k, privateChannel:false, response:false})),
      parse:m => { if (m.type !== "message" || !m.data || !m.data.candles) return []; const k = m.data.candles;
        return [[m.data.symbol + "_" + m.topic.split("_").pop(), {t:+k[0] * 1000, o:num(k[1]), c:num(k[2]), h:num(k[3]), l:num(k[4]), v:num(k[5])}]]; },
      ping:{msg:() => JSON.stringify({id:"" + Date.now(), type:"ping"}), ms:18000}}};

  /* MEXC: à vista por WebSocket em protobuf; perpétuos por WebSocket JSON. */
  const MX = {"1":"1m", "5":"5m", "15":"15m", "30":"30m", "60":"60m", "240":"4h", "D":"1d", "W":"1W"};
  const MXF = {"1":"Min1", "5":"Min5", "15":"Min15", "30":"Min30", "60":"Min60", "240":"Hour4", "480":"Hour8", "D":"Day1", "W":"Week1"};
  const MXS = {"1":"Min1", "5":"Min5", "15":"Min15", "30":"Min30", "60":"Min60", "240":"Hour4", "D":"Day1", "W":"Week1"};
  S.mx = {code:"MEXC", name:"MEXC", nat:["W", "D", "240", "60", "30", "15", "5", "1"], spot:true, poll:2000,
    sym:(core, perp) => perp ? null : core, app:s => "MEXC:" + s,
    rest:(s, n, lim) => ({url:"https://api.mexc.com/api/v3/klines?symbol=" + s + "&interval=" + MX[n] + "&limit=" + Math.min(1000, lim)}),
    rows:j => (Array.isArray(j) ? j : []).map(k => ({t:+k[0], o:num(k[1]), h:num(k[2]), l:num(k[3]), c:num(k[4]), v:num(k[5])})),
    list:{url:"https://api.mexc.com/api/v3/defaultSymbols", parse:j => ((j && j.data) || []).filter(x => /(USDT|USDC)$/.test(x)).map(x => "MEXC:" + x)},
    ws:{url:"wss://wbs-api.mexc.com/ws", bin:"raw", route:s => shard("mx", s), key:(s, n) => "spot@public.kline.v3.api.pb@" + s + "@" + MXS[n],
      subs:(keys, op) => [JSON.stringify({method:op === "add" ? "SUBSCRIPTION" : "UNSUBSCRIPTION", params:keys})],
      parse:m => { if (!(m instanceof Uint8Array)) return []; const w = pbuf(m); if (!w[308]) return []; const k = pbuf(w[308][0]);
        return [[pbs(w, 1), {t:k[2][0] * 1000, o:num(pbs(k, 3)), h:num(pbs(k, 5)), l:num(pbs(k, 6)), c:num(pbs(k, 4)), v:num(pbs(k, 7))}]]; },
      ping:{msg:'{"method":"PING"}', ms:20000}}};
  S.mxf = {code:"MEXC", name:"MEXC", nat:["W", "D", "480", "240", "60", "30", "15", "5", "1"], perp:true,
    sym:(core, perp) => { if (!perp) return null; const p = pair(core); return p ? p[0] + "_" + p[1] : null; }, app:s => "MEXC:" + s.replace("_", "") + ".P",
    rest:(s, n, lim) => { const e = Math.floor(Date.now() / 1000); return {url:"https://contract.mexc.com/api/v1/contract/kline/" + s + "?interval=" + MXF[n] + "&start=" + (e - Math.min(2000, lim) * SEC[n]) + "&end=" + e}; },
    rows:j => { const d = (j && j.data) || {}; return (d.time || []).map((t, i) => ({t:t * 1000, o:num(d.open[i]), h:num(d.high[i]), l:num(d.low[i]), c:num(d.close[i]), v:num(d.vol[i])})); },
    list:{url:"https://contract.mexc.com/api/v1/contract/detail", parse:j => ((j && j.data) || []).filter(x => x.state === 0 && /_USDT$/.test(x.symbol)).map(x => "MEXC:" + x.symbol.replace("_", "") + ".P")},
    ws:{url:"wss://contract.mexc.com/edge", key:(s, n) => s + "|" + MXF[n],
      subs:(keys, op) => keys.map(k => { const [symbol, interval] = k.split("|"); return JSON.stringify({method:(op === "add" ? "sub" : "unsub") + ".kline", param:{symbol, interval}}); }),
      parse:m => { if (m.channel !== "push.kline" || !m.data) return []; const d = m.data;
        return [[m.symbol + "|" + d.interval, {t:+d.t * 1000, o:num(d.o), h:num(d.h), l:num(d.l), c:num(d.c), v:num(d.q)}]]; },
      ping:{msg:'{"method":"ping"}', ms:15000}}};

  /* HTX (antiga Huobi), à vista: HTX:BTCUSDT ↔ btcusdt. Mensagens do WebSocket vêm em gzip; responde o "ping". */
  const HT = {"1":"1min", "5":"5min", "15":"15min", "30":"30min", "60":"60min", "240":"4hour", "D":"1day", "W":"1week"};
  S.ht = {code:"HTX", alias:["HUOBI", "HTC"], name:"HTX", nat:["W", "D", "240", "60", "30", "15", "5", "1"], spot:true,
    sym:(core, perp) => perp ? null : core.toLowerCase(), app:s => "HTX:" + s.toUpperCase(),
    rest:(s, n, lim) => ({url:"https://api.huobi.pro/market/history/kline?symbol=" + s + "&period=" + HT[n] + "&size=" + Math.min(2000, lim)}),
    rows:j => ((j && j.data) || []).map(k => ({t:k.id * 1000, o:num(k.open), h:num(k.high), l:num(k.low), c:num(k.close), v:num(k.amount)})),
    list:{url:"https://api.huobi.pro/v2/settings/common/symbols", parse:j => ((j && j.data) || []).filter(x => x.state === "online" && /^(usdt|usdc|btc)$/.test(x.qc)).map(x => "HTX:" + x.sc.toUpperCase())},
    ws:{url:"wss://api.huobi.pro/ws", bin:"gzip", key:(s, n) => "market." + s + ".kline." + HT[n],
      subs:(keys, op) => keys.map(k => JSON.stringify({[op === "add" ? "sub" : "unsub"]:k, id:"tm" + Date.now()})),
      reply:m => (m && m.ping ? JSON.stringify({pong:m.ping}) : null),
      parse:m => { if (!m.ch || !m.tick) return []; const k = m.tick; return [[m.ch, {t:k.id * 1000, o:num(k.open), h:num(k.high), l:num(k.low), c:num(k.close), v:num(k.amount)}]]; }}};

  /* Crypto.com Exchange: CRYPTO:BTCUSDT ↔ BTC_USDT; perpétuos CRYPTO:BTCUSD.P ↔ BTCUSD-PERP */
  const CR = {"1":"1m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "120":"2h", "240":"4h", "720":"12h", "D":"1D", "W":"7D"};
  S.cr = {code:"CRYPTO", alias:["CRYPTOCOM"], name:"Crypto.com", nat:["W", "D", "720", "240", "120", "60", "30", "15", "5", "1"], spot:true,
    sym:(core, perp) => { if (perp) return /USD$/.test(core) ? core + "-PERP" : null; const p = pair(core); return p ? p[0] + "_" + p[1] : null; },
    app:s => /-PERP$/.test(s) ? "CRYPTO:" + s.replace("-PERP", "") + ".P" : "CRYPTO:" + s.replace("_", ""),
    rest:(s, n, lim) => ({url:"https://api.crypto.com/exchange/v1/public/get-candlestick?instrument_name=" + s + "&timeframe=" + CR[n] + "&count=" + Math.min(300, lim)}),
    rows:j => ((j && j.result && j.result.data) || []).map(k => ({t:+k.t, o:num(k.o), h:num(k.h), l:num(k.l), c:num(k.c), v:num(k.v)})),
    list:{url:"https://api.crypto.com/exchange/v1/public/get-instruments", parse:j => ((j && j.result && j.result.data) || []).filter(x => x.tradable && (x.inst_type === "CCY_PAIR" ? /^(USDT|USD|USDC|BTC)$/.test(x.quote_ccy) : x.inst_type === "PERPETUAL_SWAP")).map(x => S.cr.app(x.symbol))},
    ws:{url:"wss://stream.crypto.com/exchange/v1/market", key:(s, n) => "candlestick." + CR[n] + "." + s,
      subs:(keys, op) => [JSON.stringify({id:Date.now() % 1e9, method:op === "add" ? "subscribe" : "unsubscribe", params:{channels:keys}, nonce:Date.now()})],
      reply:m => (m && m.method === "public/heartbeat" ? JSON.stringify({id:m.id, method:"public/respond-heartbeat"}) : null),
      parse:m => { const r = m && m.result; if (!r || !r.channel || r.channel !== "candlestick" || !r.data) return [];
        return r.data.map(k => [r.subscription, {t:+k.t, o:num(k.o), h:num(k.h), l:num(k.l), c:num(k.c), v:num(k.v)}]); }},
    open:1500};

  /* Bitfinex: BITFINEX:BTCUSD ↔ tBTCUSD. WebSocket por id de canal (vem na confirmação da inscrição). */
  const BF = {"1":"1m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "180":"3h", "360":"6h", "720":"12h", "D":"1D", "W":"1W"};
  S.bfx = {code:"BITFINEX", name:"Bitfinex", nat:["W", "D", "720", "360", "60", "30", "15", "5", "1"], spot:true,
    sym:(core, perp) => { if (perp) { const p = pair(core); return p ? "t" + p[0] + "F0:" + (p[1] === "USDT" ? "UST" : p[1]) + "F0" : null; } const p = pair(core); if (!p) return null; const q = p[1] === "USDT" ? "UST" : p[1]; return "t" + p[0] + (p[0].length > 3 || q.length > 3 ? ":" : "") + q; },
    app:s => { const x = s.slice(1).replace(/F0/g, ""), perp = /F0/.test(s), [b, q] = x.includes(":") ? x.split(":") : [x.slice(0, 3), x.slice(3)]; return "BITFINEX:" + b + (q === "UST" ? "USDT" : q) + (perp ? ".P" : ""); },
    rest:(s, n, lim) => ({url:"https://api-pub.bitfinex.com/v2/candles/trade:" + BF[n] + ":" + s + "/hist?limit=" + Math.min(10000, lim) + "&sort=-1"}),
    rows:j => (Array.isArray(j) ? j : []).map(k => ({t:+k[0], o:num(k[1]), c:num(k[2]), h:num(k[3]), l:num(k[4]), v:num(k[5])})),
    list:{url:"https://api-pub.bitfinex.com/v2/conf/pub:list:pair:exchange", parse:j => ((j && j[0]) || []).filter(x => /(USD|UST|BTC)$/.test(x) && !/TEST/.test(x)).map(x => S.bfx.app("t" + x))},
    ws:{url:"wss://api-pub.bitfinex.com/ws/2", route:s => shard("bfx", s), key:(s, n) => "trade:" + BF[n] + ":" + s,
      subs:(keys, op, st) => keys.map(k => op === "add" ? JSON.stringify({event:"subscribe", channel:"candles", key:k}) : (st.ids && st.ids[k] != null ? JSON.stringify({event:"unsubscribe", chanId:st.ids[k]}) : null)).filter(Boolean),
      parse:(m, st) => { st.ch = st.ch || {}; st.ids = st.ids || {};
        if (m && m.event === "subscribed" && m.channel === "candles"){ st.ch[m.chanId] = m.key; st.ids[m.key] = m.chanId; return []; }
        if (!Array.isArray(m) || m[1] === "hb") return []; const k = st.ch[m[0]]; if (!k) return [];
        const d = m[1], one = Array.isArray(d[0]) ? d[0] : d; if (!Array.isArray(one) || one.length < 6) return [];
        return [[k, {t:+one[0], o:num(one[1]), c:num(one[2]), h:num(one[3]), l:num(one[4]), v:num(one[5])}]]; }}};

  /* Kraken à vista: KRAKEN:BTCUSD ↔ BTC/USD (REST usa XBTUSD). WebSocket v2, canal ohlc. */
  const KR = {"1":1, "5":5, "15":15, "30":30, "60":60, "240":240, "D":1440, "W":10080};
  const krRest = s => s.replace(/^BTC\//, "XBT/").replace("/", "");
  S.kr = {code:"KRAKEN", name:"Kraken", nat:["W", "D", "240", "60", "30", "15", "5", "1"], spot:true,
    sym:(core, perp) => { if (perp) return null; const p = pair(core); return p ? p[0] + "/" + p[1] : null; }, app:s => "KRAKEN:" + s.replace("/", ""),
    rest:(s, n) => ({url:"https://api.kraken.com/0/public/OHLC?pair=" + krRest(s) + "&interval=" + KR[n]}),
    rows:j => { const r = (j && j.result) || {}, k = Object.keys(r).find(x => x !== "last"); return (k ? r[k] : []).map(x => ({t:+x[0] * 1000, o:num(x[1]), h:num(x[2]), l:num(x[3]), c:num(x[4]), v:num(x[6])})); },
    list:{url:"https://api.kraken.com/0/public/AssetPairs", parse:j => Object.values((j && j.result) || {}).filter(x => x.wsname && x.status === "online" && /\/(USD|USDT|USDC|EUR|BTC)$/.test(x.wsname)).map(x => "KRAKEN:" + x.wsname.replace(/^XBT\//, "BTC/").replace("/", ""))},
    ws:{url:"wss://ws.kraken.com/v2", key:(s, n) => s + "|" + KR[n],
      subs:(keys, op) => { const by = {}; keys.forEach(k => { const [s, i] = k.split("|"); (by[i] = by[i] || []).push(s); }); return Object.keys(by).map(i => JSON.stringify({method:op === "add" ? "subscribe" : "unsubscribe", params:{channel:"ohlc", symbol:by[i], interval:+i}})); },
      parse:m => { if (!m || m.channel !== "ohlc" || !Array.isArray(m.data)) return [];
        return m.data.map(k => [k.symbol + "|" + k.interval, {t:Date.parse(k.interval_begin), o:num(k.open), h:num(k.high), l:num(k.low), c:num(k.close), v:num(k.volume)}]); },
      ping:{msg:'{"method":"ping"}', ms:30000}}};

  /* Gemini: GEMINI:BTCUSD ↔ BTCUSD. WebSocket v2 de mercado, velas candles_1m… */
  const GM = {"1":"1m", "5":"5m", "15":"15m", "30":"30m", "60":"1hr", "360":"6hr", "D":"1day"};
  S.gm = {code:"GEMINI", name:"Gemini", nat:["D", "360", "60", "30", "15", "5", "1"], spot:true,
    sym:(core, perp) => perp ? null : core, app:s => "GEMINI:" + s,
    rest:(s, n) => ({url:"https://api.gemini.com/v2/candles/" + s.toLowerCase() + "/" + GM[n]}),
    rows:j => (Array.isArray(j) ? j : []).map(k => ({t:+k[0], o:num(k[1]), h:num(k[2]), l:num(k[3]), c:num(k[4]), v:num(k[5])})),
    list:{url:"https://api.gemini.com/v1/symbols", parse:j => (j || []).filter(x => /(usd|usdt|btc)$/.test(x) && !/perp/.test(x)).map(x => "GEMINI:" + x.toUpperCase())},
    ws:{url:"wss://api.gemini.com/v2/marketdata", full:true, key:(s, n) => "candles_" + GM[n] + "|" + s,
      subs:keys => { const by = {}; keys.forEach(k => { const [nm, s] = k.split("|"); (by[nm] = by[nm] || []).push(s); }); return [JSON.stringify({type:"subscribe", subscriptions:Object.keys(by).map(name => ({name, symbols:by[name]}))})]; },
      parse:m => { if (!m || !/^candles_.*_updates$/.test(m.type) || !Array.isArray(m.changes)) return [];
        const nm = m.type.replace(/_updates$/, ""); return m.changes.slice(0, 2).map(k => [nm + "|" + m.symbol, {t:+k[0], o:num(k[1]), h:num(k[2]), l:num(k[3]), c:num(k[4]), v:num(k[5])}]); }}};

  /* Deepcoin (formato da OKX): DEEPCOIN:BTCUSDT ↔ BTC-USDT; .P ↔ BTC-USDT-SWAP. WebSocket de velas: um endereço para perpétuos e outro para à vista. */
  const DC = {"1":"1m", "5":"5m", "15":"15m", "30":"30m", "60":"1H", "240":"4H", "720":"12H", "D":"1D", "W":"1W"};
  S.dc = {code:"DEEPCOIN", name:"Deepcoin", nat:["W", "D", "720", "240", "60", "30", "15", "5", "1"], spot:true, poll:2000,
    sym:(core, perp) => { const p = pair(core); return p ? p[0] + "-" + p[1] + (perp ? "-SWAP" : "") : null; },
    app:s => "DEEPCOIN:" + s.replace("-SWAP", "").replace("-", "") + (/-SWAP$/.test(s) ? ".P" : ""),
    rest:(s, n, lim) => ({url:"https://api.deepcoin.com/deepcoin/market/candles?instId=" + s + "&bar=" + DC[n] + "&limit=" + Math.min(300, lim)}),
    rows:j => ((j && j.data) || []).map(k => ({t:+k[0], o:num(k[1]), h:num(k[2]), l:num(k[3]), c:num(k[4]), v:num(k[5])})),
    list:{url:"https://api.deepcoin.com/deepcoin/market/instruments?instType=SWAP", parse:j => ((j && j.data) || []).filter(x => x.state === "live" && /-USDT-SWAP$/.test(x.instId)).map(x => S.dc.app(x.instId))}};
  let dcNo = 0;
  const dcWs = kind => ({url:"wss://stream.deepcoin.com/streamlet/trade/public/" + kind + "?platform=api",
    key:(s, n) => (/-SWAP$/.test(s) ? s.replace("-SWAP", "").replace("-", "") : s.replace("-", "/")) + "|" + DC[n],
    subs:(keys, op) => keys.map(k => JSON.stringify({sendTopicAction:{Action:op === "add" ? "1" : "0", FilterValue:"DeepCoin_" + k.replace("|", "_"), LocalNo:++dcNo, ResumeNo:-1, TopicID:"11"}})),
    parse:m => (m && m.a === "PK" && Array.isArray(m.r) ? m.r : []).map(x => x.d || {}).filter(d => d.I && d.P && d.B).map(d => [d.I + "|" + d.P, {t:+d.B * 1000, o:num(d.O), h:num(d.H), l:num(d.L), c:num(d.C), v:num(d.V)}]),
    ping:{msg:"ping", ms:10000}});
  S.dc.ws = Object.assign(dcWs("swap"), {route:s => (/-SWAP$/.test(s) ? "dc" : "dcs")});

  /* Poloniex: POLONIEX:BTCUSDT ↔ BTC_USDT. WebSocket v3, canal candles_minute_1… */
  const PL = {"1":"MINUTE_1", "5":"MINUTE_5", "15":"MINUTE_15", "30":"MINUTE_30", "60":"HOUR_1", "120":"HOUR_2", "240":"HOUR_4", "360":"HOUR_6", "720":"HOUR_12", "D":"DAY_1", "W":"WEEK_1"};
  S.pl = {code:"POLONIEX", name:"Poloniex", nat:["W", "D", "720", "360", "240", "120", "60", "30", "15", "5", "1"], spot:true,
    sym:(core, perp) => { if (perp) return null; const p = pair(core); return p ? p[0] + "_" + p[1] : null; }, app:s => "POLONIEX:" + s.replace("_", ""),
    rest:(s, n, lim) => ({url:"https://api.poloniex.com/markets/" + s + "/candles?interval=" + PL[n] + "&limit=" + Math.min(500, lim)}),
    rows:j => (Array.isArray(j) ? j : []).map(k => ({t:+k[12], o:num(k[2]), h:num(k[1]), l:num(k[0]), c:num(k[3]), v:num(k[5])})),
    list:{url:"https://api.poloniex.com/markets", parse:j => (j || []).filter(x => x.state === "NORMAL" && /_(USDT|USDC|BTC)$/.test(x.symbol)).map(x => S.pl.app(x.symbol))},
    ws:{url:"wss://ws.poloniex.com/ws/public", key:(s, n) => "candles_" + PL[n].toLowerCase() + "|" + s,
      subs:(keys, op) => { const by = {}; keys.forEach(k => { const [c, s] = k.split("|"); (by[c] = by[c] || []).push(s); }); return Object.keys(by).map(c => JSON.stringify({event:op === "add" ? "subscribe" : "unsubscribe", channel:[c], symbols:by[c]})); },
      parse:m => { if (!m || !/^candles_/.test(m.channel || "") || !Array.isArray(m.data)) return [];
        return m.data.map(k => [m.channel + "|" + k.symbol, {t:+k.startTime, o:num(k.open), h:num(k.high), l:num(k.low), c:num(k.close), v:num(k.quantity)}]); },
      ping:{msg:'{"event":"ping"}', ms:20000}}};

  /* Foxbit (Brasil): FOXBIT:BTCBRL ↔ btcbrl. WebSocket: último negócio a cada 1 s (canal "ticker"). */
  const FX = {"1":"1m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "120":"2h", "240":"4h", "360":"6h", "720":"12h", "D":"1d", "W":"1w"};
  S.fx = {code:"FOXBIT", name:"Foxbit", nat:["W", "D", "720", "360", "240", "120", "60", "30", "15", "5", "1"], spot:true, poll:3000,
    sym:(core, perp) => perp ? null : core.toLowerCase(), app:s => "FOXBIT:" + s.toUpperCase(),
    rest:(s, n, lim) => ({url:"https://api.foxbit.com.br/rest/v3/markets/" + s + "/candlesticks?interval=" + FX[n] + "&limit=" + Math.min(500, lim)}),
    rows:j => (Array.isArray(j) ? j : []).map(k => ({t:+k[0], o:num(k[1]), h:num(k[2]), l:num(k[3]), c:num(k[4]), v:num(k[6])})),
    list:{url:"https://api.foxbit.com.br/rest/v3/markets", parse:j => (Array.isArray(j) ? j : (j && j.data) || []).map(x => "FOXBIT:" + String(x.symbol).toUpperCase())},
    ws:{url:"wss://api.foxbit.com.br/ws/v3/public", tick:true, key:s => s,
      subs:(keys, op) => [JSON.stringify({type:op === "add" ? "subscribe" : "unsubscribe", params:keys.map(k => ({channel:"ticker", market_symbol:k}))})],
      parse:m => { const d = m && m.event === "update" && m.params && m.params.channel === "ticker" && m.data; return d && d.last_traded ? [[m.params.market_symbol, {tick:num(d.last_traded.price), ts:+new Date(d.ts) || Date.now()}]] : []; },
      ping:{msg:'{"type":"message","params":[{"channel":"ping"}]}', ms:20000}}};

  /* Mercado Bitcoin (Brasil): MERCADOBITCOIN:BTCBRL ↔ BTC-BRL. WebSocket: negócios e cotação (BRLBTC lá). */
  const MB = {"1":"1m", "15":"15m", "60":"1h", "180":"3h", "D":"1d", "W":"1w"};
  S.mb = {code:"MERCADOBITCOIN", alias:["MB"], name:"Mercado Bitcoin", nat:["W", "D", "60", "15", "1"], spot:true, poll:3000,
    sym:(core, perp) => { if (perp) return null; const p = pair(core); return p ? p[0] + "-" + p[1] : null; }, app:s => "MERCADOBITCOIN:" + s.replace("-", ""),
    rest:(s, n, lim) => ({url:"https://api.mercadobitcoin.net/api/v4/candles?symbol=" + s + "&resolution=" + MB[n] + "&to=" + Math.floor(Date.now() / 1000) + "&countback=" + Math.min(1000, lim)}),
    rows:j => { j = j || {}; return (j.t || []).map((t, i) => ({t:t * 1000, o:num(j.o[i]), h:num(j.h[i]), l:num(j.l[i]), c:num(j.c[i]), v:num(j.v[i])})); },
    list:{url:"https://api.mercadobitcoin.net/api/v4/symbols", parse:j => ((j && j.symbol) || []).map(x => "MERCADOBITCOIN:" + x.replace("-", ""))},
    ws:{url:"wss://ws.mercadobitcoin.net/ws", tick:true, key:s => s.split("-").reverse().join(""),
      subs:(keys, op) => keys.flatMap(k => ["trade", "ticker"].map(name => JSON.stringify({type:op === "add" ? "subscribe" : "unsubscribe", subscription:{name, id:k}}))),
      parse:m => { const d = m && m.id && m.data; if (!d) return []; const px = m.type === "ticker" ? num(d.last) : m.type === "trade" ? num(d.price) : NaN; return isFinite(px) ? [[m.id, {tick:px, ts:m.ts ? Math.floor(+m.ts / 1e6) : Date.now()}]] : []; }}};

  /* XT.com à vista: XT:BTCUSDT ↔ btc_usdt. WebSocket com velas kline@btc_usdt,1m. */
  const XT = {"1":"1m", "3":"3m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "120":"2h", "240":"4h", "360":"6h", "480":"8h", "720":"12h", "D":"1d", "W":"1w"};
  S.xt = {code:"XT", alias:["XTCOM"], name:"XT.com", nat:["W", "D", "720", "480", "360", "240", "120", "60", "30", "15", "5", "3", "1"], spot:true,
    sym:(core, perp) => { if (perp) return null; const p = pair(core); return p ? (p[0] + "_" + p[1]).toLowerCase() : null; }, app:s => "XT:" + s.replace("_", "").toUpperCase(),
    rest:(s, n, lim) => ({url:"https://sapi.xt.com/v4/public/kline?symbol=" + s + "&interval=" + XT[n] + "&limit=" + Math.min(1000, lim)}),
    rows:j => ((j && j.result) || []).map(k => ({t:+k.t, o:num(k.o), h:num(k.h), l:num(k.l), c:num(k.c), v:num(k.q)})),
    list:{url:"https://sapi.xt.com/v4/public/symbol", parse:j => ((j && j.result && j.result.symbols) || []).filter(x => x.state === "ONLINE" && /_(usdt|usdc|btc)$/.test(x.symbol)).map(x => S.xt.app(x.symbol))},
    ws:{url:"wss://stream.xt.com/public", key:(s, n) => "kline@" + s + "," + XT[n],
      subs:(keys, op) => [JSON.stringify({method:op === "add" ? "subscribe" : "unsubscribe", params:keys, id:"tm" + Date.now()})],
      parse:m => { if (!m || m.topic !== "kline" || !m.data) return []; const d = m.data;
        return [[m.event, {t:+d.t, o:num(d.o), h:num(d.h), l:num(d.l), c:num(d.c), v:num(d.q)}]]; },
      ping:{msg:"ping", ms:20000}}};

  /* Deribit (derivativos): DERIBIT:BTCUSD.P ↔ BTC-PERPETUAL; DERIBIT:ETHUSDC.P ↔ ETH_USDC-PERPETUAL */
  const DB = {"1":"1", "3":"3", "5":"5", "15":"15", "30":"30", "60":"60", "120":"120", "180":"180", "360":"360", "720":"720", "D":"1D"};
  S.db = {code:"DERIBIT", name:"Deribit", nat:["D", "720", "360", "120", "60", "30", "15", "5", "3", "1"], perp:true,
    sym:(core, perp) => { const p = pair(core); if (!p) return null; return p[1] === "USD" ? p[0] + "-PERPETUAL" : p[0] + "_" + p[1] + "-PERPETUAL"; },
    app:s => { const b = s.replace("-PERPETUAL", ""); return "DERIBIT:" + (b.includes("_") ? b.replace("_", "") : b + "USD") + ".P"; },
    rest:(s, n, lim) => { const e = Date.now(); return {url:"https://www.deribit.com/api/v2/public/get_tradingview_chart_data?instrument_name=" + s + "&resolution=" + DB[n] + "&start_timestamp=" + (e - Math.min(5000, lim) * SEC[n] * 1000) + "&end_timestamp=" + e}; },
    rows:j => { const r = (j && j.result) || {}; return (r.ticks || []).map((t, i) => ({t:+t, o:num(r.open[i]), h:num(r.high[i]), l:num(r.low[i]), c:num(r.close[i]), v:num(r.volume[i])})); },
    list:{url:"https://www.deribit.com/api/v2/public/get_instruments?currency=any&kind=future&expired=false", parse:j => ((j && j.result) || []).filter(x => x.settlement_period === "perpetual").map(x => S.db.app(x.instrument_name))},
    ws:{url:"wss://www.deribit.com/ws/api/v2", key:(s, n) => "chart.trades." + s + "." + DB[n],
      subs:(keys, op) => [JSON.stringify({jsonrpc:"2.0", id:Date.now() % 1e9, method:"public/" + (op === "add" ? "subscribe" : "unsubscribe"), params:{channels:keys}})],
      parse:m => { const p = m && m.params; if (!p || !p.channel || !/^chart\.trades\./.test(p.channel) || !p.data) return []; const d = p.data;
        return [[p.channel, {t:+d.tick, o:num(d.open), h:num(d.high), l:num(d.low), c:num(d.close), v:num(d.volume)}]]; },
      ping:{msg:() => JSON.stringify({jsonrpc:"2.0", id:1, method:"public/test"}), ms:25000}}};

  /* Aster (perpétuos, formato da Binance): ASTER:BTCUSDT.P ↔ BTCUSDT */
  const AS = {"1":"1m", "3":"3m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "120":"2h", "240":"4h", "360":"6h", "480":"8h", "720":"12h", "D":"1d", "W":"1w"};
  S.ast = {code:"ASTER", alias:["ASTERDEX"], name:"Aster", nat:["W", "D", "720", "480", "360", "240", "120", "60", "30", "15", "5", "3", "1"], perp:true,
    sym:(core, perp) => (perp ? core : null), app:s => "ASTER:" + s + ".P",
    rest:(s, n, lim) => ({url:"https://fapi.asterdex.com/fapi/v1/klines?symbol=" + s + "&interval=" + AS[n] + "&limit=" + Math.min(1500, lim)}),
    rows:j => (Array.isArray(j) ? j : []).map(k => ({t:+k[0], o:num(k[1]), h:num(k[2]), l:num(k[3]), c:num(k[4]), v:num(k[5])})),
    list:{url:"https://fapi.asterdex.com/fapi/v1/exchangeInfo", parse:j => ((j && j.symbols) || []).filter(x => x.status === "TRADING" && x.contractType === "PERPETUAL").map(x => "ASTER:" + x.symbol + ".P")},
    ws:{url:"wss://fstream.asterdex.com/stream", key:(s, n) => s.toLowerCase() + "@kline_" + AS[n],
      subs:(keys, op) => [JSON.stringify({method:op === "add" ? "SUBSCRIBE" : "UNSUBSCRIBE", params:keys, id:Date.now() % 1e9})],
      parse:m => { const k = m && m.data && m.data.k; if (!k) return []; return [[m.stream, {t:+k.t, o:num(k.o), h:num(k.h), l:num(k.l), c:num(k.c), v:num(k.v)}]]; }}};

  /* PrimeXBT (PXTrader 2.0: futuros de cripto e CFDs de forex, metais, índices e ações). Velas pela rota aberta GET /v3/trading/bars
     (sem chave); sem WebSocket: consulta a cada 2 s. App PRIMEXBT:BTCUSDT ↔ BTC/USDT; PRIMEXBT:EURUSD ↔ EUR/USD; PRIMEXBT:US500 ↔ US500.
     A lista completa de ativos exige chave: aqui vão os principais e o resto entra digitando o símbolo. */
  const PXB = {"1":"1M", "5":"5M", "15":"15M", "30":"30M", "60":"1H", "120":"2H", "240":"4H", "D":"1D", "W":"1W"};
  const PXQ = ["USDT", "USDC", "USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD", "BTC"];
  const pxSplit = core => { if (/^(XAU|XAG|XPT|XPD)USD$/.test(core)) return core.slice(0, 3) + "/USD";
    for (const q of PXQ) if (core.length > q.length + 1 && core.endsWith(q) && /^[A-Z0-9]{2,12}$/.test(core.slice(0, -q.length)) && (q !== "USD" || core.length <= 10)) return core.slice(0, -q.length) + "/" + q;
    return null; };
  const PX_STOCKS = new Set(["AAPL", "TSLA", "NVDA", "AMZN", "MSFT", "META", "GOOGL", "NFLX", "AMD", "COIN", "MSTR"]);
  S.px = {code:"PRIMEXBT", alias:["PXT"], name:"PrimeXBT", nat:["W", "D", "240", "120", "60", "30", "15", "5", "1"], spot:true, perp:true, poll:2000, open24:false,
    sym:(core) => { if (/^[A-Z0-9]{2,12}$/.test(core) && (PX_STOCKS.has(core) || /^(US500|USTEC|US30|UK100|BRENT|DE40|FRA40|EU50|AUS200|HK50)$/.test(core))) return core; const p = pxSplit(core); return p || (/^[A-Z0-9]{2,12}$/.test(core) ? core : null); },
    app:s => "PRIMEXBT:" + s.replace("/", ""),
    rest:(s, n, lim) => ({url:"https://api.primexbt.com/v3/trading/bars?symbol=" + encodeURIComponent(s) + "&barSize=" + PXB[n] + "&limit=" + Math.min(500, lim)}),
    rows:j => ((j && j.bars) || []).map(k => ({t:+k.time, o:num(k.open), h:num(k.high), l:num(k.low), c:num(k.close), v:num(k.volume)})),
    list:{fixed:["BTC/USDT", "ETH/USDT", "SOL/USDT", "XRP/USDT", "DOGE/USDT", "BNB/USDT", "BTC/USD", "ETH/USD", "EUR/USD", "GBP/USD", "USD/JPY", "XAU/USD", "XAG/USD", "US500", "USTEC", "US30", "UK100", "BRENT", "AAPL", "TSLA", "NVDA"].map(x => "PRIMEXBT:" + x.replace("/", ""))}};

  /* DEX (PancakeSwap, Uniswap, Meteora): histórico das pools pela GeckoTerminal (limite de 30 consultas/min). Não há WebSocket público:
     o preço de agora vem da DexScreener a cada 2 s (limite de 300 consultas/min), até 30 pools por consulta.
     Símbolo do app: PANCAKESWAP:<pool>, UNISWAP:<pool>@<rede>, METEORA:<pool>. Nome do par vem da busca (dexMeta). */
  const GTN = {"1":["minute", 1], "5":["minute", 5], "15":["minute", 15], "60":["hour", 1], "240":["hour", 4], "720":["hour", 12], "D":["day", 1]};
  const dex = (code, name, net, nets) => ({code, name, nat:["D", "720", "240", "60", "15", "5", "1"], spot:true, dex:true, poll:30000, live:() => dexLive, net, nets,
    sym:(core, perp, raw) => { if (perp) return null; const [pool, n] = String(raw || core).split("@"); if (!/^[A-Za-z0-9]{20,90}$/.test(pool)) return null; const nw = n ? n.toLowerCase() : net; return nets.includes(nw) ? pool + "@" + nw : null; },
    app:s => { const [pool, n] = s.split("@"); return code + ":" + pool + (n === net ? "" : "@" + n); },
    rest:(s, nn, lim) => { const [pool, n] = s.split("@"), g = GTN[nn]; return {url:"https://api.geckoterminal.com/api/v2/networks/" + n + "/pools/" + pool + "/ohlcv/" + g[0] + "?aggregate=" + g[1] + "&limit=" + Math.min(1000, lim) + "&currency=usd"}; },
    rows:j => ((j && j.data && j.data.attributes && j.data.attributes.ohlcv_list) || []).map(k => ({t:+k[0] * 1000, o:num(k[1]), h:num(k[2]), l:num(k[3]), c:num(k[4]), v:num(k[5])}))});
  const DSC = {eth:"ethereum", polygon_pos:"polygon", avax:"avalanche", "world-chain":"worldchain"};
  const dexLive = {every:2000, group:s => { const n = s.split("@")[1]; return DSC[n] || n; }, id:s => s.split("@")[0].toLowerCase(),
    url:(g, ids) => "https://api.dexscreener.com/latest/dex/pairs/" + g + "/" + ids.map(s => s.split("@")[0]).join(","),
    parse:j => ((j && (j.pairs || (j.pair ? [j.pair] : []))) || []).map(p => { const u = num(p.priceUsd); return [String(p.pairAddress || "").toLowerCase(), [u, u / num(p.priceNative)]]; })};
  /* as duas fontes podem ordenar o par ao contrário: vale o lado mais próximo do histórico (e nunca a mais de 2× dele) */
  const dexSide = (two, c) => { const d = x => Math.abs(Math.log(x / c)); const px = (two || []).filter(x => x > 0 && isFinite(x)).sort((a, b) => d(a) - d(b))[0]; return px && d(px) <= Math.LN2 ? px : null; };
  S.pcs = dex("PANCAKESWAP", "PancakeSwap", "bsc", ["bsc", "eth", "base", "arbitrum", "zksync", "linea", "opbnb", "solana"]);
  S.uni = dex("UNISWAP", "Uniswap", "eth", ["eth", "base", "arbitrum", "optimism", "polygon_pos", "bsc", "avax", "unichain", "zora", "blast", "celo", "world-chain"]);
  S.met = dex("METEORA", "Meteora", "solana", ["solana"]);
  /* busca de pools (GeckoTerminal): devolve símbolos do app e o nome de cada par */
  const DEX_ID = {pcs:/pancakeswap/, uni:/uniswap/, met:/meteora/};
  function dexSearch(fetchJSON, q){
    return fetchJSON("https://api.geckoterminal.com/api/v2/search/pools?query=" + encodeURIComponent(q) + "&include=dex").then(j => {
      const out = [];
      ((j && j.data) || []).forEach(p => { const a = p.attributes || {}, d = (((p.relationships || {}).dex || {}).data || {}).id || "", net = String(p.id || "").split("_")[0];
        Object.keys(DEX_ID).forEach(src => { const sp = S[src]; if (!DEX_ID[src].test(d) || !sp.nets.includes(net)) return;
          out.push({sym:sp.app(a.address + "@" + net), name:a.name, src, liq:+a.reserve_in_usd || 0}); }); });
      return out.sort((x, y) => y.liq - x.liq);
    });
  }

  /* Conexões que o app já tinha (OKX, Bitget, BingX, Hyperliquid, Coinbase) — o servidor usa estas para ter tempo real também */
  const OKB = {"1":"1m", "3":"3m", "5":"5m", "15":"15m", "30":"30m", "60":"1H", "120":"2H", "240":"4H", "360":"6Hutc", "720":"12Hutc", "D":"1Dutc", "W":"1Wutc"};
  const BGB = {"1":"1m", "3":"3m", "5":"5m", "15":"15m", "30":"30m", "60":"1H", "240":"4H", "360":"6Hutc", "720":"12Hutc", "D":"1Dutc", "W":"1Wutc"};
  const BXB = {"1":"1m", "3":"3m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "120":"2h", "240":"4h", "360":"6h", "480":"8h", "720":"12h", "D":"1d", "W":"1w"};
  const HLB = {"1":"1m", "3":"3m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "120":"2h", "240":"4h", "480":"8h", "720":"12h", "D":"1d", "W":"1w"};
  const okWs = {url:"wss://ws.okx.com/ws/v5/business", key:(s, n) => "candle" + OKB[n] + "|" + s,
    subs:(keys, op) => [JSON.stringify({op:op === "add" ? "subscribe" : "unsubscribe", args:keys.map(k => { const [channel, instId] = k.split("|"); return {channel, instId}; })})],
    parse:(m, st, src) => { if (!m.arg || !m.data) return []; const d = m.data[m.data.length - 1]; return [[m.arg.channel + "|" + m.arg.instId, {t:+d[0], o:num(d[1]), h:num(d[2]), l:num(d[3]), c:num(d[4]), v:src === "ok" ? num(d[6]) : num(d[5])}]]; },
    ping:{msg:"ping", ms:20000}};
  const bgWs = it => ({url:"wss://ws.bitget.com/v2/ws/public", key:(s, n) => it + "|candle" + BGB[n] + "|" + s,
    subs:(keys, op) => [JSON.stringify({op:op === "add" ? "subscribe" : "unsubscribe", args:keys.map(k => { const [instType, channel, instId] = k.split("|"); return {instType, channel, instId}; })})],
    parse:m => { if (!m.arg || !m.data || !m.data.length || m.action == null) return []; const d = m.data[m.data.length - 1]; return [[m.arg.instType + "|" + m.arg.channel + "|" + m.arg.instId, {t:+d[0], o:num(d[1]), h:num(d[2]), l:num(d[3]), c:num(d[4]), v:num(d[5])}]]; },
    ping:{msg:"ping", ms:20000}});
  const WS_EXTRA = {
    ok:okWs, oks:okWs, bg:bgWs("USDT-FUTURES"), bgs:bgWs("SPOT"),
    bx:{url:"wss://open-api-swap.bingx.com/swap-market", bin:"gzip", key:(s, n) => s + "@kline_" + BXB[n],
      subs:(keys, op) => keys.map(k => JSON.stringify({id:"s" + Date.now() + Math.random(), reqType:op === "add" ? "sub" : "unsub", dataType:k})),
      reply:m => (m === "Ping" ? "Pong" : null),
      parse:m => { if (!m.dataType || !m.data || !m.data.length) return []; const d = m.data[m.data.length - 1]; return [[m.dataType, {t:+d.T, o:num(d.o), h:num(d.h), l:num(d.l), c:num(d.c), v:num(d.v)}]]; }},
    hl:{url:"wss://api.hyperliquid.xyz/ws", key:(s, n) => s + "|" + HLB[n],
      subs:(keys, op) => keys.map(k => { const [coin, interval] = k.split("|"); return JSON.stringify({method:op === "add" ? "subscribe" : "unsubscribe", subscription:{type:"candle", coin, interval}}); }),
      parse:m => { if (m.channel !== "candle" || !m.data) return []; const d = m.data; return [[d.s + "|" + d.i, {t:+d.t, o:num(d.o), h:num(d.h), l:num(d.l), c:num(d.c), v:num(d.v)}]]; },
      ping:{msg:'{"method":"ping"}', ms:30000}},
    /* Coinbase: o canal de velas público é só de 5 min; o "ticker" dá o preço na hora e a vela é montada aqui */
    cb:{url:"wss://advanced-trade-ws.coinbase.com", full:false, tick:true, key:(s) => s,
      subs:(keys, op) => [JSON.stringify({type:op === "add" ? "subscribe" : "unsubscribe", product_ids:keys, channel:"ticker"})],
      parse:m => { if (m.channel !== "ticker" || !Array.isArray(m.events)) return []; const out = [], ts = Date.parse(m.timestamp) || Date.now();
        m.events.forEach(e => (e.tickers || []).forEach(x => out.push([x.product_id, {tick:num(x.price), ts}]))); return out; },
      reply:null},
    dcs:dcWs("spot"),
    /* Binance US: mesmo formato da Binance */
    bu:{url:"wss://stream.binance.us:9443/stream", key:(s, n) => s.toLowerCase() + "@kline_" + AS[n],
      subs:(keys, op) => [JSON.stringify({method:op === "add" ? "SUBSCRIBE" : "UNSUBSCRIBE", params:keys, id:Date.now() % 1e9})],
      parse:m => { const k = m && m.data && m.data.k; return k ? [[m.stream, {t:+k.t, o:num(k.o), h:num(k.h), l:num(k.l), c:num(k.c), v:num(k.v)}]] : []; }},
    /* Yahoo: cotação em protobuf (base64). Só o pregão regular (campo 7 = 1), como no histórico. Com o mercado fechado não chega nada */
    yh:{url:"wss://streamer.finance.yahoo.com/?version=2", tick:true, quiet:true, key:s => s,
      subs:(keys, op) => [JSON.stringify({[op === "add" ? "subscribe" : "unsubscribe"]:keys})],
      parse:m => { if (!m || m.type !== "pricing" || !m.message) return []; const b = Uint8Array.from(atob(m.message), c => c.charCodeAt(0)), o = pbuf(b), px = o[2] && o[2][0], z = o[3] && o[3][0];
        return o[7] && o[7][0] === 1 && isFinite(px) ? [[pbs(o, 1), {tick:+px.toPrecision(7), ts:z ? Math.floor(z / 2) : Date.now()}]] : []; },
      ping:{msg:keys => JSON.stringify({subscribe:keys}), ms:30000}},
    /* Polymarket: meio entre a melhor compra e a melhor venda, em centavos (como o histórico do app) */
    pm:{url:"wss://ws-subscriptions-clob.polymarket.com/ws/market", tick:true, quiet:true, key:s => s,
      subs:(keys, op, st) => { const f = !st.on && op === "add"; if (f) st.on = 1; return [JSON.stringify(f ? {assets_ids:keys, type:"market"} : {assets_ids:keys, operation:op === "add" ? "subscribe" : "unsubscribe"})]; },
      parse:m => { const out = [], mid = (id, b, a, ts) => { if (b > 0 && a > 0) out.push([id, {tick:+((b + a) * 50).toFixed(4), ts:+ts || Date.now()}]); };
        (Array.isArray(m) ? m : [m]).forEach(x => { if (!x) return;
          if (x.bids && x.asks && x.asset_id) mid(x.asset_id, Math.max(0, ...x.bids.map(y => +y.price)), x.asks.length ? Math.min(...x.asks.map(y => +y.price)) : 0, x.timestamp);
          (x.price_changes || []).forEach(y => mid(y.asset_id, +y.best_bid, +y.best_ask, x.timestamp)); }); return out; },
      ping:{msg:"PING", ms:10000}}
  };

  /* -------- 0.46.0: todas as outras corretoras do CCXT (MIT) --------
     Símbolo do app: CODIGO:BASECOTACAO(.P), com CODIGO = id do CCXT em maiúsculas (HTX:BTCUSDT, PHEMEX:BTCUSDT.P…).
     Histórico pelo REST do CCXT; tempo real pelo CCXT Pro (WebSocket: velas, senão negócios/ticker) e, sem WebSocket,
     consulta curta. O host (app ou servidor) entrega a biblioteca com useCcxt(). As corretoras com especificação
     própria acima (e Binance, Bybit, Bitget, OKX, Coinbase e Hyperliquid, tratadas pelo app) não passam por aqui. */
  /*CX_LIST*/const CX = {"alpaca":"Alpaca","apex":"Apex","aster":"Aster","backpack":"Backpack","bequant":"Bequant","bigone":"BigONE","binance":"Binance","binancecoinm":"Binance COIN-M","binanceus":"Binance US","binanceusdm":"Binance USDⓈ-M","bingx":"BingX","bit2c":"Bit2C","bit2me":"Bit2Me","bitbank":"bitbank","bitbns":"Bitbns","bitfinex":"Bitfinex","bitflyer":"bitFlyer","bitget":"Bitget","bithumb":"Bithumb","bitopro":"BitoPro","bitrue":"Bitrue","bitso":"Bitso","bitstamp":"Bitstamp","bitteam":"BIT.TEAM","bittrade":"BitTrade","bitvavo":"Bitvavo","blockchaincom":"Blockchain.com","blofin":"BloFin","btcbox":"BtcBox","btcmarkets":"BTC Markets","btcturk":"BTCTurk","btse":"BTSE","bullish":"Bullish","bybit":"Bybit","bybiteu":"Bybit EU","bybitid":"Bybit Indonesia","cex":"CEX.IO","coinbase":"Coinbase Advanced","coinbaseexchange":"Coinbase Exchange","coinbaseinternational":"Coinbase International","coincheck":"Coincheck","coinmate":"CoinMate","coinone":"CoinOne","coinsph":"Coins.ph","coinspot":"CoinSpot","cryptocom":"Crypto.com","cryptomus":"Cryptomus","deepcoin":"DeepCoin","delta":"Delta Exchange","deribit":"Deribit","derive":"Derive","digifinex":"DigiFinex","dydx":"dYdX","extended":"Extended","fmfwio":"FMFW.io","foxbit":"Foxbit","gate":"Gate","gateeu":"Gate EU","gemini":"Gemini","grvt":"GRVT","hashkey":"HashKey Global","hibachi":"Hibachi","hitbtc":"HitBTC","hollaex":"HollaEx","htx":"HTX","hyperliquid":"Hyperliquid","independentreserve":"Independent Reserve","indodax":"INDODAX","interactivebrokers":"Interactive Brokers","kraken":"Kraken","krakenfutures":"Kraken Futures","kucoin":"KuCoin","kucoinfutures":"KuCoin Futures","latoken":"Latoken","lbank":"LBank","lighter":"Lighter","luno":"Luno","mercado":"Mercado Bitcoin","mexc":"MEXC Global","modetrade":"Mode Trade","mudrex":"Mudrex","myokx":"MyOKX (EEA)","nado":"Nado","ndax":"NDAX","okx":"OKX","okxus":"OKX (US)","onetrading":"One Trading","p2b":"p2b","pacifica":"Pacifica","paradex":"Paradex","paymium":"Paymium","phemex":"Phemex","poloniex":"Poloniex","polymarket":"Polymarket","revolutx":"Revolut X","tokocrypto":"Tokocrypto","toobit":"Toobit","upbit":"Upbit","weex":"Weex","whitebit":"WhiteBit","woo":"WOO X","woofipro":"WOOFI PRO","xt":"XT","zaif":"Zaif","zebpay":"Zebpay"};/*CX_LIST_END*/
  const CX_SKIP = new Set(["binance", "binanceusdm", "binancecoinm", "binanceus", "bybit", "bitget", "okx", "okxus", "coinbase", "coinbaseexchange", "coinbaseadvanced", "coinbaseinternational", "hyperliquid"]);
  const CX_TF = {"1":"1m", "3":"3m", "5":"5m", "15":"15m", "30":"30m", "60":"1h", "120":"2h", "240":"4h", "360":"6h", "480":"8h", "720":"12h", "D":"1d", "W":"1w"};
  let cxLoad = null, cxFetch = null;
  const cxEx = new Map();
  function useCcxt(load, fetchImpl){ cxLoad = load; cxFetch = fetchImpl || null; cxEx.clear(); }
  function cxGet(id, perp){
    const k = id + (perp ? ":p" : ":s");
    if (!cxEx.has(k)) cxEx.set(k, (async () => {
      if (!cxLoad) throw new Error("CCXT indisponível");
      const L = await cxLoad(), C = L && L[id]; if (!C) throw new Error("corretora sem suporte: " + id);
      const ex = new C({enableRateLimit:true, options:{defaultType:perp ? "swap" : "spot"}}); if (cxFetch) ex.fetchImplementation = cxFetch;
      await ex.loadMarkets(); return ex;
    })().catch(e => { cxEx.delete(k); throw e; }));
    return cxEx.get(k);
  }
  function cxMarket(ex, core, perp){
    const p = pair(core), mk = ex.markets || {}; if (!p) return null; const [b, q] = p;
    return perp ? (mk[b + "/" + q + ":" + q] || Object.values(mk).find(m => m.swap && m.base === b && m.quote === q) || null) : (mk[b + "/" + q] || null);
  }
  const cxParse = s => { const [id, raw] = String(s).split("|"), perp = /\.P$/.test(raw); return {id, perp, core:raw.replace(/\.P$/, "")}; };
  /* tempo pedido que a corretora não tem: o maior tempo menor que divide o pedido, agregado aqui */
  function cxTf(ex, nat){ if (ex.timeframes && ex.timeframes[CX_TF[nat]]) return {tf:CX_TF[nat], agg:false};
    const want = SEC[nat]; const ok = Object.keys(CX_TF).filter(n => SEC[n] && want % SEC[n] === 0 && SEC[n] < want && ex.timeframes && ex.timeframes[CX_TF[n]]).sort((a, b) => SEC[b] - SEC[a])[0];
    if (!ok) throw new Error("tempo gráfico indisponível nesta corretora"); return {tf:CX_TF[ok], agg:true}; }
  function aggregate(rows, nat){ const m = new Map(); rows.forEach(r => { const t = bucket(nat, r.t), c = m.get(t);
    if (!c) m.set(t, {t, o:r.o, h:r.h, l:r.l, c:r.c, v:r.v || 0}); else { c.h = Math.max(c.h, r.h); c.l = Math.min(c.l, r.l); c.c = r.c; c.v += r.v || 0; } }); return [...m.values()]; }
  async function cxBars(s, nat, lim){
    const {id, perp, core} = cxParse(s), ex = await cxGet(id, perp), m = cxMarket(ex, core, perp); if (!m) throw new Error("ativo não encontrado na corretora");
    const {tf, agg} = cxTf(ex, nat), mult = agg ? Math.ceil(SEC[nat] / (ex.parseTimeframe(tf))) : 1;
    const raw = await ex.fetchOHLCV(m.symbol, tf, undefined, Math.min(1000, (lim || 500) * mult));
    const rows = (raw || []).map(k => ({t:+k[0], o:num(k[1]), h:num(k[2]), l:num(k[3]), c:num(k[4]), v:num(k[5])}));
    return clean(agg ? aggregate(rows, nat) : rows);
  }
  /* lista de ativos de uma corretora (para a busca) */
  async function cxList(id){ const out = [];
    for (const perp of [false, true]){ try { const ex = await cxGet(id, perp); Object.values(ex.markets || {}).forEach(m => { if (!m.active && m.active !== undefined) return;
      if (perp ? (m.swap && m.linear !== false) : m.spot) out.push(id.toUpperCase() + ":" + m.base + m.quote + (perp ? ".P" : "")); }); } catch(e) {} }
    return [...new Set(out)]; }
  S.cx = {code:"__CCXT", name:"CCXT", nat:["W", "D", "720", "480", "360", "240", "120", "60", "30", "15", "5", "3", "1"], cx:true, sym:() => null};

  /* -------- símbolo do app → fonte -------- */
  const BY_CODE = {};
  Object.keys(S).forEach(src => { const sp = S[src]; [sp.code].concat(sp.alias || []).forEach(c => (BY_CODE[c] = BY_CODE[c] || []).push(src)); });
  function feedOf(sym){
    const i = String(sym || "").indexOf(":"); if (i < 0) return null;
    const ex = sym.slice(0, i).toUpperCase(), raw = sym.slice(i + 1), list = BY_CODE[ex];
    if (!list){ const id = ex.toLowerCase(), T0 = raw.toUpperCase(), perp0 = /\.P$|PERP$/.test(T0);
      if (!CX[id] || CX_SKIP.has(id) || (id === "bingx" && perp0)) return null;
      const core0 = T0.replace(/\.P$/, "").replace(/PERP$/, ""); return pair(core0) ? {src:"cx", s:id + "|" + core0 + (perp0 ? ".P" : "")} : null; }
    const T = raw.toUpperCase(), perp = /\.P$|PERP$/.test(T), core = T.replace(/\.P$/, "").replace(/PERP$/, "");
    for (const src of list){ const sp = S[src]; if (perp ? sp.spot && !sp.perp && src !== "cr" && src !== "dc" : sp.perp && !sp.spot) continue;
      const s = sp.sym(core, perp, raw.replace(/\.P$/i, "")); if (s) return {src, s}; }
    return null;
  }
  function nativeFor(src, tf){
    const sp = S[src]; if (!sp) return null; if (sp.nat.includes(tf)) return tf; const want = SEC[tf]; if (!want) return null;
    const ok = sp.nat.filter(n => SEC[n] && want % SEC[n] === 0 && SEC[n] < want); return ok.sort((a, b) => SEC[b] - SEC[a])[0] || null;
  }
  /* histórico: lim = quantas velas (as últimas) */
  async function bars(fetchJSON, src, s, nat, lim){
    if (src === "cx") return cxBars(s, nat, lim);
    const sp = S[src]; if (!sp || !sp.nat.includes(nat)) throw new Error("tempo gráfico indisponível nesta fonte");
    const rq = sp.rest(s, nat, lim || 500); return clean(sp.rows(await fetchJSON(rq.url, rq)));
  }
  ["mx", "bfx"].forEach(k => [1, 2, 3].forEach(i => { WS_EXTRA[k + i] = S[k].ws; }));
  function wsSpec(src){ return (S[src] && S[src].ws) || WS_EXTRA[src] || null; }
  /* chega por cotação (a vela é montada aqui) ou já vem a vela pronta? */
  function isTick(src, nat){ if (S[src] && S[src].live) return true; const sp = wsSpec(src); return !!sp && (typeof sp.tick === "function" ? sp.tick(nat) : !!sp.tick); }

  /* -------- Hub de tempo real (o mesmo no app e no servidor) --------
     env = {WebSocket, fetchJSON(url, opts), inflate(data, kind) → texto, log?}
     sub(src, s, nat, cb) → cancelar. cb recebe a vela {t,o,h,l,c,v}. Sem WebSocket: consulta periódica. */
  function Hub(env){
    const H = {}, polls = new Map();
    function hub(src){
      if (H[src]) return H[src];
      const h = H[src] = {subs:new Map(), wires:new Map(), bars:new Map(), lastT:new Map(), ws:null, open:false, pendAdd:new Set(), pendDel:new Set(), timer:0, ping:0, st:{}, retry:0, last:0, dog:0};
      connect(src); return h;
    }
    async function connect(src){
      const h = H[src], sp = wsSpec(src); let url = sp.url, pingMs = sp.ping && sp.ping.ms;
      try { if (sp.token){ const j = await env.fetchJSON(sp.token.url, {method:sp.token.method || "POST"}); const u = sp.url(j); url = u.url; if (u.ping) pingMs = Math.min(pingMs || 1e9, u.ping); } }
      catch(e){ return retry(src); }
      let ws; try { ws = new env.WebSocket(url); } catch(e){ return retry(src); }
      h.ws = ws; h.open = false; h.st = {};
      if ("binaryType" in ws) try { ws.binaryType = "arraybuffer"; } catch(e) {}
      ws.onopen = () => { h.open = true; h.retry = 0; h.last = Date.now(); const all = [...h.wires.keys()]; h.pendAdd.clear(); h.pendDel.clear();
        setTimeout(() => { if (h.ws === ws && all.length) send(src, "add", all); }, sp.open || 0);
        clearInterval(h.ping); if (sp.ping) h.ping = setInterval(() => { if (ws.readyState === 1) try { ws.send(typeof sp.ping.msg === "function" ? sp.ping.msg([...h.wires.keys()]) : sp.ping.msg); } catch(e) {} }, pingMs || 20000);
        clearInterval(h.dog); h.dog = setInterval(() => { if (h.subs.size && Date.now() - h.last > (sp.quiet ? 900000 : 90000)) try { ws.close(); } catch(e) {} }, 30000); };
      ws.onmessage = async e => {
        let t = e.data;
        const raw = typeof t !== "string" && sp.bin === "raw";
        if (raw){ if (typeof t.arrayBuffer === "function") t = await t.arrayBuffer(); t = t instanceof ArrayBuffer ? new Uint8Array(t) : new Uint8Array(t.buffer, t.byteOffset, t.byteLength); }
        else if (typeof t !== "string"){ try { t = await env.inflate(t, sp.bin || "text"); } catch(err){ return; } }
        h.last = Date.now();
        if (sp.reply){ let r = sp.reply(t); if (r == null && t[0] === "{"){ try { r = sp.reply(JSON.parse(t)); } catch(x) {} } if (r){ try { ws.send(r); } catch(x) {} return; } }
        if (t === "pong" || t === "ping" || t === "PONG") return;
        let m; if (raw) m = t; else try { m = JSON.parse(t); } catch(err){ return; }
        let out; try { out = sp.parse(m, h.st, src); } catch(err){ return; }
        /* só a vela mais nova de cada mensagem, nunca uma anterior à última enviada (fotos iniciais trazem o histórico) */
        const best = new Map(); out.forEach(([k, b]) => { const p = best.get(k); if (!p || b.tick != null || (b.t >= p.t)) best.set(k, b); });
        /* uma cotação serve a todos os tempos gráficos do ativo, cada um com a sua vela */
        best.forEach((b, w) => (h.wires.get(w) || []).forEach(k => { const set = h.subs.get(k); if (!set) return; const bar = b.tick != null ? tickBar(h, k, b) : b; if (!bar || !isFinite(bar.c) || !isFinite(bar.t)) return;
          const lt = h.lastT.get(k); if (lt != null && bar.t < lt) return; h.lastT.set(k, bar.t); set.forEach(cb => { try { cb(bar); } catch(x) {} }); }));
      };
      ws.onclose = () => { clearInterval(h.ping); clearInterval(h.dog); if (h.ws !== ws) return; h.ws = null; h.open = false; if (h.subs.size) retry(src); };
      ws.onerror = () => {};
    }
    function retry(src){ const h = H[src]; const w = Math.min(60000, 2000 * 2 ** h.retry++); setTimeout(() => { if (!h.ws && h.subs.size) connect(src); }, w); }
    /* negócio/ticker → vela do tempo nativo (semeada pela última vela do histórico) */
    function tickBar(h, k, b){
      const info = h.bars.get(k); if (!info || !info.nat) return null;
      const t = bucket(info.nat, b.ts || Date.now()), cur = info.bar;
      if (!cur || t > cur.t) info.bar = {t, o:cur && t === cur.t ? cur.o : b.tick, h:b.tick, l:b.tick, c:b.tick, v:0};
      else if (t === cur.t){ cur.h = Math.max(cur.h, b.tick); cur.l = Math.min(cur.l, b.tick); cur.c = b.tick; }
      return info.bar && Object.assign({}, info.bar, {px:b.tick, ts:b.ts || Date.now()});
    }
    function send(src, op, keys){
      const h = H[src], sp = wsSpec(src); if (!h.ws || !h.open || !keys.length) return;
      const list = sp.full ? [...h.wires.keys()] : keys;
      if (sp.full && op === "del" && !list.length) return;
      (sp.subs(list, sp.full ? "add" : op, h.st) || []).forEach(m => { try { h.ws.send(m); } catch(e) {} });
    }
    function flush(src){ const h = H[src]; h.timer = 0; const a = [...h.pendAdd], d = [...h.pendDel]; h.pendAdd.clear(); h.pendDel.clear(); if (d.length) send(src, "del", d); if (a.length) send(src, "add", a); }
    function schedule(src){ const h = H[src]; if (!h.timer) h.timer = setTimeout(() => flush(src), 150); }
    /* preço de agora por consulta curta e agrupada (DEX): a vela é montada aqui, a partir da última do histórico */
    const liveG = new Map();
    function liveSub(src, s, nat, cb){
      const L = S[src].live(), g = L.group(s), gk = L.every + "|" + g; let x = liveG.get(gk);
      if (!x){ x = {m:new Map(), busy:false}; liveG.set(gk, x);
        x.timer = setInterval(async () => { if (x.busy) return; x.busy = true;
          try { const all = [...new Map([...x.m.values()].map(e => [L.id(e.s), e.s])).values()];
            for (let i = 0; i < all.length; i += 30){ const got = new Map(L.parse(await env.fetchJSON(L.url(g, all.slice(i, i + 30)))));
              x.m.forEach(e => { const b0 = e.info.bar, px = b0 && dexSide(got.get(L.id(e.s)), b0.c); if (!px) return; const h = {bars:new Map([["k", e.info]])}, bar = tickBar(h, "k", {tick:px, ts:Date.now()}); if (bar) e.cbs.forEach(c => { try { c(bar); } catch(z) {} }); }); } } catch(e) {}
          x.busy = false; }, L.every); }
      const k = s + "|" + nat; let e = x.m.get(k);
      if (!e){ e = {s, cbs:new Set(), info:{nat, bar:null}}; x.m.set(k, e);
        e.off = poll(src, s, nat, bar => { const c = e.info.bar; if (!c || bar.t > c.t) e.info.bar = Object.assign({}, bar); else if (bar.t === c.t) e.info.bar = Object.assign({}, bar, {h:Math.max(bar.h, c.h), l:Math.min(bar.l, c.l), c:c.c}); else { e.cbs.forEach(f => f(bar)); return; } e.cbs.forEach(f => { try { f(Object.assign({}, e.info.bar)); } catch(z) {} }); }); }
      e.cbs.add(cb);
      return () => { e.cbs.delete(cb); if (e.cbs.size) return; e.off(); x.m.delete(k); if (!x.m.size){ clearInterval(x.timer); liveG.delete(gk); } };
    }
    function poll(src, s, nat, cb){
      const sp = S[src], k = src + "|" + s + "|" + nat; let p = polls.get(k);
      if (!p){ p = {cbs:new Set(), busy:false}; polls.set(k, p);
        const run = async () => { if (p.busy) return; p.busy = true; try { const b = await bars(env.fetchJSON, src, s, nat, 3); b.slice(-2).forEach(bar => p.cbs.forEach(c => { try { c(bar); } catch(x) {} })); } catch(e) {} p.busy = false; };
        p.timer = setInterval(run, (sp && sp.poll) || 3000); run(); }
      p.cbs.add(cb);
      return () => { p.cbs.delete(cb); if (!p.cbs.size){ clearInterval(p.timer); polls.delete(k); } };
    }
    /* CCXT: velas pelo WebSocket (watchOHLCV); senão negócios/ticker montando a vela; senão consulta a cada 4 s */
    const cxSubs = new Map();
    function cxSub(s, nat, cb){
      const k = s + "|" + nat; let p = cxSubs.get(k);
      if (!p){ p = {cbs:new Set(), stop:false}; cxSubs.set(k, p);
        const emit = bar => { if (bar && isFinite(bar.c) && isFinite(bar.t) && (!p.lastT || bar.t >= p.lastT)){ p.lastT = bar.t; p.cbs.forEach(c => { try { c(bar); } catch(x) {} }); } };
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        (async () => {
          let ex, m, sel; const {id, perp, core} = cxParse(s);
          for (let i = 0; !p.stop && !m; i++){ try { ex = await cxGet(id, perp); m = cxMarket(ex, core, perp); sel = cxTf(ex, nat); if (!m) return; } catch(e){ await sleep(Math.min(60000, 3000 * 2 ** i)); } }
          if (!m || p.stop) return; p.ex = ex; p.m = m; p.sel = sel;
          if (ex.has && ex.has.watchOHLCV && !sel.agg){
            while (!p.stop){ try { const rows = await ex.watchOHLCV(m.symbol, sel.tf); const r = rows && rows[rows.length - 1];
                if (r) emit({t:+r[0], o:num(r[1]), h:num(r[2]), l:num(r[3]), c:num(r[4]), v:num(r[5])}); } catch(e){ if (p.stop) return; await sleep(3000); } }
            return; }
          if (ex.has && (ex.has.watchTrades || ex.has.watchTicker)){
            try { const b = await cxBars(s, nat, 2); p.bar = b[b.length - 1] ? Object.assign({}, b[b.length - 1]) : null; if (p.bar) emit(Object.assign({}, p.bar)); } catch(e) {}
            const tick = (px, ts) => { if (!isFinite(px)) return; const t = bucket(nat, ts || Date.now()), c = p.bar;
              if (!c || t > c.t) p.bar = {t, o:c && t === c.t ? c.o : px, h:px, l:px, c:px, v:0}; else if (t === c.t){ c.h = Math.max(c.h, px); c.l = Math.min(c.l, px); c.c = px; }
              emit(Object.assign({}, p.bar)); };
            while (!p.stop){ try {
                if (ex.has.watchTrades){ const tr = await ex.watchTrades(m.symbol); (tr || []).slice(-20).forEach(x => tick(num(x.price), +x.timestamp)); }
                else { const tk = await ex.watchTicker(m.symbol); tick(num(tk.last != null ? tk.last : tk.close), +tk.timestamp); }
              } catch(e){ if (p.stop) return; await sleep(3000); } }
            return; }
          while (!p.stop){ try { (await cxBars(s, nat, 3)).slice(-2).forEach(emit); } catch(e) {} await sleep(4000); }
        })();
      }
      p.cbs.add(cb);
      return () => { p.cbs.delete(cb); if (!p.cbs.size){ p.stop = true; cxSubs.delete(k);
        try { if (p.ex && p.m){ if (p.ex.has.watchOHLCV && p.ex.unWatchOHLCV) p.ex.unWatchOHLCV(p.m.symbol, p.sel.tf).catch(() => {}); if (p.ex.has.watchTrades && p.ex.unWatchTrades) p.ex.unWatchTrades(p.m.symbol).catch(() => {}); } } catch(e) {} } };
    }
    return {
      has:src => !!(S[src] || WS_EXTRA[src]),
      live:src => src === "cx" || !!wsSpec(src) || !!(S[src] && S[src].live),
      sub(src, s, nat, cb){
        if (src === "cx") return cxSub(s, nat, cb);
        if (S[src] && S[src].live) return liveSub(src, s, nat, cb);
        const sp = wsSpec(src);
        if (!sp || (sp.token && env.noPost)) return S[src] ? poll(src, s, nat, cb) : () => {};
        if (sp.route) src = sp.route(s);
        const tick = isTick(src, nat), h = hub(src), w = sp.key(s, nat), k = tick ? w + "~" + nat : w;
        if (tick && !h.bars.has(k)){ const info = {nat, bar:null}; h.bars.set(k, info);
          if (S[src] && S[src].nat.includes(nat)) bars(env.fetchJSON, src, s, nat, 2).then(b => { const l = b[b.length - 1]; if (l && (!info.bar || info.bar.t <= l.t)) info.bar = Object.assign({}, l); }).catch(() => {}); }
        if (!h.subs.has(k)){ h.subs.set(k, new Set()); let ks = h.wires.get(w); if (!ks){ h.wires.set(w, ks = new Set()); h.pendDel.delete(w); h.pendAdd.add(w); schedule(src); } ks.add(k); }
        h.subs.get(k).add(cb);
        return () => { const set = h.subs.get(k); if (!set) return; set.delete(cb);
          if (!set.size){ h.subs.delete(k); h.bars.delete(k); h.lastT.delete(k); const ks = h.wires.get(w); if (ks){ ks.delete(k); if (!ks.size){ h.wires.delete(w); h.pendAdd.delete(w); h.pendDel.add(w); schedule(src); } } } };
      },
      close(){ liveG.forEach(x => clearInterval(x.timer)); liveG.clear(); cxSubs.forEach(p => { p.stop = true; p.cbs.clear(); }); cxSubs.clear(); Object.values(H).forEach(h => { h.subs.clear(); clearInterval(h.ping); clearInterval(h.dog); const w = h.ws; h.ws = null; try { w && w.close(); } catch(e) {} }); polls.forEach(p => clearInterval(p.timer)); polls.clear(); }
    };
  }

  return {SPEC:S, WS_EXTRA, SEC, feedOf, nativeFor, bars, Hub, tickApply, yhFix, dexSide, isTick, wsSpec, dexSearch, clean, bucket, useCcxt, cxList, CX, CX_SKIP,
    srcs:Object.keys(S), names:Object.fromEntries(Object.keys(S).map(k => [k, S[k].name])), codes:Object.fromEntries(Object.keys(S).map(k => [S[k].code, S[k].name]))};
});
