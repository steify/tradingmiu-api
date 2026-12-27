//! Rotas de pouco uso: novidades, feedback, excluir a conta, tirar um login social, denúncias da comunidade, desligar e testar o Telegram,
//! webhook do TradingView, IP de saída, comparação e situação dos alertas, consumo do servidor.
use crate::{account::broken, body_route, calc::fixed, community::{cut, list, trim}, feed, get_route, hub::Hub, i18n::{tr, tr_pt}, routes::{js, lang_of, ok, param, raw_json, Res}, user, App};
use axum::{body::{Body, Bytes}, extract::{Request, State}, http::{header, request::Parts, StatusCode}};
use redis::AsyncCommands;
use serde_json::{json, Map, Value};
use std::{collections::{HashMap, VecDeque}, sync::{atomic::Ordering::Relaxed, LazyLock, Mutex}, time::{Duration, Instant}};
use tokio::sync::oneshot;
use uuid::Uuid;

type Obj = Map<String, Value>;
fn env(k: &str) -> String { std::env::var(k).unwrap_or_default().trim().to_string() }
fn no_store(mut r: Res) -> Option<Res> { r.headers_mut().insert(header::CACHE_CONTROL, "no-store".parse().unwrap()); Some(r) }
fn done() -> Option<Res> { ok(json!({ "ok": true })) }

/* ---------- novidades (src/news/posts.ts → news.json, por scripts/i18n-rust.js) ---------- */
async fn news_(_: &App, _: &Parts) -> Option<Res> { let mut r = raw_json(StatusCode::OK, include_str!("news.json").trim_end()); r.headers_mut().insert(header::CACHE_CONTROL, "public, max-age=300".parse().unwrap()); Some(r) }
get_route!(news, news_);

/* ---------- mensagens curtas pelo bot do Telegram ---------- */
fn esc(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;") }
async fn say(a: &App, chat: &str, text: &str, html: bool) -> bool {
    let t = env("TELEGRAM_BOT_TOKEN"); if t.is_empty() { return false; } let mut b = json!({ "chat_id": chat, "text": cut(text, 4000), "disable_web_page_preview": true }); if html { b["parse_mode"] = "HTML".into(); }
    for _ in 0..3 {
        match feed::get(&format!("https://api.telegram.org/bot{t}/sendMessage"), Some(b.to_string())).await {
            Ok(_) => return true, Err(e) if e == "HTTP 429" => tokio::time::sleep(Duration::from_secs(2)).await,
            Err(e) => { if e == "HTTP 403" { a.q("DELETE FROM telegram_links WHERE chat_id = $1", &[&chat]).await; } eprintln!("[axum] Telegram: {}", e.replace(&t, "***")); return false; }
        }
    } false
}
async fn chat_of(a: &App, u: Uuid) -> Option<Option<String>> { Some(a.q("SELECT chat_id::text FROM telegram_links WHERE user_id = $1", &[&u]).await?.first().map(|r| r.get(0))) }
async fn tg_del_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, true); let Some(c) = chat_of(a, u.id).await? else { return done() }; a.q("DELETE FROM telegram_links WHERE user_id = $1", &[&u.id]).await?; say(a, &c, &tr(u.lang.as_deref(), "tgUnlinked", &[]), false).await; done()
}
get_route!(tg_del, tg_del_);
async fn tg_test_(a: &App, p: &Parts) -> Option<Res> { let u = user!(a, &p.headers, true); let c = chat_of(a, u.id).await??; ok(json!({ "ok": say(a, &c, &tr(u.lang.as_deref(), "tgTest", &[]), false).await })) }
get_route!(tg_test, tg_test_);
/// feedback do app: chega no Telegram dos administradores. Até 5 por hora por conta
async fn feedback_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o: Obj = serde_json::from_slice(b).ok()?; let f = |k: &str| match o.get(k) { None | Some(Value::Null) => Some(""), Some(Value::String(s)) => Some(s.as_str()), _ => None }; let (text, kind, ver, plat) = (cut(trim(f("text")?), 3000), f("kind")?, f("ver")?, f("plat")?); if text.encode_utf16().count() < 3 { return None; }
    let kind = match kind { "bug" => "🐞 Problema", "ideia" => "💡 Ideia / melhoria", _ => "✉️ Mensagem" }; let u = user!(a, &p.headers, true);
    let chats: Vec<String> = a.q("SELECT l.chat_id::text FROM telegram_links l JOIN users u ON u.id = l.user_id WHERE u.role = 'admin'", &[]).await?.iter().map(|r| r.get(0)).collect(); if chats.is_empty() { return ok(json!({ "ok": false, "reason": "sem destino" })); }
    if !a.acts.hit(format!("feedback:{}", u.id), 5, 3600) { return Some(js(StatusCode::TOO_MANY_REQUESTS, json!({ "statusCode": 429, "message": tr_pt(lang_of(&p.headers), "muitas mensagens; tente mais tarde") }))); }
    let w: String = a.q("SELECT coalesce(nullif(email::text, ''), nullif(display_name, ''), id::text) FROM users WHERE id = $1", &[&u.id]).await?.first()?.get(0);
    let m = format!("<b>TradingMiu — {kind}</b>\nDe: {}\nApp: {} {}\n\n{}", esc(&w), esc(&cut(ver, 20)), esc(&cut(plat, 20)), esc(&text)); let r = futures_util::future::join_all(chats.iter().map(|c| say(a, c, &m, true))).await; ok(json!({ "ok": r.contains(&true) }))
}
body_route!(feedback, feedback_);

