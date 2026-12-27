//! Teste grátis, aparelhos do push, Telegram (situação), pareamento de aparelhos, "marcar como lido" da notificação e administração.
//! O que envia mensagem ou fala com Telegram, Firebase ou Stripe continua no Node.
use crate::{admin, account::{broken, hash_password, public}, body_route, community::{cut, uuid}, community_write::txt, db::Ts, get_route, open_route, plans, routes::{js, mark_read, ok, param, query, Res}, user, App};
use axum::{body::{Body, Bytes}, extract::{Request, State}, http::{header, request::Parts, StatusCode}};
use base64::{engine::general_purpose::{STANDARD_NO_PAD, URL_SAFE_NO_PAD as B64}, Engine};
use redis::AsyncCommands;
use serde_json::{json, Map, Value};
use std::{sync::{atomic::Ordering::Relaxed, LazyLock}, time::Duration};
use uuid::Uuid;

type Obj = Map<String, Value>;
fn env(k: &str) -> String { std::env::var(k).unwrap_or_default().trim().to_string() }
fn obj(b: &Bytes, keys: &[&str]) -> Option<Obj> { let o: Obj = serde_json::from_slice(b).ok()?; o.keys().all(|k| keys.contains(&k.as_str())).then_some(o) }
fn chars(s: &str, min: usize, max: usize, extra: &[u8]) -> bool { (min..=max).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || extra.contains(&b)) }
fn done() -> Option<Res> { ok(json!({ "ok": true })) }

/* ---------- teste grátis: 60 dias, uma vez por conta ---------- */
async fn trial_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, true); if a.q("UPDATE users SET trial_started_at = now(), trial_ends_at = now() + interval '60 days', updated_at = now() WHERE id = $1 AND trial_started_at IS NULL RETURNING 1", &[&u.id]).await?.is_empty() { return None; } ok(plans::of(a, u.id).await?)
}
get_route!(trial, trial_);

/* ---------- push: aparelhos e navegadores ---------- */
/// projeto do Firebase, se a conta de serviço do .env estiver completa
static FCM: LazyLock<bool> = LazyLock::new(|| { let r = env("FIREBASE_SERVICE_ACCOUNT"); let t = if r.starts_with('{') { r.into_bytes() } else { STANDARD_NO_PAD.decode(r.replace(['\n', '\r', ' ', '='], "").replace('-', "+").replace('_', "/")).unwrap_or_default() };
    serde_json::from_slice::<Value>(&t).is_ok_and(|j| ["project_id", "client_email", "private_key"].iter().all(|k| j[*k].as_str().is_some_and(|s| !s.is_empty()))) });
