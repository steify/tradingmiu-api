//! Servidor da API do TradingMiu em Rust (Axum). Fica na frente: aplica os limites, atende as rotas já migradas e repassa as outras
//! ao servidor em Node, que ele mesmo inicia e vigia. A cada etapa, mais rotas passam para cá; os scripts Pine continuam em Node.
mod account; mod alerts_write; mod auth; mod calc; mod community; mod community_write; mod db; mod downloads; mod engine; mod feed; mod hub; mod i18n; mod limits; mod misc; mod plans; mod rare; mod routes; mod sources; mod sync; mod telemetry;
use axum::{body::Body, extract::Request, http::{header::{self, HeaderName, HeaderValue}, HeaderMap, Method, StatusCode}, middleware::{from_fn_with_state, Next}, routing::{get, post, MethodRouter}, Router};
use base64::Engine;
use hyper_util::{client::legacy::{connect::HttpConnector, Client}, rt::{TokioExecutor, TokioIo, TokioTimer}, server::graceful::GracefulShutdown};
use routes::Res;
use serde_json::json;
use sha1::Digest;
use std::{net::{IpAddr, SocketAddr}, pin::Pin, sync::{atomic::{AtomicBool, Ordering::Relaxed}, Arc}, task::{Context, Poll}, time::{Duration, Instant}};
use tower::ServiceExt;

#[global_allocator] static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;   // o do Alpine (musl) é lento com vários núcleos

pub struct Inner { pool: Option<deadpool_postgres::Pool>, redis: redis::aio::ConnectionManager, limits: Arc<limits::Limits>, hub: Arc<hub::Hub>, secret: Vec<u8>, ready: AtomicBool, booted: AtomicBool, client: Client<HttpConnector, Body>, node: SocketAddr, cors: Vec<String>, max_state: usize, top: community::Top, acts: limits::Actions, engine: std::sync::Mutex<serde_json::Value> }
#[derive(Clone)] pub struct App(Arc<Inner>);
impl std::ops::Deref for App { type Target = Inner; fn deref(&self) -> &Inner { &self.0 } }
#[derive(Clone, Copy)] struct Peer(IpAddr);

const HOP: [HeaderName; 7] = [header::CONNECTION, HeaderName::from_static("keep-alive"), header::TE, header::TRAILER, header::TRANSFER_ENCODING, header::UPGRADE, header::PROXY_AUTHORIZATION];
impl App {
    /// repassa ao servidor em Node, sem guardar o corpo na memória
    pub async fn proxy(&self, mut req: Request) -> Res {
        let pq = req.uri().path_and_query().map(|x| x.as_str()).unwrap_or("/"); let Ok(uri) = format!("http://{}{pq}", self.node).parse() else { return routes::js(StatusCode::BAD_REQUEST, json!({ "statusCode": 400, "message": "Bad Request" })) }; *req.uri_mut() = uri;
        let peer = req.extensions().get::<Peer>().map(|p| p.0); let h = req.headers_mut(); for k in HOP { h.remove(k); }
        /* acrescenta quem se conectou aqui: o Node lê a lista da direita para a esquerda e pula a rede interna */
        if let Some(p) = peer { let mut l: Vec<String> = h.get_all("x-forwarded-for").iter().filter_map(|v| v.to_str().ok()).map(Into::into).collect(); l.push(p.to_string()); if let Ok(v) = l.join(", ").parse() { h.insert("x-forwarded-for", v); } }
        *req.version_mut() = axum::http::Version::HTTP_11;
        match self.client.request(req).await {
            Ok(r) => { let mut r = r.map(Body::new); for k in HOP { r.headers_mut().remove(k); } r.extensions_mut().insert(Proxied); r }
            Err(e) => { if self.ready.load(Relaxed) { eprintln!("[axum] repasse: {e}"); } let mut r = routes::js(StatusCode::SERVICE_UNAVAILABLE, json!({ "statusCode": 503, "message": "Servidor reiniciando. Tente de novo em instantes." })); r.headers_mut().insert(header::RETRY_AFTER, 5.into()); r }
        }
    }
}
#[derive(Clone)] struct Proxied;

