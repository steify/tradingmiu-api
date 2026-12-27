//! Contas dos alertas, iguais às de src/alerts/indicators.ts: RSI de Wilder, cruzamento de preço e Multi Alerts RSI.
#[derive(Clone, Copy, Debug, PartialEq)] pub struct Bar { pub t: i64, pub o: f64, pub h: f64, pub l: f64, pub c: f64, pub v: f64 }

/// RSI da última vela, com a janela inteira (a primeira média sai das velas mais antigas da janela, como no Node)
pub fn rsi(v: impl ExactSizeIterator<Item = f64>, n: usize) -> f64 {
    if v.len() <= n || n == 0 { return f64::NAN; } let (mut up, mut dn, mut prev, k) = (0.0f64, 0.0f64, f64::NAN, n as f64);
    for (i, c) in v.enumerate() {
        let d = c - prev; prev = c; if i == 0 { continue; } let (u, w) = (if d > 0.0 { d } else { 0.0 }, if d < 0.0 { -d } else { 0.0 });
        if i <= n { up += u; dn += w; if i == n { up /= k; dn /= k; } } else { up = (up * (k - 1.0) + u) / k; dn = (dn * (k - 1.0) + w) / k; }
    }
    if dn == 0.0 { 100.0 } else if up == 0.0 { 0.0 } else { 100.0 - 100.0 / (1.0 + up / dn) }
}
pub fn src_val(b: &Bar, s: &str) -> f64 { match s { "open" => b.o, "high" => b.h, "low" => b.l, "hl2" => (b.h + b.l) / 2.0, "hlc3" => (b.h + b.l + b.c) / 3.0, "ohlc4" => (b.o + b.h + b.l + b.c) / 4.0, _ => b.c } }

/// cruzou o nível entre a cotação anterior e a atual?
pub fn cross(cond: &str, level: f64, prev: f64, now: f64) -> bool {
    if !prev.is_finite() || !now.is_finite() || prev == now { return false; } let (up, dn) = (prev < level && now >= level, prev > level && now <= level); (cond != "down" && up) || (cond != "up" && dn)
}

#[derive(Clone, Debug)] pub struct Multi { pub src: String, pub len: usize, pub top: f64, pub bot: f64, pub top_on: bool, pub bot_on: bool, pub buf: f64, pub reset: bool, pub close_only: bool, pub chart: &'static str }
#[derive(Clone, Copy, Debug)] pub struct Lock { pub prev: f64, pub rst: bool, pub ret: bool, pub bar: i64 }
fn hit(p: &Multi, k: &Lock, cur: f64) -> Option<f64> {
    if !cur.is_finite() || !k.prev.is_finite() || (if p.reset { k.ret } else { k.rst }) { return None; } let pv = k.prev;
    if !p.reset { if cur > p.top && pv <= p.top && p.top_on { return Some(p.top); } if cur < p.bot && pv >= p.bot && p.bot_on { return Some(p.bot); } }
    else { if cur < p.top && pv >= p.top && p.top_on { return Some(p.top); } if cur > p.bot && pv <= p.bot && p.bot_on { return Some(p.bot); } }
    None
}
/// durante a vela: no máximo um disparo por vela, sem travar. No fechamento: libera pelo buffer, trava se cruzou e guarda o valor
pub fn step(p: &Multi, k: &mut Lock, cur: f64, bar: i64, at_close: bool) -> Option<f64> {
    if !cur.is_finite() { return None; } let mut fire = None;
    if at_close {
        if !p.reset { if cur < p.top - p.buf && cur > p.bot + p.buf { k.rst = false; } } else if cur > p.top + p.buf || cur < p.bot - p.buf { k.ret = false; }
        if let Some(h) = hit(p, k, cur) { if k.bar != bar { fire = Some(h); k.bar = bar; } if p.reset { k.ret = true; } else { k.rst = true; } } k.prev = cur;
    } else if !p.close_only { if let Some(h) = hit(p, k, cur) { if k.bar != bar { fire = Some(h); k.bar = bar; } } }
    fire
}

/// toFixed do JavaScript: no empate exato, para longe do zero (o Rust arredonda para o par)
pub fn fixed(v: f64, n: usize) -> String {
    let s = format!("{v:.n$}"); let full = format!("{:.*}", 1100, v.abs()); let i = full.find('.').unwrap() + 1 + n;   // expansão decimal exata
    let tie = full.as_bytes()[i..].first() == Some(&b'5') && full.as_bytes()[i + 1..].iter().all(|b| *b == b'0'); if !tie { return s; }
    let up = v.abs() + 0.5 * 10f64.powi(-(n as i32)) * 1.0000001; format!("{}{}", if v < 0.0 { "-" } else { "" }, { let t = format!("{up:.*}", n + 2); t[..t.len() - 2].trim_end_matches('.').to_string() })
}
pub fn price(v: f64) -> String { let a = v.abs(); fixed(v, if a >= 1000.0 { 2 } else if a >= 10.0 { 3 } else if a >= 1.0 { 4 } else if a >= 0.01 { 5 } else if a >= 0.0001 { 7 } else { 8 }) }
pub fn symbol_txt(s: &str) -> String { s[s.find(':').map_or(0, |i| i + 1)..].replacen(".P", "", 1).replacen("USDT", "", 1) }
pub fn tf_txt(t: &str) -> String { match t.parse::<u64>() { Ok(n) if t.bytes().all(|b| b.is_ascii_digit()) => if n % 60 == 0 { format!("{}h", n / 60) } else { format!("{t}m") }, _ => t.into() } }

pub const TFS: [(&str, i64, &str); 13] = [("1", 60, "1m"), ("3", 180, "3m"), ("5", 300, "5m"), ("15", 900, "15m"), ("30", 1800, "30m"), ("60", 3600, "1h"), ("120", 7200, "2h"), ("240", 14400, "4h"), ("360", 21600, "6h"), ("480", 28800, "8h"), ("720", 43200, "12h"), ("D", 86400, "1d"), ("W", 604800, "1w")];
pub fn tf_of(s: &str) -> Option<&'static str> { TFS.iter().find(|t| t.0 == s).map(|t| t.0) }
/// início da vela que contém `ms` (a semana começa na segunda-feira)
pub fn bucket(tf: &str, ms: i64) -> i64 { let len = TFS.iter().find(|t| t.0 == tf).map_or(900, |t| t.1) * 1000; let off = if tf == "W" { 4 * 86_400_000 } else { 0 }; (ms - off).div_euclid(len) * len + off }
