//! Envia ao Hub (aba Analítica) contagem, latência e erros de cada pedido. Sem STEIFY_TELEMETRY_URL e
//! STEIFY_TELEMETRY_KEY no ambiente, não faz nada. Não envia corpo, consulta, IP nem dados de usuário.
use axum::{body::{Body, Bytes}, extract::Request, http::{Method, StatusCode}, middleware::Next, response::Response};
use hyper_util::{client::legacy::{connect::HttpConnector, Client}, rt::TokioExecutor};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{LazyLock, Mutex}, time::{Duration, Instant, SystemTime}};

const MAX_ROUTES: usize = 180;
const MAX_EVENTS: usize = 200;
const MAX_SAMPLES: usize = 200;

struct Cfg { url: String, key: String, env: String, server: String, service: String }
#[derive(Default)]
struct Lat { samples: Vec<u64>, count: u64, sum: u64, min: u64, max: u64 }
#[derive(Default)]
struct Buf { requests: HashMap<(String, String, u16), u64>, latency: HashMap<(String, String), Lat>, events: Vec<Value> }

static CFG: LazyLock<Option<Cfg>> = LazyLock::new(|| {
    let var = |k: &str| std::env::var(k).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    Some(Cfg { url: var("STEIFY_TELEMETRY_URL")?, key: var("STEIFY_TELEMETRY_KEY")?, env: var("STEIFY_TELEMETRY_ENV").unwrap_or_else(|| "production".into()),
        server: var("STEIFY_TELEMETRY_SERVER").unwrap_or_default(), service: var("STEIFY_TELEMETRY_SERVICE").unwrap_or_else(|| "tradingmiu-api".into()) })
});
static BUF: LazyLock<Mutex<Buf>> = LazyLock::new(Default::default);

/// Troca por `:id` tudo que identifica alguém ou é segredo (token de webhook, código de pareamento, @usuário).
fn route_of(path: &str) -> String {
    let mut prev = "";
    let mut out = String::new();
    for seg in path.split('/').filter(|s| !s.is_empty()) {
        let hidden = matches!(prev, "u" | "dm" | "tv" | "code") || seg.len() >= 20 || seg.bytes().any(|b| b.is_ascii_digit()) && seg != "v1" && seg != "v5";
        out.push('/');
        out.push_str(if hidden { ":id" } else { seg });
        prev = seg;
    }
    if out.is_empty() { "/".into() } else { out.chars().take(120).collect() }
}

