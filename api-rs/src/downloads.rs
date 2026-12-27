//! Instaladores: lista, arquivo e atualização do app do Windows (src/app/app-download.service.ts). O que não existir fica com o Node.
use crate::{admin, body_route, db::Ts, get_route, routes::{js, param, raw_json, NoTag, Res}, App};
use axum::{body::Body, extract::{Request, State}, http::{header, request::Parts, StatusCode}};
use std::time::Duration;
use base64::Engine;
use serde_json::{json, Map, Value};
use sha2::Digest;
use std::{io::Read, path::PathBuf, sync::{atomic::Ordering::Relaxed, Mutex}};

fn var(k: &str) -> Option<String> { std::env::var(k).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) }
fn dir() -> PathBuf { var("APP_DOWNLOAD_DIR").or_else(|| var("ANDROID_APK_DIR")).map(PathBuf::from).unwrap_or_else(|| "data/app-downloads".into()) }
/// nome mostrado e tipo do arquivo
fn meta(p: &str) -> Option<(&'static str, &'static str)> { Some(match p { "android" => ("Android (APK)", "application/vnd.android.package-archive"), "windows" => ("Windows (instalador)", "application/x-msdownload"), "macos" => ("macOS", "application/octet-stream"), "windows_zip" => ("Windows (ZIP)", "application/zip"), "linux" => ("Linux (AppImage)", "application/octet-stream"), "linux_deb" => ("Linux (.deb)", "application/vnd.debian.binary-package"), _ => return None }) }
/// a mesma conta do android/app/build.gradle: 0.57.3 → 5703
fn code(v: &str) -> Option<i64> { v.split('.').try_fold(0i64, |a, x| { let d: String = x.trim_start().chars().take_while(|c| c.is_ascii_digit()).collect(); a.checked_mul(100)?.checked_add(d.parse().ok()?) }) }
struct Rel { platform: String, version: String, notes: String, file: Option<String>, sha: Option<String>, size: Option<i64>, at: Ts }
async fn rels(a: &App, p: Option<&str>) -> Option<Vec<Rel>> {
    Some(a.q("SELECT platform, version, notes, file_name, sha256, file_size, updated_at FROM app_download_release WHERE $1::text IS NULL OR platform = $1 ORDER BY platform", &[&p]).await?.iter().map(|r| Rel { platform: r.get(0), version: r.get(1), notes: r.get(2), file: r.get(3), sha: r.get(4), size: r.get(5), at: r.get(6) }).collect())
}
fn item(r: &Rel) -> Option<Map<String, Value>> {
    let base = std::env::var("PUBLIC_URL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "https://tradingmiu.steify.com".into()); let base = base.strip_suffix('/').unwrap_or(&base);
    let mut o = json!({ "platform": r.platform, "label": meta(&r.platform)?.0, "version": r.version, "url": format!("{base}/api/app/downloads/{}/file", r.platform), "sha256": r.sha.as_ref()?.to_lowercase() }).as_object()?.clone();
    if !r.notes.is_empty() { o.insert("notes".into(), r.notes.clone().into()); }
    o.insert("fileName".into(), r.file.clone().into()); o.insert("fileSize".into(), r.size.filter(|n| *n != 0).into()); o.insert("updatedAt".into(), r.at.iso().into());
    if r.platform == "android" { o.insert("versionCode".into(), code(&r.version)?.into()); } Some(o)
}
fn cached(v: Value) -> Option<Res> { let mut r = js(StatusCode::OK, v); r.headers_mut().insert("cache-control", "public, max-age=300".parse().unwrap()); Some(r) }
async fn all_(a: &App, _: &Parts) -> Option<Res> {
    let v = rels(a, None).await?; let items: Vec<_> = v.iter().filter(|r| r.platform != "windows_zip" && r.file.as_deref().is_some_and(|f| !f.is_empty()) && r.sha.is_some()).map(item).collect::<Option<_>>()?;
    if !items.iter().any(|i| i["platform"] == "android") && var("ANDROID_APK_VERSION").is_some() { return None; } cached(json!({ "items": items }))
}
get_route!(all, all_);
async fn public(a: &App, p: &str) -> Option<Map<String, Value>> { let v = rels(a, Some(p)).await?; let r = v.first()?; tokio::fs::metadata(dir().join(r.file.as_ref().filter(|f| !f.is_empty())?)).await.ok()?; item(r) }
async fn one_(a: &App, p: &Parts) -> Option<Res> { let n = param(p, 4)?.to_lowercase(); meta(&n)?; cached(public(a, &n).await?.into()) }
get_route!(one, one_);
async fn android_(a: &App, _: &Parts) -> Option<Res> { let r = public(a, "android").await?; cached(["version", "versionCode", "url", "sha256", "notes"].iter().filter_map(|k| Some((k.to_string(), r.get(*k)?.clone()))).collect::<Map<_, _>>().into()) }
get_route!(android, android_);

/// envia o arquivo direto do disco, sem guardar na memória
async fn send(a: &App, plat: &str, want: Option<&str>) -> Option<Res> {
    let v = rels(a, Some(plat)).await?; let r = v.first()?; if want.is_some_and(|w| w != setup(&r.version)) { return None; }
    let name = r.file.as_ref().filter(|f| !f.is_empty())?; let f = tokio::fs::File::open(dir().join(name)).await.ok()?; let m = f.metadata().await.ok()?; if !m.is_file() { return None; }
    let mut x = Res::new(Body::from_stream(tokio_util::io::ReaderStream::with_capacity(f, 64 * 1024))); let h = x.headers_mut();
    for (k, v) in [("content-type", meta(plat)?.1.to_string()), ("content-disposition", format!("attachment; filename=\"{}\"", want.unwrap_or(name).replace('"', ""))), ("content-length", m.len().to_string()), ("cache-control", "public, max-age=3600".into())] { h.insert(k, v.parse().ok()?); }
    x.extensions_mut().insert(NoTag); Some(x)
}
fn setup(v: &str) -> String { format!("TradingMiu-Setup-{v}.exe") }
async fn file_(a: &App, p: &Parts) -> Option<Res> { let n = param(p, 4)?.to_lowercase(); meta(&n)?; send(a, &n, None).await }
get_route!(file, file_);
async fn android_file_(a: &App, _: &Parts) -> Option<Res> { send(a, "android", None).await }
get_route!(android_file, android_file_);
async fn win_file_(a: &App, p: &Parts) -> Option<Res> { send(a, "windows", Some(&param(p, 5)?)).await }
get_route!(win_file, win_file_);
/// sha512 do instalador, calculado uma vez por versão
static SHA: Mutex<Option<(String, String)>> = Mutex::new(None);
async fn win_yml_(a: &App, _: &Parts) -> Option<Res> {
    let v = rels(a, Some("windows")).await?; let r = v.first()?; let f = r.file.clone().filter(|f| !f.is_empty())?; let path = dir().join(&f); let size = tokio::fs::metadata(&path).await.ok()?.len(); let key = format!("{}|{f}|{size}", r.version);
    let hit = SHA.lock().unwrap().as_ref().filter(|x| x.0 == key).map(|x| x.1.clone());
    let sha = match hit { Some(s) => s, None => { let s = tokio::task::spawn_blocking(move || { let mut f = std::fs::File::open(path).ok()?; let mut h = sha2::Sha512::new(); let mut b = vec![0u8; 1 << 20]; loop { let n = f.read(&mut b).ok()?; if n == 0 { break; } h.update(&b[..n]); } Some(base64::engine::general_purpose::STANDARD.encode(h.finalize())) }).await.ok()??; *SHA.lock().unwrap() = Some((key, s.clone())); s } };
    let n = setup(&r.version); let mut x = raw_json(StatusCode::OK, format!("version: {}\nfiles:\n  - url: {n}\n    sha512: {sha}\n    size: {size}\npath: {n}\nsha512: {sha}\nreleaseDate: '{}'\n", r.version, r.at.iso()));
    x.headers_mut().insert("content-type", "text/yaml; charset=utf-8".parse().unwrap()); x.headers_mut().insert("cache-control", "no-cache".parse().unwrap()); Some(x)
}
get_route!(win_yml, win_yml_);

/* ---------- administração: publicar instaladores. O arquivo vai para o disco à medida que chega, sem passar pela memória ---------- */
const PLATS: [&str; 6] = ["android", "windows", "macos", "windows_zip", "linux", "linux_deb"];
fn exts(p: &str) -> &'static [&'static str] { match p { "android" => &[".apk"], "windows" => &[".exe"], "macos" => &[".dmg", ".zip"], "linux" => &[".appimage"], "linux_deb" => &[".deb"], _ => &[".zip"] } }
/// nome guardado: TradingMiu-0.57.4-windows.exe
fn stored(p: &str, v: &str, orig: &str) -> Option<String> { let l = orig.to_lowercase(); let e = exts(p).iter().find(|e| l.ends_with(**e))?; Some(format!("TradingMiu-{v}-{}{e}", p.replace('_', "-"))) }
fn version(v: &str) -> bool { let n = v.split(['-', '.']).take(3).collect::<Vec<_>>(); let len = n.iter().map(|x| x.len() + 1).sum::<usize>().saturating_sub(1); n.len() == 3 && v.len() <= 32 && n.iter().all(|x| !x.is_empty() && x.bytes().all(|b| b.is_ascii_digit())) && v[..len].matches('.').count() == 2 && (v.len() == len || (v.len() > len + 1 && b"-.".contains(&v.as_bytes()[len]) && v[len + 1..].bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)))) && code(v).is_some() }
/// o caminho antigo (/admin/android-release) vale como "android"
fn plat(p: &Parts) -> Option<String> { if p.uri.path().split('/').nth(3) == Some("android-release") { return Some("android".into()); } let n = param(p, 4)?.to_lowercase(); PLATS.contains(&n.as_str()).then_some(n) }
async fn view(a: &App, p: &str) -> Option<Value> {
    let v = rels(a, Some(p)).await?; let Some(r) = v.first().filter(|r| r.file.as_ref().is_some_and(|f| !f.is_empty())) else { return Some(json!({ "platform": p, "label": meta(p)?.0, "published": false })) };
    let mut o = Map::new(); o.insert("published".into(), true.into()); o.extend(item(r)?); let e: Option<String> = a.q("SELECT u.email::text FROM app_download_release r LEFT JOIN users u ON u.id = r.updated_by WHERE r.platform = $1", &[&p]).await?.first()?.get(0); o.insert("updatedBy".into(), e.into()); Some(o.into())
}
async fn admin_all_(a: &App, p: &Parts) -> Option<Res> { admin!(a, p, false); let mut v = vec![]; for x in PLATS { v.push(view(a, x).await?); } crate::routes::ok(json!({ "platforms": v })) }
get_route!(admin_all, admin_all_);
async fn admin_one_(a: &App, p: &Parts) -> Option<Res> { let n = plat(p)?; admin!(a, p, false); crate::routes::ok(view(a, &n).await?) }
get_route!(admin_one, admin_one_);
async fn notes_(a: &App, p: &Parts, b: &axum::body::Bytes) -> Option<Res> {
    let n = plat(p)?; let o: Map<String, Value> = serde_json::from_slice(b).ok()?; if o.len() != 1 { return None; } let t = o.get("notes")?.as_str().filter(|t| t.encode_utf16().count() <= 20000 && !t.contains('\0'))?; let u = admin!(a, p, true);
    if a.q("UPDATE app_download_release SET notes = $2, updated_at = now(), updated_by = $3 WHERE platform = $1 AND coalesce(file_name, '') <> '' RETURNING 1", &[&n, &t, &u.id]).await?.is_empty() { return None; } match view(a, &n).await { Some(v) => crate::routes::ok(v), None => crate::account::broken() }
}
body_route!(notes, notes_);

