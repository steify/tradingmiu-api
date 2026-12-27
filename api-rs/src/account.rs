//! Login, cadastro, sessão, conta e foto (src/auth, src/account, src/oauth). A volta do provedor no login social, ligar e desligar
//! provedores e excluir a conta continuam no Node.
use crate::{community::trim, db::Ts, get_route, i18n::tr_pt, open_route, body_route, routes::{js, lang_of, ok, param, raw_json, Ip, NoTag, Res}, user, App};
use argon2::{password_hash::SaltString, Argon2, Params, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::{body::{Body, Bytes}, extract::{Request, State}, http::{header, request::Parts, StatusCode}};
use base64::{engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as B64}, Engine};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{sync::{atomic::Ordering::Relaxed, LazyLock}, time::Duration};
use uuid::Uuid;

fn env(k: &str) -> String { std::env::var(k).unwrap_or_default().trim().to_string() }
fn envn(k: &str, d: i64) -> i64 { std::env::var(k).ok().and_then(|v| v.trim().parse().ok()).unwrap_or(d) }
/// erro no mesmo formato do Nest, no idioma do pedido
fn fail(p: &Parts, code: StatusCode, msg: &str) -> Option<Res> { Some(js(code, json!({ "message": tr_pt(lang_of(&p.headers), msg), "error": code.canonical_reason(), "statusCode": code.as_u16() }))) }
fn unauth() -> Option<Res> { Some(js(StatusCode::UNAUTHORIZED, json!({ "message": "Unauthorized", "statusCode": 401 }))) }
fn wait(p: &Parts, s: i64) -> Option<Res> { Some(js(StatusCode::TOO_MANY_REQUESTS, json!({ "statusCode": 429, "message": tr_pt(lang_of(&p.headers), "Muitas tentativas. Tente mais tarde."), "retryAfter": s }))) }
fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }
fn sha(s: &str) -> String { hex(&Sha256::digest(s)) }
fn rnd() -> Option<String> { let mut b = [0u8; 32]; getrandom::fill(&mut b).ok()?; Some(B64.encode(b)) }

/* ---------- senha (Argon2id, os mesmos parâmetros do Node) ---------- */
static CPU: LazyLock<tokio::sync::Semaphore> = LazyLock::new(|| tokio::sync::Semaphore::new(std::thread::available_parallelism().map_or(2, |n| n.get())));
fn argon() -> Argon2<'static> { Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, Params::new(19456, 2, 1, Some(32)).unwrap()) }
fn hash_now(p: &str) -> Option<String> { let mut s = [0u8; 16]; getrandom::fill(&mut s).ok()?; argon().hash_password(p.as_bytes(), &SaltString::encode_b64(&s).ok()?).ok().map(|h| h.to_string()) }
static DUMMY: LazyLock<String> = LazyLock::new(|| hash_now("dummy-password-timing").unwrap_or_default());
async fn heavy<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> { let _s = CPU.acquire().await.ok()?; tokio::task::spawn_blocking(f).await.ok() }
fn check(h: &str, p: &str) -> bool { PasswordHash::new(h).is_ok_and(|h| argon().verify_password(p.as_bytes(), &h).is_ok()) }

/* ---------- limites de tentativas no Redis (login-throttle.service.ts) ---------- */
async fn hit(a: &App, bucket: &str, ip: &str, max: i64, win: i64) -> Option<i64> {
    let k = format!("tm:rl:{bucket}:{ip}"); let mut r = a.redis.clone();
    let (_, n): (redis::Value, i64) = redis::pipe().atomic().cmd("SET").arg(&k).arg(0).arg("EX").arg(win).arg("NX").cmd("INCR").arg(&k).query_async(&mut r).await.ok()?;
    if n <= max { return Some(0); } let t: i64 = redis::cmd("TTL").arg(&k).query_async(&mut r).await.ok()?; Some(t.max(1))
}
fn keys(ip: &str, email: &str) -> [String; 2] { [format!("tm:login:ip:{ip}"), format!("tm:login:email:{email}")] }

