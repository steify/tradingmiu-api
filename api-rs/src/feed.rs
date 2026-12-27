//! Preços para os alertas: histórico (REST) e velas ao vivo (WebSocket) de todas as fontes de sources.rs, como em src/alerts/market.ts.
use crate::{calc::Bar, routes::now_ms, sources::{self as so, Item, Src, St}};
use axum::body::Body;
use futures_util::{SinkExt, StreamExt};
use hyper_util::{client::legacy::{connect::HttpConnector, Client}, rt::TokioExecutor};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::{BTreeMap, BTreeSet, HashMap}, io::Read, sync::{LazyLock, Mutex}, time::Duration};
use tokio::{sync::mpsc, time::{sleep, timeout, Instant}};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

#[derive(Clone, PartialEq, Eq, Hash, Debug)] pub struct Key { pub src: Src, pub sym: String, pub tf: &'static str }
impl Key { pub fn conn(&self) -> Option<&'static str> { so::conn(self.src, &self.sym) } }
/// só nos testes: servidor de preços de mentira
static MOCK: LazyLock<Option<String>> = LazyLock::new(|| std::env::var("FEED_MOCK").ok().filter(|s| s.starts_with("127.0.0.1:")));
pub fn mocked() -> bool { MOCK.is_some() }

type Http = Client<hyper_rustls::HttpsConnector<HttpConnector>, Body>;
#[allow(deprecated)] static HTTP: LazyLock<Http> = LazyLock::new(|| Client::builder(TokioExecutor::new()).pool_idle_timeout(Duration::from_secs(20)).build(hyper_rustls::HttpsConnectorBuilder::new().with_webpki_roots().https_or_http().enable_http1().build()));
/* poucas consultas ao mesmo tempo: não gasta o limite da corretora. As periódicas têm fila própria: uma fonte lenta não segura o resto */
static GATE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(6); static POLL: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(8);
pub async fn get(url: &str, post: Option<String>) -> Result<Value, String> { serde_json::from_slice(&fetch(url, post).await?).map_err(|e| e.to_string()) }
pub async fn fetch(url: &str, post: Option<String>) -> Result<axum::body::Bytes, String> {
    let u = match &*MOCK { Some(m) => format!("http://{m}/{}", &url[8..]), None => url.into() }; let r = axum::http::Request::builder().uri(u).header("user-agent", "tradingmiu-alerts").header("accept", "application/json"); let r = match post { Some(p) => r.method("POST").header("content-type", "application/json").body(Body::from(p)), None => r.body(Body::empty()) }.map_err(|e| e.to_string())?;
    timeout(Duration::from_secs(20), async { let r = HTTP.request(r).await.map_err(|e| e.to_string())?; if !r.status().is_success() { return Err(format!("HTTP {}", r.status().as_u16())); } axum::body::to_bytes(Body::new(r.into_body()), 8 << 20).await.map_err(|e| e.to_string()) }).await.map_err(|_| "sem resposta".to_string())?
}
/// velas do ativo; `recent` = só as últimas (consulta periódica)
pub async fn history(k: &Key, recent: Option<i64>) -> Result<Vec<Bar>, String> {
    static SERIES: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default); let _g = if recent.is_some() { &POLL } else { &GATE }.acquire().await.map_err(|e| e.to_string())?; let mut ser = String::new();
    if k.src == "ks" { let c = SERIES.lock().unwrap_or_else(|p| p.into_inner()).get(&k.sym).cloned(); ser = match c { Some(c) => c, None => { let v = so::kalshi_series(&k.sym, &get(&so::kalshi_market(&k.sym), None).await?); SERIES.lock().unwrap_or_else(|p| p.into_inner()).insert(k.sym.clone(), v.clone()); v } }; }
    let r = so::rest(k.src, &k.sym, k.tf, recent, now_ms() as i64, &ser); so::rows(k.src, k.tf, &get(&r.url, r.post).await?)
}
/// preço de agora das pools de uma rede (DexScreener)
pub async fn dex(net: &str, s: &[String]) -> Vec<(String, [f64; 2])> { let mut v = vec![]; for c in s.chunks(30) { let Ok(_g) = POLL.acquire().await else { return v }; if let Ok(j) = get(&so::dex_url(net, c), None).await { v.extend(so::dex_rows(&j)); } } v }

