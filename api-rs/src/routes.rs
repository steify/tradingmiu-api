//! Rotas já migradas para o Axum. Regra da migração: quando algo sai do caminho comum (corpo inválido, banco fora, texto que
//! precisa de tradução), a função devolve None e o pedido segue para o servidor em Node, que responde como sempre respondeu.
use crate::{auth, sync, App};
use axum::{body::{Body, Bytes}, extract::{Request, State}, http::{header, request::Parts, HeaderMap, Response, StatusCode}};
use redis::AsyncCommands;
use serde_json::{json, value::RawValue, Map, Value};
use std::{collections::HashMap, sync::atomic::Ordering::Relaxed, time::{Duration, SystemTime, UNIX_EPOCH}};
use tokio_postgres::types::ToSql;
use uuid::Uuid;

pub type Res = Response<Body>;
pub struct User { pub id: Uuid, pub lang: Option<String>, pub admin: bool }
pub fn now_ms() -> f64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as f64 }
pub fn raw_json(code: StatusCode, b: impl Into<Bytes>) -> Res { let b = b.into(); Response::builder().status(code).header("content-type", "application/json; charset=utf-8").header("content-length", b.len()).body(Body::from(b)).unwrap() }
pub fn js(code: StatusCode, v: Value) -> Res { raw_json(code, v.to_string()) }
pub fn ok(v: Value) -> Option<Res> { Some(js(StatusCode::OK, v)) }
pub fn too_many(s: u64, lang: Option<&str>) -> Res { let mut r = js(StatusCode::TOO_MANY_REQUESTS, json!({ "statusCode": 429, "message": crate::i18n::tr(lang, "tooMany", &[]), "retryAfter": s })); r.headers_mut().insert(header::RETRY_AFTER, s.into()); r }
/// endereço de quem pediu, já descontados os nossos proxies
#[derive(Clone, Copy)] pub struct Ip(pub std::net::IpAddr);
pub fn lang_of(h: &HeaderMap) -> Option<&'static str> { h.get(header::ACCEPT_LANGUAGE).and_then(|v| v.to_str().ok()).and_then(auth::norm_lang) }
fn text(r: &tokio_postgres::Row, i: usize) -> Option<Box<RawValue>> { r.get::<_, Option<String>>(i).and_then(|s| RawValue::from_string(s).ok()) }

impl App {
    pub async fn client(&self) -> Option<deadpool_postgres::Client> { self.pool.as_ref()?.get().await.map_err(|e| eprintln!("[axum] banco: {e}")).ok() }
    pub async fn q(&self, sql: &str, p: &[&(dyn ToSql + Sync)]) -> Option<Vec<tokio_postgres::Row>> {
        let c = self.client().await?;
        let s = c.prepare_cached(sql).await.map_err(|e| eprintln!("[axum] consulta: {e}")).ok()?;
        c.query(&s, p).await.map_err(|e| eprintln!("[axum] consulta: {e}")).ok()
    }
    /// quem está pedindo: token válido e conta ativa (papel e bloqueio sempre lidos do banco). Err(Some) = resposta pronta; Err(None) = deixa com o Node
    pub async fn user(&self, h: &HeaderMap, write: bool) -> Result<User, Option<Res>> {
        let deny = || Err(Some(js(StatusCode::UNAUTHORIZED, json!({ "message": "Unauthorized", "statusCode": 401 }))));
        let Some(id) = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).and_then(|t| auth::verify(t, &self.secret, now_ms() / 1000.0)) else { return deny() };
        let rows = self.q("SELECT disabled, role, lang FROM users WHERE id = $1", &[&id]).await.ok_or(None)?;
        let Some(r) = rows.first().filter(|r| !r.get::<_, bool>(0)) else { return deny() };
        let mut u = User { id, lang: r.get(2), admin: r.get::<_, String>(1) == "admin" };
        if let Some(l) = lang_of(h).filter(|l| u.lang.as_deref() != Some(l)) { u.lang = Some(l.into()); self.q("UPDATE users SET lang = $2, updated_at = now() WHERE id = $1", &[&id, &l]).await; }
        if !u.admin { let s = self.limits.account(id.as_u128(), write); if s > 0 { return Err(Some(too_many(s, lang_of(h)))); } }
        Ok(u)
    }
    pub async fn publish(&self, v: Value) { let _: redis::RedisResult<()> = self.redis.clone().publish("alerts:ev", v.to_string()).await; }
}
#[macro_export] macro_rules! user { ($a:expr, $h:expr, $w:expr) => { match $a.user($h, $w).await { Ok(u) => u, Err(Some(r)) => return Some(r), Err(None) => return None } }; }
/// GET: tenta aqui; se não der, o mesmo pedido vai para o Node
#[macro_export] macro_rules! get_route { ($name:ident, $f:ident) => { pub async fn $name(State(a): State<App>, req: Request) -> Res {
    if a.booted.load(Relaxed) { let (p, b) = req.into_parts(); if let Some(r) = $f(&a, &p).await { return r; } return a.proxy(Request::from_parts(p, b)).await; } a.proxy(req).await } }; }
