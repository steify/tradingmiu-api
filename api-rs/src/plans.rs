//! Planos: catálogo, situação da cobrança e o plano da conta (src/plans/plans.ts; os valores são conferidos por src/plans/plans.spec.ts).
use crate::{db::Ts, get_route, routes::{js, now_ms, raw_json, Res}, user, App};
use axum::{extract::{Request, State}, http::{request::Parts, StatusCode}};
use serde_json::{json, Value};
use std::sync::{atomic::Ordering::Relaxed, LazyLock};

const RAW: &str = include_str!("plans.json");
static CAT: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(RAW).unwrap());
fn cache(mut r: Res, v: &'static str) -> Res { r.headers_mut().insert("cache-control", v.parse().unwrap()); r }
pub async fn catalog() -> Res { cache(raw_json(StatusCode::OK, RAW), "public, max-age=600") }
pub async fn billing() -> Res { cache(js(StatusCode::OK, json!({ "enabled": std::env::var("STRIPE_SECRET_KEY").is_ok_and(|k| !k.trim().is_empty()), "currencies": ["usd", "brl"], "intervals": ["month", "year"] })), "no-store") }

pub struct PlanUser { pub role: String, pub plan: String, pub until: Option<Ts>, pub trial: Option<Ts>, pub trial_end: Option<Ts>, pub lots: i32 }
pub fn effective(u: &PlanUser, now: i64) -> Value {
    let lots = u.lots.max(0); let trial = u.trial_end.as_ref().is_some_and(|t| t.ms() > now); let paid = if ["pro", "trader"].contains(&u.plan.as_str()) && u.until.as_ref().is_none_or(|t| t.ms() > now) { u.plan.as_str() } else { "" };
    let admin = u.role == "admin"; let (plan, src) = if admin { ("trader", "admin") } else if paid == "trader" { ("trader", "paid") } else if trial { ("trader", "trial") } else if paid == "pro" { ("pro", "paid") } else { ("free", "free") };
    let mut lim = CAT["plans"][plan].clone(); if plan == "trader" { lim["bots"] = (10 + lots * 10).into(); } if admin { lim["bots"] = 999.into(); }
    json!({ "plan": plan, "source": src, "limits": lim, "unlimited": plan == "trader", "trialAvailable": u.trial.is_none() && !admin, "trialEndsAt": u.trial_end.as_ref().map(Ts::iso), "paidUntil": if paid.is_empty() { None } else { u.until.as_ref().map(Ts::iso) }, "botLots": lots })
}
/// plano que vale agora para a conta
pub async fn of(a: &App, id: uuid::Uuid) -> Option<Value> {
    let r = a.q("SELECT role, plan, plan_until, trial_started_at, trial_ends_at, bot_lots FROM users WHERE id = $1", &[&id]).await?; let r = r.first()?;
    Some(effective(&PlanUser { role: r.get(0), plan: r.get(1), until: r.get(2), trial: r.get(3), trial_end: r.get(4), lots: r.get(5) }, now_ms() as i64))
}
async fn mine_(a: &App, p: &Parts) -> Option<Res> { let u = user!(a, &p.headers, false); Some(cache(js(StatusCode::OK, of(a, u.id).await?), "no-store")) }
get_route!(mine, mine_);
