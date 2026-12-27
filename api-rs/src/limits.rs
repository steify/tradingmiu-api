//! Limites de uso por IP e por conta: as mesmas regras de src/common/limits.ts, antes de qualquer trabalho.
use axum::http::{HeaderMap, Method};
use ipnet::IpNet;
use std::{collections::HashMap, net::IpAddr, sync::{Arc, LazyLock, Mutex}, time::{Duration, Instant}};

fn nets(l: &[&str]) -> Vec<IpNet> { l.iter().map(|x| x.parse().unwrap()).collect() }
/* https://www.cloudflare.com/ips/ */
static CF: LazyLock<Vec<IpNet>> = LazyLock::new(|| nets(&["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
    "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22", "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"]));
static PRIV: LazyLock<Vec<IpNet>> = LazyLock::new(|| nets(&["10.0.0.0/8", "127.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10", "::1/128", "fc00::/7", "fe80::/10"]));
fn has(l: &[IpNet], ip: &IpAddr) -> bool { l.iter().any(|n| n.contains(ip)) }
pub fn private(ip: &IpAddr) -> bool { has(&PRIV, ip) }
fn parse(s: &str) -> Option<IpAddr> { s.trim().parse::<IpAddr>().ok().map(|i| i.to_canonical()) }

/// IP de quem fez o pedido. Só confia no que os nossos proxies acrescentaram: X-Forwarded-For da direita para a esquerda pulando a
/// rede interna; se chegar num servidor da Cloudflare, usa o CF-Connecting-IP. Cabeçalho inventado pelo cliente não vale.
pub fn client_ip(peer: IpAddr, h: &HeaderMap) -> IpAddr {
    let mut ip = peer.to_canonical();
    if private(&ip) {
        let all = h.get_all("x-forwarded-for").iter().filter_map(|v| v.to_str().ok()).collect::<Vec<_>>().join(",");
        if let Some(x) = all.split(',').rev().filter_map(parse).find(|x| !private(x)) { ip = x; }
    }
    if has(&CF, &ip) { if let Some(c) = h.get("cf-connecting-ip").and_then(|v| v.to_str().ok()).and_then(parse) { ip = c; } }
    ip
}
/// chave do limite: no IPv6 cada pessoa tem um bloco /64 inteiro
pub fn ip_key(ip: &IpAddr) -> u128 { match ip { IpAddr::V4(v) => u32::from(*v) as u128, IpAddr::V6(v) => u128::from(*v) >> 64 << 64 | 1 } }

const MIN: Duration = Duration::from_secs(60);
/// janela fixa de 1 minuto por chave; devolve os segundos a esperar (0 = liberado)
pub struct Windows<K> { m: Mutex<HashMap<K, (u32, Instant)>>, max: usize }
impl<K: std::hash::Hash + Eq> Windows<K> {
    pub fn new() -> Self { Self { m: Mutex::new(HashMap::new()), max: 200_000 } }
    pub fn hit(&self, k: K, lim: u32) -> u64 {
        let now = Instant::now(); let mut m = self.m.lock().unwrap_or_else(|e| e.into_inner());
        if m.len() >= self.max && !m.contains_key(&k) { m.retain(|_, e| now - e.1 < MIN); if m.len() >= self.max { m.clear(); } }
        let e = m.entry(k).or_insert((0, now));
        if now - e.1 >= MIN { *e = (0, now); }
        e.0 = e.0.saturating_add(1);
        if e.0 > lim { ((MIN.saturating_sub(now - e.1)).as_secs_f64().ceil() as u64).max(1) } else { 0 }
    }
    pub fn sweep(&self) { let now = Instant::now(); self.m.lock().unwrap_or_else(|e| e.into_inner()).retain(|_, e| now - e.1 < MIN); }
}
fn env(k: &str, d: u32) -> u32 { std::env::var(k).ok().and_then(|v| v.trim().parse().ok()).filter(|n| *n > 0).unwrap_or(d) }

/// ações por janela longa (publicar, comentar, curtir…), por conta, em memória: guarda o horário de cada uma
#[derive(Default)] pub struct Actions(Mutex<HashMap<String, Vec<Instant>>>);
impl Actions {
    pub fn hit(&self, k: String, max: usize, secs: u64) -> bool {
        let now = Instant::now(); let mut m = self.0.lock().unwrap_or_else(|e| e.into_inner()); if m.len() > 200_000 { m.retain(|_, v| v.last().is_some_and(|t| now - *t < Duration::from_secs(86400))); }
        let v = m.entry(k).or_default(); v.retain(|t| now - *t < Duration::from_secs(secs)); if v.len() >= max { return false; } v.push(now); true
    }
}

pub struct Limits { all: Windows<u128>, auth: Windows<u128>, user: Windows<u128>, write: Windows<u128>, com: Windows<u128>, open: Mutex<HashMap<u128, u32>>, l_all: u32, l_auth: u32, l_open: u32, l_user: u32, l_write: u32, l_com: u32 }
/// devolve a vaga da conexão quando a resposta termina (inclusive nas transmissões longas)
pub struct Slot { l: Arc<Limits>, k: u128 }
impl Drop for Slot { fn drop(&mut self) { let mut m = self.l.open.lock().unwrap_or_else(|e| e.into_inner()); if let Some(n) = m.get_mut(&self.k) { *n -= 1; if *n == 0 { m.remove(&self.k); } } } }
impl Limits {
    pub fn new() -> Self { Self { all: Windows::new(), auth: Windows::new(), user: Windows::new(), write: Windows::new(), com: Windows::new(), open: Mutex::new(HashMap::new()), l_all: env("RATE_IP_PER_MIN", 1200), l_auth: env("RATE_IP_AUTH_PER_MIN", 60),
        l_open: env("RATE_IP_OPEN", 150), l_user: env("RATE_USER_PER_MIN", 600), l_write: env("RATE_USER_WRITE_PER_MIN", 200), l_com: env("RATE_USER_COMMUNITY_PER_MIN", 40) } }
    /// Ok(None) = sem limite (rede interna, webhooks assinados); Err = segundos a esperar
    pub fn enter(self: &Arc<Self>, ip: &IpAddr, m: &Method, path: &str) -> Result<Option<Slot>, u64> {
        if private(ip) { return Ok(None); }
        let p = path.to_ascii_lowercase();
        if p == "/api/plan/stripe/webhook" || p == "/api/telegram/webhook" { return Ok(None); }
        let k = ip_key(ip); let mut s = self.all.hit(k, self.l_all);
        if s == 0 && m == Method::POST && p.starts_with("/api/auth/") { s = self.auth.hit(k, self.l_auth); }
        if s > 0 { return Err(s); }
        let mut o = self.open.lock().unwrap_or_else(|e| e.into_inner()); let n = o.entry(k).or_insert(0);
        if *n >= self.l_open { return Err(5); }
        *n += 1; drop(o);
        Ok(Some(Slot { l: self.clone(), k }))
    }
    pub fn account(&self, uid: u128, write: bool) -> u64 { let s = self.user.hit(uid, self.l_user); if s == 0 && write { self.write.hit(uid, self.l_write) } else { s } }
    pub fn community(&self, uid: u128) -> u64 { self.com.hit(uid, self.l_com) }
    pub fn sweep(&self) { self.all.sweep(); self.auth.sweep(); self.user.sweep(); self.write.sweep(); self.com.sweep(); }
}