/// com corpo: lê uma vez e, se precisar, repassa os mesmos bytes ao Node
#[macro_export] macro_rules! body_route { ($name:ident, $f:ident) => { pub async fn $name(State(a): State<App>, req: Request) -> Res {
    let plain = |h: &axum::http::HeaderMap| h.get(header::CONTENT_ENCODING).is_none() && h.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("application/json")) && h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("Bearer "));
    if !a.booted.load(Relaxed) || !plain(req.headers()) { return a.proxy(req).await; }
    let (p, b) = req.into_parts();
    let b = match tokio::time::timeout(Duration::from_secs(180), axum::body::to_bytes(b, 8 << 20)).await { Ok(Ok(b)) => b, Ok(Err(_)) => return js(StatusCode::PAYLOAD_TOO_LARGE, json!({ "statusCode": 413, "message": "request entity too large" })), Err(_) => return js(StatusCode::REQUEST_TIMEOUT, json!({ "statusCode": 408, "message": "Request Timeout" })) };
    if let Some(r) = $f(&a, &p, &b).await { return r; }
    a.proxy(Request::from_parts(p, Body::from(b))).await } }; }

pub fn small(h: &HeaderMap) -> bool { let g = |k| h.get(k).and_then(|v| v.to_str().ok()); g(header::CONTENT_ENCODING).is_none() && g(header::CONTENT_TYPE).is_some_and(|v| v.starts_with("application/json")) && g(header::CONTENT_LENGTH).and_then(|v| v.parse::<usize>().ok()).is_some_and(|n| n <= 65536) }
/// sem login (entrar, cadastrar, renovar): corpo pequeno e JSON puro; o resto vai para o Node
#[macro_export] macro_rules! open_route { ($name:ident, $f:ident) => { pub async fn $name(State(a): State<App>, req: Request) -> Res {
    let plain = $crate::routes::small(req.headers());
    if !a.booted.load(Relaxed) || !plain { return a.proxy(req).await; }
    let (p, b) = req.into_parts(); let b = match tokio::time::timeout(Duration::from_secs(30), axum::body::to_bytes(b, 65536)).await { Ok(Ok(b)) => b, _ => return js(StatusCode::REQUEST_TIMEOUT, json!({ "statusCode": 408, "message": "Request Timeout" })) };
    if let Some(r) = $f(&a, &p, &b).await { return r; } a.proxy(Request::from_parts(p, Body::from(b))).await } }; }