/* ---------- conta ---------- */
/// apaga a conta e tudo dela, numa transação. Só com a confirmação certa (o e-mail da conta, ou EXCLUIR)
async fn account_del_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o: Obj = serde_json::from_slice(b).ok()?; let c = trim(o.get("confirm")?.as_str()?).to_lowercase(); let u = user!(a, &p.headers, true); let rows = a.q("SELECT email::text, stripe_customer_id IS NOT NULL FROM users WHERE id = $1", &[&u.id]).await?; let row = rows.first()?; let e: Option<String> = row.get(0);
    if row.get::<_, bool>(1) { return None; }   // já passou pela Stripe: o Node cancela a assinatura antes de apagar
    if c != trim(e.as_deref().unwrap_or("EXCLUIR")).to_lowercase() { return None; }
    let mut c = a.client().await?; let r: Result<(), tokio_postgres::Error> = async { let t = c.transaction().await?; t.execute("DELETE FROM alert_events WHERE user_id = $1", &[&u.id]).await?; t.execute("DELETE FROM users WHERE id = $1", &[&u.id]).await?; t.commit().await }.await;
    if let Err(e) = r { eprintln!("[axum] excluir conta: {e}"); return broken(); }
    let _: redis::RedisResult<()> = a.redis.clone().publish("alerts:cmd", json!({ "op": "reload", "u": u.id }).to_string()).await; let mut r = Res::new(Body::empty()); *r.status_mut() = StatusCode::NO_CONTENT; Some(r)
}
body_route!(account_del, account_del_);
/// tira um login social; nunca o último jeito de entrar (as recusas saem do Node, sem nada gravado)
async fn unlink_(a: &App, p: &Parts) -> Option<Res> {
    let n = param(p, 4)?; if !["google", "github", "telegram", "microsoft", "facebook", "apple", "x"].contains(&n.as_str()) { return None; } let u = user!(a, &p.headers, true);
    let mut c = a.client().await?; let t = c.transaction().await.ok()?; let r = t.query("SELECT coalesce(btrim(password_hash), '') <> '' FROM users WHERE id = $1 FOR UPDATE", &[&u.id]).await.ok()?; let pw: bool = r.first()?.get(0);
    let ids: Vec<String> = t.query("SELECT provider::text FROM user_identities WHERE user_id = $1 FOR UPDATE", &[&u.id]).await.ok()?.iter().map(|r| r.get(0)).collect(); let cut = ids.iter().filter(|x| **x == n).count(); if cut == 0 || pw as usize + ids.len() - cut < 1 { return None; }
    t.execute("DELETE FROM user_identities WHERE user_id = $1 AND provider::text = $2", &[&u.id, &n]).await.ok()?; if t.commit().await.is_err() { return broken(); } no_store(js(StatusCode::OK, json!({ "ok": true, "provider": n })))
}
get_route!(unlink, unlink_);