/// apaga o arquivo temporário se o envio parar no meio
struct Tmp(PathBuf); impl Drop for Tmp { fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); } }
struct Form { f: std::collections::HashMap<String, String>, file: Option<(Tmp, String, u64)> }
type No = (StatusCode, String);
fn no(m: &str) -> No { (StatusCode::BAD_REQUEST, m.into()) }
async fn form(req: Request, field: &str, max: u64) -> Result<Form, No> {
    let ct = req.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or(""); let bd = multer::parse_boundary(ct).map_err(|_| no("Envie o arquivo"))?; let mut m = multer::Multipart::new(req.into_body().into_data_stream(), bd); let mut o = Form { f: Default::default(), file: None }; let bad = |e: multer::Error| no(&e.to_string());
    let d = dir(); tokio::fs::create_dir_all(&d).await.map_err(io)?; let idle = std::time::Duration::from_secs(60); let slow = |_| (StatusCode::REQUEST_TIMEOUT, "Request Timeout".to_string());
    while let Some(mut x) = tokio::time::timeout(idle, m.next_field()).await.map_err(slow)?.map_err(bad)? {
        let n = x.name().unwrap_or("").to_string();
        if x.file_name().is_some() {
            if n != field || o.file.is_some() { return Err(no("Unexpected field")); } let name = x.file_name().unwrap_or("").to_string(); let t = Tmp(d.join(format!(".tmp-{}", uuid::Uuid::new_v4()))); let mut f = tokio::fs::File::create(&t.0).await.map_err(io)?; let mut len = 0u64;
            while let Some(c) = tokio::time::timeout(idle, x.chunk()).await.map_err(slow)?.map_err(bad)? { len += c.len() as u64; if len > max { return Err((StatusCode::PAYLOAD_TOO_LARGE, "File too large".into())); } tokio::io::AsyncWriteExt::write_all(&mut f, &c).await.map_err(io)?; }
            tokio::io::AsyncWriteExt::flush(&mut f).await.map_err(io)?; f.sync_all().await.map_err(io)?; o.file = Some((t, name, len));
        } else { let mut b = vec![]; while let Some(c) = tokio::time::timeout(idle, x.chunk()).await.map_err(slow)?.map_err(bad)? { if b.len() + c.len() > 100_000 || o.f.len() > 10 { return Err((StatusCode::PAYLOAD_TOO_LARGE, "Field value too long".into())); } b.extend_from_slice(&c); } o.f.insert(n, String::from_utf8(b).map_err(|_| no("Bad Request"))?); }
    }
    Ok(o)
}
fn io(e: std::io::Error) -> No { eprintln!("[axum] instalador: {e}"); (StatusCode::INTERNAL_SERVER_ERROR, "Internal server error".into()) }
fn down() -> No { (StatusCode::INTERNAL_SERVER_ERROR, "Internal server error".into()) }
fn hash(p: &std::path::Path) -> std::io::Result<String> { let mut f = std::fs::File::open(p)?; let mut h = sha2::Sha256::new(); std::io::copy(&mut f, &mut h)?; Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect()) }
/// põe o arquivo pronto no lugar, grava a versão e só então apaga a anterior: quem baixa nunca fica sem arquivo
async fn release(a: &App, n: &str, t: Tmp, orig: &str, size: u64, ver: &str, notes: &str, u: uuid::Uuid) -> Result<Value, No> {
    if size == 0 { return Err(no("Envie o arquivo")); } let name = stored(n, ver, orig).ok_or_else(|| no(&format!("Arquivo precisa ser: {}", exts(n).join(" ou "))))?; let d = dir(); let p = t.0.clone(); let sha = tokio::task::spawn_blocking(move || hash(&p)).await.map_err(|_| down())?.map_err(io)?;
    let old = rels(a, Some(n)).await.ok_or_else(down)?; let old = old.first(); tokio::fs::rename(&t.0, d.join(&name)).await.map_err(io)?;
    a.q("INSERT INTO app_download_release (platform, version, notes, file_name, sha256, file_size, updated_at, updated_by) VALUES ($1, $2, $3, $4, $5::text, $6, now(), $7) ON CONFLICT (platform) DO UPDATE SET version = EXCLUDED.version, notes = EXCLUDED.notes, file_name = EXCLUDED.file_name, sha256 = EXCLUDED.sha256, file_size = EXCLUDED.file_size, updated_at = now(), updated_by = EXCLUDED.updated_by", &[&n, &ver, &notes, &name, &sha, &(size as i64), &u]).await.ok_or_else(down)?;
    if let Some(f) = old.and_then(|o| o.file.as_ref()).filter(|f| !f.is_empty() && **f != name && !f.contains('/')) { let _ = tokio::fs::remove_file(d.join(f)).await; }
    /* o Node avisa os apps abertos e os celulares (src/app/update-push.notifier.ts) */
    let v = json!({ "platform": n, "version": ver, "isNew": old.is_none_or(|o| o.version != ver), "at": crate::routes::now_ms() as i64 }); let _: redis::RedisResult<()> = redis::AsyncCommands::lpush(&mut a.redis.clone(), "app:pub", v.to_string()).await; view(a, n).await.ok_or_else(down)
}
fn fields(f: &Form) -> Result<(String, String), No> { let v = f.f.get("version").map(|s| s.trim().to_string()).filter(|v| version(v)).ok_or_else(|| no("version no formato X.Y.Z (ex.: 0.43.5)"))?; let n = f.f.get("notes").cloned().unwrap_or_default(); if n.encode_utf16().count() > 20000 || n.contains('\0') { return Err(no("notes must be shorter than or equal to 20000 characters")); } Ok((v, n)) }
/// quem pode publicar e para onde; None = o Node responde (sem ler o corpo)
async fn gate(a: &App, h: &axum::http::HeaderMap, uri: &axum::http::Uri) -> Result<(uuid::Uuid, String), Option<Res>> {
    if !a.booted.load(Relaxed) || !h.get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("multipart/form-data")) { return Err(None); } let (mut p, _) = Request::new(Body::empty()).into_parts(); p.uri = uri.clone(); let n = plat(&p).ok_or(None)?; let u = a.user(h, true).await?; if !u.admin { return Err(None); } Ok((u.id, n))
}
fn reply(r: Result<Value, No>, l: Option<&str>) -> Res { match r { Ok(v) => js(StatusCode::CREATED, v), Err((c, m)) => js(c, if c == StatusCode::BAD_REQUEST { json!({ "message": crate::i18n::tr_pt(l, &m), "error": "Bad Request", "statusCode": 400 }) } else { json!({ "statusCode": c.as_u16(), "message": m }) }) } }
pub async fn publish(State(a): State<App>, req: Request) -> Res {
    let (h, uri) = (req.headers().clone(), req.uri().clone()); let (u, n) = match gate(&a, &h, &uri).await { Ok(x) => x, Err(Some(r)) => return r, Err(None) => return a.proxy(req).await }; let l = crate::routes::lang_of(req.headers()); let fld = if req.uri().path().contains("/android-release") { "apk" } else { "file" };
    reply(async { let mut f = form(req, fld, 400 << 20).await?; let (v, notes) = fields(&f)?; let (t, name, size) = f.file.take().ok_or_else(|| no("Envie o arquivo"))?; release(&a, &n, t, &name, size, &v, &notes, u).await }.await, l)
}
/// envio em partes: o proxy da frente recusa corpos grandes
pub async fn chunk(State(a): State<App>, req: Request) -> Res {
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(()); let (h, uri) = (req.headers().clone(), req.uri().clone()); let (u, n) = match gate(&a, &h, &uri).await { Ok(x) => x, Err(Some(r)) => return r, Err(None) => return a.proxy(req).await }; let l = crate::routes::lang_of(req.headers());
    reply(async {
        let mut f = form(req, "file", 64 << 20).await?; let (v, notes) = fields(&f)?; let g = |k: &str| f.f.get(k).map(String::as_str).unwrap_or(""); let id = g("uploadId").to_string(); if !(8..=64).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') { return Err(no("uploadId inválido")); }
        let (Ok(i), Ok(total)) = (g("index").parse::<usize>(), g("total").parse::<usize>()) else { return Err(no("Parte inválida")) }; if !(1..=64).contains(&total) || i >= total { return Err(no("Parte inválida")); } let name = g("fileName").to_string(); if stored(&n, &v, &name).is_none() { return Err(no(&format!("Arquivo precisa ser: {}", exts(&n).join(" ou ")))); }
        let (t, _, size) = f.file.take().ok_or_else(|| no("Envie a parte"))?; if size == 0 { return Err(no("Envie a parte")); }
        let _g = ONE.lock().await; let d = dir().join(format!(".up-{id}")); tokio::fs::create_dir_all(&d).await.map_err(io)?; tokio::fs::rename(&t.0, d.join(i.to_string())).await.map_err(io)?;
        let all: Vec<PathBuf> = (0..total).map(|k| d.join(k.to_string())).collect(); if all.iter().any(|p| !p.exists()) { return Ok(json!({ "received": i, "total": total, "done": false })); }
        let out = Tmp(dir().join(format!(".tmp-{}", uuid::Uuid::new_v4()))); let p = out.0.clone(); let size = tokio::task::spawn_blocking(move || -> std::io::Result<u64> { let mut o = std::fs::File::create(p)?; let mut n = 0; for x in all { n += std::io::copy(&mut std::fs::File::open(x)?, &mut o)?; } o.sync_all()?; Ok(n) }).await.map_err(|_| down())?.map_err(io)?; let _ = tokio::fs::remove_dir_all(&d).await;
        let w = release(&a, &n, out, &name, size, &v, &notes, u).await?; Ok(json!({ "received": i, "total": total, "done": true, "view": w }))
    }.await, l)
}