fn vapid() -> Option<String> { let k = env("VAPID_PUBLIC_KEY"); (!k.is_empty() && !env("VAPID_PRIVATE_KEY").is_empty()).then_some(k) }
async fn push_get_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false); let r = a.q("SELECT (SELECT count(*) FROM push_devices WHERE user_id = $1)::int, (SELECT count(*) FROM web_push_subs WHERE user_id = $1)::int", &[&u.id]).await?; let v = vapid();
    ok(json!({ "enabled": *FCM, "devices": r[0].get::<_, i32>(0), "web": { "enabled": v.is_some(), "key": v, "subs": r[0].get::<_, i32>(1) } }))
}
get_route!(push_get, push_get_);
/// no máximo 10 por conta: saem os mais antigos
async fn trim_old(a: &App, t: &str, u: Uuid) { a.q(&format!("DELETE FROM {t} WHERE id IN (SELECT id FROM {t} WHERE user_id = $1 ORDER BY last_seen_at DESC, id OFFSET 10)"), &[&u]).await; }
async fn dev_add_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o = obj(b, &["token", "platform"])?; let t = o.get("token")?.as_str().filter(|t| chars(t, 20, 512, b"_:-."))?; if o.get("platform").is_some_and(|v| !v.is_null() && v != "android") { return None; } let u = user!(a, &p.headers, true);
    a.q("INSERT INTO push_devices (user_id, token, platform, last_seen_at) VALUES ($1, $2, 'android', now()) ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, last_seen_at = now()", &[&u.id, &t]).await?; trim_old(a, "push_devices", u.id).await; ok(json!({ "ok": true, "enabled": *FCM }))
}
body_route!(dev_add, dev_add_);
async fn dev_del_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> { let o = obj(b, &["token"])?; let t = o.get("token")?.as_str().filter(|t| chars(t, 20, 512, b"_:-."))?; let u = user!(a, &p.headers, true); a.q("DELETE FROM push_devices WHERE user_id = $1 AND token = $2", &[&u.id, &t]).await?; done() }
body_route!(dev_del, dev_del_);
/// só os serviços de push dos navegadores: o servidor não chama endereço arbitrário
fn endpoint(s: &str) -> bool {
    let Some(r) = s.strip_prefix("https://") else { return false }; let h = r.split(['/', '?', '#']).next().unwrap_or(""); if s.len() > 1024 || !s.is_ascii() || s.bytes().any(|b| b <= b' ' || b == b'\\') || !h.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-') { return false; }
    ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].contains(&h) || [".notify.windows.com", ".push.apple.com"].iter().any(|x| h.len() > x.len() && h.ends_with(x))
}
async fn web_add_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o = obj(b, &["endpoint", "keys", "label"])?; let e = o.get("endpoint")?.as_str().filter(|e| endpoint(e))?; let k = o.get("keys")?.as_object().filter(|k| k.len() == 2)?; let (d, s) = (k.get("p256dh")?.as_str().filter(|x| chars(x, 40, 128, b"_-"))?, k.get("auth")?.as_str().filter(|x| chars(x, 8, 64, b"_-"))?);
    let l = txt(&o, "label")?; if !l.is_ascii() || l.len() > 120 { return None; } let l = Some(l).filter(|l| !l.is_empty()); let u = user!(a, &p.headers, true);
    a.q("INSERT INTO web_push_subs (user_id, endpoint, p256dh, auth, label, last_seen_at) VALUES ($1, $2, $3, $4, $5, now()) ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, label = EXCLUDED.label, last_seen_at = now()", &[&u.id, &e, &d, &s, &l]).await?;
    trim_old(a, "web_push_subs", u.id).await; ok(json!({ "ok": true, "enabled": vapid().is_some() }))
}
body_route!(web_add, web_add_);
async fn web_del_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> { let o = obj(b, &["endpoint"])?; let e = o.get("endpoint")?.as_str().filter(|e| e.is_ascii() && e.len() <= 1024)?; let u = user!(a, &p.headers, true); a.q("DELETE FROM web_push_subs WHERE user_id = $1 AND endpoint = $2", &[&u.id, &e]).await?; done() }
body_route!(web_del, web_del_);

/* ---------- Telegram: conta ligada responde aqui; sem ligação, o Node confere o bot ---------- */
async fn tg_get_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false); let r = a.q("SELECT username, first_name, linked_at FROM telegram_links WHERE user_id = $1", &[&u.id]).await?; let r = r.first()?; let b = env("TELEGRAM_BOT_USERNAME"); let b = b.strip_prefix('@').unwrap_or(&b).to_string(); let on = !env("TELEGRAM_BOT_TOKEN").is_empty() && !env("TELEGRAM_BOT_USERNAME").is_empty();
    ok(json!({ "enabled": on, "bot": Some(b).filter(|b| !b.is_empty()), "linked": true, "username": r.get::<_, Option<String>>(0), "firstName": r.get::<_, Option<String>>(1), "linkedAt": r.get::<_, Ts>(2).iso() }))
}
get_route!(tg_get, tg_get_);
/// endereço do webhook do TradingView desta conta
async fn tv_hook_(a: &App, p: &Parts) -> Option<Res> {
    let renew = query(p)?.get("renew").is_some_and(|r| r == "1"); let u = user!(a, &p.headers, false); let mut r = a.redis.clone(); let k = format!("alerts:tvhook:user:{}", u.id); let cur: Option<String> = r.get(&k).await.ok()?;
    let t = match cur { Some(c) if !renew => c, old => { let mut b = [0u8; 24]; getrandom::fill(&mut b).ok()?; let t = B64.encode(b); let mut m = redis::pipe(); m.atomic(); if let Some(o) = old { m.del(format!("alerts:tvhook:tok:{o}")).ignore(); } m.set(&k, &t).ignore().set(format!("alerts:tvhook:tok:{t}"), u.id.to_string()).ignore(); m.query_async::<()>(&mut r).await.ok()?; t } };
    ok(json!({ "path": format!("/api/alerts/tv/{t}") }))
}
get_route!(tv_hook, tv_hook_);

/* ---------- "Marcar como lido" da notificação do Android: sem login, com assinatura daquele disparo ---------- */
async fn read_push_(a: &App, _: &Parts, b: &Bytes) -> Option<Res> {
    let o: Obj = serde_json::from_slice(b).ok()?; let (u, k, s) = (o.get("u")?.as_str()?, o.get("k")?.as_str()?, o.get("s")?.as_str()?); if u.len() != 36 { return None; } let id = Uuid::parse_str(u).ok()?; let k = crate::routes::read_key(k)?;
    let mut key = b"tm-read|".to_vec(); key.extend_from_slice(&a.secret); use hmac::Mac; let mut m = hmac::Hmac::<sha2::Sha256>::new_from_slice(&key).ok()?; m.update(format!("{u}|{k}").as_bytes()); let want = &B64.encode(m.finalize().into_bytes())[..32];
    if s.len() != 32 || want.bytes().zip(s.bytes()).fold(0, |x, (a, b)| x | (a ^ b)) != 0 { return None; } mark_read(a, id, None, vec![k]).await?; done()
}
open_route!(read_push, read_push_);