/// mantém a vaga do limite ocupada até o fim da resposta
struct Held { b: Body, _s: Option<limits::Slot> }
impl hyper::body::Body for Held { type Data = bytes::Bytes; type Error = axum::Error;
    fn poll_frame(mut self: Pin<&mut Self>, c: &mut Context<'_>) -> Poll<Option<Result<hyper::body::Frame<Self::Data>, Self::Error>>> { Pin::new(&mut self.b).poll_frame(c) }
    fn is_end_stream(&self) -> bool { self.b.is_end_stream() } fn size_hint(&self) -> hyper::body::SizeHint { self.b.size_hint() } }

fn etag(b: &[u8]) -> String { let h = base64::engine::general_purpose::STANDARD.encode(sha1::Sha1::digest(b)); format!("W/\"{:x}-{}\"", b.len(), &h[..27]) }
async fn front(axum::extract::State(a): axum::extract::State<App>, mut req: Request, next: Next) -> Res {
    let peer = req.extensions().get::<Peer>().map(|p| p.0).unwrap_or(IpAddr::from([127, 0, 0, 1])); let ip = limits::client_ip(peer, req.headers()); req.extensions_mut().insert(routes::Ip(ip));
    let (m, hs) = (req.method().clone(), { let g = |k: HeaderName| req.headers().get(k).cloned(); [g(header::ORIGIN), g(header::IF_NONE_MATCH), g(header::CACHE_CONTROL)] });
    let (r, slot) = match a.limits.enter(&ip, &m, req.uri().path()) { Ok(s) => (next.run(req).await, s), Err(s) => (routes::too_many(s, None), None) };
    if r.extensions().get::<Proxied>().is_some() { let mut r = r; r.headers_mut().remove(header::ALLOW);   /* posto pelo roteador; o Node não manda */
        return r.map(|b| Body::new(Held { b, _s: slot }));
    }
    let r = finish(&a, &m, hs, r).await; r.map(|b| Body::new(Held { b, _s: slot }))
}
/// os mesmos cabeçalhos que o Node põe: segurança, CORS e ETag (304 quando nada mudou)
async fn finish(a: &App, m: &Method, [origin, inm, cc]: [Option<HeaderValue>; 3], r: Res) -> Res {
    let (mut p, mut b) = r.into_parts(); let h: &mut HeaderMap = &mut p.headers;
    for (k, v) in [("x-content-type-options", "nosniff"), ("x-frame-options", "DENY"), ("referrer-policy", "no-referrer"), ("cross-origin-resource-policy", "cross-origin"), ("strict-transport-security", "max-age=31536000; includeSubDomains"), ("vary", "Origin")] { h.insert(k, HeaderValue::from_static(v)); }
    if let Some(o) = origin.filter(|o| o.to_str().is_ok_and(|o| a.cors.iter().any(|x| x == o))) { h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, o); }
    if m != Method::HEAD && h.contains_key(header::CONTENT_LENGTH) && p.extensions.get::<routes::NoTag>().is_none() {
        let Ok(x) = axum::body::to_bytes(b, usize::MAX).await else { return routes::js(StatusCode::INTERNAL_SERVER_ERROR, json!({ "statusCode": 500, "message": "Internal server error" })) }; let e = etag(&x);
        let same = m == Method::GET && p.status.is_success() && inm.as_ref().and_then(|v| v.to_str().ok()).is_some_and(|l| l == "*" || l.split(',').any(|t| t.trim().trim_start_matches("W/") == &e[2..])) && !cc.is_some_and(|v| v.to_str().is_ok_and(|v| v.contains("no-cache")));
        h.insert(header::ETAG, e.parse().unwrap()); b = if same { p.status = StatusCode::NOT_MODIFIED; h.remove(header::CONTENT_LENGTH); h.remove(header::CONTENT_TYPE); Body::empty() } else { Body::from(x) };
    }
    Res::from_parts(p, b)
}