/* Binance e Bybit mandam centenas de mensagens por segundo: leitura direta, sem montar o JSON inteiro */
#[derive(Deserialize)] struct Bn<'a> { stream: &'a str, #[serde(borrow)] data: BnD<'a> } #[derive(Deserialize)] struct BnD<'a> { #[serde(borrow)] k: BnK<'a> }
#[derive(Deserialize)] struct BnK<'a> { t: i64, o: &'a str, h: &'a str, l: &'a str, c: &'a str, v: &'a str }
#[derive(Deserialize)] struct By<'a> { topic: &'a str, #[serde(borrow)] data: Vec<ByK<'a>> } #[derive(Deserialize)] struct ByK<'a> { start: i64, open: &'a str, high: &'a str, low: &'a str, close: &'a str, volume: &'a str }
fn fast<'a>(c: &str, s: &'a str) -> Option<(&'a str, Bar)> {
    let (w, t, b) = if matches!(c, "yl" | "ys") { let m: By = serde_json::from_str(s).ok()?; let d = m.data.last()?; (m.topic, d.start, [d.open, d.high, d.low, d.close, d.volume]) } else { let m: Bn = serde_json::from_str(s).ok()?; let k = m.data.k; (m.stream, k.t, [k.o, k.h, k.l, k.c, k.v]) };
    let b = b.map(|x| x.parse::<f64>().unwrap_or(f64::NAN)); Some((w, Bar { t, o: b[0], h: b[1], l: b[2], c: b[3], v: b[4] }))
}

