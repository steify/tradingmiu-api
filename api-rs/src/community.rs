//! Leituras da comunidade (as mesmas consultas de src/community/community.service.ts). "Não encontrado" e pedidos estranhos ficam
//! com o Node, que já responde o erro no idioma da pessoa.
use crate::{db::P, get_route, routes::{ok, param, query, raw_json, NoTag, Res}, user, App};
use axum::{extract::{Request, State}, http::{request::Parts, StatusCode}};
use serde_json::{json, Map, Value};
use std::{sync::atomic::Ordering::Relaxed, time::{Duration, Instant}};
use uuid::Uuid;

pub type Obj = Map<String, Value>;
const PAGE: i64 = 20;
const PROF: &str = "u.id, u.display_name AS name, u.avatar_url AS avatar, u.created_at AS joined, u.role, p.handle, p.bio, p.links, p.dm";

/// trim() do JavaScript
pub fn trim(s: &str) -> &str { s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}') }
/// slice(0, n) do JavaScript: conta em UTF-16
pub fn cut(s: &str, max: usize) -> String { let mut n = 0; s.chars().take_while(|c| { n += c.len_utf16(); n <= max }).collect() }
pub fn clean(s: &str, max: usize) -> String {
    let t: String = s.replace("\r\n", "\n").replace('\r', "\n").chars().filter(|c| !matches!(*c, '\0'..='\x08' | '\x0b' | '\x0c' | '\x0e'..='\x1f' | '\x7f' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')).collect();
    cut(trim(&t), max)
}
pub fn full_symbol(s: &str) -> Option<String> { let s = trim(s).to_uppercase(); (!s.is_empty() && s.len() <= 40 && s.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b"_.:-!/".contains(&b))).then_some(s) }
/// cleanSymbol, já sem o prefixo da corretora
fn symbol(s: &str) -> Option<String> {
    let s = full_symbol(s)?;
    Some(match s.split_once(':') { Some((a, b)) if !a.is_empty() && a.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') => b.into(), _ => s })
}
pub fn like(s: &str) -> String { let mut o = String::from("%"); for c in s.chars() { if "%_\\".contains(c) { o.push('\\'); } o.push(c); } o.push('%'); o }
/// número da consulta: vazio ou ausente = padrão; o que não for só dígitos fica com o Node
fn num(v: Option<&String>, def: i64, min: i64, max: i64) -> Option<i64> { let n = match v.map(|s| s.as_str()) { None | Some("") => 0, Some(s) if s.len() <= 9 && s.bytes().all(|b| b.is_ascii_digit()) => s.parse().ok()?, _ => return None }; Some(if n == 0 { def } else { n }.clamp(min, max)) }
pub fn list(v: Vec<Obj>) -> Option<Res> { Some(raw_json(StatusCode::OK, serde_json::to_vec(&v).ok()?)) }
pub fn s(o: &Obj, k: &str) -> String { o.get(k).and_then(Value::as_str).unwrap_or("").into() }
pub fn id_of(o: &Obj) -> Option<Uuid> { Uuid::parse_str(o.get("id")?.as_str()?).ok() }

fn pub_profile(r: &Obj) -> Obj {
    let g = |k: &str, d: Value| match r.get(k) { None | Some(Value::Null) => d, Some(v) => v.clone() };
    [("id", g("id", Value::Null)), ("handle", g("handle", Value::Null)), ("name", g("name", Value::Null)), ("avatar", g("avatar", Value::Null)), ("bio", g("bio", "".into())), ("links", g("links", json!({}))), ("dm", g("dm", "all".into())), ("joined", g("joined", Value::Null)), ("staff", (r.get("role") == Some(&"admin".into())).into())].into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}
pub async fn by_handle(a: &App, h: &str) -> Option<Obj> { a.row(&format!("SELECT {PROF} FROM community_profiles p JOIN users u ON u.id = p.user_id WHERE p.handle = $1 AND NOT u.disabled"), &[&h]).await? }
const DM: &str = "SELECT EXISTS (SELECT 1 FROM community_blocks WHERE (user_id = $1 AND blocked_id = $2) OR (user_id = $2 AND blocked_id = $1)) AS b,
  EXISTS (SELECT 1 FROM community_friends WHERE a_id = LEAST($1::uuid, $2::uuid) AND b_id = GREATEST($1::uuid, $2::uuid) AND status = 'ok') AS f,
  EXISTS (SELECT 1 FROM community_dms WHERE from_id = $2 AND to_id = $1) AS had, EXISTS (SELECT 1 FROM community_follows WHERE follower_id = $2 AND followee_id = $1) AS fol";
/// dá para mandar mensagem? bloqueio > amizade > preferência de quem recebe
pub async fn dm_ok(a: &App, from: Uuid, to: Uuid, mode: &str) -> Option<bool> {
    if from == to { return Some(false); } let r = a.q(DM, &[&from, &to]).await?; let g = |i| r[0].get::<_, bool>(i);
    Some(!g(0) && (g(1) || match mode { "none" => g(2), "following" => g(2) || g(3), _ => true }))
}

async fn me_(a: &App, p: &Parts) -> Option<Res> { let u = user!(a, &p.headers, false); my_profile(a, u.id).await }
pub async fn my_profile(a: &App, id: Uuid) -> Option<Res> {
    a.q("SELECT community_ensure_profile($1)::text", &[&id]).await?.first()?.get::<_, Option<String>>(0)?;
    let r = a.row(&format!("SELECT {PROF} FROM users u LEFT JOIN community_profiles p ON p.user_id = u.id WHERE u.id = $1"), &[&id]).await??;
    let n = a.row("SELECT (SELECT count(*) FROM community_notifications WHERE user_id = $1 AND read_at IS NULL)::int AS notes, (SELECT count(*) FROM community_dms WHERE to_id = $1 AND read_at IS NULL)::int AS unread", &[&id]).await??;
    let mut o = pub_profile(&r); o.extend(n); ok(o.into())
}
get_route!(me, me_);
async fn profile_(a: &App, p: &Parts) -> Option<Res> {
    let h = param(p, 4)?; let u = user!(a, &p.headers, false); let r = by_handle(a, &h).await?; let id = id_of(&r)?;
    let c = a.row(r#"SELECT (SELECT count(*) FROM community_follows WHERE followee_id = $1)::int AS followers, (SELECT count(*) FROM community_follows WHERE follower_id = $1)::int AS following,
      (SELECT count(*) FROM community_posts WHERE user_id = $1 AND kind = 'idea' AND NOT deleted AND NOT hidden)::int AS ideas, (SELECT count(*) FROM community_posts WHERE user_id = $1 AND kind = 'mind' AND NOT deleted AND NOT hidden)::int AS minds,
      (SELECT count(*) FROM community_scripts WHERE user_id = $1 AND NOT deleted AND NOT hidden)::int AS scripts,
      EXISTS (SELECT 1 FROM community_follows WHERE follower_id = $2 AND followee_id = $1) AS "isFollowing", EXISTS (SELECT 1 FROM community_blocks WHERE user_id = $2 AND blocked_id = $1) AS "blocked",
      (SELECT count(*) FROM community_friends WHERE (a_id = $1 OR b_id = $1) AND status = 'ok')::int AS friends,
      (SELECT CASE WHEN status = 'ok' THEN 'friends' WHEN requester = $2 THEN 'sent' ELSE 'received' END FROM community_friends WHERE a_id = LEAST($1::uuid, $2::uuid) AND b_id = GREATEST($1::uuid, $2::uuid)) AS friend"#, &[&id, &u.id]).await??;
    let mut o = pub_profile(&r); o.extend(c); let mine = id == u.id;
    let f = if mine { Value::Null } else { match o.get("friend") { None | Some(Value::Null) => "none".into(), Some(v) => v.clone() } }; o.insert("friend".into(), f);
    let mode = s(&r, "dm"); o.insert("isMe".into(), mine.into()); o.insert("canDm".into(), dm_ok(a, u.id, id, &mode).await?.into()); ok(o.into())
}
get_route!(profile, profile_);
async fn friends_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false);
    list(a.rows(r#"SELECT p.handle, u.display_name AS name, u.avatar_url AS avatar, f.status, (f.requester = $1) AS "sentByMe" FROM community_friends f JOIN users u ON u.id = CASE WHEN f.a_id = $1 THEN f.b_id ELSE f.a_id END JOIN community_profiles p ON p.user_id = u.id
      WHERE (f.a_id = $1 OR f.b_id = $1) AND NOT u.disabled ORDER BY (f.status = 'pending' AND f.requester <> $1) DESC, p.handle LIMIT 500"#, &[&u.id]).await?)
}
get_route!(friends, friends_);
/// os perfis mais seguidos, recalculados no máximo 1× por minuto
pub type Top = tokio::sync::Mutex<Option<(Instant, Vec<Uuid>)>>;
async fn top(a: &App) -> Option<Vec<Uuid>> {
    let mut t = a.top.lock().await; if let Some((at, v)) = t.as_ref() { if at.elapsed() < Duration::from_secs(60) { return Some(v.clone()); } }
    let v: Vec<Uuid> = a.q("SELECT p.user_id FROM community_profiles p JOIN users u ON u.id = p.user_id LEFT JOIN (SELECT followee_id, count(*) AS n FROM community_follows GROUP BY 1) f ON f.followee_id = p.user_id WHERE NOT u.disabled ORDER BY f.n DESC NULLS LAST, p.handle LIMIT 300", &[]).await?.iter().map(|r| r.get(0)).collect();
    *t = Some((Instant::now(), v.clone())); Some(v)
}
async fn people_(a: &App, p: &Parts) -> Option<Res> {
    let q = query(p)?; let u = user!(a, &p.headers, false); let qs = clean(q.get("q").map(|s| s.as_str()).unwrap_or(""), 40); let (l, t) = if qs.is_empty() { (String::new(), top(a).await?) } else { (like(&qs), vec![]) };
    let sql = |w: &str| format!(r#"SELECT p.handle, u.display_name AS name, u.avatar_url AS avatar, LEFT(p.bio, 140) AS bio, (u.role = 'admin') AS staff, (SELECT count(*) FROM community_follows WHERE followee_id = u.id)::int AS followers,
      EXISTS (SELECT 1 FROM community_follows WHERE follower_id = $1 AND followee_id = u.id) AS "isFollowing" FROM community_profiles p JOIN users u ON u.id = p.user_id WHERE NOT u.disabled AND u.id <> $1 AND {w}
        AND NOT EXISTS (SELECT 1 FROM community_blocks b WHERE b.user_id = $1 AND b.blocked_id = u.id) ORDER BY followers DESC, p.handle LIMIT 50"#);
    list(if qs.is_empty() { a.rows(&sql("u.id = ANY($2::uuid[])"), &[&u.id, &t]).await? } else { a.rows(&sql("(p.handle ILIKE $2 OR u.display_name ILIKE $2)"), &[&u.id, &l]).await? })
}
get_route!(people, people_);
async fn notes_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false);
    list(a.rows(r#"SELECT n.id, n.kind, n.target_type AS "targetType", n.target_id AS "targetId", n.title, n.created_at AS at, n.read_at AS "readAt", p.handle, u.display_name AS name, u.avatar_url AS avatar,
      CASE n.target_type WHEN 'script' THEN (SELECT image IS NOT NULL FROM community_scripts WHERE id = n.target_id) WHEN 'post' THEN (SELECT image IS NOT NULL FROM community_posts WHERE id = n.target_id) ELSE false END AS "hasImage"
      FROM community_notifications n LEFT JOIN users u ON u.id = n.actor_id LEFT JOIN community_profiles p ON p.user_id = n.actor_id WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT 60"#, &[&u.id]).await?)
}
get_route!(notes, notes_);

/* ---------- publicações ---------- */
fn post_sel(i: u8) -> String { format!(r#"po.id, po.kind, po.title, LEFT(po.body, 600) AS excerpt, po.symbol, po.tf, po.bias, (po.image IS NOT NULL) AS "hasImage", po.likes, po.comments, po.created_at AS at, po.updated_at AS upd, p.handle, u.display_name AS name, u.avatar_url AS avatar, (u.role = 'admin') AS staff,
    EXISTS (SELECT 1 FROM community_likes l WHERE l.target_type = 'post' AND l.target_id = po.id AND l.user_id = ${i}) AS liked, (po.user_id = ${i}) AS mine"#) }
const POST_J: &str = "JOIN users u ON u.id = po.user_id JOIN community_profiles p ON p.user_id = po.user_id";
async fn feed_(a: &App, p: &Parts) -> Option<Res> {
    let q = query(p)?; let g = |k: &str| q.get(k).map(|s| s.as_str()).unwrap_or(""); let u = user!(a, &p.headers, false);
    let (kind, sym, before) = (g("kind"), symbol(g("symbol")), g("before")); if !before.is_empty() && !crate::routes::iso(before) { return None; }
    let who = if g("handle").is_empty() { None } else { Some(id_of(&by_handle(a, g("handle")).await?)?) }; let pop = g("tab") == "popular"; let off = if pop { num(q.get("offset"), 0, 0, 500)? } else { 0 };
    let mut v: P = vec![&u.id]; let mut w = vec!["NOT po.deleted".to_string(), "NOT po.hidden".into(), "NOT u.disabled".into(), "NOT EXISTS (SELECT 1 FROM community_blocks b WHERE b.user_id = $1 AND b.blocked_id = po.user_id)".into()];
    if ["idea", "mind"].contains(&kind) { v.push(&kind); w.push(format!("po.kind = ${}", v.len())); }
    if let Some(s) = &sym { v.push(s); w.push(format!("regexp_replace(po.symbol, '^[A-Z0-9_]+:', '') = ${}", v.len())); }
    if let Some(i) = &who { v.push(i); w.push(format!("po.user_id = ${}", v.len())); }
    if g("tab") == "following" { w.push("po.user_id IN (SELECT followee_id FROM community_follows WHERE follower_id = $1)".into()); }
    if !before.is_empty() { v.push(&before); w.push(format!("po.created_at < date_trunc('milliseconds', ${}::text::timestamptz)", v.len())); }
    if pop { w.push("po.created_at > now() - interval '30 days'".into()); } let (w, sel) = (w.join(" AND "), post_sel(1));
    list(if !pop { a.rows(&format!("SELECT {sel} FROM community_posts po {POST_J} WHERE {w} ORDER BY po.created_at DESC, po.id LIMIT {PAGE}"), &v).await? } else {
        let o = "(po.likes * 3 + po.comments * 2)::float8 / power(extract(epoch FROM now() - po.created_at)::float8 / 3600 + 2, 1.3::float8) DESC, po.id";
        a.rows(&format!("WITH pg AS (SELECT po.id, row_number() OVER (ORDER BY {o}) AS n FROM community_posts po JOIN users u ON u.id = po.user_id WHERE {w} ORDER BY {o} LIMIT {PAGE} OFFSET {off}) SELECT {sel} FROM pg JOIN community_posts po ON po.id = pg.id {POST_J} ORDER BY pg.n"), &v).await? })
}
get_route!(feed, feed_);
pub fn uuid(p: &Parts, i: usize) -> Option<Uuid> { param(p, i).filter(|s| s.len() == 36).and_then(|s| Uuid::parse_str(&s).ok()) }
async fn post_(a: &App, p: &Parts) -> Option<Res> {
    let id = uuid(p, 4)?; let u = user!(a, &p.headers, false); ok(one_post(a, u.id, id).await?.into())
}
pub async fn one_post(a: &App, u: Uuid, id: Uuid) -> Option<Obj> {
    let mut r = a.row(&format!("SELECT {}, po.body FROM community_posts po {POST_J} WHERE po.id = $1 AND NOT po.deleted AND (NOT po.hidden OR po.user_id = $2)", post_sel(2)), &[&id, &u]).await??; r.shift_remove("excerpt"); Some(r)
}
get_route!(post, post_);
async fn img(a: &App, id: Uuid, t: &str, cache: &str) -> Option<Res> {
    let r = a.q(&format!("SELECT image FROM {t} WHERE id = $1 AND NOT deleted AND NOT hidden"), &[&id]).await?; let d: Vec<u8> = r.first()?.get::<_, Option<Vec<u8>>>(0)?;
    let ct = if d.first() == Some(&0x89) { "image/png" } else { "image/jpeg" }; let mut x = raw_json(StatusCode::OK, d); let h = x.headers_mut(); h.insert("content-type", ct.parse().unwrap()); h.insert("cache-control", cache.parse().unwrap()); h.insert("content-security-policy", "default-src 'none'".parse().unwrap()); x.extensions_mut().insert(NoTag); Some(x)
}
async fn post_img_(a: &App, p: &Parts) -> Option<Res> { img(a, uuid(p, 4)?, "community_posts", "public, max-age=86400").await }
get_route!(post_img, post_img_);
async fn script_img_(a: &App, p: &Parts) -> Option<Res> { img(a, uuid(p, 4)?, "community_scripts", "public, max-age=300").await }
get_route!(script_img, script_img_);
async fn comments_(a: &App, p: &Parts) -> Option<Res> {
    let (t, id) = (param(p, 3)?, uuid(p, 4)?); let u = user!(a, &p.headers, false); list_comments(a, u.id, &t, id).await
}
pub async fn list_comments(a: &App, u: Uuid, t: &str, id: Uuid) -> Option<Res> {
    list(a.rows("SELECT c.id, c.body, c.created_at AS at, p.handle, u.display_name AS name, u.avatar_url AS avatar, (u.role = 'admin') AS staff, (c.user_id = $3) AS mine FROM community_comments c JOIN users u ON u.id = c.user_id JOIN community_profiles p ON p.user_id = c.user_id
      WHERE c.target_type = $1 AND c.target_id = $2 AND NOT c.deleted AND NOT c.hidden AND NOT u.disabled AND NOT EXISTS (SELECT 1 FROM community_blocks b WHERE b.user_id = $3 AND b.blocked_id = c.user_id) ORDER BY c.created_at LIMIT 500", &[&t, &id, &u]).await?)
}
get_route!(comments, comments_);

/* ---------- indicadores publicados ---------- */
fn script_sel(i: u8) -> String { format!(r#"s.id, s.title, LEFT(s.description, 400) AS excerpt, s.kind, s.version, s.likes, s.comments, s.uses, s.rating_n AS "ratingN", CASE WHEN s.rating_n > 0 THEN round(s.rating_sum::numeric / s.rating_n, 2)::float ELSE NULL END AS rating, s.created_at AS at, s.updated_at AS upd,
    p.handle, u.display_name AS name, u.avatar_url AS avatar, (u.role = 'admin') AS staff, (s.user_id = ${i}) AS mine, EXISTS (SELECT 1 FROM community_likes l WHERE l.target_type = 'script' AND l.target_id = s.id AND l.user_id = ${i}) AS liked,
    (SELECT stars FROM community_ratings r WHERE r.script_id = s.id AND r.user_id = ${i}) AS "myStars", (s.image IS NOT NULL) AS "hasImage", s.favs, EXISTS (SELECT 1 FROM community_favorites f WHERE f.script_id = s.id AND f.user_id = ${i}) AS fav"#) }
const SCR_J: &str = "JOIN users u ON u.id = s.user_id JOIN community_profiles p ON p.user_id = s.user_id";
async fn scripts_(a: &App, p: &Parts) -> Option<Res> {
    let q = query(p)?; let g = |k: &str| q.get(k).map(|s| s.as_str()).unwrap_or(""); let (off, lim) = (num(q.get("offset"), 0, 0, 1000)?, num(q.get("limit"), PAGE, 1, 100)?); let u = user!(a, &p.headers, false);
    let (qs, kind) = (clean(g("q"), 60), g("kind")); let l = like(&qs); let who = if g("handle").is_empty() { None } else { Some(id_of(&by_handle(a, g("handle")).await?)?) };
    let mut v: P = vec![&u.id]; let mut w = vec!["NOT s.deleted".to_string(), "NOT s.hidden".into(), "NOT u.disabled".into(), "NOT EXISTS (SELECT 1 FROM community_blocks b WHERE b.user_id = $1 AND b.blocked_id = s.user_id)".into()];
    if !qs.is_empty() { v.push(&l); w.push(format!("(s.title ILIKE ${0} OR p.handle ILIKE ${0})", v.len())); }
    if let Some(i) = &who { v.push(i); w.push(format!("s.user_id = ${}", v.len())); }
    if ["indicator", "strategy"].contains(&kind) { v.push(&kind); w.push(format!("s.kind = ${}", v.len())); }
    if g("fav") == "1" { w.push("EXISTS (SELECT 1 FROM community_favorites f WHERE f.script_id = s.id AND f.user_id = $1)".into()); }
    let o = match g("sort") { "recent" => "s.created_at DESC", "rating" => "(s.rating_sum + 3 * 3)::float / (s.rating_n + 3) DESC, s.rating_n DESC", _ => "(s.likes * 2 + s.uses) DESC, s.created_at DESC" };
    list(a.rows(&format!("WITH pg AS (SELECT s.id, row_number() OVER (ORDER BY {o}, s.id) AS n FROM community_scripts s {SCR_J} WHERE {} ORDER BY {o}, s.id LIMIT {lim} OFFSET {off}) SELECT {} FROM pg JOIN community_scripts s ON s.id = pg.id {SCR_J} ORDER BY pg.n", w.join(" AND "), script_sel(1)), &v).await?)
}
get_route!(scripts, scripts_);
async fn script_(a: &App, p: &Parts) -> Option<Res> {
    let id = uuid(p, 4)?; let u = user!(a, &p.headers, false); ok(one_script(a, u.id, id).await?.into())
}
pub async fn one_script(a: &App, u: Uuid, id: Uuid) -> Option<Obj> {
    let mut r = a.row(&format!("SELECT {}, s.description, s.source FROM community_scripts s {SCR_J} WHERE s.id = $1 AND NOT s.deleted AND (NOT s.hidden OR s.user_id = $2)", script_sel(2)), &[&id, &u]).await??; r.shift_remove("excerpt"); Some(r)
}
get_route!(script, script_);
async fn reviews_(a: &App, p: &Parts) -> Option<Res> {
    let id = uuid(p, 4)?; let u = user!(a, &p.headers, false);
    list(a.rows("SELECT r.stars, r.review, r.updated_at AS at, p.handle, u.display_name AS name, u.avatar_url AS avatar, (r.user_id = $2) AS mine FROM community_ratings r JOIN users u ON u.id = r.user_id JOIN community_profiles p ON p.user_id = r.user_id
      WHERE r.script_id = $1 AND NOT u.disabled ORDER BY (r.review <> '') DESC, r.updated_at DESC LIMIT 200", &[&id, &u.id]).await?)
}
get_route!(reviews, reviews_);

/* ---------- mensagens diretas ---------- */
async fn convs_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false);
    list(a.rows(r#"WITH m AS (SELECT DISTINCT ON (CASE WHEN from_id = $1 THEN to_id ELSE from_id END) CASE WHEN from_id = $1 THEN to_id ELSE from_id END AS other, body, created_at, from_id FROM community_dms WHERE from_id = $1 OR to_id = $1 ORDER BY CASE WHEN from_id = $1 THEN to_id ELSE from_id END, created_at DESC)
      SELECT p.handle, u.display_name AS name, u.avatar_url AS avatar, LEFT(m.body, 120) AS last, m.created_at AS at, (m.from_id = $1) AS "lastMine", (SELECT count(*) FROM community_dms d WHERE d.from_id = m.other AND d.to_id = $1 AND d.read_at IS NULL)::int AS unread
      FROM m JOIN users u ON u.id = m.other JOIN community_profiles p ON p.user_id = m.other ORDER BY m.created_at DESC LIMIT 200"#, &[&u.id]).await?)
}
get_route!(convs, convs_);
async fn unread_(a: &App, p: &Parts) -> Option<Res> {
    let u = user!(a, &p.headers, false);
    ok(a.row("SELECT (SELECT count(*) FROM community_dms WHERE to_id = $1 AND read_at IS NULL)::int AS unread, (SELECT count(*) FROM community_notifications WHERE user_id = $1 AND read_at IS NULL)::int AS notes", &[&u.id]).await??.into())
}
get_route!(unread, unread_);
async fn thread_(a: &App, p: &Parts) -> Option<Res> {
    let (q, h) = (query(p)?, param(p, 4)?); let before = q.get("before").filter(|s| !s.is_empty()); if before.is_some_and(|b| !crate::routes::iso(b)) { return None; }
    let u = user!(a, &p.headers, false); let o = by_handle(a, &h).await?; let id = id_of(&o)?;
    let sql = |w: &str| format!(r#"SELECT id, body, created_at AS at, (from_id = $1) AS mine, read_at AS "readAt" FROM community_dms WHERE ((from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1)){w} ORDER BY created_at DESC LIMIT 60"#);
    let mut m = match before { Some(b) => a.rows(&sql(" AND created_at < date_trunc('milliseconds', $3::text::timestamptz)"), &[&u.id, &id, b]).await?, None => a.rows(&sql(""), &[&u.id, &id]).await? }; m.reverse();
    ok(json!({ "with": { "handle": o["handle"], "name": o["name"], "avatar": o["avatar"] }, "canDm": dm_ok(a, u.id, id, &s(&o, "dm")).await?, "messages": m }))
}
get_route!(thread, thread_);