fn router(a: App) -> Router {
    let r: Router<App> = Router::new()
        .route("/api/telemetry/web/visita", post(telemetry::visit)).route("/api/telemetry/web/erro", post(telemetry::web_error))
        .route("/api/health", get(routes::health)).route("/api/app/events", get(routes::app_events))
        .route("/api/state", get(routes::state_get).put(routes::state_put).fallback(fwd)).route("/api/state/sync", get(routes::state_sync).fallback(fwd))
        .route("/api/alerts", get(routes::alerts).put(alerts_write::put).fallback(fwd)).route("/api/alerts/log", get(routes::log).fallback(fwd)).route("/api/alerts/log/all", get(routes::log_all).fallback(fwd))
        .route("/api/alerts/stream", get(routes::stream).fallback(fwd)).route("/api/alerts/read", get(routes::read_get).post(routes::read_post).fallback(fwd));
    let g = |r: Router<App>, p: &str, m: MethodRouter<App>| r.route(p, m.fallback(fwd)); let mut r = r;
    { use axum::routing::{delete, post}; use community::{comments, convs, feed, friends, me, notes, people, post_img, profile, reviews, script, script_img, scripts, thread, unread}; use community_write as w;
    for (p, m) in [("me", get(me).put(w::save_profile)), ("u/{h}", get(profile)), ("u/{h}/follow", post(w::follow).delete(w::unfollow)), ("u/{h}/block", post(w::block).delete(w::unblock)), ("u/{h}/friend", post(w::friend).delete(w::unfriend)),
        ("friends", get(friends)), ("people", get(people)), ("notifications", get(notes)), ("notifications/read", post(w::notes_read)), ("feed", get(feed)),
        ("posts", post(w::create_post)), ("posts/{id}", get(community::post).put(w::edit_post).delete(w::delete_post)), ("posts/{id}/image", get(post_img)),
        ("post/{id}/comments", get(comments).post(w::add_comment)), ("script/{id}/comments", get(comments).post(w::add_comment)), ("comments/{id}", delete(w::delete_comment)),
        ("post/{id}/like", post(w::like).delete(w::unlike)), ("script/{id}/like", post(w::like).delete(w::unlike)),
        ("scripts", get(scripts).post(w::publish_script)), ("scripts/{id}", get(script).put(w::update_script).delete(w::delete_script)), ("scripts/{id}/image", get(script_img)), ("scripts/{id}/reviews", get(reviews)),
        ("scripts/{id}/rate", post(w::rate)), ("scripts/{id}/favorite", post(w::favorite).delete(w::unfavorite)), ("scripts/{id}/use", post(w::used)),
        ("dm", get(convs)), ("dm-unread", get(unread)), ("dm/{h}", get(thread).post(w::send)), ("dm/{h}/read", post(w::mark_read)), ("report", post(w::report))] { r = g(r, &format!("/api/community/{p}"), m); } }
    for (p, m) in [("auth/signup", post(account::signup)), ("auth/login", post(account::login)), ("auth/refresh", post(account::refresh)), ("auth/logout", post(account::logout)), ("auth/providers", get(account::providers)), ("auth/identities", get(account::identities)), ("auth/oauth/exchange", post(account::exchange)),
        ("me", get(account::me)), ("me/avatar", post(account::avatar_put).delete(account::avatar_del)), ("me/avatar/restore", post(account::avatar_back)), ("avatar/{id}", get(account::avatar)), ("account", get(account::show).delete(rare::account_del))] { r = g(r, &format!("/api/{p}"), m); }
    { use misc::*; use axum::routing::patch;
    for (p, m) in [("plan/trial", post(trial)), ("push", get(push_get)), ("push/devices", post(dev_add).delete(dev_del)), ("push/web", post(web_add).delete(web_del)), ("telegram", get(tg_get).delete(crate::rare::tg_del)), ("alerts/tv-hook", get(tv_hook)), ("alerts/read-push", post(read_push)),
        ("trade/pair", post(pair_open)), ("trade/pair/code/{c}", get(pair_code)), ("trade/pair/{id}", get(pair_get).delete(pair_del)), ("trade/pair/{id}/box", post(pair_box)),
        ("admin/users", get(users)), ("admin/stats", get(stats)), ("admin/users/{id}/role", patch(role)), ("admin/users/{id}/disabled", patch(disabled)), ("admin/users/{id}/reset-password", post(reset))] { r = g(r, &format!("/api/{p}"), m); } }
    { use axum::routing::{delete, put}; use downloads as d;
    for (p, m) in [("news", get(rare::news)), ("feedback", post(rare::feedback)), ("auth/identities/{p}", delete(rare::unlink)), ("telegram/test", post(rare::tg_test)), ("community/admin/reports", get(rare::reports)), ("community/admin/moderate", post(rare::moderate)),
        ("alerts/tv/{t}", post(rare::tv_post)), ("alerts/webhook-info", get(rare::hook_ip)), ("alerts/compare", get(rare::compare)), ("alerts/engine", get(rare::stats)), ("health/alerts", get(rare::alerts)), ("admin/server", get(rare::server)),
        ("admin/downloads", get(d::admin_all)), ("admin/downloads/{p}", get(d::admin_one).post(d::publish)), ("admin/downloads/{p}/chunk", post(d::chunk)), ("admin/downloads/{p}/notes", put(d::notes)), ("admin/android-release", get(d::admin_one).post(d::publish)), ("admin/android-release/notes", put(d::notes))] { r = g(r, &format!("/api/{p}"), m); } }
    for (p, m) in [("plan", get(plans::mine)), ("plan/catalog", get(plans::catalog)), ("plan/billing", get(plans::billing)),
        ("app/downloads", get(downloads::all)), ("app/downloads/{p}", get(downloads::one)), ("app/downloads/{p}/file", get(downloads::file)), ("app/updates/win/latest.yml", get(downloads::win_yml)), ("app/updates/win/{f}", get(downloads::win_file)),
        ("app/android/latest", get(downloads::android)), ("app/android/download", get(downloads::android_file))] { r = g(r, &format!("/api/{p}"), m); }
    let r = r
        .fallback(fwd).with_state(a.clone());
    /* a porta de entrada fica por fora de tudo: nenhum pedido chega a uma rota sem passar por ela */
    Router::new().fallback_service(r).layer(from_fn_with_state(a, front)).layer(axum::middleware::from_fn(telemetry::track))
}
async fn fwd(axum::extract::State(a): axum::extract::State<App>, req: Request) -> Res { a.proxy(req).await }

