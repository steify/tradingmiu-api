//! As fontes de preço dos alertas, com as mesmas regras de src/alerts/sources.ts e exchanges.js: símbolo do app → símbolo da fonte,
//! endereço e leitura do histórico, assinatura e leitura do canal ao vivo.
//! As corretoras do CCXT ("cx") ficam só no Node: a biblioteca é JavaScript.
use crate::calc::{bucket, Bar, TFS};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashMap}, sync::atomic::{AtomicU64, Ordering::Relaxed}};

pub type Src = &'static str;
const ALL: &[&str] = &["1", "3", "5", "15", "30", "60", "120", "240", "360", "480", "720", "D", "W"];
const NO8: &[&str] = &["1", "3", "5", "15", "30", "60", "120", "240", "360", "720", "D", "W"];
const NO28: &[&str] = &["1", "3", "5", "15", "30", "60", "240", "360", "720", "D", "W"];
const DEXT: &[&str] = &["1", "5", "15", "60", "240", "720", "D"];
/// tempos gráficos que cada fonte tem prontos (os outros são montados juntando velas menores)
const NAT: &[(Src, &[&str])] = &[("bf", ALL), ("bs", ALL), ("bu", ALL), ("yl", NO8), ("ys", NO8), ("ok", NO8), ("oks", NO8), ("bg", NO28), ("bgs", NO28), ("bx", ALL),
    ("cb", &["1", "5", "15", "30", "60", "120", "360", "D"]), ("hl", &["1", "3", "5", "15", "30", "60", "120", "240", "480", "720", "D", "W"]), ("yh", &["1", "5", "15", "30", "60", "D", "W"]), ("pm", &["1", "5", "15", "60", "D"]), ("ks", &["1", "60", "D"]), ("bc", &["D"]), ("fg", &["D"]),
    ("up", &["1", "3", "5", "15", "30", "60", "240", "D", "W"]), ("gt", &["1", "5", "15", "30", "60", "240", "480", "D", "W"]), ("gtf", &["1", "5", "15", "30", "60", "240", "480", "D"]), ("kc", ALL), ("mx", &["1", "5", "15", "30", "60", "240", "D", "W"]), ("mxf", &["1", "5", "15", "30", "60", "240", "480", "D", "W"]),
    ("ht", &["1", "5", "15", "30", "60", "240", "D", "W"]), ("cr", &["1", "5", "15", "30", "60", "120", "240", "720", "D", "W"]), ("bfx", &["1", "5", "15", "30", "60", "360", "720", "D", "W"]), ("kr", &["1", "5", "15", "30", "60", "240", "D", "W"]), ("gm", &["1", "5", "15", "30", "60", "360", "D"]),
    ("dc", &["1", "5", "15", "30", "60", "240", "720", "D", "W"]), ("pl", &["1", "5", "15", "30", "60", "120", "240", "360", "720", "D", "W"]), ("fx", &["1", "5", "15", "30", "60", "120", "240", "360", "720", "D", "W"]), ("mb", &["1", "15", "60", "D", "W"]), ("xt", ALL), ("db", &["1", "3", "5", "15", "30", "60", "120", "360", "720", "D"]),
    ("ast", ALL), ("px", &["1", "5", "15", "30", "60", "120", "240", "D", "W"]), ("pcs", DEXT), ("uni", DEXT), ("met", DEXT)];
pub fn src_of(s: &str) -> Option<Src> { NAT.iter().find(|x| x.0 == s).map(|x| x.0) }
fn nat(src: &str) -> &'static [&'static str] { NAT.iter().find(|x| x.0 == src).map_or(&[], |x| x.1) }
pub fn secs(tf: &str) -> i64 { TFS.iter().find(|t| t.0 == tf).map_or(60, |t| t.1) }
fn std_tf(tf: &str) -> &'static str { TFS.iter().find(|t| t.0 == tf).map_or("", |t| t.2) }
/// maior tempo pronto da fonte que divide o pedido (2h na Bitget = 2 × 1h)
pub fn native_for(src: &str, tf: &str) -> Option<&'static str> { let n = nat(src); n.iter().find(|x| **x == tf).or_else(|| n.iter().filter(|x| secs(tf) % secs(x) == 0 && secs(x) < secs(tf)).max_by_key(|x| secs(x))).copied() }

