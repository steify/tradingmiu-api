//! Linhas do banco → JSON com a mesma cara que o servidor em Node devolve (datas ISO com milissegundos, bigint como texto).
use crate::{sync, App};
use serde_json::{Map, Value};
use std::error::Error;
use tokio_postgres::{types::{FromSql, ToSql, Type}, Row};
use uuid::Uuid;

pub type P<'a> = Vec<&'a (dyn ToSql + Sync)>;
/// timestamptz em microssegundos desde 1970
pub struct Ts(pub i64);
impl<'a> FromSql<'a> for Ts {
    fn from_sql(_: &Type, b: &'a [u8]) -> Result<Self, Box<dyn Error + Sync + Send>> { Ok(Ts(i64::from_be_bytes(b.try_into()?).saturating_add(946_684_800_000_000))) }
    fn accepts(t: &Type) -> bool { *t == Type::TIMESTAMPTZ }
}
impl Ts { pub fn ms(&self) -> i64 { self.0.div_euclid(1000) } pub fn iso(&self) -> String { iso(self.ms()) } }
/// como o toISOString do JavaScript (anos de 0 a 9999)
pub fn iso(ms: i64) -> String {
    let (d, t) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000)); let z = d + 719_468; let era = z.div_euclid(146_097); let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); let mp = (5 * doy + 2) / 153; let day = doy - (153 * mp + 2) / 5 + 1; let m = if mp < 10 { mp + 3 } else { mp - 9 };
    format!("{:04}-{m:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", yoe + era * 400 + (m <= 2) as i64, t / 3_600_000, t / 60_000 % 60, t / 1000 % 60, t % 1000)
}
fn cell(r: &Row, i: usize) -> Option<Value> {
    let t = r.columns()[i].type_();
    Some(match *t {
        Type::BOOL => r.get::<_, Option<bool>>(i).into(), Type::INT2 => r.get::<_, Option<i16>>(i).into(), Type::INT4 => r.get::<_, Option<i32>>(i).into(), Type::INT8 => r.get::<_, Option<i64>>(i).map(|n| n.to_string()).into(),
        Type::FLOAT8 => r.get::<_, Option<f64>>(i).map(sync::js).unwrap_or(Value::Null), Type::UUID => r.get::<_, Option<Uuid>>(i).map(|u| u.to_string()).into(), Type::TIMESTAMPTZ => r.get::<_, Option<Ts>>(i).map(|t| t.iso()).into(),
        Type::JSONB | Type::JSON => r.get::<_, Option<Value>>(i).unwrap_or(Value::Null),
        _ => r.try_get::<_, Option<String>>(i).map_err(|e| eprintln!("[axum] coluna {}: {e}", r.columns()[i].name())).ok()?.into(),
    })
}
pub fn obj(r: &Row) -> Option<Map<String, Value>> { r.columns().iter().enumerate().map(|(i, c)| Some((c.name().to_string(), cell(r, i)?))).collect() }
impl App {
    pub async fn rows(&self, sql: &str, p: &[&(dyn ToSql + Sync)]) -> Option<Vec<Map<String, Value>>> { self.q(sql, p).await?.iter().map(obj).collect() }
    pub async fn row(&self, sql: &str, p: &[&(dyn ToSql + Sync)]) -> Option<Option<Map<String, Value>>> { Some(self.rows(sql, p).await?.into_iter().next()) }
}