/* ---------- sessão ---------- */
pub const PUB: &str = r#"id, email::text AS email, display_name AS "displayName", avatar_url AS "avatarUrl", role, disabled, created_at AS "createdAt", last_login_at AS "lastLoginAt""#;
pub async fn public(a: &App, id: Uuid) -> Option<Option<Map<String, Value>>> { a.row(&format!("SELECT {PUB} FROM users WHERE id = $1"), &[&id]).await }
fn sign(a: &App, sub: &str, role: &str, ttl: i64) -> String {
    let now = crate::routes::now_ms() as i64 / 1000; let b = format!("{}.{}", B64.encode(r#"{"alg":"HS256","typ":"JWT"}"#), B64.encode(json!({ "sub": sub, "role": role, "iat": now, "exp": now + ttl, "iss": "tradingmiu" }).to_string()));
    use hmac::Mac; let mut m = hmac::Hmac::<Sha256>::new_from_slice(&a.secret).unwrap(); m.update(b.as_bytes()); format!("{b}.{}", B64.encode(m.finalize().into_bytes()))
}
/// cria a sessão: token curto (JWT) e o de renovação, do qual só o hash fica no banco
async fn issue(a: &App, u: Map<String, Value>, family: Option<Uuid>) -> Option<(Value, Uuid)> {
    let (sec, id) = (rnd()?, Uuid::parse_str(u["id"].as_str()?).ok()?); let days = envn("REFRESH_TTL_DAYS", 30) as i32;
    let t: Uuid = a.q("INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at) VALUES ($1, coalesce($2::uuid, gen_random_uuid()), $3::text, now() + make_interval(days => $4)) RETURNING id", &[&id, &family, &sha(&sec), &days]).await?.first()?.get(0);
    let ttl = envn("JWT_ACCESS_TTL_SEC", 900); Some((json!({ "accessToken": sign(a, u["id"].as_str()?, u["role"].as_str()?, ttl), "refreshToken": format!("{t}.{sec}"), "expiresIn": ttl, "user": u }), t))
}
async fn enter(a: &App, id: Uuid) -> Option<Value> { let u = a.row(&format!("UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1 RETURNING {PUB}"), &[&id]).await??; Some(issue(a, u, None).await?.0) }

/// os campos exatos do pedido, todos texto; campo a mais ou faltando fica com o Node, que explica o erro
fn fields<const N: usize>(b: &Bytes, k: [&str; N]) -> Option<[String; N]> {
    let o: Map<String, Value> = serde_json::from_slice(b).ok()?; if o.len() != N { return None; } let mut v = k.iter().map(|k| o.get(*k).and_then(Value::as_str).map(String::from)); let mut out = [const { String::new() }; N]; for x in out.iter_mut() { *x = v.next()??; } Some(out)
}
/// e-mail comum, em minúsculas; os exóticos ficam com o validador do Node
fn email(s: &str) -> Option<String> {
    let s = trim(s).to_lowercase(); let (l, d) = s.split_once('@')?; let lab = |x: &str| !x.is_empty() && x.len() <= 63 && x.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') && !x.starts_with('-') && !x.ends_with('-');
    let tld = d.rsplit('.').next()?; (s.len() <= 200 && l.len() <= 64 && l.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_+-".contains(&b))) && d.contains('.') && d.split('.').all(lab) && tld.len() >= 2 && tld.bytes().all(|b| b.is_ascii_lowercase())).then_some(s)
}
/// senha nova definida pelo administrador (mesma regra do cadastro)
pub async fn hash_password(p: String) -> Option<String> { if !password(&p, 8) { return None; } heavy(move || hash_now(&p)).await? }
fn password(s: &str, min: usize) -> bool { let n = s.chars().count(); n >= min && n <= 128 && !s.contains(['\u{fe0e}', '\u{fe0f}', '\0']) }
fn ip(p: &Parts) -> Option<String> { p.extensions.get::<Ip>().map(|i| i.0.to_string()) }

async fn signup_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let [e, pw] = fields(b, ["email", "password"])?; let e = email(&e)?; if !password(&pw, 8) { return None; }
    let s = hit(a, "signup", &ip(p)?, envn("SIGNUP_MAX_PER_IP", 10), 3600).await?; if s > 0 { return wait(p, s); } let dup = || fail(p, StatusCode::CONFLICT, "Email já cadastrado");
    match a.q("SELECT 1 FROM users WHERE email = $1::text::citext", &[&e]).await { None => return broken(), Some(r) if !r.is_empty() => return dup(), _ => {} }
    let h = heavy(move || hash_now(&pw)).await.flatten(); let u = match h { Some(h) => a.row(&format!("INSERT INTO users (email, password_hash, role) VALUES ($1::text::citext, $2, 'user') ON CONFLICT (email) DO NOTHING RETURNING {PUB}"), &[&e, &h]).await, None => None };
    match u { Some(None) => dup(), Some(Some(u)) => match issue(a, u, None).await { Some(x) => Some(js(StatusCode::CREATED, x.0)), None => broken() }, None => broken() }
}
open_route!(signup, signup_);
/// depois de contar a tentativa, uma falha do banco não pode repetir o pedido no Node
pub fn broken() -> Option<Res> { Some(js(StatusCode::INTERNAL_SERVER_ERROR, json!({ "statusCode": 500, "message": "Internal server error" }))) }

async fn login_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let [e, pw] = fields(b, ["email", "password"])?; let e = email(&e)?; if !password(&pw, 1) { return None; } let k = keys(&ip(p)?, &e); let mut r = a.redis.clone();
    let (x, y): (Option<i64>, Option<i64>) = redis::cmd("MGET").arg(&k[0]).arg(&k[1]).query_async(&mut r).await.ok()?;
    if x.unwrap_or(0) >= envn("LOGIN_MAX_PER_IP", 20) || y.unwrap_or(0) >= envn("LOGIN_MAX_PER_EMAIL", 5) { let (t, u): (i64, i64) = redis::pipe().cmd("TTL").arg(&k[1]).cmd("TTL").arg(&k[0]).query_async(&mut r).await.ok()?; return wait(p, t.max(u).max(1)); }
    let rows = a.q("SELECT id, password_hash, disabled FROM users WHERE email = $1::text::citext", &[&e]).await?; let row = rows.first(); let h: Option<String> = row.and_then(|r| r.get(1)); let known = row.is_some();
    let good = match h { Some(h) => heavy(move || check(&h, &pw)).await?, None => { if !known { heavy(move || check(&DUMMY, &pw)).await?; } false } };
    if !good {
        let win = envn("LOGIN_WINDOW_SEC", 900); let mut m = redis::pipe(); m.atomic(); for x in &k { m.cmd("SET").arg(x).arg(0).arg("EX").arg(win).arg("NX").ignore().cmd("INCR").arg(x).ignore(); }
        if m.query_async::<()>(&mut r).await.is_err() { return broken(); } return fail(p, StatusCode::UNAUTHORIZED, "Email ou senha inválidos");
    }
    let row = row?; if row.get::<_, bool>(2) { return fail(p, StatusCode::FORBIDDEN, "Conta desativada"); }
    let _: redis::RedisResult<()> = redis::cmd("DEL").arg(&k[1]).query_async(&mut r).await; enter(a, row.get(0)).await.map(|v| js(StatusCode::OK, v)).or_else(broken)
}
open_route!(login, login_);

fn split(t: &str) -> Option<(Uuid, &str)> { let mut i = t.split('.'); let (id, s) = (i.next()?, i.next()?); if s.is_empty() { return None; } Some((Uuid::parse_str(id).ok()?, s)) }
fn token(b: &Bytes) -> Option<String> { let [t] = fields(b, ["refreshToken"])?; (t.is_ascii() && (10..=200).contains(&t.len()) && !t.contains('\0')).then_some(t) }
async fn refresh_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let t = token(b)?; let s = hit(a, "refresh", &ip(p)?, 120, 60).await?; if s > 0 { return wait(p, s); } let bad = |m| fail(p, StatusCode::UNAUTHORIZED, m);
    let Some((id, sec)) = split(&t) else { return bad("Refresh inválido") };
    let Some(rows) = a.q("SELECT t.token_hash, t.family_id, t.user_id, t.revoked_at IS NOT NULL, t.expires_at < now(), s.id, s.id IS NOT NULL AND s.revoked_at IS NULL AND s.replaced_by IS NULL AND s.expires_at > now(), coalesce(t.replaced_by IS NOT NULL AND t.revoked_at > now() - interval '15 seconds' AND EXISTS (SELECT 1 FROM refresh_tokens f WHERE f.family_id = t.family_id AND f.revoked_at IS NULL AND f.expires_at > now()), false) FROM refresh_tokens t LEFT JOIN refresh_tokens s ON s.id = t.replaced_by WHERE t.id = $1", &[&id]).await else { return broken() };
    let Some(r) = rows.first().filter(|r| r.get::<_, String>(0) == sha(sec)) else { return bad("Refresh inválido") }; let (fam, uid, revoked): (Uuid, Uuid, bool) = (r.get(1), r.get(2), r.get(3)); /* duas janelas renovando quase juntas: a que chega logo depois ganha a sua sessão, sem mexer na da outra (TWIN_MS em auth.service.ts) */
    let twin: bool = r.get(7); let mut old: Option<Uuid> = None;
    if twin { /* não troca nenhuma das duas */ } else if revoked {
        /* resposta da renovação perdida: o sucessor nunca foi usado, então troca por um novo. Se já foi usado, é reuso: derruba a família */
        if !r.get::<_, bool>(6) { a.q("UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL", &[&fam]).await; return bad("Refresh reutilizado"); } old = r.get(5);
    } else { if r.get::<_, bool>(4) { return bad("Refresh expirado"); } old = Some(id); }
    let Some(u) = public(a, uid).await else { return broken() }; let Some(u) = u.filter(|u| u["disabled"] == false) else { return unauth() };
    let Some((out, new)) = issue(a, u, Some(fam)).await else { return broken() };
    /* duas renovações ao mesmo tempo (duas abas): as duas sessões valem, como no Node; derrubar uma desconectaria a pessoa */
    if old.is_some() && a.q("UPDATE refresh_tokens SET revoked_at = now(), replaced_by = $2 WHERE id = $1 AND revoked_at IS NULL", &[&old, &new]).await.is_none() { return broken(); } ok(out)
}
open_route!(refresh, refresh_);
async fn logout_(a: &App, _: &Parts, b: &Bytes) -> Option<Res> {
    let t = token(b)?; if let Some((id, sec)) = split(&t) { a.q("UPDATE refresh_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND family_id = (SELECT family_id FROM refresh_tokens WHERE id = $1 AND token_hash = $2::text)", &[&id, &sha(sec)]).await?; }
    let mut r = Res::new(Body::empty()); *r.status_mut() = StatusCode::NO_CONTENT; Some(r)
}
open_route!(logout, logout_);