/* ---------- símbolo do app → fonte ---------- */
fn split<'a>(core: &'a str, q: &[&str]) -> Option<(&'a str, &'a str)> { q.iter().find(|q| core.len() > q.len() && core.ends_with(**q)).map(|q| core.split_at(core.len() - q.len())) }
const Q1: &[&str] = &["USDT", "USDC", "FDUSD", "BUSD", "USD", "EUR", "BRL", "BTC", "ETH"];
const Q2: &[&str] = &["USDT", "USDC", "FDUSD", "USD1", "BUSD", "TUSD", "USD", "EUR", "BRL", "KRW", "BTC", "ETH", "BNB", "TRY"];
fn an(s: &str, a: usize, b: usize) -> bool { (a..=b).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()) }
fn yahoo(ex: &str, t: &str) -> Option<String> {
    let up = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_uppercase()); let dig = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit());
    match ex { "YAHOO" => Some(t.into()), "FX" | "FX_IDC" | "OANDA" | "FOREXCOM" | "SAXO" | "PEPPERSTONE" | "ICMARKETS" | "FXCM" | "CAPITALCOM" if t.len() == 6 && up(t) => Some(format!("{t}=X")),
        "NASDAQ" | "NYSE" | "AMEX" | "CBOE" | "ARCA" | "NYSEARCA" | "BATS" | "OTC" => { let (a, b) = t.split_once('.').map_or((t, None), |x| (x.0, Some(x.1))); (up(a) && a.len() <= 5 && b.is_none_or(|b| up(b) && b.len() == 1)).then(|| t.replacen('.', "-", 1)) }
        "BMFBOVESPA" if (5..=6).contains(&t.len()) && t.is_ascii() && up(&t[..4]) && dig(&t[4..]) => Some(format!("{t}.SA")), "HKEX" if t.len() <= 5 && dig(t) => Some(format!("{t:0>4}.HK")), _ => None }
}
const DEX_NETS: &[(&str, &str, &str, &[&str])] = &[("PANCAKESWAP", "pcs", "bsc", &["bsc", "eth", "base", "arbitrum", "zksync", "linea", "opbnb", "solana"]), ("UNISWAP", "uni", "eth", &["eth", "base", "arbitrum", "optimism", "polygon_pos", "bsc", "avax", "unichain", "zora", "blast", "celo", "world-chain"]), ("METEORA", "met", "solana", &["solana"])];
fn safe(s: &str) -> bool { (1..=100).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || b":._=^@/-".contains(&c)) }
fn prime(c: &str) -> Option<String> {
    if ["AAPL", "TSLA", "NVDA", "AMZN", "MSFT", "META", "GOOGL", "NFLX", "AMD", "COIN", "MSTR", "US500", "USTEC", "US30", "UK100", "BRENT", "DE40", "FRA40", "EU50", "AUS200", "HK50"].contains(&c) { return Some(c.into()); }
    if ["XAUUSD", "XAGUSD", "XPTUSD", "XPDUSD"].contains(&c) { return Some(format!("{}/USD", &c[..3])); }
    for q in ["USDT", "USDC", "USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD", "BTC"] { if c.len() > q.len() + 1 && c.ends_with(q) && an(&c[..c.len() - q.len()], 2, 12) && (q != "USD" || c.len() <= 10) { return Some(format!("{}/{q}", &c[..c.len() - q.len()])); } }
    an(c, 2, 12).then(|| c.into())
}
/// None = símbolo desconhecido ou corretora do CCXT (fica no Node)
pub fn feed_of(sym: &str, h: Option<&Value>) -> Option<(Src, String)> {
    if let Some(h) = h { if let (Some(a), Some(s)) = (h["src"].as_str(), h["s"].as_str()) { if safe(s) { if a == "cx" { return None; } if let Some(a) = src_of(a) { return Some((a, s.into())); } } } }
    let s = sym.trim(); let ok = |a: Src, s: &str| Some((a, s.to_string()));
    match s { "TVC:GOLD" | "OANDA:XAUUSD" => return ok("bf", "XAUUSDT"), "TVC:SILVER" | "OANDA:XAGUSD" => return ok("bf", "XAGUSDT"), "SP:SPX" | "FX:SPX500" | "OANDA:SPX500USD" => return ok("hl", "xyz:SP500"), "OANDA:NAS100USD" | "NASDAQ:NDX" => return ok("hl", "xyz:XYZ100"), "TVC:UKOIL" => return ok("hl", "xyz:BRENTOIL"), "TVC:USOIL" => return ok("hl", "xyz:CL"), "BMFBOVESPA:IBOV" => return ok("hl", "xyz:IBOV"), "TVC:VIX" => return ok("hl", "xyz:VIX"),
        "TVC:DXY" => return ok("yh", "DX-Y.NYB"), "TVC:US10Y" => return ok("yh", "^TNX"), "TVC:US05Y" => return ok("yh", "^FVX"), "TVC:US30Y" => return ok("yh", "^TYX"), "TVC:US02Y" => return ok("yh", "2YY=F"), "TVC:RUT" => return ok("yh", "^RUT"), "TVC:DJI" | "DJ:DJI" => return ok("yh", "^DJI"), "TVC:NI225" => return ok("yh", "^N225"), "TVC:DEU40" => return ok("yh", "^GDAXI"), "TVC:UKX" => return ok("yh", "^FTSE"), "TVC:HSI" => return ok("yh", "^HSI"), "TM:FEARGREED" => return ok("fg", "FNG"), _ => {} }
    let (ex, t) = s.split_once(':')?; if s.contains('/') { return None; } let ex = ex.to_uppercase(); let ex = ex.as_str();
    match ex { "POLYMARKET" if (5..=90).contains(&t.len()) && t.bytes().all(|c| c.is_ascii_digit()) => return ok("pm", t), "KALSHI" if safe(t) => return ok("ks", t), "BCB" if bcb(t).is_some() => return ok("bc", t), _ => {} }
    let up = t.to_uppercase(); let perp = up.ends_with(".P") || up.ends_with("PERP"); let core = up.strip_suffix(".P").unwrap_or(&up); let core = core.strip_suffix("PERP").unwrap_or(core);
    if let Some((_, id, net, nets)) = DEX_NETS.iter().find(|d| d.0 == ex) { if perp { return None; } let mut p = t.split('@'); let pool = p.next()?; let n = p.next().filter(|n| !n.is_empty()).map_or(net.to_string(), str::to_lowercase); return ((20..=90).contains(&pool.len()) && pool.bytes().all(|c| c.is_ascii_alphanumeric()) && nets.contains(&n.as_str())).then(|| (*id, format!("{pool}@{n}"))); }
    let pr = split(core, Q2); let j = |sep: &str| pr.map(|(a, b)| format!("{a}{sep}{b}")); let spot = |a: Src, s: Option<String>| if perp { None } else { s.map(|s| (a, s)) };
    match ex {
        "UPBIT" => return spot("up", pr.map(|(a, b)| format!("{b}-{a}"))), "GATE" => return j("_").map(|s| (if perp { "gtf" } else { "gt" }, s)), "KUCOIN" => return spot("kc", j("-")), "MEXC" => return if perp { j("_").map(|s| ("mxf", s)) } else { ok("mx", core) }, "HTX" | "HUOBI" | "HTC" => return spot("ht", Some(core.to_lowercase())),
        "CRYPTO" | "CRYPTOCOM" => return if perp { core.ends_with("USD").then(|| ("cr", format!("{core}-PERP"))) } else { j("_").map(|s| ("cr", s)) },
        "BITFINEX" => return spot("bfx", pr.map(|(a, b)| { let b = if b == "USDT" { "UST" } else { b }; format!("t{a}{}{b}", if a.len() > 3 || b.len() > 3 { ":" } else { "" }) })),
        "KRAKEN" => return spot("kr", j("/")), "GEMINI" => return spot("gm", Some(core.into())), "DEEPCOIN" => return j("-").map(|s| ("dc", if perp { s + "-SWAP" } else { s })), "POLONIEX" => return spot("pl", j("_")), "FOXBIT" => return spot("fx", Some(core.to_lowercase())), "MERCADOBITCOIN" | "MB" => return spot("mb", j("-")), "XT" | "XTCOM" => return spot("xt", j("_").map(|s| s.to_lowercase())),
        "DERIBIT" => return if perp { pr.map(|(a, b)| ("db", if b == "USD" { format!("{a}-PERPETUAL") } else { format!("{a}_{b}-PERPETUAL") })) } else { None }, "ASTER" | "ASTERDEX" => return if perp { ok("ast", core) } else { None }, "PRIMEXBT" | "PXT" => return prime(core).map(|s| ("px", s)), _ => {}
    }
    if !an(core, 2, 30) && ex != "YAHOO" { return yahoo(ex, t).map(|s| ("yh", s)); } let p1 = split(core, Q1);
    match (ex, p1) { ("BINANCE", _) => return ok(if perp { "bf" } else { "bs" }, core), ("BYBIT", _) => return ok(if perp { "yl" } else { "ys" }, core), ("BINANCEUS", _) if !perp => return ok("bu", core), ("BITGET", _) => return ok(if perp { "bg" } else { "bgs" }, core),
        ("OKX", Some((a, b))) => return Some((if perp { "ok" } else { "oks" }, format!("{a}-{b}{}", if perp { "-SWAP" } else { "" }))), ("BINGX", Some((a, b))) if perp => return Some(("bx", format!("{a}-{b}"))), ("COINBASE", Some((a, b))) => return Some(("cb", if perp { format!("{a}-PERP-INTX") } else { format!("{a}-{b}") })), ("HYPERLIQUID", _) => return ok("hl", p1.map_or(core, |p| p.0)), _ => {} }
    yahoo(ex, t).map(|s| ("yh", s))
}