/* ---------- pareamento entre aparelhos da mesma conta (o pacote vai cifrado; ver src/trade/pair.ts) ---------- */
const TTL: i64 = 300; const B: &[u8] = b"+/=_-";
fn key_ok(o: &Obj, k: &str, min: usize, max: usize) -> bool { o.get(k).and_then(Value::as_str).is_some_and(|s| chars(s, min, max, B)) }
async fn pair(a: &App, id: &str, u: Uuid) -> Option<Obj> { if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-') { return None; } let r: Option<String> = a.redis.clone().get(format!("trade:pair:{id}")).await.ok()?; let o: Obj = serde_json::from_str(&r?).ok()?; (o.get("u")?.as_str()? == u.to_string()).then_some(o) }
async fn pair_open_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o: Obj = serde_json::from_slice(b).ok()?; if !key_ok(&o, "pub", 80, 200) { return None; } let l = cut(&txt(&o, "label")?.chars().filter(|c| c.is_alphanumeric() || " ._()-".contains(*c)).collect::<String>(), 40); let u = user!(a, &p.headers, true); let (id, mut r) = (a.q("SELECT gen_random_uuid()", &[]).await?[0].get::<_, Uuid>(0), a.redis.clone());
    for _ in 0..8 {
        let mut n = [0u8; 4]; getrandom::fill(&mut n).ok()?; let c = format!("{:06}", u32::from_le_bytes(n) % 1_000_000);
        let set: Option<String> = redis::cmd("SET").arg(format!("trade:paircode:{}:{c}", u.id)).arg(id.to_string()).arg("EX").arg(TTL).arg("NX").query_async(&mut r).await.ok()?; if set.is_none() { continue; }
        let _: () = r.set_ex(format!("trade:pair:{id}"), json!({ "u": u.id, "pub": o["pub"], "label": l }).to_string(), TTL as u64).await.ok()?; return ok(json!({ "id": id, "code": c, "ttl": TTL }));
    }
    None
}
body_route!(pair_open, pair_open_);
/// acha pelo código de 6 dígitos; até 10 tentativas em 5 minutos
async fn pair_code_(a: &App, p: &Parts) -> Option<Res> {
    let c = param(p, 5)?; let u = user!(a, &p.headers, false); let l = crate::routes::lang_of(&p.headers); let no = |code: StatusCode, m: &str| Some(js(code, if code == StatusCode::NOT_FOUND && !m.is_empty() { json!({ "message": crate::i18n::tr_pt(l, m), "error": "Not Found", "statusCode": 404 }) } else if m.is_empty() { json!({ "message": crate::i18n::tr_pt(l, "Not Found"), "statusCode": 404 }) } else { json!({ "statusCode": 429, "message": crate::i18n::tr_pt(l, m) }) }));
    if !a.acts.hit(format!("pair:{}", u.id), 10, TTL as u64) { return no(StatusCode::TOO_MANY_REQUESTS, "muitas tentativas; aguarde alguns minutos"); } if c.len() != 6 || !c.bytes().all(|b| b.is_ascii_digit()) { return no(StatusCode::NOT_FOUND, ""); }
    let id: Option<String> = match a.redis.clone().get(format!("trade:paircode:{}:{c}", u.id)).await { Ok(x) => x, Err(_) => return broken() }; let o = match &id { Some(i) => pair(a, i, u.id).await, None => None };
    match o { Some(o) if !o.contains_key("box") => ok(json!({ "id": id, "pub": o["pub"], "label": o["label"] })), _ => no(StatusCode::NOT_FOUND, "código não encontrado ou vencido") }
}
get_route!(pair_code, pair_code_);
async fn pair_box_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o: Obj = serde_json::from_slice(b).ok()?; if !key_ok(&o, "pub", 80, 200) || !key_ok(&o, "iv", 12, 40) || !key_ok(&o, "ct", 20, 60000) { return None; } let id = param(p, 4)?; let u = user!(a, &p.headers, true); let mut q = pair(a, &id, u.id).await?; if q.contains_key("box") { return None; }
    q.insert("box".into(), json!({ "pub": o["pub"], "iv": o["iv"], "ct": o["ct"] })); let (k, mut r) = (format!("trade:pair:{id}"), a.redis.clone()); let t: i64 = r.ttl(&k).await.ok()?; let _: () = r.set_ex(&k, Value::Object(q).to_string(), t.max(30) as u64).await.ok()?; done()
}
body_route!(pair_box, pair_box_);
async fn pair_get_(a: &App, p: &Parts) -> Option<Res> { let id = param(p, 4)?; let u = user!(a, &p.headers, false); let q = pair(a, &id, u.id).await?; let Some(b) = q.get("box") else { return ok(json!({ "ready": false })) }; let _: () = a.redis.clone().del(format!("trade:pair:{id}")).await.ok()?; ok(json!({ "ready": true, "box": b })) }
get_route!(pair_get, pair_get_);
async fn pair_del_(a: &App, p: &Parts) -> Option<Res> { let id = param(p, 4)?; let u = user!(a, &p.headers, true); if pair(a, &id, u.id).await.is_some() { let _: () = a.redis.clone().del(format!("trade:pair:{id}")).await.ok()?; } done() }
get_route!(pair_del, pair_del_);

