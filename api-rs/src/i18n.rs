//! Textos do servidor em 26 idiomas (src/common/i18n.ts). Os erros são escritos em português no código e traduzidos aqui.
use crate::auth::LANGS;
use std::{collections::HashMap, sync::LazyLock};

type Rows = serde_json::Map<String, serde_json::Value>;
static M: LazyLock<Rows> = LazyLock::new(|| serde_json::from_str(include_str!("i18n.json")).unwrap());
static BY_PT: LazyLock<HashMap<&'static str, &'static str>> = LazyLock::new(|| { let mut m = HashMap::new(); for (k, r) in M.iter() { m.entry(r[0].as_str().unwrap()).or_insert(k.as_str()); } m });
pub fn tr(lang: Option<&str>, key: &str, args: &[&str]) -> String {
    let i = lang.and_then(|l| LANGS.iter().position(|x| *x == l)).unwrap_or(0); let r = &M[key]; let mut s = r[i].as_str().filter(|s| !s.is_empty()).or(r[0].as_str()).unwrap_or("").to_string();
    if !args.is_empty() { let mut o = String::with_capacity(s.len() + 32); let mut t = s.as_str(); while let Some(p) = t.find('{') { o.push_str(&t[..p]); t = &t[p..]; match t.find('}').and_then(|e| Some((t[1..e].parse::<usize>().ok()?, e))) { Some((n, e)) => { o.push_str(args.get(n).unwrap_or(&"")); t = &t[e + 1..]; } None => { o.push('{'); t = &t[1..]; } } } o.push_str(t); s = o; }
    s
}
/// frase fixa em português → idioma pedido; o que não conhece volta igual
pub fn tr_pt(lang: Option<&str>, pt: &str) -> String { match (lang, BY_PT.get(pt)) { (Some(l), Some(k)) if l != "pt" => tr(Some(l), k, &[]), _ => pt.into() } }