/* ---------- nome de cada tempo gráfico na fonte ---------- */
fn iv(src: &str, tf: &str) -> String {
    let m = |v: &[(&str, &str)]| v.iter().find(|x| x.0 == tf).map(|x| x.1.to_string()); let s = std_tf(tf).to_string(); let hour = secs(tf) >= 3600;
    match src {
        "yl" | "ys" => tf.into(), "ok" | "oks" | "bg" => m(&[("60", "1H"), ("120", "2H"), ("240", "4H"), ("360", "6Hutc"), ("720", "12Hutc"), ("D", "1Dutc"), ("W", "1Wutc")]).unwrap_or(s),
        "bgs" => m(&[("60", "1h"), ("240", "4h"), ("360", "6Hutc"), ("720", "12Hutc"), ("D", "1Dutc"), ("W", "1Wutc")]).unwrap_or(format!("{tf}min")),
        "cb" => m(&[("1", "ONE_MINUTE"), ("5", "FIVE_MINUTE"), ("15", "FIFTEEN_MINUTE"), ("30", "THIRTY_MINUTE"), ("60", "ONE_HOUR"), ("120", "TWO_HOUR"), ("360", "SIX_HOUR"), ("D", "ONE_DAY")]).unwrap_or_default(),
        "yh" => m(&[("60", "60m"), ("W", "1wk")]).unwrap_or(s), "gt" | "gtf" => m(&[("W", "7d")]).unwrap_or(s), "mx" => m(&[("60", "60m"), ("W", "1W")]).unwrap_or(s),
        "kc" => m(&[("D", "1day"), ("W", "1week")]).unwrap_or(if hour { format!("{}hour", secs(tf) / 3600) } else { format!("{tf}min") }), "mxf" => m(&[("240", "Hour4"), ("480", "Hour8"), ("D", "Day1"), ("W", "Week1")]).unwrap_or(format!("Min{tf}")),
        "ht" => m(&[("240", "4hour"), ("D", "1day"), ("W", "1week")]).unwrap_or(format!("{tf}min")), "cr" => m(&[("D", "1D"), ("W", "7D")]).unwrap_or(s), "bfx" => m(&[("D", "1D"), ("W", "1W")]).unwrap_or(s), "kr" | "ks" | "pm" => (secs(tf) / 60).to_string(),
        "gm" => m(&[("60", "1hr"), ("360", "6hr"), ("D", "1day")]).unwrap_or(s), "dc" => if hour { s.to_uppercase() } else { s }, "px" => s.to_uppercase(), "db" => if tf == "D" { "1D".into() } else { tf.into() },
        "pl" => match tf { "D" => "DAY_1".into(), "W" => "WEEK_1".into(), _ if hour => format!("HOUR_{}", secs(tf) / 3600), _ => format!("MINUTE_{tf}") }, _ => s,
    }
}

/* ---------- histórico ---------- */
pub struct Req { pub url: String, pub post: Option<String> }
pub fn enc(s: &str) -> String { s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }
fn bcb(s: &str) -> Option<u32> { Some(match s { "SELIC" => 432, "CDI" => 4389, "IPCA12M" => 13522, _ => return None }) }
/// `recent` = só as últimas velas (consulta periódica). A Kalshi precisa antes da série do mercado: ver kalshi_series
pub fn rest(src: &str, s: &str, tf: &str, recent: Option<i64>, now: i64, ser: &str) -> Req {
    let lim = |n: i64| recent.map_or(n, |r| r.min(n).max(2)); let l = |n: i64| lim(1000).min(n); let (e, i, g, r) = (enc(s), iv(src, tf), secs(tf), recent.is_some()); let t = now / 1000; let mut post = None;
    let url = match src {
        "bf" => format!("https://fapi.binance.com/fapi/v1/klines?symbol={e}&interval={i}&limit={}", lim(499)), "bs" => format!("https://api.binance.com/api/v3/klines?symbol={e}&interval={i}&limit={}", lim(500)), "bu" => format!("https://api.binance.us/api/v3/klines?symbol={e}&interval={i}&limit={}", lim(500)),
        "yl" | "ys" => format!("https://api.bybit.com/v5/market/kline?category={}&symbol={e}&interval={i}&limit={}", if src == "yl" { "linear" } else { "spot" }, lim(500)), "ok" | "oks" => format!("https://www.okx.com/api/v5/market/candles?instId={e}&bar={i}&limit={}", lim(300)),
        "bg" => format!("https://api.bitget.com/api/v2/mix/market/candles?symbol={e}&productType=usdt-futures&granularity={i}&limit={}", lim(500)), "bgs" => format!("https://api.bitget.com/api/v2/spot/market/candles?symbol={e}&granularity={i}&limit={}", lim(500)), "bx" => format!("https://open-api.bingx.com/openApi/swap/v3/quote/klines?symbol={e}&interval={i}&limit={}", lim(500)),
        "cb" => format!("https://api.coinbase.com/api/v3/brokerage/market/products/{e}/candles?start={}&end={t}&granularity={i}&limit=350", t - lim(349) * g),
        "hl" => { post = Some(json!({ "type": "candleSnapshot", "req": { "coin": s, "interval": i, "startTime": now - lim(500) * g * 1000, "endTime": now } }).to_string()); "https://api.hyperliquid.xyz/info".into() }
        "yh" => format!("https://query1.finance.yahoo.com/v8/finance/chart/{e}?interval={i}&range={}&includePrePost=false&events=", match (r, tf) { (true, "D" | "W") => "1mo", (true, _) => "1d", (_, "1") => "5d", (_, "60") => "6mo", (_, "D") => "5y", (_, "W") => "10y", _ => "1mo" }),
        "pm" => format!("https://clob.polymarket.com/prices-history?market={e}&interval={}&fidelity={i}", if r { "1d" } else { "max" }), "ks" => format!("https://api.elections.kalshi.com/trade-api/v2/series/{}/markets/{e}/candlesticks?start_ts={}&end_ts={t}&period_interval={i}", enc(ser), t - lim(500).max(5) * g),
        "bc" => { let d = |ms: i64| { let x = crate::db::iso(ms); format!("{}/{}/{}", &x[8..10], &x[5..7], &x[..4]) }; format!("https://api.bcb.gov.br/dados/serie/bcdata.sgs.{}/dados?formato=json&dataInicial={}&dataFinal={}", bcb(s).unwrap_or(0), d(now - if r { 30 } else { 3650 } * 86_400_000), d(now)) }
        "fg" => format!("https://api.alternative.me/fng/?limit={}&format=json", if r { 5 } else { 0 }),
        "up" => format!("https://api.upbit.com/v1/candles/{}?market={s}&count={}", match tf { "D" => "days".into(), "W" => "weeks".into(), _ => format!("minutes/{tf}") }, l(200)), "gt" => format!("https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair={s}&interval={i}&limit={}", l(1000)), "gtf" => format!("https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract={s}&interval={i}&limit={}", l(1999)),
        "kc" => format!("https://api.kucoin.com/api/v1/market/candles?type={i}&symbol={s}&startAt={}&endAt={t}", t - l(1500) * g), "mx" => format!("https://api.mexc.com/api/v3/klines?symbol={s}&interval={i}&limit={}", l(1000)), "mxf" => format!("https://contract.mexc.com/api/v1/contract/kline/{s}?interval={i}&start={}&end={t}", t - l(2000) * g),
        "ht" => format!("https://api.huobi.pro/market/history/kline?symbol={s}&period={i}&size={}", l(2000)), "cr" => format!("https://api.crypto.com/exchange/v1/public/get-candlestick?instrument_name={s}&timeframe={i}&count={}", l(300)), "bfx" => format!("https://api-pub.bitfinex.com/v2/candles/trade:{i}:{s}/hist?limit={}&sort=-1", l(10000)),
        "kr" => format!("https://api.kraken.com/0/public/OHLC?pair={}&interval={i}", s.strip_prefix("BTC/").map_or(s.to_string(), |x| format!("XBT/{x}")).replacen('/', "", 1)), "gm" => format!("https://api.gemini.com/v2/candles/{}/{i}", s.to_lowercase()), "dc" => format!("https://api.deepcoin.com/deepcoin/market/candles?instId={s}&bar={i}&limit={}", l(300)),
        "pl" => format!("https://api.poloniex.com/markets/{s}/candles?interval={i}&limit={}", l(500)), "fx" => format!("https://api.foxbit.com.br/rest/v3/markets/{s}/candlesticks?interval={i}&limit={}", l(500)), "mb" => format!("https://api.mercadobitcoin.net/api/v4/candles?symbol={s}&resolution={i}&to={t}&countback={}", l(1000)),
        "xt" => format!("https://sapi.xt.com/v4/public/kline?symbol={s}&interval={i}&limit={}", l(1000)), "db" => format!("https://www.deribit.com/api/v2/public/get_tradingview_chart_data?instrument_name={s}&resolution={i}&start_timestamp={}&end_timestamp={now}", now - l(5000) * g * 1000), "ast" => format!("https://fapi.asterdex.com/fapi/v1/klines?symbol={s}&interval={i}&limit={}", l(1000)),
        "px" => format!("https://api.primexbt.com/v3/trading/bars?symbol={e}&barSize={i}&limit={}", l(500)),
        _ => { let (pool, net) = s.split_once('@').unwrap_or((s, "")); let (u, a) = match tf { "D" => ("day", 1), _ if g >= 3600 => ("hour", g / 3600), _ => ("minute", g / 60) }; format!("https://api.geckoterminal.com/api/v2/networks/{net}/pools/{pool}/ohlcv/{u}?aggregate={a}&limit={}&currency=usd", l(1000)) }
    };
    Req { url, post }
}
pub fn kalshi_market(s: &str) -> String { format!("https://api.elections.kalshi.com/trade-api/v2/markets/{}", enc(s)) }
pub fn kalshi_series(s: &str, j: &Value) -> String { j["market"]["series_ticker"].as_str().filter(|x| !x.is_empty()).unwrap_or(s.split('-').next().unwrap_or(s)).into() }