/* ---------- administração (papel conferido no banco a cada pedido) ---------- */
async fn users_(a: &App, p: &Parts) -> Option<Res> {
    let q = query(p)?; if q.keys().any(|k| !["q", "page", "limit"].contains(&k.as_str())) { return None; } let n = |k: &str, d: i64, max: i64| match q.get(k) { None => Some(d), Some(s) => s.parse::<i64>().ok().filter(|n| (1..=max).contains(n) && !s.starts_with('+')) }; let (page, lim) = (n("page", 1, 1_000_000)?, n("limit", 20, 100)?);
    admin!(a, p, false); let s = q.get("q").filter(|s| !s.is_empty()); if s.is_some_and(|s| s.len() > 250 || s.contains('\0')) { return None; } let l = s.map(|s| crate::community::like(s)); let w = "($1::text IS NULL OR email::text ILIKE $1 OR display_name ILIKE $1)";
    let t: i32 = a.q(&format!("SELECT count(*)::int FROM users WHERE {w}"), &[&l]).await?[0].get(0); let v = a.rows(&format!("SELECT {} FROM users WHERE {w} ORDER BY created_at DESC OFFSET $2 LIMIT $3", crate::account::PUB), &[&l, &((page - 1) * lim), &lim]).await?; ok(json!({ "items": v, "total": t, "page": page, "limit": lim }))
}
get_route!(users, users_);
async fn stats_(a: &App, p: &Parts) -> Option<Res> {
    admin!(a, p, false); ok(a.row(r#"SELECT count(*)::int AS total, count(*) FILTER (WHERE role = 'admin')::int AS admins, count(*) FILTER (WHERE disabled)::int AS disabled, count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS "newLast7d", count(*) FILTER (WHERE last_login_at > now() - interval '24 hours')::int AS "activeLast24h", (SELECT count(*) FROM user_state)::int AS "withState" FROM users"#, &[]).await??.into())
}
get_route!(stats, stats_);
/// muda a conta e derruba as sessões dela na mesma instrução
async fn change(a: &App, id: Uuid, set: &str, v: &(dyn tokio_postgres::types::ToSql + Sync), kick: bool) -> Option<()> {
    let r = a.q(&format!("WITH u AS (UPDATE users SET {set}, updated_at = now() WHERE id = $1 RETURNING id), t AS (UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND $3) SELECT 1 FROM u"), &[&id, v, &kick]).await?; (!r.is_empty()).then_some(())
}
async fn role_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let id = uuid(p, 4)?; let o = obj(b, &["role"])?; let r = o.get("role")?.as_str().filter(|r| ["user", "admin"].contains(r))?; let u = admin!(a, p, true); if id == u.id && r != "admin" { return None; } change(a, id, "role = $2", &r, true).await?; ok(public(a, id).await??.into())
}
body_route!(role, role_);
async fn disabled_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> { let id = uuid(p, 4)?; let d = obj(b, &["disabled"])?.get("disabled")?.as_bool()?; let u = admin!(a, p, true); if id == u.id && d { return None; } change(a, id, "disabled = $2", &d, d).await?; ok(public(a, id).await??.into()) }
body_route!(disabled, disabled_);
async fn reset_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let id = uuid(p, 4)?; let o = obj(b, &["password"])?; let w = o.get("password")?.as_str()?.to_string(); admin!(a, p, true); let h = hash_password(w).await?; change(a, id, "password_hash = $2", &h, true).await?; let mut r = Res::new(Body::empty()); *r.status_mut() = StatusCode::NO_CONTENT; Some(r)
}
body_route!(reset, reset_);
