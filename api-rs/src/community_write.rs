//! Gravações da comunidade (src/community/community.service.ts). Tudo é conferido antes de gravar: pedido inválido, alvo que não existe
//! ou proibido volta None e o Node responde o erro no idioma da pessoa. Depois da primeira gravação, o pedido nunca é repassado.
use crate::{account::{broken, image}, body_route, community::*, get_route, i18n::tr, routes::{js, lang_of, ok, param, Res, User}, user, App};
use axum::{body::{Body, Bytes}, extract::{Request, State}, http::{header, request::Parts, StatusCode}};
use serde_json::{json, Map, Value};
use std::{sync::atomic::Ordering::Relaxed, time::Duration};
use uuid::Uuid;

const HOUR: u64 = 3600; const DAY: u64 = 86400; const IMG: usize = 600 * 1024;
fn many(p: &Parts) -> Option<Res> { Some(js(StatusCode::TOO_MANY_REQUESTS, json!({ "statusCode": 429, "message": tr(lang_of(&p.headers), "cTooMany", &[]) }))) }
/// conta logada, com os limites de gravação e de comunidade
macro_rules! writer { ($a:expr, $p:expr) => {{ let u: User = user!($a, &$p.headers, true); if !u.admin { let s = $a.limits.community(u.id.as_u128()); if s > 0 { return Some(crate::routes::too_many(s, lang_of(&$p.headers))); } } u }}; }
macro_rules! act { ($a:expr, $p:expr, $k:expr, $max:expr, $secs:expr) => { if !$a.acts.hit($k, $max, $secs) { return many($p); } }; }
/// a partir daqui já gravou: falha do banco vira erro 500, sem repetir no Node
macro_rules! must { ($e:expr) => { match $e { Some(x) => x, None => return broken() } }; }
fn done() -> Option<Res> { ok(json!({ "ok": true })) }
fn body(b: &Bytes) -> Option<Map<String, Value>> { serde_json::from_slice(b).ok() }
/// texto de um campo; número, lista ou objeto no lugar de texto fica com o Node
pub fn txt<'a>(o: &'a Map<String, Value>, k: &str) -> Option<&'a str> { match o.get(k) { None | Some(Value::Null) => Some(""), Some(Value::String(s)) => Some(s), _ => None } }
fn len(s: &str) -> usize { s.encode_utf16().count() }
fn one_of(s: &str, l: &[&'static str]) -> Option<&'static str> { l.iter().find(|x| **x == s).copied() }
const BIAS: [&str; 4] = ["long", "short", "neutral", "edu"];
/// imagem opcional: Ok(None) = sem imagem; Err = inválida
fn img(o: &Map<String, Value>) -> Result<Option<Vec<u8>>, ()> { match o.get("image") { None | Some(Value::Null) => Ok(None), Some(Value::String(s)) if s.is_empty() => Ok(None), Some(Value::String(s)) => image(s, IMG).map(Some).ok_or(()), _ => Err(()) } }
async fn ensure(a: &App, u: Uuid) -> Option<String> { a.q("SELECT community_ensure_profile($1)::text", &[&u]).await?.first()?.get(0) }
async fn target(a: &App, p: &Parts) -> Option<(Obj, Uuid)> { let o = by_handle(a, &param(p, 4)?).await?; let i = id_of(&o)?; Some((o, i)) }

/// fila do push: o Node entrega (Firebase e navegadores); ver src/push/push-queue.ts
async fn push(a: &App, to: Uuid, title: String, text: &str) {
    let _: redis::RedisResult<()> = redis::pipe().rpush("push:q", json!({ "u": to, "t": title, "b": text, "at": crate::routes::now_ms() as i64 }).to_string()).ignore().ltrim("push:q", -5000, -1).ignore().query_async(&mut a.redis.clone()).await;
}
async fn lang(a: &App, u: Uuid) -> Option<String> { a.q("SELECT lang FROM users WHERE id = $1", &[&u]).await?.first()?.get::<_, Option<String>>(0) }
/// notificação para o dono da publicação, no idioma dele. Nunca derruba a ação principal
async fn notify(a: &App, to: Uuid, actor: Uuid, kind: &str, t: Option<(&str, Uuid)>, title: &str) -> Option<()> {
    if to == actor { return None; } let (tt, tid) = (t.map(|x| x.0), t.map(|x| x.1));
    if !a.q("SELECT 1 FROM community_blocks WHERE user_id = $1 AND blocked_id = $2", &[&to, &actor]).await?.is_empty() { return None; }
    if ["boost", "fav", "follow"].contains(&kind) && !a.q("SELECT 1 FROM community_notifications WHERE user_id = $1 AND actor_id = $2 AND kind = $3 AND target_id IS NOT DISTINCT FROM $4::uuid LIMIT 1", &[&to, &actor, &kind, &tid]).await?.is_empty() { return None; }
    a.q("INSERT INTO community_notifications (user_id, actor_id, kind, target_type, target_id, title) VALUES ($1,$2,$3,$4,$5,$6)", &[&to, &actor, &kind, &tt, &tid, &cut(title, 140)]).await?;
    let h: Option<String> = a.q("SELECT handle::text FROM community_profiles WHERE user_id = $1", &[&actor]).await?.first().and_then(|r| r.get(0)); let l = lang(a, to).await; let l = l.as_deref();
    let key = match kind { "boost" => "cnBoost", "fav" => "cnFav", "comment" => "cnComment", "follow" => "cnFollow", "friend_req" => "cnFriendReq", _ => "cnFriendOk" };
    let text = tr(l, key, &[h.as_deref().unwrap_or("?"), title]); a.publish(json!({ "u": to, "k": "cn", "d": { "kind": kind, "text": text, "tt": tt, "tid": tid, "h": h } })).await;
    if kind == "comment" || kind == "friend_req" || (["boost", "fav"].contains(&kind) && a.acts.hit(format!("push:{to}:{}", tid.unwrap_or_default()), 1, 600)) { push(a, to, tr(l, "cnTitle", &[]), &text).await; }
    Some(())
}

/* ---------- perfil, seguir, bloquear, amizades ---------- */
const RESERVED: [&str; 19] = ["admin", "administrador", "adm", "root", "suporte", "support", "tradingmiu", "steify", "moderador", "moderator", "mod", "sistema", "system", "oficial", "official", "null", "undefined", "me", "eu"];
fn links(v: Option<&Value>) -> Option<Value> {
    let mut out = Map::new(); let o = match v { Some(Value::Object(o)) => o, None | Some(Value::Null) => return Some(json!({})), _ => return None };
    for k in ["x", "youtube", "instagram", "telegram", "tradingview", "site"] {
        let r = clean(txt(o, k)?, 200); let web = r.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://")) && r.len() > 8 && !r.chars().any(|c| c.is_whitespace() || c == '\u{feff}' || "<>\"'".contains(c)); let n = r.strip_prefix('@').unwrap_or(&r);
        if web { out.insert(k.into(), r.into()); } else if k != "site" && (1..=60).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.') { out.insert(k.into(), n.into()); }
    }
    Some(out.into())
}
async fn save_profile_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o = body(b)?; let h = trim(txt(&o, "handle")?).to_string(); if !(3..=20).contains(&h.len()) || !h.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') || RESERVED.contains(&h.to_lowercase().as_str()) { return None; }
    let (bio, l, dm) = (clean(txt(&o, "bio")?, 500), links(o.get("links"))?, one_of(txt(&o, "dm")?, &["all", "following", "none"]).unwrap_or("all")); let u = writer!(a, p);
    if a.q("SELECT user_id FROM community_profiles WHERE handle = $1::text::citext", &[&h]).await?.iter().any(|r| r.get::<_, Uuid>(0) != u.id) { return None; }
    a.q("INSERT INTO community_profiles (user_id, handle, bio, links, dm) VALUES ($1, $2::text::citext, $3, $4, $5) ON CONFLICT (user_id) DO UPDATE SET handle = EXCLUDED.handle, bio = EXCLUDED.bio, links = EXCLUDED.links, dm = EXCLUDED.dm, updated_at = now()", &[&u.id, &h, &bio, &l, &dm]).await?;
    my_profile(a, u.id).await.or_else(broken)
}
body_route!(save_profile, save_profile_);
async fn follow_(a: &App, p: &Parts) -> Option<Res> {
    let u = writer!(a, p); let (_, id) = target(a, p).await?; if id == u.id { return None; }
    if !a.q("INSERT INTO community_follows (follower_id, followee_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1", &[&u.id, &id]).await?.is_empty() { notify(a, id, u.id, "follow", None, "").await; } done()
}
get_route!(follow, follow_);
async fn unfollow_(a: &App, p: &Parts) -> Option<Res> { let u = writer!(a, p); let (_, id) = target(a, p).await?; if id == u.id { return None; } a.q("DELETE FROM community_follows WHERE follower_id = $1 AND followee_id = $2", &[&u.id, &id]).await?; done() }
get_route!(unfollow, unfollow_);
async fn block_(a: &App, p: &Parts) -> Option<Res> {
    let u = writer!(a, p); let (_, id) = target(a, p).await?; if id == u.id { return None; }
    a.q("WITH f AS (DELETE FROM community_follows WHERE (follower_id = $1 AND followee_id = $2) OR (follower_id = $2 AND followee_id = $1)), g AS (DELETE FROM community_friends WHERE a_id = LEAST($1::uuid, $2::uuid) AND b_id = GREATEST($1::uuid, $2::uuid))
      INSERT INTO community_blocks (user_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", &[&u.id, &id]).await?; done()
}
get_route!(block, block_);
async fn unblock_(a: &App, p: &Parts) -> Option<Res> { let u = writer!(a, p); let (_, id) = target(a, p).await?; if id == u.id { return None; } a.q("DELETE FROM community_blocks WHERE user_id = $1 AND blocked_id = $2", &[&u.id, &id]).await?; done() }
get_route!(unblock, unblock_);
const PAIR: &str = "a_id = LEAST($1::uuid, $2::uuid) AND b_id = GREATEST($1::uuid, $2::uuid)";
async fn friend_(a: &App, p: &Parts) -> Option<Res> {
    let u = writer!(a, p); let (_, id) = target(a, p).await?; if id == u.id { return None; } let st = |s: &str| ok(json!({ "friend": s }));
    if !a.q("SELECT 1 FROM community_blocks WHERE (user_id = $1 AND blocked_id = $2) OR (user_id = $2 AND blocked_id = $1) LIMIT 1", &[&u.id, &id]).await?.is_empty() { return None; }
    if let Some(r) = a.q(&format!("SELECT requester, status FROM community_friends WHERE {PAIR}"), &[&u.id, &id]).await?.first() {
        if r.get::<_, String>(1) == "ok" { return st("friends"); } if r.get::<_, Uuid>(0) == u.id { return st("sent"); }
        a.q(&format!("UPDATE community_friends SET status = 'ok' WHERE {PAIR}"), &[&u.id, &id]).await?; must!(a.q("DELETE FROM community_notifications WHERE user_id = $1 AND actor_id = $2 AND kind = 'friend_req'", &[&u.id, &id]).await);
        notify(a, id, u.id, "friend_ok", None, "").await; return st("friends");
    }
    act!(a, p, format!("friend:{}", u.id), 30, DAY);
    must!(a.q("INSERT INTO community_friends (a_id, b_id, requester) VALUES (LEAST($1::uuid, $2::uuid), GREATEST($1::uuid, $2::uuid), $1) ON CONFLICT DO NOTHING", &[&u.id, &id]).await); notify(a, id, u.id, "friend_req", None, "").await; st("sent")
}
get_route!(friend, friend_);
async fn unfriend_(a: &App, p: &Parts) -> Option<Res> {
    let u = writer!(a, p); let (_, id) = target(a, p).await?; a.q(&format!("DELETE FROM community_friends WHERE {PAIR}"), &[&u.id, &id]).await?;
    must!(a.q("DELETE FROM community_notifications WHERE kind = 'friend_req' AND ((user_id = $1 AND actor_id = $2) OR (user_id = $2 AND actor_id = $1))", &[&u.id, &id]).await); ok(json!({ "friend": "none" }))
}
get_route!(unfriend, unfriend_);
async fn notes_read_(a: &App, p: &Parts) -> Option<Res> { let u = writer!(a, p); a.q("UPDATE community_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL", &[&u.id]).await?; done() }
get_route!(notes_read, notes_read_);

/* ---------- publicações, comentários e curtidas ---------- */
async fn create_post_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o = body(b)?; let kind = one_of(txt(&o, "kind")?, &["idea", "mind"]).unwrap_or("idea"); let idea = kind == "idea"; let (body, title) = (clean(txt(&o, "body")?, 20000), clean(txt(&o, "title")?, 140));
    if (idea && len(&title) < 3) || len(&body) < if idea { 20 } else { 2 } { return None; } let im = img(&o).ok()?; let bias = one_of(txt(&o, "bias")?, &BIAS).or(if idea { Some("neutral") } else { None });
    let tf = one_of(txt(&o, "tf")?, &["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1D", "3D", "1W", "1M"]); let sym = full_symbol(txt(&o, "symbol")?);
    let u = writer!(a, p); ensure(a, u.id).await?; act!(a, p, format!("post:{}", u.id), 10, HOUR);
    let r = must!(a.q("INSERT INTO community_posts (user_id, kind, title, body, symbol, tf, bias, image) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", &[&u.id, &kind, &if idea { title.as_str() } else { "" }, &body, &sym, &tf, &bias, &im]).await); ok(must!(one_post(a, u.id, r[0].get(0)).await).into())
}
body_route!(create_post, create_post_);
async fn edit_post_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let id = uuid(p, 4)?; let o = body(b)?; let (body, title) = (clean(txt(&o, "body")?, 20000), clean(txt(&o, "title")?, 140)); if len(&body) < 2 { return None; } let bias = one_of(txt(&o, "bias")?, &BIAS); let u = writer!(a, p);
    if a.q("UPDATE community_posts SET title = CASE WHEN kind = 'mind' THEN '' ELSE $2 END, body = $3, bias = COALESCE($4, bias), updated_at = now() WHERE id = $1 AND NOT deleted AND user_id = $5 RETURNING 1", &[&id, &title, &body, &bias, &u.id]).await?.is_empty() { return None; }
    ok(must!(one_post(a, u.id, id).await).into())
}
body_route!(edit_post, edit_post_);
async fn delete_post_(a: &App, p: &Parts) -> Option<Res> { let id = uuid(p, 4)?; let u = writer!(a, p); if a.q("UPDATE community_posts SET deleted = true, image = NULL WHERE id = $1 AND (user_id = $2 OR $3) RETURNING 1", &[&id, &u.id, &u.admin]).await?.is_empty() { return None; } done() }
get_route!(delete_post, delete_post_);
fn table(t: &str) -> Option<&'static str> { match t { "post" => Some("community_posts"), "script" => Some("community_scripts"), _ => None } }
async fn title_of(a: &App, t: &str, id: Uuid) -> String { a.q(if t == "script" { "SELECT title::text FROM community_scripts WHERE id = $1" } else { "SELECT COALESCE(NULLIF(title, ''), LEFT(body, 60))::text FROM community_posts WHERE id = $1" }, &[&id]).await.and_then(|r| r.first().map(|r| r.get(0))).unwrap_or_default() }
async fn add_comment_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let (t, id) = (param(p, 3)?, uuid(p, 4)?); let tb = table(&t)?; let o = body(b)?; let body = clean(txt(&o, "body")?, 2000); if body.is_empty() { return None; } let u = writer!(a, p); ensure(a, u.id).await?;
    let own: Uuid = a.q(&format!("SELECT user_id FROM {tb} WHERE id = $1 AND NOT deleted AND NOT hidden"), &[&id]).await?.first()?.get(0); if !a.q("SELECT 1 FROM community_blocks WHERE user_id = $1 AND blocked_id = $2", &[&own, &u.id]).await?.is_empty() { return None; }
    act!(a, p, format!("comment:{}", u.id), 60, HOUR);
    must!(a.q(&format!("WITH i AS (INSERT INTO community_comments (target_type, target_id, user_id, body) VALUES ($1,$2,$3,$4)) UPDATE {tb} SET comments = comments + 1 WHERE id = $2"), &[&t, &id, &u.id, &body]).await);
    if own != u.id { notify(a, own, u.id, "comment", Some((&t, id)), &title_of(a, &t, id).await).await; } list_comments(a, u.id, &t, id).await.or_else(broken)
}
body_route!(add_comment, add_comment_);
/// autor do comentário, dono da publicação ou admin
async fn delete_comment_(a: &App, p: &Parts) -> Option<Res> {
    let id = uuid(p, 4)?; let u = writer!(a, p); let r = a.q("SELECT target_type, target_id, user_id FROM community_comments WHERE id = $1 AND NOT deleted", &[&id]).await?; let r = r.first()?; let (t, tid, by): (String, Uuid, Uuid) = (r.get(0), r.get(1), r.get(2)); let tb = table(&t)?;
    if by != u.id && !u.admin && a.q(&format!("SELECT user_id FROM {tb} WHERE id = $1"), &[&tid]).await?.first().is_none_or(|r| r.get::<_, Uuid>(0) != u.id) { return None; }
    a.q(&format!("WITH d AS (UPDATE community_comments SET deleted = true WHERE id = $1 AND NOT deleted RETURNING 1) UPDATE {tb} SET comments = GREATEST(0, comments - 1) WHERE id = $2 AND EXISTS (SELECT 1 FROM d)"), &[&id, &tid]).await?; done()
}
get_route!(delete_comment, delete_comment_);
async fn liked(a: &App, p: &Parts, on: bool) -> Option<Res> {
    let (t, id) = (param(p, 3)?, uuid(p, 4)?); let tb = table(&t)?; let u = writer!(a, p); act!(a, p, format!("like:{}", u.id), 300, HOUR);
    let new = !must!(a.q(&if on { format!("WITH i AS (INSERT INTO community_likes (target_type, target_id, user_id) SELECT $1::text, $2::uuid, $3::uuid WHERE EXISTS (SELECT 1 FROM {tb} WHERE id = $2 AND NOT deleted) ON CONFLICT DO NOTHING RETURNING 1) UPDATE {tb} SET likes = likes + 1 WHERE id = $2 AND EXISTS (SELECT 1 FROM i) RETURNING 1") }
        else { format!("WITH i AS (DELETE FROM community_likes WHERE target_type = $1 AND target_id = $2 AND user_id = $3 RETURNING 1) UPDATE {tb} SET likes = GREATEST(0, likes - 1) WHERE id = $2 AND EXISTS (SELECT 1 FROM i) RETURNING 1") }, &[&t, &id, &u.id]).await).is_empty();
    let r = must!(a.q(&format!("SELECT likes, user_id FROM {tb} WHERE id = $1"), &[&id]).await); let x = r.first(); if let Some(o) = x.filter(|_| on && new) { notify(a, o.get(1), u.id, "boost", Some((&t, id)), &title_of(a, &t, id).await).await; }
    ok(json!({ "likes": x.map_or(0, |r| r.get::<_, i32>(0)), "liked": on }))
}
async fn like_(a: &App, p: &Parts) -> Option<Res> { liked(a, p, true).await }
get_route!(like, like_);
async fn unlike_(a: &App, p: &Parts) -> Option<Res> { liked(a, p, false).await }
get_route!(unlike, unlike_);