fn num(v: &Value) -> f64 { v.as_f64().or_else(|| v.as_str()?.trim().parse().ok()).unwrap_or(f64::NAN) }
/// data ISO (com ou sem fração de segundo) → milissegundos
fn date(s: &str) -> Option<i64> {
    let n = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok(); let (y, m, d) = (n(0, 4)?, n(5, 7)?, n(8, 10)?); let y2 = if m <= 2 { y - 1 } else { y }; let era = y2.div_euclid(400); let yoe = y2 - era * 400; let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1; let days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    let f = s.get(19..).and_then(|x| x.strip_prefix('.')).map_or(0, |x| format!("{:0<3}", x.chars().take_while(char::is_ascii_digit).take(3).collect::<String>()).parse().unwrap_or(0)); Some(((days * 24 + n(11, 13)?) * 60 + n(14, 16)?) * 60_000 + n(17, 19)? * 1000 + f)
}
fn mk(t: f64, p: [&Value; 5]) -> Bar { let [o, h, l, c, v] = p.map(num); Bar { t: if t.is_finite() { t as i64 } else { 0 }, o, h, l, c, v } }
/// vela numa lista: posições de t, o, h, l, c, v
fn at(k: &Value, i: [usize; 6], mul: f64) -> Bar { mk(num(&k[i[0]]) * mul, [&k[i[1]], &k[i[2]], &k[i[3]], &k[i[4]], &k[i[5]]]) }
/// vela num objeto: nomes de t, o, h, l, c, v
fn ob(k: &Value, i: [&str; 6], mul: f64) -> Bar { mk(num(&k[i[0]]) * mul, [&k[i[1]], &k[i[2]], &k[i[3]], &k[i[4]], &k[i[5]]]) }
const O: [&str; 6] = ["t", "o", "h", "l", "c", "v"]; const L: [&str; 6] = ["time", "open", "high", "low", "close", "volume"]; const SQ: [usize; 6] = [0, 1, 2, 3, 4, 5];
fn cols(j: &Value, i: [&str; 6], mul: f64) -> Vec<Bar> { j[i[0]].as_array().map_or(vec![], |t| t.iter().enumerate().map(|(n, t)| mk(num(t) * mul, [&j[i[1]][n], &j[i[2]][n], &j[i[3]][n], &j[i[4]][n], &j[i[5]][n]])).collect()) }
pub fn clean(mut v: Vec<Bar>) -> Vec<Bar> {
    v.retain(|b| b.t > 0 && b.c.is_finite()); for b in &mut v { let c = b.c; for x in [&mut b.o, &mut b.h, &mut b.l] { if !x.is_finite() { *x = c; } } if !b.v.is_finite() { b.v = 0.0; } }
    let m: BTreeMap<i64, Bar> = v.into_iter().map(|b| (b.t, b)).collect(); m.into_values().collect()
}
/// pontos soltos (previsões, Banco Central, Medo e Ganância) → velas que abrem no valor anterior
fn points(mut p: Vec<(i64, f64)>) -> Vec<Bar> { p.retain(|x| x.1.is_finite()); p.sort_by_key(|x| x.0); clean(p.iter().enumerate().map(|(i, x)| { let o = if i > 0 { p[i - 1].1 } else { x.1 }; Bar { t: x.0, o, h: o.max(x.1), l: o.min(x.1), c: x.1, v: 0.0 } }).collect()) }
/// Yahoo: a última linha traz a hora da cotação, não a do início da vela: junta com a vela a que pertence
pub fn yh_fix(mut v: Vec<Bar>, tf: &str) -> Vec<Bar> {
    let n = v.len(); if n < 2 { return v; } let (a, b) = (v[n - 2], v[n - 1]); let len = secs(tf) * 1000; let day = secs(tf) >= 86400; let d = b.t - a.t; if d % (if day { 3_600_000 } else { len }) == 0 { return v; }
    let k = (d + if day { 3_600_000 } else { 0 }).div_euclid(len); if k < 1 { v.pop(); v[n - 2] = Bar { t: a.t, o: a.o, h: a.h.max(b.h).max(b.c), l: a.l.min(b.l).min(b.c), c: b.c, v: a.v + b.v }; } else { v[n - 1].t = a.t + k * len; } v
}
pub fn rows(src: &str, tf: &str, j: &Value) -> Result<Vec<Bar>, String> {
    let e = Value::Null; let list = |v: &Value, f: &dyn Fn(&Value) -> Bar| v.as_array().map_or(vec![], |a| a.iter().map(f).collect::<Vec<_>>()); let deny = |bad: bool, k: &str| if bad { Err(j[k].as_str().unwrap_or("recusado").to_string()) } else { Ok(()) };
    Ok(clean(match src {
        "bf" | "bs" | "bu" | "mx" | "ast" | "gm" => { if !j.is_array() { return Err("resposta inesperada".into()); } list(j, &|k| at(k, if src == "gm" { SQ } else { SQ }, 1.0)) }
        "yl" | "ys" => { deny(j["retCode"] != 0, "retMsg")?; list(&j["result"]["list"], &|k| at(k, SQ, 1.0)) } "ok" | "oks" => { deny(j["code"] != "0", "msg")?; list(&j["data"], &|k| at(k, [0, 1, 2, 3, 4, if src == "ok" { 6 } else { 5 }], 1.0)) } "bg" | "bgs" => { deny(j["code"] != "00000", "msg")?; list(&j["data"], &|k| at(k, SQ, 1.0)) }
        "bx" => { deny(j["code"] != 0, "msg")?; list(&j["data"], &|k| if k.is_array() { at(k, SQ, 1.0) } else if k["time"].is_null() { ob(k, ["openTime", "open", "high", "low", "close", "volume"], 1.0) } else { ob(k, L, 1.0) }) }
        "cb" => list(&j["candles"], &|k| ob(k, ["start", "open", "high", "low", "close", "volume"], 1000.0)), "hl" | "xt" => list(if src == "xt" { &j["result"] } else { j }, &|k| ob(k, ["t", "o", "h", "l", "c", if src == "xt" { "q" } else { "v" }], 1.0)),
        "yh" => { let r = &j["chart"]["result"][0]; let q = &r["indicators"]["quote"][0]; let v = r["timestamp"].as_array().map_or(vec![], |t| t.iter().enumerate().map(|(i, t)| mk(num(t) * 1000.0, [&q["open"][i], &q["high"][i], &q["low"][i], &q["close"][i], &q["volume"][i]])).collect()); return Ok(yh_fix(clean(v), tf)); }
        "pm" => { let g = secs(tf); return Ok(points(j["history"].as_array().unwrap_or(&vec![]).iter().map(|x| ((num(&x["t"]) as i64).div_euclid(g) * g * 1000, num(&x["p"]) * 100.0)).collect())); }
        "ks" => list(&j["candlesticks"], &|c| { let mid = |k: &str| { let p = num(&c["price"][k]); if p.is_finite() { p } else { (num(&c["yes_bid"][k]) + num(&c["yes_ask"][k])) / 2.0 } }; Bar { t: (num(&c["end_period_ts"]) as i64 - secs(tf)) * 1000, o: mid("open"), h: mid("high"), l: mid("low"), c: mid("close"), v: num(&c["volume"]) } }),
        "bc" => return Ok(points(j.as_array().unwrap_or(&vec![]).iter().filter_map(|x| { let d = x["data"].as_str()?; Some((date(&format!("{}-{}-{}T00:00:00", d.get(6..10)?, d.get(3..5)?, d.get(..2)?))?, x["valor"].as_str()?.replace(',', ".").parse().ok()?)) }).collect())),
        "fg" => return Ok(points(j["data"].as_array().unwrap_or(&vec![]).iter().map(|x| (num(&x["timestamp"]) as i64 * 1000, num(&x["value"]))).collect())),
        "up" => list(j, &up_bar), "gt" => list(j, &|k| at(k, [0, 5, 3, 4, 2, 6], 1000.0)), "gtf" => list(j, &|k| ob(k, O, 1000.0)), "kc" => list(&j["data"], &|k| at(k, [0, 1, 3, 4, 2, 5], 1000.0)), "mxf" => cols(&j["data"], ["time", "open", "high", "low", "close", "vol"], 1000.0),
        "ht" => list(&j["data"], &|k| ob(k, HT, 1000.0)), "cr" => list(&j["result"]["data"], &|k| ob(k, O, 1.0)), "bfx" => list(j, &|k| at(k, [0, 1, 3, 4, 2, 5], 1.0)), "kr" => list(j["result"].as_object().and_then(|o| o.iter().find(|x| x.0 != "last")).map_or(&e, |x| x.1), &|k| at(k, [0, 1, 2, 3, 4, 6], 1000.0)),
        "dc" => list(&j["data"], &|k| at(k, SQ, 1.0)), "pl" => list(j, &|k| at(k, [12, 2, 1, 0, 3, 5], 1.0)), "fx" => list(j, &|k| at(k, [0, 1, 2, 3, 4, 6], 1.0)), "mb" => cols(j, O, 1000.0), "db" => cols(&j["result"], ["ticks", "open", "high", "low", "close", "volume"], 1.0), "px" => list(&j["bars"], &|k| ob(k, L, 1.0)),
        _ => list(&j["data"]["attributes"]["ohlcv_list"], &|k| at(k, SQ, 1000.0)),
    }))
}
const HT: [&str; 6] = ["id", "open", "high", "low", "close", "amount"];
fn up_bar(k: &Value) -> Bar { let mut b = ob(k, ["", "opening_price", "high_price", "low_price", "trade_price", "candle_acc_trade_volume"], 1.0); b.t = k["candle_date_time_utc"].as_str().and_then(date).unwrap_or(0); b }

