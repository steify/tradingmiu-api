//! Login por token (o mesmo JWT que o servidor em Node emite) e idioma do pedido.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::Sha256;
use uuid::Uuid;

#[derive(Deserialize)] struct Head { alg: String }
#[derive(Deserialize)] struct Claims { sub: String, iss: Option<String>, exp: Option<f64>, nbf: Option<f64> }

/// só HS256, emissor "tradingmiu", com validade; a assinatura é conferida em tempo constante
pub fn verify(token: &str, secret: &[u8], now: f64) -> Option<Uuid> {
    if token.len() > 4096 { return None; }
    let (body, sig) = token.rsplit_once('.')?; let (h, p) = body.split_once('.')?;
    let head: Head = serde_json::from_slice(&B64.decode(h).ok()?).ok()?; if head.alg != "HS256" { return None; }
    let mut m = Hmac::<Sha256>::new_from_slice(secret).ok()?; m.update(body.as_bytes()); m.verify_slice(&B64.decode(sig).ok()?).ok()?;
    let c: Claims = serde_json::from_slice(&B64.decode(p).ok()?).ok()?;
    if c.iss.as_deref() != Some("tradingmiu") || c.exp? <= now || c.nbf.is_some_and(|n| n > now) { return None; }
    Uuid::parse_str(&c.sub).ok()
}

pub const LANGS: [&str; 26] = ["pt", "en", "es", "de", "fr", "it", "pl", "tr", "ru", "id", "ms", "th", "vi", "ja", "ko", "zh-CN", "zh-TW", "ar", "he", "nl", "sv", "uk", "fil", "hi", "ur", "fa"];
/// "pt-BR,pt;q=0.9" → "pt"; "zh-HK" → "zh-TW"; desconhecido → None (igual a normLang em src/common/i18n.ts)
pub fn norm_lang(raw: &str) -> Option<&'static str> {
    raw.split(',').find_map(|p| {
        let t = p.split(';').next().unwrap_or("").trim().to_lowercase(); if t.is_empty() { return None; }
        if t.starts_with("zh") { return Some(if ["tw", "hk", "mo", "hant"].iter().any(|x| t.contains(x)) { "zh-TW" } else { "zh-CN" }); }
        let b = match t.split('-').next().unwrap_or("") { "iw" => "he", "in" => "id", "tl" => "fil", x => x };
        LANGS.iter().find(|l| **l == b).copied()
    })
}