/* ---------- denúncias da comunidade (administração) ---------- */
#[macro_export] macro_rules! admin { ($a:expr, $p:expr, $w:expr) => {{ let u = $crate::user!($a, &$p.headers, $w); if !u.admin { return None; } u }}; }
async fn reports_(a: &App, p: &Parts) -> Option<Res> {
    admin!(a, p, false); list(a.rows(r#"SELECT r.id, r.target_type AS type, r.target_id AS "targetId", r.reason, r.status, r.created_at AS at, p.handle AS reporter,
      CASE r.target_type WHEN 'post' THEN (SELECT LEFT(COALESCE(NULLIF(title, ''), body), 200) FROM community_posts WHERE id = r.target_id)
        WHEN 'script' THEN (SELECT title FROM community_scripts WHERE id = r.target_id) WHEN 'comment' THEN (SELECT LEFT(body, 200) FROM community_comments WHERE id = r.target_id)
        WHEN 'dm' THEN (SELECT LEFT(body, 200) FROM community_dms WHERE id = r.target_id) ELSE (SELECT handle::text FROM community_profiles WHERE user_id = r.target_id) END AS preview
      FROM community_reports r LEFT JOIN community_profiles p ON p.user_id = r.reporter_id ORDER BY (r.status = 'open') DESC, r.created_at DESC LIMIT 200"#, &[]).await?)
}
get_route!(reports, reports_);
async fn moderate_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o: Obj = serde_json::from_slice(b).ok()?; let id = |k: &str| match o.get(k) { None | Some(Value::Null) => Some(None), Some(v) => Some(Some(v.as_str().filter(|s| s.len() == 36).and_then(|s| Uuid::parse_str(s).ok())?)) }; let (t, r) = (id("id")?, id("report")?); let hide = match o.get("hidden") { None | Some(Value::Null) => false, Some(v) => v.as_bool()? };
    let tb = match o.get("type").and_then(Value::as_str) { Some("post") => "community_posts", Some("script") => "community_scripts", Some("comment") => "community_comments", _ => "" }; admin!(a, p, true);
    if let Some(t) = t.filter(|_| !tb.is_empty()) { a.q(&format!("UPDATE {tb} SET hidden = $2 WHERE id = $1"), &[&t, &hide]).await?; } if let Some(r) = r { let s = if o.get("status").is_some_and(|s| s == "open") { "open" } else { "done" }; a.q("UPDATE community_reports SET status = $2 WHERE id = $1", &[&r, &s]).await?; } done()
}
body_route!(moderate, moderate_);

/* ---------- webhook do TradingView: quem prova a conta é o código secreto do endereço ---------- */
async fn tv_in(a: &App, tok: &str, body: &str) -> Option<bool> {
    let mut r = a.redis.clone(); let u: Option<String> = r.get(format!("alerts:tvhook:tok:{tok}")).await.ok()?; let Some(u) = u else { return Some(false) }; let now = crate::routes::now_ms() as i64; let k = format!("alerts:tvhook:rate:{u}:{}", now / 60000);
    let n: i64 = r.incr(&k, 1).await.ok()?; if n == 1 { let _: redis::RedisResult<()> = r.expire(&k, 120).await; } if n > 120 { return Some(false); }
    let k = format!("alerts:compare:{u}"); let v = json!({ "at": now, "src": "tradingview", "rule": null, "name": "", "bar": 0, "msg": cut(body, 300) }).to_string(); redis::pipe().lpush(&k, v).ignore().ltrim(&k, 0, 19999).ignore().expire(&k, 14 * 86400).ignore().query_async::<()>(&mut r).await.ok()?; Some(true)
}
pub async fn tv_post(State(a): State<App>, req: Request) -> Res {
    if !a.booted.load(Relaxed) || req.headers().contains_key(header::CONTENT_ENCODING) { return a.proxy(req).await; } let (p, b) = req.into_parts(); let Ok(Ok(b)) = tokio::time::timeout(Duration::from_secs(20), axum::body::to_bytes(b, 8192)).await else { return js(StatusCode::PAYLOAD_TOO_LARGE, json!({ "statusCode": 413, "message": "request entity too large" })) };
    if let (Some(t), Ok(s)) = (param(&p, 4).filter(|t| (20..=64).contains(&t.len()) && t.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')), std::str::from_utf8(&b)) { if !s.is_empty() { match tv_in(&a, &t, s).await { Some(true) => return done().unwrap(), Some(false) => return js(StatusCode::NOT_FOUND, json!({ "message": tr_pt(lang_of(&p.headers), "Not Found"), "statusCode": 404 })), None => {} } } }
    a.proxy(Request::from_parts(p, Body::from(b))).await
}
/// IP de saída do servidor, para o usuário liberar no serviço que recebe o webhook
async fn hook_ip_(a: &App, p: &Parts) -> Option<Res> {
    static IP: Mutex<Option<String>> = Mutex::new(None); user!(a, &p.headers, false); let e = env("WEBHOOK_EGRESS_IP"); if !e.is_empty() { return ok(json!({ "ip": e })); } let c = IP.lock().unwrap_or_else(|e| e.into_inner()).clone(); if c.is_some() { return ok(json!({ "ip": c })); }
    for u in ["https://api.ipify.org", "https://checkip.amazonaws.com"] { if let Ok(Ok(b)) = tokio::time::timeout(Duration::from_secs(4), feed::fetch(u, None)).await { let s = String::from_utf8_lossy(&b).trim().to_string(); if s.parse::<std::net::IpAddr>().is_ok() { *IP.lock().unwrap_or_else(|e| e.into_inner()) = Some(s.clone()); return ok(json!({ "ip": s })); } } } None
}
get_route!(hook_ip, hook_ip_);

/* ---------- situação dos alertas: o processo dos alertas publica a dele a cada 5 s (canais alerts:diag e alerts:host) ---------- */
#[derive(Default)] pub struct Diag { pub engine: Mutex<Option<(Instant, Value)>>, pub host: Mutex<Option<(Instant, Value)>>, waits: Mutex<HashMap<String, oneshot::Sender<Value>>> }
impl Diag {
    pub fn set(m: &Mutex<Option<(Instant, Value)>>, v: Value) { *m.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), v)); }
    fn get(m: &Mutex<Option<(Instant, Value)>>) -> Option<(u64, Obj)> { let g = m.lock().unwrap_or_else(|e| e.into_inner()); let (t, v) = g.as_ref()?; let s = t.elapsed(); (s < Duration::from_secs(20)).then(|| Some((s.as_secs_f64().round() as u64, v.as_object()?.clone())))? }
    pub fn answer(&self, v: Value) { if let Some(s) = v["id"].as_str().and_then(|i| self.waits.lock().unwrap_or_else(|e| e.into_inner()).remove(i)) { let _ = s.send(v["d"].clone()); } }
}
static START: LazyLock<Instant> = LazyLock::new(Instant::now);
/// sem notícia recente, quem responde é o Node (que diz o que houve)
fn diag(h: &Hub) -> Option<Obj> {
    let (ago, mut d) = Diag::get(&h.diag.engine)?; let (_, host) = Diag::get(&h.diag.host)?; let mut e: Obj = json!({ "separate": true, "reportAgoS": ago }).as_object()?.clone(); if let Some(Value::Object(p)) = d.get("proc") { e.extend(p.clone()); } e.extend(host); d.insert("apiUpS".into(), START.elapsed().as_secs().into()); d.insert("engineProcess".into(), e.into()); Some(d)
}
async fn alerts_(a: &App, _: &Parts) -> Option<Res> { let mut o: Obj = json!({ "now": crate::db::iso(crate::routes::now_ms() as i64) }).as_object()?.clone(); o.extend(diag(&a.hub)?); no_store(js(StatusCode::OK, o.into())) }
get_route!(alerts, alerts_);
async fn stats_(a: &App, p: &Parts) -> Option<Res> { admin!(a, p, false); let d = diag(&a.hub)?; ok(json!({ "leader": d["leader"] == true, "rules": d["rules"].as_object().map_or(0, |r| r.values().filter_map(Value::as_u64).sum::<u64>()), "series": d["market"]["series"].as_u64().unwrap_or(0) })) }
get_route!(stats, stats_);
async fn ask(a: &App, op: &str, u: Uuid) -> Option<Value> {
    let id = format!("rs{:x}", Uuid::new_v4().as_u128()); let (t, r) = oneshot::channel(); let w = &a.hub.diag.waits; w.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), t); let _: redis::RedisResult<()> = a.redis.clone().publish("alerts:cmd", json!({ "op": op, "u": u, "id": id }).to_string()).await;
    let v = tokio::time::timeout(Duration::from_secs(2), r).await.ok().and_then(Result::ok); w.lock().unwrap_or_else(|e| e.into_inner()).remove(&id); v.filter(|v| !v.is_null())
}