/* ---------- canal ao vivo ---------- */
#[derive(Debug, Clone, Copy, PartialEq)] pub enum Item { Bar(Bar), Tick(f64, i64) }
#[derive(Default)] pub struct St { ch: HashMap<i64, String>, ids: HashMap<String, i64>, on: bool }
/// conexão que atende o ativo. A Deepcoin tem uma para perpétuos e outra para à vista; MEXC à vista e Bitfinex aceitam perto de 30 velas
/// por conexão e se dividem em 4
pub fn conn(src: Src, s: &str) -> Option<&'static str> { let n = s.bytes().map(usize::from).sum::<usize>() % 4; Some(match src { "dc" => if s.ends_with("-SWAP") { "dc" } else { "dcs" }, "mx" => ["mx", "mx1", "mx2", "mx3"][n], "bfx" => ["bfx", "bfx1", "bfx2", "bfx3"][n], "ks" | "bc" | "fg" | "px" | "pcs" | "uni" | "met" => return None, x => x }) }
/// sem o número da conexão
fn base(c: &str) -> &str { if c.starts_with("mx") && c != "mxf" { "mx" } else if c.starts_with("bfx") { "bfx" } else { c } }
/// a fonte manda só a cotação e a vela é montada aqui?
pub fn is_tick(src: &str, tf: &str) -> bool { matches!(src, "cb" | "yh" | "pm" | "fx" | "mb" | "pcs" | "uni" | "met") || (src == "up" && matches!(tf, "D" | "W")) }
/// de quanto em quanto tempo consultar: (sem canal ao vivo ou com ele mudo, conferência com o canal vivo)
pub fn poll_s(src: &str) -> (u64, u64) { (match src { "px" => 2, "ks" => 5, "bc" | "fg" => 600, "pcs" | "uni" | "met" => 30, "yh" => 15, "pm" => 30, _ => 5 }, match src { "yh" | "cb" | "fx" | "mb" | "up" => 60, "pm" => 120, _ => u64::MAX }) }
pub fn ws_url(c: &str) -> &'static str { match base(c) {
    "bf" => "wss://fstream.binance.com/market/stream", "bs" => "wss://stream.binance.com:9443/stream", "bu" => "wss://stream.binance.us:9443/stream", "yl" => "wss://stream.bybit.com/v5/public/linear", "ys" => "wss://stream.bybit.com/v5/public/spot", "ok" | "oks" => "wss://ws.okx.com/ws/v5/business", "bg" | "bgs" => "wss://ws.bitget.com/v2/ws/public", "bx" => "wss://open-api-swap.bingx.com/swap-market", "hl" => "wss://api.hyperliquid.xyz/ws", "cb" => "wss://advanced-trade-ws.coinbase.com",
    "yh" => "wss://streamer.finance.yahoo.com/?version=2", "pm" => "wss://ws-subscriptions-clob.polymarket.com/ws/market", "up" => "wss://api.upbit.com/websocket/v1", "gt" => "wss://api.gateio.ws/ws/v4/", "gtf" => "wss://fx-ws.gateio.ws/v4/ws/usdt", "kc" => "https://api.kucoin.com/api/v1/bullet-public", "mx" => "wss://wbs-api.mexc.com/ws", "mxf" => "wss://contract.mexc.com/edge", "ht" => "wss://api.huobi.pro/ws", "cr" => "wss://stream.crypto.com/exchange/v1/market",
    "bfx" => "wss://api-pub.bitfinex.com/ws/2", "kr" => "wss://ws.kraken.com/v2", "gm" => "wss://api.gemini.com/v2/marketdata", "dc" => "wss://stream.deepcoin.com/streamlet/trade/public/swap?platform=api", "dcs" => "wss://stream.deepcoin.com/streamlet/trade/public/spot?platform=api", "pl" => "wss://ws.poloniex.com/ws/public", "fx" => "wss://api.foxbit.com.br/ws/v3/public", "mb" => "wss://ws.mercadobitcoin.net/ws", "xt" => "wss://stream.xt.com/public", "db" => "wss://www.deribit.com/ws/api/v2", "ast" => "wss://fstream.asterdex.com/stream", _ => "" } }