/* ---------- indicadores publicados ---------- */
/// \b(palavra)\s*\( do JavaScript
fn calls(src: &str, words: &[&str]) -> bool {
    words.iter().any(|w| src.match_indices(w).any(|(i, _)| !src[..i].bytes().next_back().is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_') && src[i + w.len()..].trim_start_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}').starts_with('(')))
}
struct Script { title: String, desc: String, src: String, kind: &'static str, img: Option<Vec<u8>>, clear: bool }
fn parse_script(b: &Bytes) -> Option<Script> {
    let o = body(b)?; let (title, desc, src) = (clean(txt(&o, "title")?, 80), clean(txt(&o, "description")?, 20000), txt(&o, "source")?.replace("\r\n", "\n").replace('\r', "\n"));
    if len(&title) < 3 || len(&desc) < 20 || len(&src) < 20 || len(&src) > 200_000 || src.contains('\0') || !calls(&src, &["indicator", "strategy", "study"]) { return None; }
    Some(Script { kind: if calls(&src, &["strategy"]) { "strategy" } else { "indicator" }, img: img(&o).ok()?, clear: o.get("image") == Some(&Value::Null), title, desc, src })
}
async fn publish_script_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let s = parse_script(b)?; let u = writer!(a, p); ensure(a, u.id).await?; act!(a, p, format!("script:{}", u.id), 10, DAY);
    let r = must!(a.q("INSERT INTO community_scripts (user_id, title, description, source, kind, image) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", &[&u.id, &s.title, &s.desc, &s.src, &s.kind, &s.img]).await); ok(must!(one_script(a, u.id, r[0].get(0)).await).into())
}
body_route!(publish_script, publish_script_);
async fn update_script_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let id = uuid(p, 4)?; let s = parse_script(b)?; let u = writer!(a, p);
    if a.q("UPDATE community_scripts SET title = $2, description = $3, source = $4, kind = $5, version = version + 1, updated_at = now(), image = CASE WHEN $6::bytea IS NOT NULL THEN $6 WHEN $7 THEN NULL ELSE image END WHERE id = $1 AND NOT deleted AND user_id = $8 RETURNING 1", &[&id, &s.title, &s.desc, &s.src, &s.kind, &s.img, &s.clear, &u.id]).await?.is_empty() { return None; }
    ok(must!(one_script(a, u.id, id).await).into())
}
body_route!(update_script, update_script_);
async fn delete_script_(a: &App, p: &Parts) -> Option<Res> { let id = uuid(p, 4)?; let u = writer!(a, p); if a.q("UPDATE community_scripts SET deleted = true WHERE id = $1 AND (user_id = $2 OR $3) RETURNING 1", &[&id, &u.id, &u.admin]).await?.is_empty() { return None; } done() }
get_route!(delete_script, delete_script_);
async fn rate_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let id = uuid(p, 4)?; let o = body(b)?; let n = (o.get("stars")?.as_f64()? + 0.5).floor(); if !(1.0..=5.0).contains(&n) { return None; } let (n, rv) = (n as i16, clean(txt(&o, "review")?, 1000)); let u = writer!(a, p); ensure(a, u.id).await?;
    let own: Uuid = a.q("SELECT user_id FROM community_scripts WHERE id = $1 AND NOT deleted AND NOT hidden", &[&id]).await?.first()?.get(0); if own == u.id { return None; }
    /* tudo em uma instrução: a soma e a nota mudam juntas */
    a.q("WITH s AS (SELECT id FROM community_scripts WHERE id = $1), o AS (SELECT r.stars FROM community_ratings r, s WHERE r.script_id = s.id AND r.user_id = $2), i AS (INSERT INTO community_ratings (script_id, user_id, stars, review) SELECT s.id, $2::uuid, $3::int2, $4::text FROM s
      ON CONFLICT (script_id, user_id) DO UPDATE SET stars = EXCLUDED.stars, review = EXCLUDED.review, updated_at = now()) UPDATE community_scripts SET rating_sum = rating_sum + $3 - coalesce((SELECT stars FROM o), 0), rating_n = rating_n + CASE WHEN EXISTS (SELECT 1 FROM o) THEN 0 ELSE 1 END WHERE id = $1", &[&id, &u.id, &n, &rv]).await?;
    ok(must!(one_script(a, u.id, id).await).into())
}
body_route!(rate, rate_);
async fn fav(a: &App, p: &Parts, on: bool) -> Option<Res> {
    let id = uuid(p, 4)?; let u = writer!(a, p); let r = a.q("SELECT user_id, title::text FROM community_scripts WHERE id = $1 AND NOT deleted", &[&id]).await?; let r = r.first()?; act!(a, p, format!("like:{}", u.id), 300, HOUR);
    if on {
        /* favoritar conta como impulsionar */
        if !must!(a.q("WITH f AS (INSERT INTO community_favorites (script_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1), l AS (INSERT INTO community_likes (target_type, target_id, user_id) SELECT 'script', $1, $2 FROM f ON CONFLICT DO NOTHING RETURNING 1)
          UPDATE community_scripts SET favs = favs + 1, likes = likes + (SELECT count(*) FROM l)::int WHERE id = $1 AND EXISTS (SELECT 1 FROM f) RETURNING 1", &[&id, &u.id]).await).is_empty() { notify(a, r.get(0), u.id, "fav", Some(("script", id)), r.get(1)).await; }
    } else { must!(a.q("WITH f AS (DELETE FROM community_favorites WHERE script_id = $1 AND user_id = $2 RETURNING 1) UPDATE community_scripts SET favs = GREATEST(0, favs - 1) WHERE id = $1 AND EXISTS (SELECT 1 FROM f)", &[&id, &u.id]).await); }
    let x = must!(one_script(a, u.id, id).await); ok(json!({ "fav": x["fav"], "liked": x["liked"], "likes": x["likes"], "favs": x["favs"] }))
}
async fn favorite_(a: &App, p: &Parts) -> Option<Res> { fav(a, p, true).await }
get_route!(favorite, favorite_);
async fn unfavorite_(a: &App, p: &Parts) -> Option<Res> { fav(a, p, false).await }
get_route!(unfavorite, unfavorite_);
async fn used_(a: &App, p: &Parts) -> Option<Res> { let id = uuid(p, 4)?; writer!(a, p); a.q("UPDATE community_scripts SET uses = uses + 1 WHERE id = $1 AND NOT deleted", &[&id]).await?; done() }
get_route!(used, used_);

/* ---------- mensagens e denúncias ---------- */
async fn send_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o = body(b)?; let m = clean(txt(&o, "body")?, 2000); if m.is_empty() { return None; } let u = writer!(a, p); let me = ensure(a, u.id).await?; let (t, id) = target(a, p).await?; if !dm_ok(a, u.id, id, &s(&t, "dm")).await? { return None; }
    let had = !a.q("SELECT 1 FROM community_dms WHERE (from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1) LIMIT 1", &[&u.id, &id]).await?.is_empty();
    act!(a, p, format!("dm:{}", u.id), 120, HOUR); if !had { act!(a, p, format!("dmnew:{}", u.id), 20, DAY); }
    let mut r = must!(a.row("INSERT INTO community_dms (from_id, to_id, body) VALUES ($1,$2,$3) RETURNING id, body, created_at AS at", &[&u.id, &id, &m]).await.flatten()); a.publish(json!({ "u": id, "k": "dm", "d": { "from": me, "id": r["id"] } })).await;
    if a.acts.hit(format!("push:{id}:dm:{}", u.id), 1, 600) { let l = lang(a, id).await; push(a, id, tr(l.as_deref(), "cnDm", &[&me]), &cut(&m, 140)).await; } r.insert("mine".into(), true.into()); ok(r.into())
}
body_route!(send, send_);
async fn mark_read_(a: &App, p: &Parts) -> Option<Res> { let u = writer!(a, p); let (_, id) = target(a, p).await?; a.q("UPDATE community_dms SET read_at = now() WHERE from_id = $1 AND to_id = $2 AND read_at IS NULL", &[&id, &u.id]).await?; done() }
get_route!(mark_read, mark_read_);
async fn report_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let o = body(b)?; let t = one_of(txt(&o, "type")?, &["post", "script", "comment", "user", "dm"])?; let id = Uuid::parse_str(txt(&o, "id").filter(|s| s.len() == 36)?).ok()?; let why = clean(txt(&o, "reason")?, 500); let u = writer!(a, p); act!(a, p, format!("report:{}", u.id), 20, DAY);
    must!(a.q("INSERT INTO community_reports (reporter_id, target_type, target_id, reason) VALUES ($1,$2,$3,$4)", &[&u.id, &t, &id, &why]).await); done()
}
body_route!(report, report_);
