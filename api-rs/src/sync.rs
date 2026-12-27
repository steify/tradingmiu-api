//! Regras da sincronização do estado (src/state/state.controller.ts): segredos fora e a parte mais nova de cada grupo.
use serde_json::{Map, Value};
pub const GROUPS: [(&str, &[&str]); 2] = [("lists", &["lists", "flags"]), ("quiet", &["quiet"])];
pub const KEYS: [&str; 4] = ["syncAt", "lists", "flags", "quiet"];

fn forbidden(k: &str) -> bool { let k = k.to_lowercase(); k == "__proto__" || ["telegram", "bottoken", "bot_token", "tgtoken", "tg_token"].iter().any(|x| k.contains(x)) }
/// tira, em qualquer nível, as chaves ligadas a token do Telegram: isso nunca vai para o servidor
pub fn strip(v: &mut Value) { match v { Value::Array(a) => a.iter_mut().for_each(strip), Value::Object(o) => { o.retain(|k, _| !forbidden(k)); o.values_mut().for_each(strip); } _ => {} } }
/// Number(x) || 0
fn num(v: Option<&Value>) -> f64 { match v { Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0), Some(Value::String(s)) => s.trim().parse().ok().filter(|x: &f64| x.is_finite()).unwrap_or(0.0), Some(Value::Bool(true)) => 1.0, _ => 0.0 } }
pub fn at(app: Option<&Map<String, Value>>, g: &str) -> f64 { num(app.and_then(|a| a.get("syncAt")).and_then(|s| s.get(g))) }
/// número como o JavaScript escreve (100, não 100.0)
pub fn js(n: f64) -> Value { if n.fract() == 0.0 && n.abs() < 9e15 { Value::from(n as i64) } else { Value::from(n) } }
/// junta no estado que chegou os grupos mais novos do servidor; devolve o que foi mantido do servidor
pub fn merge(inc: Option<&mut Map<String, Value>>, cur: Option<&Map<String, Value>>) -> Map<String, Value> {
    let mut kept = Map::new(); let (Some(inc), Some(cur)) = (inc, cur) else { return kept };
    for (g, keys) in GROUPS {
        let ci = at(Some(cur), g); if ci <= at(Some(inc), g) { continue; }
        let mut part = Map::new(); part.insert("at".into(), js(ci));
        for k in keys { match cur.get(*k) { Some(v) => { inc.insert((*k).into(), v.clone()); part.insert((*k).into(), v.clone()); } None => { inc.shift_remove(*k); } } }
        let mut s = inc.get("syncAt").and_then(|x| x.as_object()).cloned().unwrap_or_default(); s.insert(g.into(), js(ci)); inc.insert("syncAt".into(), Value::Object(s));
        kept.insert(g.into(), Value::Object(part));
    }
    kept
}