/// KuCoin: a resposta do pedido de acesso traz o endereço da conexão
pub fn kucoin(j: &Value, now: i64) -> Option<String> { let d = &j["data"]; Some(format!("{}?token={}&connectId=tm{now}", d["instanceServers"][0]["endpoint"].as_str()?, d["token"].as_str()?)) }
/// nome da assinatura do ativo naquele tempo gráfico
pub fn wire(src: &str, s: &str, tf: &str) -> String {
    let i = iv(src, tf); match src {
        "bf" | "bs" | "bu" | "ast" => format!("{}@kline_{i}", s.to_lowercase()), "yl" | "ys" => format!("kline.{i}.{s}"), "ok" | "oks" => format!("candle{i}|{s}"), "bg" => format!("USDT-FUTURES|candle{i}|{s}"), "bgs" => format!("SPOT|candle{}|{s}", iv("bg", tf)), "bx" => format!("{s}@kline_{i}"), "hl" | "mxf" | "kr" => format!("{s}|{i}"),
        "up" => if is_tick(src, tf) { format!("ticker|{s}") } else { format!("candle.{tf}m|{s}") }, "gt" | "gtf" => format!("{i}_{s}"), "kc" => format!("{s}_{i}"), "mx" => format!("spot@public.kline.v3.api.pb@{s}@{}", iv("mxf", tf)), "ht" => format!("market.{s}.kline.{i}"), "cr" => format!("candlestick.{i}.{s}"), "bfx" => format!("trade:{i}:{s}"), "gm" => format!("candles_{i}|{s}"),
        "dc" => format!("{}|{i}", s.strip_suffix("-SWAP").map_or_else(|| s.replacen('-', "/", 1), |x| x.replacen('-', "", 1))), "pl" => format!("candles_{}|{s}", i.to_lowercase()), "mb" => s.split('-').rev().collect::<Vec<_>>().join("-").replace('-', ""), "xt" => format!("kline@{s},{i}"), "db" => format!("chart.trades.{s}.{i}"), _ => s.into(),
    }
}
/// a assinatura nova substitui a anterior (manda sempre a lista toda)
pub fn full(c: &str) -> bool { matches!(c, "up" | "gm") }
fn by(keys: &[String]) -> BTreeMap<&str, Vec<&str>> { let mut m: BTreeMap<&str, Vec<&str>> = BTreeMap::new(); for k in keys { let (a, b) = k.split_once('|').unwrap_or(("", k)); m.entry(a).or_default().push(b); } m }
pub fn subs(c: &str, add: bool, keys: &[String], st: &mut St, now: i64) -> Vec<String> {
    static NO: AtomicU64 = AtomicU64::new(0); let id = now % 1_000_000_000; let w = if add { "subscribe" } else { "unsubscribe" }; let p2 = |k: &str| k.split('|').map(String::from).collect::<Vec<_>>(); let each = |f: &mut dyn FnMut(&String) -> Value| keys.iter().map(f).collect::<Vec<_>>(); let chunk = |n: usize, f: &dyn Fn(&[String]) -> Value| keys.chunks(n).map(f).collect::<Vec<_>>();
    let v: Vec<Value> = match base(c) {
        "bf" | "bs" | "bu" | "ast" => chunk(100, &|k| json!({ "method": if add { "SUBSCRIBE" } else { "UNSUBSCRIBE" }, "params": k, "id": id })), "yl" | "ys" => chunk(10, &|k| json!({ "op": w, "args": k })),
        "ok" | "oks" => chunk(50, &|k| json!({ "op": w, "args": k.iter().map(|k| { let p = p2(k); json!({ "channel": p[0], "instId": p[1] }) }).collect::<Vec<_>>() })), "bg" | "bgs" => chunk(50, &|k| json!({ "op": w, "args": k.iter().map(|k| { let p = p2(k); json!({ "instType": p[0], "channel": p[1], "instId": p[2] }) }).collect::<Vec<_>>() })),
        "bx" => each(&mut |k| json!({ "id": format!("s{now}{}", NO.fetch_add(1, Relaxed)), "reqType": if add { "sub" } else { "unsub" }, "dataType": k })), "hl" => each(&mut |k| { let (a, b) = k.rsplit_once('|').unwrap_or((k, "")); json!({ "method": w, "subscription": { "type": "candle", "coin": a, "interval": b } }) }), "cb" => vec![json!({ "type": w, "product_ids": keys, "channel": "ticker" })],
        "yh" => vec![json!({ w: keys })], "pm" => { let first = add && !st.on; st.on |= add; vec![if first { json!({ "assets_ids": keys, "type": "market" }) } else { json!({ "assets_ids": keys, "operation": w }) }] }
        "up" => { let mut v = vec![json!({ "ticket": format!("tm{now}") })]; v.extend(by(keys).into_iter().map(|(t, c)| json!({ "type": t, "codes": c }))); v.push(json!({ "format": "DEFAULT" })); vec![Value::Array(v)] }
        "gt" | "gtf" => each(&mut |k| { let (a, b) = k.split_once('_').unwrap_or((k, "")); json!({ "time": now / 1000, "channel": if c == "gt" { "spot.candlesticks" } else { "futures.candlesticks" }, "event": w, "payload": [a, b] }) }),
        "kc" => each(&mut |k| json!({ "id": format!("{now}{}", NO.fetch_add(1, Relaxed)), "type": w, "topic": format!("/market/candles:{k}"), "privateChannel": false, "response": false })), "mx" => vec![json!({ "method": if add { "SUBSCRIPTION" } else { "UNSUBSCRIPTION" }, "params": keys })],
        "mxf" => each(&mut |k| { let p = p2(k); json!({ "method": if add { "sub.kline" } else { "unsub.kline" }, "param": { "symbol": p[0], "interval": p[1] } }) }), "ht" => each(&mut |k| json!({ if add { "sub" } else { "unsub" }: k, "id": format!("tm{now}") })), "cr" => vec![json!({ "id": id, "method": w, "params": { "channels": keys }, "nonce": now })],
        "bfx" => keys.iter().filter_map(|k| if add { Some(json!({ "event": "subscribe", "channel": "candles", "key": k })) } else { st.ids.get(k).map(|i| json!({ "event": "unsubscribe", "chanId": i })) }).collect(),
        "kr" => { let mut m: BTreeMap<i64, Vec<&str>> = BTreeMap::new(); for k in keys { if let Some((s, i)) = k.split_once('|') { m.entry(i.parse().unwrap_or(1)).or_default().push(s); } } m.into_iter().map(|(i, s)| json!({ "method": w, "params": { "channel": "ohlc", "symbol": s, "interval": i } })).collect() }
        "gm" => vec![json!({ "type": "subscribe", "subscriptions": by(keys).into_iter().map(|(n, s)| json!({ "name": n, "symbols": s })).collect::<Vec<_>>() })], "dc" | "dcs" => each(&mut |k| json!({ "sendTopicAction": { "Action": if add { "1" } else { "0" }, "FilterValue": format!("DeepCoin_{}", k.replacen('|', "_", 1)), "LocalNo": NO.fetch_add(1, Relaxed) + 1, "ResumeNo": -1, "TopicID": "11" } })),
        "pl" => by(keys).into_iter().map(|(c, s)| json!({ "event": w, "channel": [c], "symbols": s })).collect(), "fx" => vec![json!({ "type": w, "params": keys.iter().map(|k| json!({ "channel": "ticker", "market_symbol": k })).collect::<Vec<_>>() })], "mb" => keys.iter().flat_map(|k| ["trade", "ticker"].map(|n| json!({ "type": w, "subscription": { "name": n, "id": k } }))).collect(),
        "xt" => vec![json!({ "method": w, "params": keys, "id": format!("tm{now}") })], "db" => vec![json!({ "jsonrpc": "2.0", "id": id, "method": format!("public/{w}"), "params": { "channels": keys } })], _ => vec![],
    };
    v.iter().map(Value::to_string).collect()
}
/// mensagem que mantém a conexão aberta e o intervalo, em segundos
pub fn ping(c: &str, keys: &[String], now: i64) -> Option<(String, u64)> { let s = |m: &str, n| Some((m.to_string(), n)); match base(c) {
    "yl" | "ys" => s(r#"{"op":"ping"}"#, 20), "ok" | "oks" | "bg" | "bgs" | "xt" => s("ping", 20), "dc" | "dcs" => s("ping", 10), "hl" | "kr" => s(r#"{"method":"ping"}"#, 30), "yh" => Some((json!({ "subscribe": keys }).to_string(), 30)), "pm" => s("PING", 10), "up" => s("PING", 60), "gt" => Some((json!({ "time": now / 1000, "channel": "spot.ping" }).to_string(), 20)), "gtf" => Some((json!({ "time": now / 1000, "channel": "futures.ping" }).to_string(), 20)),
    "kc" => Some((json!({ "id": now.to_string(), "type": "ping" }).to_string(), 18)), "mx" => s(r#"{"method":"PING"}"#, 20), "mxf" => s(r#"{"method":"ping"}"#, 15), "pl" => s(r#"{"event":"ping"}"#, 20), "fx" => s(r#"{"type":"message","params":[{"channel":"ping"}]}"#, 20), "db" => s(r#"{"jsonrpc":"2.0","id":1,"method":"public/test"}"#, 25), _ => None } }
/// resposta que a corretora espera para não derrubar a conexão
pub fn reply(c: &str, t: &str) -> Option<String> { match c { "bx" if t == "Ping" => Some("Pong".into()), "ht" if t.starts_with("{\"ping\"") => Some(json!({ "pong": serde_json::from_str::<Value>(t).ok()?["ping"] }).to_string()), "cr" if t.contains("public/heartbeat") => Some(json!({ "id": serde_json::from_str::<Value>(t).ok()?["id"], "method": "public/respond-heartbeat" }).to_string()), _ => None } }

/* protobuf mínimo (MEXC à vista e Yahoo) */
enum Pb<'a> { I(u64), F(f32), B(&'a [u8]) }
fn pb(b: &[u8]) -> Option<Vec<(u64, Pb<'_>)>> {
    fn vi(b: &[u8], i: &mut usize) -> Option<u64> { let (mut v, mut s) = (0u64, 0); loop { let x = *b.get(*i)?; *i += 1; if s < 64 { v |= ((x & 127) as u64) << s; } s += 7; if x & 128 == 0 { return Some(v); } } }
    let (mut o, mut i) = (vec![], 0); while i < b.len() { let t = vi(b, &mut i)?; match t & 7 { 0 => o.push((t >> 3, Pb::I(vi(b, &mut i)?))), 1 => i += 8, 5 => { o.push((t >> 3, Pb::F(f32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?)))); i += 4; } 2 => { let n = vi(b, &mut i)? as usize; o.push((t >> 3, Pb::B(b.get(i..i.checked_add(n)?)?))); i += n; } _ => return None } } Some(o)
}
fn pbs<'a>(o: &[(u64, Pb<'a>)], f: u64) -> &'a str { o.iter().find(|x| x.0 == f).and_then(|x| if let Pb::B(b) = x.1 { std::str::from_utf8(b).ok() } else { None }).unwrap_or("") }
fn pbi(o: &[(u64, Pb)], f: u64) -> Option<u64> { o.iter().find(|x| x.0 == f).and_then(|x| if let Pb::I(v) = x.1 { Some(v) } else { None }) }
pub fn parse_bin(b: &[u8]) -> Vec<(String, Item)> {
    (|| { let w = pb(b)?; let Pb::B(k) = w.iter().find(|x| x.0 == 308)?.1 else { return None }; let k = pb(k)?; let n = |f| pbs(&k, f).parse().unwrap_or(f64::NAN); Some(vec![(pbs(&w, 1).to_string(), Item::Bar(Bar { t: pbi(&k, 2)? as i64 * 1000, o: n(3), h: n(5), l: n(6), c: n(4), v: n(7) }))]) })().unwrap_or_default()
}
pub fn parse(c: &str, m: &Value, st: &mut St, now: i64) -> Vec<(String, Item)> {
    let s = |v: &Value| v.as_str().unwrap_or("").to_string(); let one = |k: String, b: Bar| vec![(k, Item::Bar(b))]; let arr = |v: &Value| v.as_array().cloned().unwrap_or_default(); let last = |v: &Value| v.as_array().and_then(|a| a.last().cloned()); let ms = |v: &Value| Some(num(v)).filter(|x| x.is_finite() && *x > 0.0).map(|x| x as i64);
    match base(c) {
        "bf" | "bs" | "bu" | "ast" => { let k = &m["data"]["k"]; if k.is_object() { one(s(&m["stream"]), ob(k, O, 1.0)) } else { vec![] } } "yl" | "ys" => match (m["topic"].as_str(), last(&m["data"])) { (Some(t), Some(d)) => one(t.into(), ob(&d, ["start", "open", "high", "low", "close", "volume"], 1.0)), _ => vec![] },
        "ok" | "oks" => last(&m["data"]).map_or(vec![], |d| one(format!("{}|{}", s(&m["arg"]["channel"]), s(&m["arg"]["instId"])), at(&d, [0, 1, 2, 3, 4, if c == "ok" { 6 } else { 5 }], 1.0))),
        "bg" | "bgs" => last(&m["data"]).filter(|_| m["action"].is_string()).map_or(vec![], |d| { let a = &m["arg"]; one(format!("{}|{}|{}", s(&a["instType"]), s(&a["channel"]), s(&a["instId"])), at(&d, SQ, 1.0)) }), "bx" => last(&m["data"]).filter(|_| m["dataType"].is_string()).map_or(vec![], |d| one(s(&m["dataType"]), ob(&d, ["T", "o", "h", "l", "c", "v"], 1.0))),
        "hl" => if m["channel"] == "candle" { let d = &m["data"]; one(format!("{}|{}", s(&d["s"]), s(&d["i"])), ob(d, O, 1.0)) } else { vec![] },
        "cb" => if m["channel"] == "ticker" { let ts = m["timestamp"].as_str().and_then(date).unwrap_or(now); arr(&m["events"]).iter().flat_map(|e| arr(&e["tickers"])).map(|x| (s(&x["product_id"]), Item::Tick(num(&x["price"]), ts))).collect() } else { vec![] },
        "yh" => (|| { use base64::Engine; let b = base64::engine::general_purpose::STANDARD.decode(m["message"].as_str().filter(|_| m["type"] == "pricing")?).ok()?; let o = pb(&b)?; let Pb::F(px) = o.iter().find(|x| x.0 == 2)?.1 else { return None }; if pbi(&o, 7) != Some(1) || !px.is_finite() { return None; } Some(vec![(pbs(&o, 1).to_string(), Item::Tick(format!("{:.6e}", px as f64).parse().ok()?, pbi(&o, 3).filter(|z| *z > 0).map_or(now, |z| (z / 2) as i64)))]) })().unwrap_or_default(),
        "pm" => { let mut out = vec![]; let mut mid = |id: &Value, b: f64, a: f64, t: &Value| if b > 0.0 && a > 0.0 { out.push((s(id), Item::Tick(format!("{:.4}", (b + a) * 50.0).parse().unwrap_or(f64::NAN), ms(t).unwrap_or(now)))); };
            for x in if m.is_array() { arr(m) } else { vec![m.clone()] } { if x["bids"].is_array() && x["asks"].is_array() { mid(&x["asset_id"], arr(&x["bids"]).iter().map(|y| num(&y["price"])).fold(0.0, f64::max), arr(&x["asks"]).iter().map(|y| num(&y["price"])).fold(f64::INFINITY, f64::min).min(1e9) % 1e9, &x["timestamp"]); } for y in arr(&x["price_changes"]) { mid(&y["asset_id"], num(&y["best_bid"]), num(&y["best_ask"]), &x["timestamp"]); } } out }
        "up" => match m["type"].as_str() { Some("ticker") => vec![(format!("ticker|{}", s(&m["code"])), Item::Tick(num(&m["trade_price"]), ms(&m["trade_timestamp"]).unwrap_or(now)))], Some(t) if t.starts_with("candle.") => one(format!("{t}|{}", s(&m["code"])), up_bar(m)), _ => vec![] },
        "gt" => { let r = &m["result"]; if m["channel"] == "spot.candlesticks" && m["event"] == "update" && r.is_object() { one(s(&r["n"]), ob(r, ["t", "o", "h", "l", "c", "a"], 1000.0)) } else { vec![] } } "gtf" => if m["channel"] == "futures.candlesticks" && m["event"] == "update" { arr(&m["result"]).iter().map(|r| (s(&r["n"]), Item::Bar(ob(r, O, 1000.0)))).collect() } else { vec![] },
        "kc" => { let k = &m["data"]["candles"]; if m["type"] == "message" && k.is_array() { one(format!("{}_{}", s(&m["data"]["symbol"]), m["topic"].as_str().unwrap_or("").rsplit('_').next().unwrap_or("")), at(k, [0, 1, 3, 4, 2, 5], 1000.0)) } else { vec![] } } "mxf" => { let d = &m["data"]; if m["channel"] == "push.kline" && d.is_object() { one(format!("{}|{}", s(&m["symbol"]), s(&d["interval"])), ob(d, ["t", "o", "h", "l", "c", "q"], 1000.0)) } else { vec![] } }
        "ht" => if m["ch"].is_string() && m["tick"].is_object() { one(s(&m["ch"]), ob(&m["tick"], HT, 1000.0)) } else { vec![] }, "cr" => { let r = &m["result"]; if r["channel"] == "candlestick" { arr(&r["data"]).iter().map(|k| (s(&r["subscription"]), Item::Bar(ob(k, O, 1.0)))).collect() } else { vec![] } }
        "bfx" => { if m["event"] == "subscribed" { if let (Some(i), Some(k)) = (m["chanId"].as_i64(), m["key"].as_str()) { st.ch.insert(i, k.into()); st.ids.insert(k.into(), i); } return vec![]; } let Some(k) = m[0].as_i64().and_then(|i| st.ch.get(&i)) else { return vec![] }; let d = &m[1]; let d = if d[0].is_array() { &d[0] } else { d }; if d.as_array().is_some_and(|d| d.len() >= 6) { one(k.clone(), at(d, [0, 1, 3, 4, 2, 5], 1.0)) } else { vec![] } }
        "kr" => if m["channel"] == "ohlc" { arr(&m["data"]).iter().map(|k| { let mut b = ob(k, L, 1.0); b.t = k["interval_begin"].as_str().and_then(date).unwrap_or(0); (format!("{}|{}", s(&k["symbol"]), k["interval"]), Item::Bar(b)) }).collect() } else { vec![] },
        "gm" => match m["type"].as_str().and_then(|t| t.strip_suffix("_updates")).filter(|t| t.starts_with("candles_")) { Some(n) => arr(&m["changes"]).iter().take(2).map(|k| (format!("{n}|{}", s(&m["symbol"])), Item::Bar(at(k, SQ, 1.0)))).collect(), None => vec![] },
        "dc" | "dcs" => if m["a"] == "PK" { arr(&m["r"]).iter().map(|x| &x["d"]).filter(|d| d["I"].is_string() && d["P"].is_string() && !d["B"].is_null()).map(|d| (format!("{}|{}", s(&d["I"]), s(&d["P"])), Item::Bar(ob(d, ["B", "O", "H", "L", "C", "V"], 1000.0)))).collect() } else { vec![] },
        "pl" => { let ch = s(&m["channel"]); if ch.starts_with("candles_") { arr(&m["data"]).iter().map(|k| (format!("{ch}|{}", s(&k["symbol"])), Item::Bar(ob(k, ["startTime", "open", "high", "low", "close", "quantity"], 1.0)))).collect() } else { vec![] } }
        "fx" => { let (p, d) = (&m["params"], &m["data"]); if m["event"] == "update" && p["channel"] == "ticker" && d["last_traded"].is_object() { vec![(s(&p["market_symbol"]), Item::Tick(num(&d["last_traded"]["price"]), ms(&d["ts"]).or_else(|| date(d["ts"].as_str()?)).unwrap_or(now)))] } else { vec![] } }
        "mb" => { let px = match m["type"].as_str() { Some("ticker") => num(&m["data"]["last"]), Some("trade") => num(&m["data"]["price"]), _ => f64::NAN }; if m["id"].is_string() && px.is_finite() { vec![(s(&m["id"]), Item::Tick(px, ms(&m["ts"]).map_or(now, |_| (num(&m["ts"]) / 1e6).floor() as i64)))] } else { vec![] } }
        "xt" => if m["topic"] == "kline" && m["data"].is_object() { one(s(&m["event"]), ob(&m["data"], ["t", "o", "h", "l", "c", "q"], 1.0)) } else { vec![] }, "db" => { let p = &m["params"]; if p["channel"].as_str().is_some_and(|c| c.starts_with("chart.trades.")) { one(s(&p["channel"]), ob(&p["data"], ["tick", "open", "high", "low", "close", "volume"], 1.0)) } else { vec![] } } _ => vec![],
    }
}
/// cotação → vela, a partir da última (None = não muda nada). As velas do Yahoo contam a partir da abertura do pregão, não da hora cheia
pub fn tick(src: &str, tf: &str, last: Option<&Bar>, px: f64, ts: i64) -> Option<Bar> {
    let l = last?; if !px.is_finite() { return None; } let t = if src == "yh" { let len = secs(tf) * 1000; let k = (ts - l.t).div_euclid(len); if k < 0 || (k > 0 && secs(tf) >= 86400) { return None; } l.t + k * len } else { bucket(tf, ts) };
    if t < l.t { None } else if t == l.t { Some(Bar { h: l.h.max(px), l: l.l.min(px), c: px, ..*l }) } else { Some(Bar { t, o: px, h: px, l: px, c: px, v: 0.0 }) }
}

