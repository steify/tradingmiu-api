//! Tempo real (Server-Sent Events): /alerts/stream por conta e /app/events para todos. Os eventos chegam pelo Redis.
use crate::rare::Diag;
use axum::{body::Body, http::Response};
use bytes::Bytes;
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::{collections::HashMap, convert::Infallible, sync::{atomic::{AtomicU64, Ordering::Relaxed}, Arc, Mutex}, time::Duration};
use tokio::sync::mpsc::{channel, Sender};
use uuid::Uuid;

const PER_USER: usize = 10;   // mais que isso: a mais antiga da conta sai
const BUF: usize = 64;        // aparelho que não lê: a conexão cai e o app reconecta (o histórico cobre o intervalo)
type Conns = HashMap<Uuid, Vec<(u64, Sender<Bytes>)>>;
#[derive(Default)] pub struct Hub { conns: Mutex<Conns>, seq: AtomicU64, pub diag: crate::rare::Diag }
struct Leave { h: Arc<Hub>, u: Uuid, id: u64 }
impl Drop for Leave { fn drop(&mut self) { let mut c = self.h.lock(); if let Some(v) = c.get_mut(&self.u) { v.retain(|x| x.0 != self.id); if v.is_empty() { c.remove(&self.u); } } } }

impl Hub {
    fn lock(&self) -> std::sync::MutexGuard<'_, Conns> { self.conns.lock().unwrap_or_else(|e| e.into_inner()) }
    /// `u` nulo = canal público (/app/events), sem teto por conta
    pub fn open(self: &Arc<Self>, u: Uuid, hello: &'static str) -> Response<Body> {
        let (tx, rx) = channel::<Bytes>(BUF); let id = self.seq.fetch_add(1, Relaxed); let _ = tx.try_send(Bytes::from_static(hello.as_bytes()));
        { let mut c = self.lock(); let v = c.entry(u).or_default(); if !u.is_nil() && v.len() >= PER_USER { v.remove(0); } v.push((id, tx)); }
        let g = Leave { h: self.clone(), u, id };
        let s = tokio_stream::wrappers::ReceiverStream::new(rx).map(move |b| { let _g = &g; Ok::<_, Infallible>(b) });
        Response::builder().header("content-type", "text/event-stream; charset=utf-8").header("cache-control", "no-cache, no-transform").header("x-accel-buffering", "no").body(Body::from_stream(s)).unwrap()
    }
    fn send(v: &mut Vec<(u64, Sender<Bytes>)>, b: &Bytes) { v.retain(|x| x.1.try_send(b.clone()).is_ok()); }
    pub fn to(&self, u: Uuid, line: String) { let b = Bytes::from(line); let mut c = self.lock(); if let Some(v) = c.get_mut(&u) { Self::send(v, &b); if v.is_empty() { c.remove(&u); } } }
    fn ping(&self) { let (a, p) = (Bytes::from_static(b": ping\n\n"), Bytes::from_static(b"event: ping\ndata: \n\n")); self.lock().retain(|u, v| { Self::send(v, if u.is_nil() { &p } else { &a }); !v.is_empty() }); }
    pub fn close(&self) { self.lock().clear(); }
    pub fn size(&self) -> usize { self.lock().values().map(Vec::len).sum() }

    pub async fn run(self: Arc<Self>, url: String) {
        let me = self.clone(); tokio::spawn(async move { let mut t = tokio::time::interval(Duration::from_secs(25)); t.tick().await; loop { t.tick().await; me.ping(); } });
        loop {
            match Self::listen(&self, &url).await { Ok(()) => eprintln!("[axum] Redis: assinatura encerrada; refazendo"), Err(e) => eprintln!("[axum] Redis: {e}; refazendo a assinatura") }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }
    async fn listen(&self, url: &str) -> redis::RedisResult<()> {
        let mut ps = redis::Client::open(url)?.get_async_pubsub().await?; ps.subscribe(&["alerts:ev", "app:ev", "alerts:diag", "alerts:host", "alerts:rsp"]).await?;
        let mut s = ps.on_message();
        while let Some(m) = s.next().await {
            let Ok(v) = serde_json::from_slice::<Value>(m.get_payload_bytes()) else { continue };
            match m.get_channel_name() { "alerts:diag" => { Diag::set(&self.diag.engine, v); continue; } "alerts:host" => { Diag::set(&self.diag.host, v); continue; } "alerts:rsp" => { self.diag.answer(v); continue; } _ => {} }
            if m.get_channel_name() == "app:ev" { if let Some(l) = app_line(&v) { self.to(Uuid::nil(), l); } continue; }
            if let Some(u) = v["u"].as_str().and_then(|u| Uuid::parse_str(u).ok()).filter(|u| !u.is_nil()) { self.to(u, line(&v)); }
        }
        Ok(())
    }
}
fn app_line(v: &Value) -> Option<String> { let p = v["platform"].as_str()?; (p.starts_with("windows") || p.starts_with("linux") || p == "android").then(|| format!("event: update\ndata: {v}\n\n")) }
/// a mesma linha que o servidor em Node escreve (src/alerts/stream.service.ts)
fn line(v: &Value) -> String {
    match v["k"].as_str() {
        Some(k @ ("sync" | "dm" | "cn")) => format!("event: {k}\ndata: {}\n\n", v.get("d").filter(|d| !d.is_null()).cloned().unwrap_or_else(|| json!({}))),
        Some("read") => { let mut o = json!({ "seen": v["seen"], "key": v["key"] }); if v["keys"].is_array() { o["read"] = v["keys"].clone(); } format!("event: read\ndata: {o}\n\n") }
        _ => { let mut o = serde_json::Map::new(); for k in ["t", "text"] { if let Some(x) = v.get(k) { o.insert(k.into(), x.clone()); } } o.insert("cid".into(), v["cid"].clone()); if !v["tk"].is_null() { o.insert("tk".into(), v["tk"].clone()); } format!("event: alert\ndata: {}\n\n", Value::Object(o)) }
    }
}