/// inicia o Node e reinicia se cair. `ready` = respondendo agora; `booted` = já respondeu uma vez: as migrações do banco terminaram e as
/// rotas daqui funcionam mesmo se o Node cair depois
async fn supervise(a: App, mut stop: tokio::sync::watch::Receiver<bool>) {
    let cmd = std::env::var("API_NODE_CMD").unwrap_or_else(|_| "node dist/main.js".into()); let mut tries = 0u32;
    if cmd == "off" { loop { let u = up(&a).await; a.ready.store(u, Relaxed); if u { a.booted.store(true, Relaxed); } tokio::select! { _ = tokio::time::sleep(Duration::from_secs(2)) => {} _ = stop.changed() => return } } }
    loop {
        let mut w = cmd.split_whitespace(); let mut c = tokio::process::Command::new(w.next().unwrap_or("node")); c.args(w).env("PORT", a.node.port().to_string()).env("HOST", "127.0.0.1").env("API_FRONT", "axum").kill_on_drop(true);
        let born = Instant::now();
        match c.spawn() {
            Err(e) => eprintln!("[axum] não foi possível iniciar o Node: {e}"),
            Ok(mut ch) => {
                let code = loop { tokio::select! {
                    s = ch.wait() => break s,
                    _ = tokio::time::sleep(Duration::from_millis(if a.ready.load(Relaxed) { 5000 } else { 300 })) => { if !a.ready.load(Relaxed) && up(&a).await { eprintln!("[axum] servidor em Node pronto em {} ms", born.elapsed().as_millis()); a.ready.store(true, Relaxed); a.booted.store(true, Relaxed); } }
                    _ = stop.changed() => {
                        a.ready.store(false, Relaxed); if let Some(p) = ch.id() { unsafe { libc::kill(p as i32, libc::SIGTERM); } }
                        if tokio::time::timeout(Duration::from_millis(9000), ch.wait()).await.is_err() { let _ = ch.kill().await; } return;
                    }
                } };
                a.ready.store(false, Relaxed); eprintln!("[axum] o servidor em Node terminou ({code:?})");
            }
        }
        if born.elapsed() > Duration::from_secs(60) { tries = 0; } let wait = Duration::from_millis(500 << tries.min(6)); tries += 1;
        tokio::select! { _ = tokio::time::sleep(wait) => {} _ = stop.changed() => return }
    }
}
async fn up(a: &App) -> bool {
    let r = Request::builder().uri(format!("http://{}/api/health", a.node)).body(Body::empty()).unwrap();
    matches!(tokio::time::timeout(Duration::from_secs(4), a.client.request(r)).await, Ok(Ok(r)) if r.status().is_success())
}