/* ---------- DEX: o preço de agora vem da DexScreener, até 30 pools por consulta ---------- */
pub fn dex_net(s: &str) -> &str { match s.split_once('@').map_or("", |x| x.1) { "eth" => "ethereum", "polygon_pos" => "polygon", "avax" => "avalanche", "world-chain" => "worldchain", x => x } }
pub fn dex_id(s: &str) -> String { s.split('@').next().unwrap_or("").to_lowercase() }
pub fn dex_url(net: &str, s: &[String]) -> String { format!("https://api.dexscreener.com/latest/dex/pairs/{net}/{}", s.iter().map(|x| x.split('@').next().unwrap_or("")).collect::<Vec<_>>().join(",")) }
pub fn dex_rows(j: &Value) -> Vec<(String, [f64; 2])> { j["pairs"].as_array().map_or(vec![], |a| a.iter().map(|p| { let u = num(&p["priceUsd"]); (p["pairAddress"].as_str().unwrap_or("").to_lowercase(), [u, u / num(&p["priceNative"])]) }).collect()) }
/// as duas fontes podem ordenar o par ao contrário: vale o lado mais próximo do histórico (e nunca a mais de 2× dele)
pub fn dex_side(two: [f64; 2], c: f64) -> Option<f64> { let d = |x: &f64| (x / c).ln().abs(); two.into_iter().filter(|x| *x > 0.0 && x.is_finite()).min_by(|a, b| d(a).total_cmp(&d(b))).filter(|x| d(x) <= std::f64::consts::LN_2) }