/// Data em UTC no formato ISO 8601, sem depender de outra biblioteca.
fn iso(at: SystemTime) -> String {
    let secs = at.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let (days, rest) = ((secs / 86_400) as i64, secs % 86_400);
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

fn event(category: &str, severity: &str, message: String, meta: Value) -> Value {
    json!({ "occurredAt": iso(SystemTime::now()), "category": category, "severity": severity, "message": message, "meta": meta })
}

fn record(method: &Method, path: &str, status: u16, ms: u64) {
    // endereço que não existe quase sempre é robô: junta tudo numa linha só
    let route = if status == 404 { "(não encontrado)".to_string() } else { route_of(path) };
    let method = method.as_str().to_string();
    let Ok(mut buf) = BUF.lock() else { return };
    let meta = json!({ "method": method, "route": route, "status": status, "durationMs": ms });
    if buf.events.len() < MAX_EVENTS {
        if status >= 500 {
            let severity = if status >= 503 { "critical" } else { "error" };
            buf.events.push(event("error", severity, format!("Erro {status} em {method} {route}"), meta));
        } else if status == 429 {
            buf.events.push(event("http", "warning", "Rate limit".into(), meta));
        } else if ms >= 5000 {
            buf.events.push(event("http", "warning", "Timeout ou resposta lenta".into(), meta));
        }
    }
    let key = (method.clone(), route.clone(), status);
    if buf.requests.len() < MAX_ROUTES || buf.requests.contains_key(&key) { *buf.requests.entry(key).or_default() += 1; }
    let key = (method, route);
    if buf.latency.len() < MAX_ROUTES || buf.latency.contains_key(&key) {
        let lat = buf.latency.entry(key).or_default();
        if lat.count == 0 { lat.min = ms; }
        lat.count += 1;
        lat.sum += ms;
        lat.min = lat.min.min(ms);
        lat.max = lat.max.max(ms);
        if lat.samples.len() < MAX_SAMPLES { lat.samples.push(ms); }
    }
}

pub async fn track(req: Request, next: Next) -> Response {
    let path = req.uri().path();
    if CFG.is_none() || path == "/api/health" { return next.run(req).await; }
    let (method, path, started) = (req.method().clone(), path.to_string(), Instant::now());
    let res = next.run(req).await;
    record(&method, &path, res.status().as_u16(), started.elapsed().as_millis() as u64);
    res
}

/// O site avisa que foi aberto. A contagem sai do próprio pedido, medido por `track`.
pub async fn visit() -> StatusCode { StatusCode::NO_CONTENT }

/// Tira do texto o que pode identificar alguém: consulta de endereço, e-mail e sequências longas (tokens).
fn scrub(text: &str, max: usize) -> String {
    let clean: Vec<&str> = text.split_whitespace()
        .map(|w| if w.contains('@') && w.contains('.') && !w.contains('/') { "***" } else { w.split(['?', '#']).next().unwrap_or("") })
        .map(|w| if w.split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-').any(|p| p.len() >= 24 && p.bytes().any(|b| b.is_ascii_digit())) { "***" } else { w })
        .collect();
    clean.join(" ").chars().take(max).collect()
}

/// Erro que aconteceu no navegador. Público de propósito (o site não guarda chave); o limite por IP vale aqui.
pub async fn web_error(body: Bytes) -> StatusCode {
    if body.len() > 4096 { return StatusCode::PAYLOAD_TOO_LARGE; }
    let Ok(data) = serde_json::from_slice::<Value>(&body) else { return StatusCode::BAD_REQUEST };
    let text = |k: &str, max: usize| scrub(data.get(k).and_then(Value::as_str).unwrap_or(""), max);
    let message = text("message", 300);
    if CFG.is_none() || message.is_empty() { return StatusCode::NO_CONTENT; }
    if let Ok(mut buf) = BUF.lock() {
        if buf.events.len() < MAX_EVENTS {
            buf.events.push(event("error", "error", format!("Erro no site: {message}"), json!({ "source": "browser", "stack": text("stack", 1500), "version": text("version", 20) })));
        }
    }
    StatusCode::NO_CONTENT
}

fn drain() -> (Vec<Value>, Vec<Value>) {
    let Ok(mut buf) = BUF.lock() else { return Default::default() };
    let now = iso(SystemTime::now());
    let mut metrics: Vec<Value> = buf.requests.drain().map(|((method, route, status), count)| json!({ "name": "http.requests", "bucketAt": now, "count": count,
        "labels": { "method": method, "route": route, "status": status.to_string(), "status_class": format!("{}xx", status / 100) } })).collect();
    metrics.extend(buf.latency.drain().map(|((method, route), mut lat)| {
        lat.samples.sort_unstable();
        let p = |q: usize| lat.samples.get((lat.samples.len() * q).div_ceil(100).saturating_sub(1)).copied().unwrap_or(0);
        json!({ "name": "http.latency_ms", "bucketAt": now, "labels": { "method": method, "route": route }, "count": lat.count, "sum": lat.sum,
            "min": lat.min, "max": lat.max, "p50": p(50), "p90": p(90), "p95": p(95), "p99": p(99) })
    }));
    (std::mem::take(&mut buf.events), metrics)
}

/// Manda o que juntou a cada 10 s. Se o Hub não responder, guarda os eventos para a próxima vez.
#[allow(deprecated)]
pub async fn run() {
    let Some(cfg) = CFG.as_ref() else { return };
    let client: Client<hyper_rustls::HttpsConnector<HttpConnector>, Body> = Client::builder(TokioExecutor::new())
        .build(hyper_rustls::HttpsConnectorBuilder::new().with_webpki_roots().https_or_http().enable_http1().build());
    let version = env!("CARGO_PKG_VERSION");
    if let Ok(mut buf) = BUF.lock() {
        buf.events.push(event("audit", "info", "Publicação em execução".into(), json!({ "version": version, "kind": "deploy" })));
    }
    let mut failing = false;
    loop {
        tokio::time::sleep(Duration::from_secs(10)).await;
        let (events, mut metrics) = drain();
        if events.is_empty() && metrics.is_empty() {
            metrics.push(json!({ "name": "sdk.heartbeat", "bucketAt": iso(SystemTime::now()), "labels": { "version": version }, "count": 1 }));
        }
        metrics.truncate(200);
        let body = json!({ "environment": cfg.env, "server": cfg.server, "service": cfg.service, "events": events, "metrics": metrics }).to_string();
        let req = Request::post(&cfg.url).header("content-type", "application/json").header("x-steify-telemetry-key", &cfg.key).body(Body::from(body));
        let Ok(req) = req else { eprintln!("[telemetria] STEIFY_TELEMETRY_URL inválida"); return };
        let sent = match tokio::time::timeout(Duration::from_secs(4), client.request(req)).await {
            Ok(Ok(res)) if res.status().is_success() => Ok(()),
            Ok(Ok(res)) => Err(format!("o Hub respondeu {}", res.status())),
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => Err("tempo esgotado".into()),
        };
        match sent {
            Ok(()) => failing = false,
            Err(why) => {
                if !failing { eprintln!("[telemetria] envio falhou: {why}"); }
                failing = true;
                if let Ok(mut buf) = BUF.lock() {
                    let room = MAX_EVENTS.saturating_sub(buf.events.len());
                    buf.events.extend(events.into_iter().take(room));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_tokens_and_handles() {
        assert_eq!(route_of("/api/alerts/tv/abc"), "/api/alerts/tv/:id");
        assert_eq!(route_of("/api/community/u/maria/follow"), "/api/community/u/:id/follow");
        assert_eq!(route_of("/api/trade/pair/code/XKCD"), "/api/trade/pair/code/:id");
        assert_eq!(route_of("/api/community/posts/42"), "/api/community/posts/:id");
        assert_eq!(route_of("/api/state/sync"), "/api/state/sync");
    }

    #[test]
    fn scrubs_personal_data() {
        assert_eq!(scrub("falhou https://x.com/a?token=1 para ana@x.com", 200), "falhou https://x.com/a para ***");
        assert_eq!(scrub("chave abcdefghij1234567890abcdefgh ruim", 200), "chave *** ruim");
    }

    #[test]
    fn formats_utc() {
        assert_eq!(iso(SystemTime::UNIX_EPOCH + Duration::from_secs(1_798_416_000)), "2026-12-28T00:00:00Z");
    }
}