#[tokio::main]
async fn main() {
    let var = |k: &str| std::env::var(k).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let secret = var("JWT_SECRET").filter(|s| s.len() >= 32).unwrap_or_else(|| { eprintln!("JWT_SECRET ausente ou curto (min 32 chars)"); std::process::exit(1) });
    let port: u16 = var("PORT").and_then(|p| p.parse().ok()).unwrap_or(3000); let nport: u16 = var("API_NODE_PORT").and_then(|p| p.parse().ok()).unwrap_or(port.wrapping_add(1));
    let pool = var("DATABASE_URL").and_then(|u| u.parse::<tokio_postgres::Config>().map_err(|e| eprintln!("[axum] DATABASE_URL: {e}; as rotas seguem pelo Node")).ok()).and_then(|mut c| {
        c.application_name("tm-axum").connect_timeout(Duration::from_secs(5)).options("-c statement_timeout=20000");
        deadpool_postgres::Pool::builder(deadpool_postgres::Manager::new(c, tokio_postgres::NoTls)).max_size(var("API_DB_POOL").and_then(|n| n.parse().ok()).unwrap_or(10)).runtime(deadpool_postgres::Runtime::Tokio1).wait_timeout(Some(Duration::from_secs(5))).create_timeout(Some(Duration::from_secs(5))).build().ok() });
    let rurl = var("REDIS_URL").unwrap_or_else(|| "redis://127.0.0.1:6379".into());
    let redis = loop { match async { redis::Client::open(rurl.as_str())?.get_connection_manager().await }.await { Ok(r) => break r, Err(e) => { eprintln!("[axum] Redis: {e}; tentando de novo"); tokio::time::sleep(Duration::from_secs(2)).await; } } };
    let mut http = HttpConnector::new(); http.set_nodelay(true); http.set_connect_timeout(Some(Duration::from_secs(5)));
    let mut cors: Vec<String> = var("CORS_ORIGINS").unwrap_or_else(|| "https://tradingmiu.steify.com".into()).split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(); cors.extend(["http://tauri.localhost".into(), "tauri://localhost".into()]);
    let a = App(Arc::new(Inner { pool, redis, limits: Arc::new(limits::Limits::new()), hub: Arc::default(), secret: std::env::var("JWT_SECRET").unwrap_or(secret).into_bytes(), ready: AtomicBool::new(false), booted: AtomicBool::new(false),
        client: Client::builder(TokioExecutor::new()).pool_idle_timeout(Duration::from_secs(30)).pool_timer(TokioTimer::new()).build(http), node: SocketAddr::from(([127, 0, 0, 1], nport)), cors, max_state: var("STATE_MAX_BYTES").and_then(|n| n.parse().ok()).unwrap_or(6_000_000), top: Default::default(), acts: Default::default(), engine: Default::default() }));
    tokio::spawn(a.hub.clone().run(rurl.clone())); tokio::spawn(rare::monitor()); tokio::spawn(telemetry::run());
    if var("API_ENGINE").as_deref() != Some("off") { let a = a.clone(); tokio::spawn(async move { loop { let r = tokio::spawn(engine::run(a.clone(), rurl.clone())).await; eprintln!("[motor] parou ({r:?}); recomeçando em 10 s"); tokio::time::sleep(Duration::from_secs(10)).await; } }); }
    { let l = a.limits.clone(); tokio::spawn(async move { loop { tokio::time::sleep(Duration::from_secs(60)).await; l.sweep(); } }); }
    let (tx, rx) = tokio::sync::watch::channel(false); let node = tokio::spawn(supervise(a.clone(), rx));
    let host: IpAddr = var("API_HOST").and_then(|h| h.parse().ok()).unwrap_or(IpAddr::from([0, 0, 0, 0]));
    let l = tokio::net::TcpListener::bind((host, port)).await.unwrap_or_else(|e| { eprintln!("[axum] porta {port}: {e}"); std::process::exit(1) }); eprintln!("[axum] ouvindo em {host}:{port}; Node em 127.0.0.1:{nport}");
    let app = router(a.clone()); let g = GracefulShutdown::new(); let mut srv = hyper::server::conn::http1::Builder::new(); srv.timer(TokioTimer::new()).header_read_timeout(Duration::from_secs(20)).max_buf_size(64 * 1024);
    let (mut term, mut int) = (tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap(), tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt()).unwrap());
    loop { tokio::select! {
        c = l.accept() => { let (s, peer) = match c { Ok(x) => x, Err(e) => { eprintln!("[axum] conexão: {e}"); tokio::time::sleep(Duration::from_millis(50)).await; continue; } }; let _ = s.set_nodelay(true); let app = app.clone();
            let svc = hyper::service::service_fn(move |mut r: hyper::Request<hyper::body::Incoming>| { r.extensions_mut().insert(Peer(peer.ip().to_canonical())); app.clone().oneshot(r.map(Body::new)) });
            let f = g.watch(srv.serve_connection(TokioIo::new(s), svc)); tokio::spawn(async move { let _ = f.await; }); }
        _ = term.recv() => break, _ = int.recv() => break,
    } }
    eprintln!("[axum] encerrando"); drop(l); let _ = tx.send(true); a.hub.close();
    let _ = tokio::join!(node, tokio::time::timeout(Duration::from_secs(8), g.shutdown()));
}