pub enum Cmd { Add(Key), Del(Key) }
pub enum Ev { Bar(Key, Bar), Tick(Key, f64, i64), Open(&'static str), Closed(&'static str, String) }
/// assinaturas de uma conexão: uma mesma cotação serve a todos os tempos gráficos do ativo
#[derive(Default)] struct Wires { m: BTreeMap<String, Vec<Key>>, last: HashMap<String, i64>, add: BTreeSet<String>, del: BTreeSet<String>, due: Option<Instant> }
impl Wires {
    fn cmd(&mut self, c: Cmd) {
        match c { Cmd::Add(k) => { let w = so::wire(k.src, &k.sym, k.tf); let v = self.m.entry(w.clone()).or_default(); if v.is_empty() { if !self.del.remove(&w) { self.add.insert(w); } } if !v.contains(&k) { v.push(k); } }
            Cmd::Del(k) => { let w = so::wire(k.src, &k.sym, k.tf); if let Some(v) = self.m.get_mut(&w) { v.retain(|x| *x != k); if v.is_empty() { self.m.remove(&w); self.last.remove(&w); if !self.add.remove(&w) { self.del.insert(w); } } } } }
        if self.due.is_none() { self.due = Some(Instant::now() + Duration::from_millis(250)); }
    }
    fn all(&self) -> Vec<String> { self.m.keys().cloned().collect() }
    /// o que mudou desde a última vez, em mensagens
    fn flush(&mut self, c: &str, st: &mut St) -> Vec<String> {
        self.due = None; let now = now_ms() as i64; let (a, d): (Vec<_>, Vec<_>) = (std::mem::take(&mut self.add).into_iter().collect(), std::mem::take(&mut self.del).into_iter().collect());
        if so::full(c) { return if (a.is_empty() && d.is_empty()) || self.m.is_empty() { vec![] } else { so::subs(c, true, &self.all(), st, now) }; }
        let mut v = if d.is_empty() { vec![] } else { so::subs(c, false, &d, st, now) }; if !a.is_empty() { v.extend(so::subs(c, true, &a, st, now)); } v
    }
    /// só a vela mais nova de cada mensagem, nunca uma anterior à última (as fotos iniciais trazem o histórico)
    fn out(&mut self, items: Vec<(String, Item)>) -> Vec<Ev> {
        let mut best: Vec<(String, Item)> = vec![]; for (w, i) in items { match best.iter_mut().find(|x| x.0 == w) { Some(x) => if !matches!((&i, &x.1), (Item::Bar(n), Item::Bar(o)) if n.t < o.t) { x.1 = i; }, None => best.push((w, i)) } }
        let mut v = vec![]; for (w, i) in best { let Some(ks) = self.m.get(&w) else { continue }; match i { Item::Tick(p, t) => if p.is_finite() { v.extend(ks.iter().map(|k| Ev::Tick(k.clone(), p, t))); },
            Item::Bar(b) => { if !b.c.is_finite() || b.t <= 0 || self.last.get(&w).is_some_and(|l| b.t < *l) { continue; } self.last.insert(w, b.t); v.extend(ks.iter().map(|k| Ev::Bar(k.clone(), b))); } } } v
    }
}
fn text(c: &str, b: &[u8]) -> Option<String> { if matches!(c, "ht" | "bx") { let mut s = String::new(); flate2::read::GzDecoder::new(b).take(8 << 20).read_to_string(&mut s).ok()?; Some(s) } else { String::from_utf8(b.to_vec()).ok() } }
async fn url(c: &'static str) -> Result<String, String> { if let Some(m) = &*MOCK { return Ok(format!("ws://{m}/ws/{c}")); } if c == "kc" { return so::kucoin(&get(so::ws_url(c), Some(String::new())).await?, now_ms() as i64).ok_or("sem endereço".into()); } Ok(so::ws_url(c).into()) }
type Tx = std::pin::Pin<Box<dyn futures_util::Sink<Message, Error = String> + Send>>; type Rx = std::pin::Pin<Box<dyn futures_util::Stream<Item = Result<Message, String>> + Send>>;
async fn open(c: &'static str) -> Result<(Tx, Rx), String> {
    let u = url(c).await?; if c == "xt" {   // a XT só aceita conexão com compressão (permessage-deflate), que o tungstenite não tem
        use yawc::{close::CloseCode, Frame, OpCode, Options, WebSocket}; let w = WebSocket::connect(u.parse().map_err(|_| "endereço inválido")?).with_options(Options::default().with_low_latency_compression().server_no_context_takeover().client_no_context_takeover().with_limits(1 << 20, 2 << 20)).await.map_err(|e| e.to_string())?; let (tx, rx) = w.split();
        return Ok((Box::pin(tx.sink_map_err(|e| e.to_string()).with(|m: Message| std::future::ready(Ok::<_, String>(match m { Message::Text(t) => Frame::text(t.to_string()), _ => Frame::close(CloseCode::Normal, "") })))), Box::pin(rx.map(|f| { let (o, _, b) = f.into_parts(); Ok(match o { OpCode::Text => Message::text(String::from_utf8_lossy(&b).into_owned()), OpCode::Close => return Err("fechada".into()), _ => Message::Ping(Default::default()) }) }))));
    }
    let mut r = u.into_client_request().map_err(|e| e.to_string())?; r.headers_mut().insert("user-agent", axum::http::HeaderValue::from_static("tradingmiu-alerts")); let (tx, rx) = tokio_tungstenite::connect_async(r).await.map_err(|e| e.to_string())?.0.split(); Ok((Box::pin(tx.sink_map_err(|e| e.to_string())), Box::pin(rx.map(|m| m.map_err(|e| e.to_string())))))
}
/// mantém uma conexão: assina, reassina depois de cair e desliga quando ninguém usa
pub async fn run(c: &'static str, mut rx: mpsc::UnboundedReceiver<Cmd>, tx: mpsc::Sender<Ev>) {
    let mut w = Wires::default(); let mut retry = 0u32; let (hot, raw) = (matches!(c, "bf" | "bs" | "yl" | "ys"), c.starts_with("mx") && c != "mxf"); let quiet = Duration::from_secs(if matches!(c, "yh" | "pm") { 900 } else { 90 });
    loop {
        while w.m.is_empty() { match rx.recv().await { Some(x) => w.cmd(x), None => return } }
        let mut opened = None;
        let why = match timeout(Duration::from_secs(15), open(c)).await {
            Err(_) => "não abriu em 15 s".to_string(), Ok(Err(e)) => e,
            Ok(Ok((mut out, mut ws))) => {
                opened = Some(Instant::now()); let mut st = St::default(); let every = so::ping(c, &[], 0).map_or(20, |p| p.1); let mut ping = tokio::time::interval(Duration::from_secs(every)); ping.tick().await; let mut last = Instant::now();
                let r: Result<(), String> = async {
                    if c == "cr" { sleep(Duration::from_millis(1500)).await; }   // a Crypto.com pede essa espera antes da primeira assinatura
                    while let Ok(x) = rx.try_recv() { w.cmd(x); } w.add.clear(); w.del.clear(); w.due = None; w.last.clear(); if w.m.is_empty() { return Ok(()); }
                    for m in so::subs(c, true, &w.all(), &mut st, now_ms() as i64) { out.send(Message::text(m)).await?; } if tx.send(Ev::Open(c)).await.is_err() { return Ok(()); }
                    loop { let due = w.due; tokio::select! {
                        m = ws.next() => { last = Instant::now(); let t = match m { None => return Err("conexão encerrada".into()), Some(Err(e)) => return Err(e), Some(Ok(Message::Close(c))) => return Err(c.map_or("fechada".into(), |c| format!("fechada ({} {})", c.code, c.reason))),
                                Some(Ok(Message::Text(t))) => t.to_string(), Some(Ok(Message::Binary(b))) if raw => { for e in w.out(so::parse_bin(&b)) { if tx.send(e).await.is_err() { return Ok(()); } } continue } Some(Ok(Message::Binary(b))) => match text(c, &b) { Some(t) => t, None => continue }, _ => continue };
                            if hot { if let Some((k, b)) = fast(c, &t) { if let Some(ks) = w.m.get(k) { for k in ks { if tx.send(Ev::Bar(k.clone(), b)).await.is_err() { return Ok(()); } } } } continue; }
                            if let Some(r) = so::reply(c, &t) { out.send(Message::text(r)).await?; continue; }
                            let Ok(v) = serde_json::from_str::<Value>(&t) else { continue }; for e in w.out(so::parse(c, &v, &mut st, now_ms() as i64)) { if tx.send(e).await.is_err() { return Ok(()); } } }
                        x = rx.recv() => match x { None => return Ok(()), Some(x) => { w.cmd(x); if w.m.is_empty() { let _ = out.close().await; w.del.clear(); w.due = None; return Ok(()); } } },
                        /* assinaturas que chegam juntas vão numa mensagem só: a Binance derruba quem manda mais de 10 por segundo */
                        _ = tokio::time::sleep_until(due.unwrap_or_else(Instant::now)), if due.is_some() => for m in w.flush(c, &mut st) { out.send(Message::text(m)).await?; },
                        _ = ping.tick() => { if last.elapsed() > quiet { return Err(format!("sem dados há {} s", quiet.as_secs())); } if let Some((m, _)) = so::ping(c, &w.all(), now_ms() as i64) { out.send(Message::text(m)).await?; } }
                    } }
                }.await;
                match r { Ok(()) => { if rx.is_closed() || tx.is_closed() { return; } retry = 0; continue; } Err(e) => e }
            }
        };
        /* quem abre e derruba na hora conta como falha: espera cada vez mais */
        if opened.is_some_and(|t| t.elapsed() > Duration::from_secs(30)) { retry = 0; } let wait = (2u64 << retry.min(5)).min(60); retry += 1; eprintln!("[motor] {c}: {why}; reconectando em {wait}s"); if tx.send(Ev::Closed(c, why)).await.is_err() { return; } sleep(Duration::from_secs(wait)).await;
    }
}
