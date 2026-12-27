//! Gravação dos alertas (PUT /alerts, src/alerts/alerts.controller.ts). Os parâmetros são conferidos e limpos antes de abrir a transação;
//! pedido inválido, limite passado ou ativo que não dá para reconhecer aqui volta None, e o Node responde o erro ou o aviso.
use crate::{body_route, community::{cut, trim}, plans, routes::{ok, Res}, sync, user, App};
use axum::{body::{Body, Bytes}, extract::{Request, State}, http::{header, request::Parts, StatusCode}};
use crate::routes::js;
use serde_json::{json, Map, Value};
use std::{collections::{HashMap, HashSet}, sync::{atomic::Ordering::Relaxed, LazyLock}, time::Duration};

type Obj = Map<String, Value>;
const MAX_PARAMS: usize = 4000; const MAX_SRC: usize = 100_000; const MAX_PINE: usize = 200; const MAX_MULTI: usize = 3;
/// fontes de preço que o motor conhece (conferidas por src/alerts/sources.spec.ts)
static SRCS: LazyLock<HashSet<String>> = LazyLock::new(|| serde_json::from_str(include_str!("srcs.json")).unwrap());

fn len(s: &str) -> usize { s.encode_utf16().count() }
fn all(s: &str, min: usize, max: usize, extra: &[u8]) -> bool { (min..=max).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || extra.contains(&b)) }
fn cid(s: &str) -> bool { all(s, 1, 64, b"_.:-") }
fn word(s: &str) -> bool { all(s, 1, 100, b":._=^@/-") }
/// !!x do JavaScript
fn truthy(v: Option<&Value>) -> bool { match v { None | Some(Value::Null) | Some(Value::Bool(false)) => false, Some(Value::Number(n)) => n.as_f64() != Some(0.0), Some(Value::String(s)) => !s.is_empty(), _ => true } }
/// String(x ?? padrão): texto ou número; o resto fica com o Node
fn string(v: Option<&Value>, def: &str) -> Option<String> { match v { None | Some(Value::Null) => Some(def.into()), Some(Value::String(s)) => Some(s.clone()), Some(Value::Number(n)) => Some(sync::js(n.as_f64()?).to_string()), _ => None } }
/// números como o JavaScript guarda (1.50 vira 1.5; 2.0 vira 2)
fn norm(v: &mut Value) { match v { Value::Number(n) => if let Some(f) = n.as_f64() { *v = sync::js(f); }, Value::Array(a) => a.iter_mut().for_each(norm), Value::Object(o) => o.values_mut().for_each(norm), _ => {} } }
pub fn norm_tf(s: &str) -> Option<String> { let t = trim(s).to_uppercase(); let t = match t.as_str() { "1D" => "D".into(), "1W" => "W".into(), _ => t }; ["1", "3", "5", "15", "30", "60", "120", "240", "360", "480", "720", "D", "W"].contains(&t.as_str()).then_some(t) }
fn hint(v: Option<&Value>) -> Option<Value> { let (a, s) = (v?.get("src")?.as_str()?, v?.get("s")?.as_str()?); ((2..=3).contains(&a.len()) && a.bytes().all(|b| b.is_ascii_lowercase()) && word(s)).then(|| json!({ "src": a, "s": s })) }
fn feeds(p: &Obj, max: usize) -> Option<Value> { Some(match p.get("feeds") { None | Some(Value::Null) => json!({}), Some(Value::Object(o)) => o.iter().take(max).filter(|(k, _)| word(k)).filter_map(|(k, v)| Some((k.clone(), hint(Some(v))?))).collect::<Obj>().into(), _ => return None }) }
/// o servidor reconhece o ativo? Só os casos diretos; os outros (ouro, índices, DEX…) são conferidos no Node
fn known(sym: &str, h: Option<&Value>) -> bool {
    if h.is_some_and(|h| h["src"].as_str().is_some_and(|s| SRCS.contains(s)) && h["s"].as_str().is_some_and(word)) { return true; }
    let Some((ex, t)) = trim(sym).split_once(':') else { return false }; if !["BINANCE", "BYBIT"].contains(&ex) { return false; }
    let c = t.strip_suffix(".P").unwrap_or(t); let c = c.strip_suffix("PERP").unwrap_or(c); (2..=30).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

/// canais, validade, webhook, fuso e som do alerta
fn channels(p: &Obj, o: &mut Obj) -> Option<()> {
    for k in ["tg", "push"] { if p.get(k) == Some(&Value::Bool(false)) { o.insert(k.into(), false.into()); } } if p.get("noSym") == Some(&Value::Bool(true)) { o.insert("noSym".into(), true.into()); }
    if let Some(n) = p.get("expiresAt").and_then(Value::as_f64).filter(|n| *n > 0.0) { o.insert("expiresAt".into(), sync::js(n)); }
    if let Some(s) = p.get("name").and_then(Value::as_str).filter(|s| !s.is_empty()) { o.insert("name".into(), cut(s, 80).into()); }
    if let Some(u) = p.get("hook").and_then(|h| h.get("url")).and_then(Value::as_str) {
        let t = trim(u); let r = ["http://", "https://"].iter().find_map(|x| t.get(..x.len()).filter(|y| y.eq_ignore_ascii_case(x)).map(|_| &t[x.len()..]));
        if r.is_some_and(|r| len(r) >= 3 && !r.chars().any(|c| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')) && len(u) <= 500 { o.insert("hook".into(), json!({ "url": t, "msg": p["hook"].get("msg").and_then(Value::as_str).map(|m| cut(m, 4000)).unwrap_or_default() })); }
    }
    if let Some(z) = p.get("tz").and_then(Value::as_str).filter(|z| { let mut i = z.split('/'); z.len() <= 40 && i.next().is_some_and(|a| !a.is_empty() && a.bytes().all(|b| b.is_ascii_alphabetic() || b == b'_')) && i.clone().count() <= 2 && i.all(|a| all(a, 1, 40, b"_+-")) }) { o.insert("tz".into(), z.into()); }
    if let Some(s) = p.get("snd").and_then(|s| s.get("s")).and_then(Value::as_str).filter(|s| all(s, 1, 30, b"_-")) {
        let n = |k: &str| match p["snd"].get(k) { None | Some(Value::Null) => Some(0.0), Some(Value::Number(n)) => n.as_f64(), _ => None }; let r = n("r")?; let r = if r == 0.0 { 1.0 } else { (r + 0.5).floor().clamp(1.0, 10.0) };
        o.insert("snd".into(), json!({ "s": s, "on": p["snd"].get("on") != Some(&Value::Bool(false)), "r": r as i64, "at": sync::js(n("at")?) }));
    }
    Some(())
}
/// confere e limpa os parâmetros; devolve também se todos os ativos têm fonte no servidor
fn params(kind: &str, p: &Obj) -> Option<Value> {
    let mut o = Obj::new(); let mut put = |k: &str, v: Value| { o.insert(k.into(), v); };
    if kind == "pine" {
        let (src, sym, tf) = (string(p.get("src"), "")?, cut(trim(&string(p.get("symbol"), "")?), 60), norm_tf(&string(p.get("tf"), "")?)?); if trim(&src).is_empty() || len(&src) > MAX_SRC || sym.is_empty() { return None; }
        let mut inp = p.get("inputs").filter(|v| v.is_object() || v.is_array()).cloned().unwrap_or_else(|| json!({})); norm(&mut inp); if len(&inp.to_string()) > MAX_PARAMS { return None; }
        let libs: Obj = match p.get("libs") { None | Some(Value::Null) => Obj::new(), Some(Value::Object(l)) => l.iter().take(10).filter(|(k, v)| { let x: Vec<_> = k.split('/').collect(); x.len() == 3 && all(x[0], 1, 40, b"_.-") && all(x[1], 1, 60, b"_.-") && (1..=4).contains(&x[2].len()) && x[2].bytes().all(|b| b.is_ascii_digit()) && v.as_str().is_some_and(|v| len(v) <= MAX_SRC) }).map(|(k, v)| (k.clone(), v.clone())).collect(), _ => return None };
        let h = hint(p.get("feed")); if !known(&sym, h.as_ref()) { return None; }
        put("src", src.into()); put("libs", libs.into()); put("symbol", sym.into()); put("tf", tf.into()); put("inputs", inp); put("title", cut(&string(p.get("title"), "")?, 80).into()); if let Some(h) = h { put("feed", h); } put("feeds", feeds(p, 20)?);
        channels(p, &mut o)?; return Some(o.into());
    }
    let mut q = Value::Object(p.clone()); norm(&mut q); if len(&q.to_string()) > MAX_PARAMS { return None; }
    if kind == "price" {
        let (sym, cond) = (cut(trim(&string(p.get("symbol"), "")?), 40), string(p.get("cond"), "cross")?); let price = p.get("price").filter(|v| v.is_number())?.as_f64()?; let h = hint(p.get("feed")); if sym.is_empty() || !["cross", "up", "down"].contains(&cond.as_str()) || !known(&sym, h.as_ref()) { return None; }
        put("symbol", sym.into()); put("price", sync::js(price)); put("cond", cond.into()); put("once", truthy(p.get("once")).into()); put("note", if truthy(p.get("note")) { cut(&string(p.get("note"), "")?, 200) } else { String::new() }.into());
        if let Some(m) = p.get("msg").and_then(Value::as_str).filter(|m| !trim(m).is_empty()) { put("msg", cut(m, 300).into()); } if let Some(h) = h { put("feed", h); } channels(p, &mut o)?; return Some(o.into());
    }
    /* Multi Alerts RSI: até 10 ativos e 4 tempos, renumerados sem buracos */
    let b = |k: &str, d: bool| if p.contains_key(k) { truthy(p.get(k)) } else { d };
    let n = |k: &str, d: f64| match p.get(k) { None => Some(d), Some(Value::Null) => Some(0.0), Some(Value::Number(n)) => n.as_f64(), Some(Value::String(s)) if !s.is_empty() && s.len() < 16 && s.bytes().all(|b| b.is_ascii_digit() || b == b'.') => s.parse().ok(), _ => None };
    let fd = feeds(p, 12)?; let (mut ns, mut nt) = (0, 0);
    put("src", string(p.get("src"), "close")?.into()); put("rsiLen", ((n("rsiLen", 14.0)? + 0.5).floor().clamp(1.0, 200.0) as i64).into());
    for (k, d) in [("rsitop", 70.0), ("rsibot", 30.0), ("resetLevel", 5.0)] { put(k, sync::js(n(k, d)?)); } for (k, d) in [("rsitopbool", true), ("rsibotbool", true), ("resetbool", false), ("alertbool", false)] { put(k, b(k, d).into()); }
    put("chartTf", norm_tf(&string(p.get("chartTf"), "15")?).unwrap_or_else(|| "15".into()).into());
    for i in 1..=10 { let s = string(p.get(&format!("s{i}")), "")?; let s = cut(trim(&s), 40); if s.is_empty() { continue; } if !known(&s, fd.get(&s)) { return None; } ns += 1; put(&format!("s{ns}"), s.into()); put(&format!("m{ns}"), b(&format!("m{i}"), true).into()); }
    for i in 1..=4 { let s = string(p.get(&format!("tf{i}")), "")?; let s = cut(trim(&s), 8); if s.is_empty() { continue; } nt += 1; put(&format!("tf{nt}"), s.into()); put(&format!("tp{nt}"), b(&format!("tp{i}"), true).into()); }
    if ns == 0 || nt == 0 { return None; } put("feeds", fd); channels(p, &mut o)?; Some(o.into())
}

struct Rule { cid: String, kind: String, active: bool, armed: f64, params: Value }
fn flag(v: Option<&Value>, def: bool) -> Option<bool> { match v { None | Some(Value::Null) => Some(def), Some(Value::Bool(b)) => Some(*b), _ => None } }
fn parse(b: &Bytes) -> Option<(Vec<Rule>, bool, Vec<String>)> {
    let o: Obj = serde_json::from_slice(b).ok()?; if o.keys().any(|k| !["rules", "merge", "removed"].contains(&k.as_str())) { return None; } let merge = flag(o.get("merge"), false)?;
    let rem: Vec<String> = match o.get("removed") { None | Some(Value::Null) => vec![], Some(Value::Array(a)) if a.len() <= 200 => a.iter().map(|x| x.as_str().filter(|s| cid(s)).map(String::from)).collect::<Option<_>>()?, _ => return None };
    let a = o.get("rules")?.as_array()?; if a.len() > 100 { return None; } let mut seen = HashSet::new();
    let v = a.iter().map(|r| {
        let r = r.as_object()?; if r.keys().any(|k| !["cid", "kind", "active", "params", "armedAt"].contains(&k.as_str())) { return None; } let (c, k) = (r.get("cid")?.as_str().filter(|c| cid(c))?, r.get("kind")?.as_str()?); if !["price", "multirsi", "pine"].contains(&k) || !seen.insert(c.to_string()) { return None; }
        let armed = match r.get("armedAt") { None | Some(Value::Null) => 0.0, Some(n) => n.as_f64()? }; Some(Rule { cid: c.into(), kind: k.into(), active: flag(r.get("active"), true)?, armed, params: params(k, r.get("params")?.as_object()?)? })
    }).collect::<Option<Vec<_>>>()?; Some((v, merge, rem))
}
/// o que fica ligado dentro do limite do plano, na ordem enviada pelo app
fn limit(v: &mut [Rule], price: i64, script: i64) -> Vec<String> { let (mut a, mut b, mut out) = (0, 0, vec![]); for r in v.iter_mut().filter(|r| r.active) { let over = if r.kind == "price" { a += 1; a > price } else { b += 1; b > script }; if over { r.active = false; out.push(r.cid.clone()); } } out }

async fn put_(a: &App, p: &Parts, b: &Bytes) -> Option<Res> {
    let (mut rules, merge, removed) = parse(b)?; let u = user!(a, &p.headers, true); let key = format!("alerts:gone:{}", u.id); let mut rd = a.redis.clone();
    if merge { let g: HashMap<String, f64> = redis::cmd("HGETALL").arg(&key).query_async(&mut rd).await.unwrap_or_default(); rules.retain(|r| g.get(&r.cid).is_none_or(|t| r.armed > *t)); }   // excluído em outro aparelho: só volta se foi religado depois
    let removed: HashSet<String> = if merge { removed.into_iter().collect() } else { HashSet::new() }; let sent: Vec<&str> = rules.iter().map(|r| r.cid.as_str()).collect(); let sent: Vec<String> = sent.into_iter().map(String::from).collect(); let has: HashSet<&String> = sent.iter().collect();
    let lim = plans::of(a, u.id).await?; let limited = limit(&mut rules, lim["limits"]["priceAlerts"].as_i64()?, lim["limits"]["scriptAlerts"].as_i64()?);
    let r: Result<bool, tokio_postgres::Error> = async {
        let Some(mut c) = a.client().await else { return Ok(false) }; let t = c.transaction().await?;
        /* dois aparelhos da conta salvando juntos: um espera o outro */
        t.execute("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 7))", &[&u.id.to_string()]).await?;
        let old = t.query("SELECT cid, kind, active, coalesce(extract(epoch FROM last_fired_at)::float8 * 1000, 0) FROM alert_rules WHERE user_id = $1", &[&u.id]).await?; let old: HashMap<String, (String, bool, f64)> = old.iter().map(|r| (r.get(0), (r.get(1), r.get(2), r.get(3)))).collect();
        let after = |k: &str| rules.iter().filter(|r| r.kind == k).count() + if merge { old.iter().filter(|(c, o)| o.0 == k && !has.contains(c) && !removed.contains(*c)).count() } else { 0 }; if after("pine") > MAX_PINE || after("multirsi") > MAX_MULTI { return Ok(false); }
        let ins = t.prepare_cached("INSERT INTO alert_rules (user_id, cid, kind, active, params, created_at) VALUES ($1, $2, $3, $4, $5, clock_timestamp())").await?;
        /* mudou de verdade, ou foi religado: começa do zero. Sem mudança, não toca na linha e o estado (travas do RSI) continua */
        let upd = t.prepare_cached("UPDATE alert_rules SET kind = $3, params = $5, active = $4, updated_at = now(), state = CASE WHEN kind <> $3 OR params <> $5 OR ($4 AND NOT active) THEN '{}'::jsonb ELSE state END,
          problem = CASE WHEN kind <> $3 OR params <> $5 OR ($4 AND NOT active) THEN NULL ELSE problem END WHERE user_id = $1 AND cid = $2 AND (kind <> $3 OR params <> $5 OR active <> $4)
          AND NOT (kind = $3 AND params = $5 AND NOT active AND $4 AND $6)").await?;
        for r in &rules { match old.get(&r.cid) {
            None => { t.execute(&ins, &[&u.id, &r.cid, &r.kind, &r.active, &r.params]).await?; }
            /* "uma vez" que já disparou: o app ainda não soube; só religa se foi ligado de novo depois do disparo */
            Some((_, _, fired)) => { let stale = *fired > 0.0 && r.armed <= fired.floor() && r.params.get("once") == Some(&Value::Bool(true)); t.execute(&upd, &[&u.id, &r.cid, &r.kind, &r.active, &r.params, &stale]).await?; }
        } }
        if merge { let g: Vec<&String> = removed.iter().filter(|c| !has.contains(c)).collect(); if !g.is_empty() { t.execute("DELETE FROM alert_rules WHERE user_id = $1 AND cid = ANY($2::text[])", &[&u.id, &g]).await?; } }
        else { t.execute("DELETE FROM alert_rules WHERE user_id = $1 AND NOT (cid = ANY($2::text[]))", &[&u.id, &sent]).await?; }
        t.commit().await?; Ok(true)
    }.await;
    match r { Ok(true) => {} Ok(false) => return None, Err(e) => { eprintln!("[axum] alertas: {e}"); return None; } }   // nada foi gravado: o Node tenta
    if merge {
        let now = crate::routes::now_ms() as i64; let mut m = redis::pipe(); let mut any = false;
        if !removed.is_empty() { m.cmd("HSET").arg(&key); for c in &removed { m.arg(c).arg(now); } m.ignore().cmd("EXPIRE").arg(&key).arg(30 * 86400).ignore(); any = true; }
        if !sent.is_empty() { m.cmd("HDEL").arg(&key).arg(&sent).ignore(); any = true; } if any { let _: redis::RedisResult<()> = m.query_async(&mut rd).await; }
    }
    let _: redis::RedisResult<()> = redis::cmd("PUBLISH").arg("alerts:cmd").arg(json!({ "op": "reload", "u": u.id }).to_string()).query_async(&mut rd).await;
    ok(json!({ "ok": true, "count": rules.len(), "unsupported": [], "limited": limited }))
}
body_route!(put, put_);