/* ---------- login social: só o que não fala com o provedor ---------- */
const PROV: [(&str, &[&str]); 7] = [("google", &["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]), ("microsoft", &["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"]), ("facebook", &["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET"]), ("apple", &["APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY"]),
    ("github", &["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"]), ("telegram", &["TELEGRAM_BOT_TOKEN", "TELEGRAM_BOT_USERNAME"]), ("x", &["X_CLIENT_ID", "X_CLIENT_SECRET"])];
pub async fn providers() -> Res { js(StatusCode::OK, json!({ "providers": PROV.iter().filter(|p| p.1.iter().all(|k| !env(k).is_empty())).map(|p| p.0).collect::<Vec<_>>() })) }
fn b64s(s: &str, min: usize, max: usize) -> bool { (min..=max).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') }
async fn exchange_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let [code, ver] = fields(b, ["code", "verifier"])?; if !b64s(&code, 20, 100) || !b64s(&ver, 43, 128) { return None; }
    let raw: Option<String> = redis::cmd("GETDEL").arg(format!("oauth:code:{code}")).query_async(&mut a.redis.clone()).await.ok()?;
    let c: Option<Value> = raw.and_then(|s| serde_json::from_str(&s).ok()); let link = c.as_ref().and_then(|c| c.get("link")).cloned();
    let id = c.as_ref().filter(|c| c["cc"].as_str() == Some(&B64.encode(Sha256::digest(&ver)))).and_then(|c| Uuid::parse_str(c["uid"].as_str()?).ok()).filter(|_| link.as_ref().is_none_or(|l| PROV.iter().any(|p| l == p.0)));
    let Some(id) = id else { return fail(p, StatusCode::UNAUTHORIZED, "Código inválido ou expirado") };
    match public(a, id).await { None => return broken(), Some(u) => if u.is_none_or(|u| u["disabled"] == true) { return unauth(); } }
    let Some(mut out) = enter(a, id).await else { return broken() }; if let Some(l) = link { out["linked"] = l; } ok(out)
}
open_route!(exchange, exchange_);
async fn idents(a: &App, u: Uuid) -> Option<Vec<Map<String, Value>>> { a.rows("SELECT provider, username, email::text AS email FROM user_identities WHERE user_id = $1 ORDER BY provider, created_at", &[&u]).await }
fn no_store(mut r: Res) -> Option<Res> { r.headers_mut().insert(header::CACHE_CONTROL, "no-store".parse().unwrap()); Some(r) }
async fn identities_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false); let v = idents(a, u.id).await?; let n = v.len(); let v: Vec<_> = v.into_iter().filter(|r| PROV.iter().any(|p| r["provider"] == p.0)).collect(); no_store(js(StatusCode::OK, json!({ "identities": v, "extraLogins": n - v.len() })))
}
get_route!(identities, identities_);