/* ---------- comparação dos alertas de script (14 dias, só os da própria conta) ---------- */
/// troca os números por "#", menos os colados em letras ("1h", "1000PEPE"): a mesma regra de src/alerts/engine.service.ts
fn norm(m: &str) -> String {
    let b = m.as_bytes(); let (mut o, mut i) = (Vec::with_capacity(b.len()), 0); let dig = |mut k: usize| { while k < b.len() && b[k].is_ascii_digit() { k += 1; } k };
    while i < b.len() {
        let s = if b[i] == b'-' { i + 1 } else { i }; let mut e = dig(s); if e > s {
            let mut ends = vec![e]; while e < b.len() && (b[e] == b'.' || b[e] == b',') { let n = dig(e + 1); if n == e + 1 { break; } e = n; ends.push(e); }
            if let Some(e) = ends.into_iter().rev().find(|e| b.get(*e).is_none_or(|c| !c.is_ascii_alphanumeric())) { o.push(b'#'); i = e; continue; }
        } o.push(b[i]); i += 1;
    } String::from_utf8(o).unwrap_or_default()
}
fn text(v: &Value) -> String { match v { Value::String(s) => s.clone(), Value::Null => String::new(), v => v.to_string() } }
#[derive(Default)] struct Set { k: Vec<String>, at: HashMap<String, f64> }
impl Set { fn put(&mut self, k: String, at: f64) { if self.at.insert(k.clone(), at).is_none() { self.k.push(k); } } fn min(&self) -> f64 { self.at.values().copied().fold(f64::INFINITY, f64::min) } }
fn summary(items: &mut [Value]) -> Vec<Value> {
    let mut g: Vec<(String, Value, Set, Set)> = vec![]; let mut at: HashMap<String, usize> = HashMap::new();
    for x in items.iter_mut() {
        if x["src"] == "pinemiucomp" { x["src"] = "pineapple".into(); } let pine = x["src"] == "pineapple"; if !pine && x["src"] != "stream" { continue; } let Some(r) = x["rule"].as_str().filter(|r| !r.is_empty()) else { continue };
        let i = *at.entry(r.into()).or_insert_with(|| { g.push((r.into(), x["name"].clone(), Set::default(), Set::default())); g.len() - 1 }); let k = format!("{}|{}", x["bar"], norm(&text(&x["msg"]))); let t = x["at"].as_f64().unwrap_or(f64::NAN); if pine { g[i].2.put(k, t) } else { g[i].3.put(k, t) }
    }
    g.into_iter().map(|(id, name, p, s)| {
        /* só a partir do momento em que os dois rodavam juntos */
        let t0 = p.min().max(s.min()); let (mut both, mut op, mut os, mut d) = (0u64, 0u64, 0u64, 0.0); for k in &p.k { let a = p.at[k]; if a < t0 - 60000.0 { continue; } match s.at.get(k) { Some(b) => { both += 1; d += a - b; } None => op += 1 } } for k in &s.k { if s.at[k] >= t0 - 60000.0 && !p.at.contains_key(k) { os += 1; } }
        json!({ "rule": cut(&id, 8), "name": name, "both": both, "onlyPineapple": op, "onlyPinets": os, "avgDelayMs": if both > 0 { Some((d / both as f64 + 0.5).floor() as i64) } else { None }, "since": t0.is_finite().then(|| crate::db::iso(t0 as i64)) })
    }).collect()
}
fn sum(v: &Value, f: impl Fn(&Value) -> f64) -> f64 { v.as_array().map_or(0.0, |a| a.iter().map(f).sum()) }
fn round(n: f64, d: usize) -> Value { crate::sync::js(fixed(n, d).parse().unwrap_or(0.0)) }
async fn compare_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false); let raw: Vec<String> = a.redis.clone().lrange(format!("alerts:compare:{}", u.id), 0, -1).await.ok()?; let mut it: Vec<Value> = raw.iter().rev().filter_map(|s| serde_json::from_str::<Value>(s).ok()).filter(Value::is_object).collect(); let l = ask(a, "pine", u.id).await?; let d = diag(&a.hub)?; let rules = summary(&mut it); let n = |v: &Value| v.as_f64().unwrap_or(0.0);
    let procs: Vec<Value> = l["procs"].as_array().map_or(vec![], |v| v.iter().map(|p| { let mut o = Obj::new(); for k in ["streams", "heapMB", "rssMB", "cpuPct"] { if let Some(x) = p.get(k) { o.insert(k.into(), x.clone()); } } o.into() }).collect());
    let s = json!({ "at": crate::db::iso(crate::routes::now_ms() as i64), "mode": d.get("pineappleMode"), "pinetsShadow": std::env::var("PINE_PINETS").is_ok_and(|v| v == "true") && std::env::var("PINE_PINETS_SHADOW").is_ok_and(|v| v == "true"), "rules": rules, "resources": { "rules": l["per"], "pineappleCpuPctLast60s": round(sum(&l["per"], |x| n(&x["pineapple"]["cpuPctLast60s"])), 3), "pinetsProcs": procs, "pinetsRssMB": crate::sync::js(sum(&l["procs"], |x| n(&x["rssMB"]))), "pinetsCpuPct": round(sum(&l["procs"], |x| n(&x["cpuPct"])), 2),
        "apiProcess": { "heapMB": (n(&l["mu"]["heapUsed"]) / 1048576.0).round() as i64, "rssMB": (n(&l["mu"]["rss"]) / 1048576.0).round() as i64, "note": "processo do motor de alertas (os scripts rodam em processos à parte)" } } });
    Some(raw_json(StatusCode::OK, json!({ "count": it.len(), "items": it, "summary": s }).to_string()))
}
get_route!(compare, compare_);