/* ---------- saúde ---------- */
pub async fn health(State(a): State<App>) -> Res {
    let db = a.q("SELECT 1", &[]).await.is_some(); let rd = tokio::time::timeout(Duration::from_secs(3), async { let r: redis::RedisResult<String> = redis::cmd("PING").query_async(&mut a.redis.clone()).await; r.is_ok() }).await.unwrap_or(false); let node = a.ready.load(Relaxed);
    let good = db && rd && node; let s = |x| if x { "ok" } else { "down" };
    let t = a.q(r#"SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')"#, &[]).await.and_then(|r| r.first().map(|r| r.get::<_, String>(0)));
    let e = a.engine.lock().unwrap_or_else(|p| p.into_inner()).clone(); let mut o = json!({ "status": if good { "ok" } else { "degraded" }, "db": s(db), "redis": s(rd), "time": t, "server": "axum", "node": s(node), "streams": a.hub.size() }); if !e.is_null() { o["engine"] = e; }
    js(if good { StatusCode::OK } else { StatusCode::SERVICE_UNAVAILABLE }, o)
}

/* ---------- estado sincronizado ---------- */
const PART: &str = "SELECT version, (SELECT jsonb_object_agg(key, value) FROM jsonb_each(CASE WHEN jsonb_typeof(data->'app') = 'object' THEN data->'app' ELSE '{}'::jsonb END) WHERE key = ANY($2::text[]))::text FROM user_state WHERE user_id = $1";
async fn part(a: &App, u: Uuid) -> Option<(i32, Map<String, Value>)> {
    let r = a.q(PART, &[&u, &&sync::KEYS[..]]).await?;
    Some(match r.first() { Some(r) => (r.get(0), r.get::<_, Option<String>>(1).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()), None => (0, Map::new()) })
}
async fn state_sync_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false); let (v, app) = part(a, u.id).await?; let mut o = Map::new(); o.insert("version".into(), v.into());
    for (g, keys) in sync::GROUPS { let mut x = Map::new(); x.insert("at".into(), sync::js(sync::at(Some(&app), g))); for k in keys { if let Some(v) = app.get(*k) { x.insert((*k).into(), v.clone()); } } o.insert(g.into(), x.into()); }
    ok(o.into())
}
get_route!(state_sync, state_sync_);
async fn state_get_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false);
    let r = a.q(r#"SELECT version, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), data::text FROM user_state WHERE user_id = $1"#, &[&u.id]).await?;
    Some(raw_json(StatusCode::OK, match r.first() { Some(r) => format!(r#"{{"data":{},"version":{},"updatedAt":"{}"}}"#, r.get::<_, String>(2), r.get::<_, i32>(0), r.get::<_, String>(1)), None => r#"{"data":{},"version":0,"updatedAt":null}"#.into() }))
}
get_route!(state_get, state_get_);
const PUT: &str = r#"INSERT INTO user_state (user_id, data, version) VALUES ($1, $2::text::jsonb, 1) ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, version = user_state.version + 1, updated_at = now()
  WHERE user_state.version = $3 RETURNING version, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')"#;
async fn state_put_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let mut o: Map<String, Value> = serde_json::from_slice(b).ok()?;
    let base = match o.get("baseVersion") { None => None, Some(v) => Some(v.as_i64().filter(|n| *n >= 0)?) };
    let mut data = o.shift_remove("data")?; o.shift_remove("baseVersion"); if !o.is_empty() || !data.is_object() || data.get("app").is_some_and(|x| !x.is_object()) { return None; }   // inválido: o Node explica o erro
    let u = user!(a, &p.headers, true); sync::strip(&mut data);
    for _ in 0..5 {
        let (v, cur) = part(a, u.id).await?; if base.is_some_and(|b| b != v as i64) { return None; }
        let inc = data.get_mut("app").and_then(|x| x.as_object_mut());
        let changed: Vec<&str> = sync::GROUPS.iter().map(|g| g.0).filter(|g| sync::at(inc.as_deref(), g) > sync::at(Some(&cur), g)).collect();
        let kept = sync::merge(inc, Some(&cur)); let txt = data.to_string(); if txt.len() > a.max_state { return None; }
        let rows = a.q(PUT, &[&u.id, &txt, &v]).await?; let Some(r) = rows.first() else { continue };   // outro aparelho salvou no meio: junta de novo
        let nv: i32 = r.get(0); if !changed.is_empty() { a.publish(json!({ "u": u.id, "k": "sync", "d": { "groups": changed, "version": nv } })).await; }
        let mut out = json!({ "version": nv, "updatedAt": r.get::<_, String>(1) }); if !kept.is_empty() { out["kept"] = kept.into(); } return ok(out);
    }
    None
}
body_route!(state_put, state_put_);

/* ---------- alertas ---------- */
#[derive(serde::Serialize)] #[serde(rename_all = "camelCase")] struct Rule { cid: String, kind: String, active: bool, params: Option<Box<RawValue>>, problem: Option<String>, last_fired_at: Option<String> }
#[derive(serde::Serialize)] struct Rules { gone: Vec<String>, rules: Vec<Rule> }
async fn alerts_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false);
    let rows = a.q(r#"SELECT cid, kind, active, params::text, problem, to_char(last_fired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM alert_rules WHERE user_id = $1 ORDER BY created_at"#, &[&u.id]).await?;
    let rules: Vec<Rule> = rows.iter().map(|r| Rule { cid: r.get(0), kind: r.get(1), active: r.get(2), params: text(r, 3), problem: r.get(4), last_fired_at: r.get(5) }).collect();
    if u.lang.as_deref().is_some_and(|l| l != "pt") && rules.iter().any(|r| r.problem.is_some()) { return None; }   // o aviso é traduzido no Node
    let h: Vec<(String, String)> = redis::cmd("HGETALL").arg(format!("alerts:gone:{}", u.id)).query_async(&mut a.redis.clone()).await.unwrap_or_default(); let lim = now_ms() - 30.0 * 864e5;
    let gone = h.into_iter().filter(|(_, t)| t.parse::<f64>().is_ok_and(|t| t > lim)).map(|x| x.0).collect();
    Some(raw_json(StatusCode::OK, serde_json::to_vec(&Rules { gone, rules }).ok()?))
}
get_route!(alerts, alerts_);
/// consulta simples: repetição ou colchetes (o Node vira lista/objeto) ficam com o Node
pub fn query(p: &Parts) -> Option<HashMap<String, String>> {
    let v = axum::extract::Query::<Vec<(String, String)>>::try_from_uri(&p.uri).ok()?.0; let n = v.len(); if v.iter().any(|(k, _)| k.contains('[')) { return None; }
    let m: HashMap<_, _> = v.into_iter().collect(); (m.len() == n).then_some(m)
}
/// pedaço i do caminho (/api/community/u/ana → 4 = "ana"), já decodificado
pub fn param(p: &Parts, i: usize) -> Option<String> {
    let s = p.uri.path().split('/').nth(i)?.as_bytes(); let mut o = Vec::with_capacity(s.len()); let mut k = 0;
    while k < s.len() { if s[k] == b'%' { o.push(u8::from_str_radix(std::str::from_utf8(s.get(k + 1..k + 3)?).ok()?, 16).ok()?); k += 3; } else { o.push(s[k]); k += 1; } }
    String::from_utf8(o).ok().filter(|s| !s.is_empty() && !s.contains('\0'))
}
/// resposta sem ETag (arquivos e imagens)
#[derive(Clone)] pub struct NoTag;
pub fn iso(s: &str) -> bool { let b = s.as_bytes(); (20..=27).contains(&b.len()) && b.iter().enumerate().all(|(i, c)| match i { 4 | 7 => *c == b'-', 10 => *c == b'T', 13 | 16 => *c == b':', _ if i == b.len() - 1 => *c == b'Z', 19 => *c == b'.', _ => c.is_ascii_digit() }) }
#[derive(serde::Serialize)] struct Ev { t: String, text: String, sent: String, cid: Option<String> }
async fn log_(a: &App, p: &Parts) -> Option<Res> {
    let q = query(p)?; let n = match q.get("limit") { None => 50, Some(x) if x.is_empty() => 50, Some(x) => x.parse::<i64>().ok().map(|n| if n == 0 { 50 } else { n.clamp(1, 1000) })? };
    let since = q.get("since").filter(|s| !s.is_empty()); if since.is_some_and(|s| !iso(s)) { return None; }
    let u = user!(a, &p.headers, false);
    let sql = |w: &str| format!(r#"SELECT to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), e.text, e.sent, r.cid FROM (SELECT * FROM alert_events WHERE user_id = $1 {w} ORDER BY created_at DESC LIMIT $2) e LEFT JOIN alert_rules r ON r.id = e.rule_id AND r.user_id = $1 ORDER BY e.created_at DESC"#);
    let rows = match since { Some(s) => a.q(&sql("AND created_at > $3::text::timestamptz"), &[&u.id, &n, s]).await?, None => a.q(&sql(""), &[&u.id, &n]).await? };
    let ev: Vec<Ev> = rows.iter().map(|r| Ev { t: r.get(0), text: r.get(1), sent: r.get(2), cid: r.get(3) }).collect();
    Some(raw_json(StatusCode::OK, format!(r#"{{"events":{}}}"#, serde_json::to_string(&ev).ok()?)))
}
get_route!(log, log_);
const PAGE: usize = 5000;
#[derive(serde::Serialize)] struct EvAll { t: String, text: String, sent: String, name: Option<String>, symbol: Option<String>, tf: Option<String> }
async fn log_all_(a: &App, p: &Parts) -> Option<Res> {
    let q = query(p)?; let cur = match q.get("cursor").filter(|c| !c.is_empty()) { None => None, Some(c) => { let (t, i) = c.split_once('_')?; if !iso(t) { return None; } Some((t.to_string(), Uuid::parse_str(i).ok()?)) } };
    let u = user!(a, &p.headers, false); let lim = PAGE as i64 + 1;
    let sql = |w: &str| format!(r#"SELECT id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), text, sent, name, symbol, tf FROM alert_events WHERE user_id = $1 {w} ORDER BY created_at DESC, id DESC LIMIT $2"#);
    let mut rows = match &cur { Some((t, i)) => a.q(&sql("AND (created_at, id) < ($3::text::timestamptz, $4)"), &[&u.id, &lim, t, i]).await?, None => a.q(&sql(""), &[&u.id, &lim]).await? };
    let more = rows.len() > PAGE; rows.truncate(PAGE);
    let next = if more { rows.last().map(|r| format!("{}_{}", r.get::<_, String>(1), r.get::<_, Uuid>(0))) } else { None };
    let ev: Vec<EvAll> = rows.iter().map(|r| EvAll { t: r.get(1), text: r.get(2), sent: r.get(3), name: r.get(4), symbol: r.get(5), tf: r.get(6) }).collect();
    let mut r = raw_json(StatusCode::OK, format!(r#"{{"events":{},"next":{}}}"#, serde_json::to_string(&ev).ok()?, json!(next))); r.headers_mut().insert(header::CACHE_CONTROL, "no-store".parse().unwrap()); Some(r)
}
get_route!(log_all, log_all_);
async fn stream_(a: &App, p: &Parts) -> Option<Res> { let u = user!(a, &p.headers, false); Some(a.hub.open(u.id, "retry: 5000\n: ok\n\n")) }
get_route!(stream, stream_);
pub async fn app_events(State(a): State<App>) -> Res { a.hub.open(Uuid::nil(), "\n") }

/* ---------- "lido" das notificações (src/alerts/read.service.ts) ---------- */
#[derive(serde::Serialize, serde::Deserialize, Default)] pub struct Read { #[serde(default)] seen: Value, #[serde(default)] read: Vec<String> }
async fn read_state(a: &App, u: Uuid) -> Read {
    let raw: Option<String> = a.redis.clone().get(format!("alerts:read:{u}")).await.unwrap_or(None);
    let mut r: Read = raw.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default(); if !r.seen.is_number() { r.seen = 0.into(); } r
}
async fn read_get_(a: &App, p: &Parts) -> Option<Res> { let u = user!(a, &p.headers, false); ok(serde_json::to_value(read_state(a, u.id).await).ok()?) }
get_route!(read_get, read_get_);
/// "c" + horário em ms (13 dígitos) + texto, cortada em 520 unidades UTF-16 (como o JavaScript conta)
pub fn read_key(k: &str) -> Option<String> {
    let b = k.as_bytes(); if b.len() < 14 || b[0] != b'c' || !b[1..14].iter().all(u8::is_ascii_digit) { return None; }
    let mut n = 0; Some(k.chars().take_while(|c| { n += c.len_utf16(); n <= 520 }).collect())
}
async fn read_post_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o: Map<String, Value> = serde_json::from_slice(b).ok()?; let u = user!(a, &p.headers, true);
    let seen = o.get("seen").and_then(Value::as_f64).filter(|s| *s > 0.0 && *s < now_ms() + 864e5); let mut keys: Vec<String> = Vec::new();
    for k in o.get("key").into_iter().chain(o.get("keys").and_then(Value::as_array).into_iter().flat_map(|x| x.iter().take(500))).filter_map(Value::as_str).filter_map(read_key) { if !keys.contains(&k) { keys.push(k); } }
    ok(serde_json::to_value(mark_read(a, u.id, seen, keys).await?).ok()?)
}
/// marca como lido (até um horário e/ou um a um) e avisa os outros aparelhos da conta
pub async fn mark_read(a: &App, u: Uuid, seen: Option<f64>, keys: Vec<String>) -> Option<Read> {
    let mut st = read_state(a, u).await; if let Some(s) = seen { if s > st.seen.as_f64().unwrap_or(0.0) { st.seen = sync::js(s); st.read.clear(); } }
    let have: std::collections::HashSet<&String> = st.read.iter().collect(); let add: Vec<String> = keys.into_iter().filter(|k| !have.contains(k)).collect();
    if !add.is_empty() { st.read.extend(add.iter().cloned()); let n = st.read.len(); if n > 1000 { st.read.drain(..n - 1000); } }
    let _: redis::RedisResult<()> = a.redis.clone().set(format!("alerts:read:{u}"), serde_json::to_string(&st).ok()?).await;
    if seen.is_some() || !add.is_empty() {
        let mut m = json!({ "u": u, "k": "read" }); if let Some(s) = seen { m["seen"] = sync::js(s); }
        match add.len() { 0 => {} 1 => m["key"] = add[0].clone().into(), _ => m["keys"] = add.into() } a.publish(m).await;
    }
    Some(st)
}
body_route!(read_post, read_post_);