/* ---------- conta ---------- */
async fn me_(a: &App, p: &Parts) -> Option<Res> { let u = user!(a, &p.headers, false); ok(public(a, u.id).await??.into()) }
get_route!(me, me_);
async fn show_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false); let mut me = public(a, u.id).await??; me.shift_remove("avatarUrl");
    let r = a.q("SELECT u.password_hash ~ '\\S', (SELECT count(*) FROM alert_rules WHERE user_id = $1)::int, s.version, s.updated_at, x.app->'lists', x.app->'flags' FROM users u LEFT JOIN user_state s ON s.user_id = u.id LEFT JOIN LATERAL (SELECT s.data->'app' AS app OFFSET 0) x ON true WHERE u.id = $1", &[&u.id]).await?; let r = r.first()?;
    let ver: Option<i32> = r.get(2); let (l, f): (Option<Value>, Option<Value>) = (r.get(4), r.get(5)); let (mut n, mut it, mut lb) = (0, 0, 0);
    if ver.is_some() { let l = l.as_ref()?.as_object()?; n = l.len(); it = l.values().filter_map(Value::as_array).flatten().filter(|s| s.as_str().is_some_and(|s| !s.starts_with("###"))).count(); lb = f.as_ref().and_then(Value::as_object).map_or(0, |o| o.len()); }   // outro formato: o Node conta
    let v = idents(a, u.id).await?; let extra = v.iter().filter(|r| !PROV.iter().any(|p| r["provider"] == p.0)).count(); let v: Vec<_> = v.into_iter().filter(|r| ["google", "github", "telegram"].iter().any(|p| r["provider"] == *p)).collect();
    no_store(js(StatusCode::OK, json!({ "user": me, "hasPassword": r.get::<_, Option<bool>>(0).unwrap_or(false), "identities": v, "extraLogins": extra, "data": { "state": { "saved": ver.is_some(), "version": ver.unwrap_or(0), "updatedAt": r.get::<_, Option<Ts>>(3).map(|t| t.iso()) }, "lists": n, "items": it, "labels": lb, "alerts": r.get::<_, i32>(1) } })))
}
get_route!(show, show_);
async fn avatar_(a: &App, p: &Parts) -> Option<Res> {
    let id = Uuid::parse_str(&param(p, 3).filter(|s| s.len() == 36)?).ok()?; let r = a.q("SELECT avatar_data FROM users WHERE id = $1 AND avatar_provider = 'upload'", &[&id]).await?; let d: Vec<u8> = r.first()?.get::<_, Option<Vec<u8>>>(0)?;
    let ct = if d.first() == Some(&0x89) { "image/png" } else { "image/jpeg" }; let mut x = raw_json(StatusCode::OK, d); for (k, v) in [("content-type", ct), ("cache-control", "public, max-age=604800, immutable"), ("content-security-policy", "default-src 'none'")] { x.headers_mut().insert(k, v.parse().unwrap()); } x.extensions_mut().insert(NoTag); Some(x)
}
get_route!(avatar, avatar_);
/// imagem em data URL (JPEG ou PNG de verdade, até `max` bytes)
pub fn image(s: &str, max: usize) -> Option<Vec<u8>> {
    if s.len() > max * 4 / 3 + 41 { return None; } let (t, b) = s.strip_prefix("data:image/")?.split_once(";base64,")?; let d = STANDARD.decode(b).ok()?; if d.len() < 64 || d.len() > max { return None; }
    let k = match t { "jpeg" => d.starts_with(&[0xff, 0xd8, 0xff]), "png" => d.starts_with(&[0x89, b'P', b'N', b'G', 13, 10, 26, 10]), _ => false }; k.then_some(d)
}
async fn set_avatar(a: &App, id: Uuid, d: Option<Vec<u8>>, url: Option<String>, prov: Option<&str>) -> Option<Res> { ok(a.row(&format!("UPDATE users SET avatar_url = $2, avatar_data = $3, avatar_provider = $4, updated_at = now() WHERE id = $1 RETURNING {PUB}"), &[&id, &url, &d, &prov]).await??.into()) }
async fn avatar_put_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o: Value = serde_json::from_slice(b).ok()?; let d = image(o.get("image")?.as_str()?, 64 * 1024)?; let u = user!(a, &p.headers, true); let base = Some(env("PUBLIC_URL")).filter(|s| !s.is_empty()).unwrap_or_else(|| "https://tradingmiu.steify.com".into());
    set_avatar(a, u.id, Some(d), Some(format!("{}/api/avatar/{}?v={}", base.trim_end_matches('/'), u.id, b36(crate::routes::now_ms() as u64))), Some("upload")).await
}
body_route!(avatar_put, avatar_put_);
fn b36(mut n: u64) -> String { let mut v = vec![]; loop { v.push(b"0123456789abcdefghijklmnopqrstuvwxyz"[(n % 36) as usize]); n /= 36; if n == 0 { break; } } v.reverse(); String::from_utf8(v).unwrap() }
async fn avatar_del_(a: &App, p: &Parts) -> Option<Res> { let u = user!(a, &p.headers, true); set_avatar(a, u.id, None, None, Some("none")).await }
get_route!(avatar_del, avatar_del_);
async fn avatar_back_(a: &App, p: &Parts) -> Option<Res> { let u = user!(a, &p.headers, true); set_avatar(a, u.id, None, None, None).await }
get_route!(avatar_back, avatar_back_);