/* ---------- consumo do servidor: uma amostra por minuto, 24 h, somando todos os processos (Rust, Node, alertas e scripts) ---------- */
#[derive(Default)] struct Mon { samples: VecDeque<Value>, cpu: HashMap<u32, u64>, net: Option<(u64, u64)>, at: Option<Instant>, lag: (f64, u32), procs: Value }
static MON: LazyLock<Mutex<Mon>> = LazyLock::new(Default::default);
fn read(p: &str) -> String { std::fs::read_to_string(p).unwrap_or_default() }
/// bytes recebidos e enviados por todas as interfaces, menos a interna
fn net(s: &str) -> Option<(u64, u64)> { let v: Vec<(u64, u64)> = s.lines().skip(2).filter_map(|l| { let (n, r) = l.split_once(':')?; if n.trim() == "lo" { return None; } let f: Vec<u64> = r.split_whitespace().filter_map(|x| x.parse().ok()).collect(); (f.len() >= 9).then(|| (f[0], f[8])) }).collect(); (!v.is_empty()).then(|| v.iter().fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1))) }
fn mem(k: &str) -> u64 { read("/proc/meminfo").lines().find(|l| l.starts_with(k)).and_then(|l| l.split_whitespace().nth(1)?.parse::<u64>().ok()).unwrap_or(0) / 1024 }
fn load() -> Vec<f64> { read("/proc/loadavg").split_whitespace().take(3).filter_map(|x| x.parse().ok()).collect() }
fn kind(cmd: &str) -> Option<&'static str> { if cmd.contains("tm-api") { Some("rust") } else if !cmd.contains("node") { None } else if cmd.contains("alerts/worker") { Some("node-alertas") } else if cmd.contains("pineapple") || cmd.contains("pine-") { Some("pine") } else if cmd.contains("main.js") { Some("node-api") } else { None } }
/// (pid, tipo, tempo de processador em centésimos, memória em MB)
fn procs() -> Vec<(u32, &'static str, u64, f64)> {
    std::fs::read_dir("/proc").map_or(vec![], |d| d.flatten().filter_map(|e| { let id: u32 = e.file_name().to_str()?.parse().ok()?; let k = kind(&read(&format!("/proc/{id}/cmdline")).replace('\0', " "))?; let s = read(&format!("/proc/{id}/stat")); let f: Vec<&str> = s.rsplit_once(')')?.1.split_whitespace().collect(); let pg: f64 = read(&format!("/proc/{id}/statm")).split_whitespace().nth(1)?.parse().ok()?;
        Some((id, k, f.get(11)?.parse::<u64>().ok()? + f.get(12)?.parse::<u64>().ok()?, pg * 4096.0 / 1048576.0)) }).collect())
}
fn tick(m: &mut Mon, now: i64) {
    let v = procs(); let dt = m.at.map_or(START.elapsed(), |t| t.elapsed()).as_secs_f64().max(0.001); let mut by: Vec<(&str, f64, f64)> = vec![]; let first = m.at.is_none();
    for (id, k, c, r) in &v { let d = if first { 0 } else { c.saturating_sub(m.cpu.get(id).copied().unwrap_or(0)) } as f64 / dt; match by.iter_mut().find(|x| x.0 == *k) { Some(x) => { x.1 += d; x.2 += r; } None => by.push((k, d, *r)) } }
    m.cpu = v.iter().map(|x| (x.0, x.2)).collect(); m.at = Some(Instant::now()); let n = net(&read("/proc/net/dev")); let d = n.zip(m.net).map_or((0, 0), |(a, b)| (a.0.saturating_sub(b.0), a.1.saturating_sub(b.1))); if n.is_some() { m.net = n; }
    m.procs = by.iter().map(|x| json!({ "name": x.0, "cpu": round(x.1, 1), "rss": x.2.round() as i64 })).collect(); let r: f64 = by.iter().map(|x| x.2).sum(); let lag = if m.lag.1 > 0 { (m.lag.0 / m.lag.1 as f64).round() as i64 } else { 0 }; m.lag = (0.0, 0); if first { return; }
    m.samples.push_back(json!({ "t": now, "cpu": round(by.iter().map(|x| x.1).sum(), 1), "rss": r.round() as i64, "heap": 0, "rx": d.0, "tx": d.1, "lag": lag, "load": load().first(), "memFree": mem("MemAvailable:") })); while m.samples.len() > 1440 { m.samples.pop_front(); }
}
pub async fn monitor() {
    LazyLock::force(&START); let mut n = 0u32;
    loop { let t = Instant::now(); tokio::time::sleep(Duration::from_millis(500)).await; let l = t.elapsed().as_secs_f64() * 1000.0 - 500.0; { let mut m = MON.lock().unwrap_or_else(|e| e.into_inner()); m.lag.0 += l.max(0.0); m.lag.1 += 1; }
        if n % 120 == 0 { let _ = tokio::task::spawn_blocking(|| tick(&mut MON.lock().unwrap_or_else(|e| e.into_inner()), crate::routes::now_ms() as i64)).await; } n = n.wrapping_add(1); }
}
async fn server_(a: &App, p: &Parts) -> Option<Res> {
    admin!(a, p, false); let d = diag(&a.hub); let al = d.as_ref().map(|d| { let mut o = Obj::new(); for k in ["rules", "rulesWithProblem", "pineWorkers", "pineQueue", "pineStreams", "leader", "market", "lastFireAgoS"] { if let Some(v) = d.get(k) { o.insert(k.into(), v.clone()); } } o });
    let (s, pr) = { let m = MON.lock().unwrap_or_else(|e| e.into_inner()); (m.samples.iter().cloned().collect::<Vec<_>>(), m.procs.clone()) }; let n = net(&read("/proc/net/dev")); let day = |k: &str| s.iter().filter_map(|x| x[k].as_u64()).sum::<u64>(); let mut by: Vec<(&str, f64)> = vec![]; for (_, k, _, r) in procs() { match by.iter_mut().find(|x| x.0 == k) { Some(x) => x.1 += r, None => by.push((k, r)) } } let rss: f64 = by.iter().map(|x| x.1).sum(); let cpu = |k: &str| pr.as_array().and_then(|v| v.iter().find(|x| x["name"] == k)).map_or(json!(0), |x| x["cpu"].clone());
    let pr: Vec<Value> = by.iter().map(|(k, r)| json!({ "name": k, "cpu": cpu(k), "rss": r.round() as i64 })).collect();
    ok(json!({ "now": crate::db::iso(crate::routes::now_ms() as i64), "upS": START.elapsed().as_secs(), "node": "axum", "cpus": std::thread::available_parallelism().map_or(1, |n| n.get()), "load": load(), "memMB": { "rss": rss.round() as i64, "heap": 0, "free": mem("MemAvailable:"), "total": mem("MemTotal:") }, "net": n.map(|n| json!({ "rxTotal": n.0, "txTotal": n.1, "rx24h": day("rx"), "tx24h": day("tx") })),
        "last": s.last(), "samples": s, "procs": pr, "ccxtLoaded": d.as_ref().is_some_and(|d| d.get("ccxt").is_some_and(|c| c == true)), "alerts": al }))
}
get_route!(server, server_);
