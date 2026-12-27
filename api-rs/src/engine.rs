//! Motor dos alertas de preço e Multi Alerts RSI em Rust, em dois modos (API_ENGINE):
//! "shadow" só observa: calcula tudo e compara os disparos com os do motor em Node, sem avisar ninguém e sem gravar nada no banco;
//! "primary" (padrão) decide: põe cada disparo na fila `alerts:fire` e o Node envia. O Node continua calculando, de reserva: assume na hora as
//! regras que estão em `skip` (fonte sem preço recente ou que este motor não cobre) e todas, se o aviso de vida (`alerts:rust`) parar. "off" desliga.
use crate::{calc::*, feed::{self, Cmd, Ev, Key}, sources::{self as so, Src}, App};
use futures_util::StreamExt;
use serde_json::{json, Map, Value};
use std::{collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque}, time::{Duration, Instant}};
use tokio::sync::mpsc;

const CANARY: &str = "_canary"; const WARM: Duration = Duration::from_secs(10); const WARM_RSI: Duration = Duration::from_secs(130); const MATCH_MS: i64 = 8000; const ROTATE: Duration = Duration::from_secs(600);
/// sem aviso de vida por mais que isso, o Node assume (ALIVE_MS em rust-engine.ts é um pouco maior)
const STALL: Duration = Duration::from_secs(5);
/// padrão desde sem a variável (ou com valor desconhecido) o Rust decide; "shadow" só observa e "off" desliga
pub fn primary() -> bool { !matches!(std::env::var("API_ENGINE").as_deref().map(str::trim), Ok("shadow" | "off")) }
/// quanto falta para o próximo meio de segundo (…,500 ms)
fn to_half(now: i64) -> u64 { 1000 - (now - 500).rem_euclid(1000) as u64 }
fn now() -> i64 { crate::routes::now_ms() as i64 }

/* ---------- regras ---------- */
struct Row { id: String, user: String, kind: String, params: Value, state: Value }
struct K { key: Key, sym: String, tf: &'static str, lab: String, lock: Lock, tr: VecDeque<(i64, f64)> }
enum Kind { Price { key: Key, cond: String, level: f64, prev: f64, once: bool, text: String }, Multi { p: Multi, keys: Vec<K>, first: &'static str, bar: i64 } }
fn src_of(k: &Kind) -> Src { match k { Kind::Price { key, .. } => key.src, _ => "rsi" } }
struct Rule { user: String, sig: String, born: Instant, kind: Kind }
/// trocar o som (ou o aviso do ativo) não reinicia o cálculo
fn sig(r: &Row) -> String { let mut p = r.params.clone(); if let Some(o) = p.as_object_mut() { o.shift_remove("snd"); o.shift_remove("noSym"); } format!("{}|{p}", r.kind) }
/// o preço vem da série de 1 min; as fontes diárias (Banco Central, Medo e Ganância) só têm a do dia
fn price_tf(src: Src) -> &'static str { if so::native_for(src, "1").is_some() { "1" } else { "D" } }
fn f(o: &Map<String, Value>, k: &str, d: f64) -> f64 { o.get(k).and_then(Value::as_f64).unwrap_or(d) }
fn b(o: &Map<String, Value>, k: &str, d: bool) -> bool { o.get(k).and_then(Value::as_bool).unwrap_or(d) }
/// None = regra que este motor não cobre
fn build(r: &Row) -> Option<Kind> {
    let o = r.params.as_object()?; let s = |k: &str| o.get(k).and_then(Value::as_str).unwrap_or("");
    if r.kind == "price" {
        let (src, sym) = so::feed_of(s("symbol"), o.get("feed"))?; let (level, cond) = (o.get("price")?.as_f64()?, if s("cond").is_empty() { "cross" } else { s("cond") }.to_string());
        let text = if !s("msg").is_empty() { s("msg").into() } else { format!("{} {} {}{}", symbol_txt(s("symbol")), match cond.as_str() { "up" => "Cruzando para cima", "down" => "Cruzando para baixo", _ => "Cruzando" }, price(level), if s("note").is_empty() { String::new() } else { format!(" — {}", s("note")) }) };
        return Some(Kind::Price { key: Key { src, sym, tf: price_tf(src) }, cond, level, prev: r.state["last"].as_f64().unwrap_or(f64::NAN), once: b(o, "once", false), text });
    }
    let p = Multi { src: if s("src").is_empty() { "close".into() } else { s("src").into() }, len: (f(o, "rsiLen", 14.0) + 0.5).floor().clamp(1.0, 200.0) as usize, top: f(o, "rsitop", 70.0), bot: f(o, "rsibot", 30.0), top_on: b(o, "rsitopbool", true), bot_on: b(o, "rsibotbool", true), buf: f(o, "resetLevel", 5.0), reset: b(o, "resetbool", false), close_only: b(o, "alertbool", false), chart: crate::alerts_write::norm_tf(s("chartTf")).and_then(|t| tf_of(&t)).unwrap_or("15") };
    let tfs: Vec<(&str, bool)> = (1..=4).filter_map(|i| Some((s(&format!("tf{i}")), b(o, &format!("tp{i}"), true))).filter(|t| !t.0.is_empty())).map(|(t, on)| (t.trim(), on)).collect(); let norm = |t: &str| crate::alerts_write::norm_tf(t).and_then(|t| tf_of(&t)); let mut keys = vec![];
    for i in 1..=10 { let sym = s(&format!("s{i}")); if sym.is_empty() || !b(o, &format!("m{i}"), true) { continue; } let (src, fs) = so::feed_of(sym, o.get("feeds").and_then(|f| f.get(sym)))?;
        for (raw, on) in &tfs { if !on { continue; } let Some(tf) = norm(raw) else { continue }; let key = Key { src, sym: fs.clone(), tf }; if so::native_for(src, tf).is_none() { return None; } let id = format!("{sym}|{tf}"); let st = &r.state["keys"][&id];
            keys.push(K { key, sym: sym.into(), tf, lab: tf_txt(raw), lock: Lock { prev: st["prev"].as_f64().unwrap_or(f64::NAN), rst: st["rst"].as_f64().unwrap_or(0.0) != 0.0, ret: st["ret"].as_f64().unwrap_or(0.0) != 0.0, bar: st["firedBar"].as_f64().unwrap_or(-1.0) as i64 }, tr: VecDeque::new() }); } }
    if keys.is_empty() { return None; } Some(Kind::Multi { bar: bucket(p.chart, now()), first: tfs.first().and_then(|t| norm(t.0)).unwrap_or(""), p, keys })
}

/* ---------- séries de velas ---------- */
/// `kid` = série menor de que esta é montada (2h na Bitget = 2 × 1h); `up` = séries montadas com esta
struct Series { bars: VecDeque<Bar>, ver: u64, refs: usize, gen: u64, upd: Option<Instant>, tick: Option<Instant>, asked: Instant, busy: bool, kid: Option<Key>, up: Vec<Key>, price: HashSet<String>, memo: HashMap<(String, usize), (u64, f64)> }
fn join(v: impl Iterator<Item = Bar>, tf: &str) -> VecDeque<Bar> { let mut o: VecDeque<Bar> = VecDeque::new(); for b in v { let t = bucket(tf, b.t); match o.back_mut() { Some(l) if l.t == t => { l.h = l.h.max(b.h); l.l = l.l.min(b.l); l.c = b.c; l.v += b.v; } _ => o.push_back(Bar { t, ..b }) } } o }
impl Series {
    fn new(gen: u64, kid: Option<Key>) -> Series { Series { bars: VecDeque::new(), ver: 0, refs: 0, gen, upd: None, tick: None, asked: Instant::now(), busy: false, kid, up: vec![], price: HashSet::new(), memo: HashMap::new() } }
    fn apply(&mut self, b: Bar) -> bool {
        match self.bars.back() { Some(l) if l.t == b.t => { if (l.c, l.h, l.l, l.v) == (b.c, b.h, b.l, b.v) { return false; } *self.bars.back_mut().unwrap() = b; } Some(l) if b.t < l.t => match self.bars.iter_mut().find(|x| x.t == b.t) { Some(x) => *x = b, None => return false }, _ => { self.bars.push_back(b); while self.bars.len() > 600 { self.bars.pop_front(); } } }
        self.ver += 1; true
    }
    /// calculado uma vez por mudança de preço e dividido por todos os alertas da mesma série
    fn rsi(&mut self, src: &str, len: usize) -> f64 {
        if self.bars.len() < len + 2 { return f64::NAN; } let k = (src.to_string(), len); if let Some((v, r)) = self.memo.get(&k) { if *v == self.ver { return *r; } }
        let r = rsi(self.bars.iter().map(|b| src_val(b, src)), len); self.memo.insert(k, (self.ver, r)); r
    }
}

/* ---------- comparação com o Node ---------- */
struct Seen { node: bool, rule: String, key: String, at: i64, multi: bool, user: bool, src: Src }
#[derive(Default)] struct Cmp { by: BTreeMap<Src, [u64; 3]>, wait: VecDeque<Seen>, ok: [u64; 2], only_node: [u64; 2], only_rust: [u64; 2], delay: i64, user_ok: u64, user_diff: u64, last: VecDeque<Value>, since: i64 }
impl Cmp {
    fn add(&mut self, s: Seen) {
        if let Some(i) = self.wait.iter().position(|w| w.node != s.node && w.rule == s.rule && w.key == s.key && (w.at - s.at).abs() <= MATCH_MS) { let w = self.wait.remove(i).unwrap(); self.ok[s.multi as usize] += 1; self.user_ok += s.user as u64; self.by.entry(s.src).or_default()[0] += 1; self.delay += if s.node { w.at - s.at } else { s.at - w.at }; } else { self.wait.push_back(s); }
    }
    /// quem ficou sem par: devolve a lista, para o motor anotar o que viu naquele momento
    fn sweep(&mut self, t: i64) -> Vec<Seen> { let mut v = vec![]; while self.wait.front().is_some_and(|w| t - w.at > MATCH_MS + 2000) { let w = self.wait.pop_front().unwrap(); if w.node { self.only_node[w.multi as usize] += 1; } else { self.only_rust[w.multi as usize] += 1; } self.user_diff += w.user as u64; self.by.entry(w.src).or_default()[if w.node { 1 } else { 2 }] += 1; v.push(w); } v }
    fn note(&mut self, w: &Seen, near: Option<f64>) { self.last.push_back(json!({ "at": crate::db::iso(w.at), "only": if w.node { "node" } else { "rust" }, "near": near, "key": if w.user && !feed::mocked() { "(alerta de usuário)".into() } else { format!("{} {}", w.rule, w.key) } })); if self.last.len() > 40 { self.last.pop_front(); } }
}

/* ---------- o motor: uma tarefa dona de tudo ---------- */
enum Out { Fire(Value), Beat(Value) }
enum Msg { Hist(Key, u64, Vec<Bar>, bool), Rules(Option<String>, Vec<Row>), Node(Value), Diag(Value), Canary(u64, Vec<Row>), Poll(Key, u64, Option<Vec<Bar>>), Dex(String, Vec<(String, [f64; 2])>) }
struct Engine { a: App, tx: mpsc::UnboundedSender<Msg>, etx: mpsc::Sender<Ev>, set: tokio::task::JoinSet<()>, feeds: HashMap<&'static str, mpsc::UnboundedSender<Cmd>>, live: HashMap<Src, Instant>, dex: HashSet<String>, rules: HashMap<String, Rule>, ended: HashMap<String, (String, Instant, Instant, Src)>, series: HashMap<Key, Series>, gen: u64, skipped: HashMap<String, HashSet<String>>, own: HashSet<String>, skip: BTreeSet<String>, out: Option<mpsc::UnboundedSender<Out>>, queued: u64, beat: Instant, rest: Option<Instant>, cmp: Cmp, node_at: Option<Instant>, canary: (u64, Option<Instant>), errs: HashMap<&'static str, (u64, String)>, fired: u64, evals: u64, busy: Duration, up: Instant }
impl Engine {
    fn fetch(&self, k: Key, gen: u64, resync: bool) {
        let tx = self.tx.clone(); tokio::spawn(async move { for w in [5, 15, 60, 300, 900] { match feed::history(&k, None).await { Ok(b) => { let _ = tx.send(Msg::Hist(k, gen, b, resync)); return; } Err(e) => { eprintln!("[motor] histórico {} {} {}: {e}", k.src, k.sym, k.tf); tokio::time::sleep(Duration::from_secs(w)).await; } } } });
    }
    /// manda para a conexão que atende o ativo (abre se ainda não existe)
    fn send(&mut self, k: &Key, c: Cmd) { if let Some(n) = k.conn() { let (set, etx) = (&mut self.set, &self.etx); let _ = self.feeds.entry(n).or_insert_with(|| { let (t, r) = mpsc::unbounded_channel(); set.spawn(feed::run(n, r, etx.clone())); t }).send(c); } }
    fn open(&mut self, k: &Key, price: Option<&str>) -> f64 {
        if !self.series.contains_key(k) { self.gen += 1; let g = self.gen; let kid = so::native_for(k.src, k.tf).filter(|t| *t != k.tf).map(|tf| Key { tf, ..k.clone() }); self.series.insert(k.clone(), Series::new(g, kid.clone()));
            match kid { Some(c) => { self.open(&c, None); let s = self.series.get_mut(&c).unwrap(); s.up.push(k.clone()); let b = join(s.bars.iter().copied(), k.tf); self.series.get_mut(k).unwrap().bars = b; } None => { self.send(k, Cmd::Add(k.clone())); self.fetch(k.clone(), g, false); } } }
        let s = self.series.get_mut(k).unwrap(); s.refs += 1; if let Some(id) = price { s.price.insert(id.into()); } s.bars.back().map_or(f64::NAN, |b| b.c)
    }
    fn shut(&mut self, k: &Key, id: &str) { let Some(s) = self.series.get_mut(k) else { return }; s.price.remove(id); s.refs -= 1; if s.refs > 0 { return; } match self.series.remove(k).and_then(|s| s.kid) { Some(c) => { if let Some(s) = self.series.get_mut(&c) { s.up.retain(|x| x != k); } self.shut(&c, ""); } None => self.send(k, Cmd::Del(k.clone())) } }
    /// a série mudou: confere os alertas de preço dela e refaz a vela atual das que são montadas com ela
    fn moved(&mut self, k: &Key, whole: bool) { self.tick_price(k); self.rejoin(k, whole, true); }
    fn rejoin(&mut self, k: &Key, whole: bool, price: bool) {
        let Some(s) = self.series.get(k) else { return }; let (ups, upd) = (s.up.clone(), s.upd);
        for u in ups { let Some(kid) = self.series.get(k) else { return }; let from = if whole { 0 } else { kid.bars.back().map_or(0, |b| bucket(u.tf, b.t)) }; let i = kid.bars.partition_point(|b| b.t < from); let mut v = join(kid.bars.range(i..).copied(), u.tf);
            let Some(s) = self.series.get_mut(&u) else { continue }; s.upd = upd; let ch = if whole { s.bars = v; s.ver += 1; true } else { v.pop_front().is_some_and(|b| s.apply(b)) }; if ch && price { self.tick_price(&u); } }
    }
    fn tick(&mut self, k: &Key, px: f64, ts: i64) { let Some(s) = self.series.get_mut(k) else { return }; let n = Some(Instant::now()); s.upd = n; s.tick = n; if let Some(b) = so::tick(k.src, k.tf, s.bars.back(), px, ts) { if s.apply(b) { self.moved(k, false); } } }
    /// consultas periódicas: fontes sem canal ao vivo, canal mudo há 30 s, ou só para conferir a vela montada por cotação
    fn poll(&mut self) {
        let old = |t: Option<Instant>, s| t.is_none_or(|t| t.elapsed() > Duration::from_secs(s)); let mut nets: HashMap<String, Vec<String>> = HashMap::new();
        for (k, s) in self.series.iter_mut() {
            if s.kid.is_some() || matches!(k.src, "bf" | "bs" | "yl" | "ys") { continue; } if matches!(k.src, "pcs" | "uni" | "met") { let v = nets.entry(so::dex_net(&k.sym).into()).or_default(); if !v.contains(&k.sym) { v.push(k.sym.clone()); } }
            let (idle, check) = so::poll_s(k.src); let every = if k.conn().is_none() || old(self.live.get(k.src).copied(), 30) { idle } else if old(s.upd, 60) { 60 } else { check }; if s.busy || s.asked.elapsed() < Duration::from_secs(every) { continue; }
            s.busy = true; s.asked = Instant::now(); let (k, g, tx) = (k.clone(), s.gen, self.tx.clone()); tokio::spawn(async move { let b = feed::history(&k, Some(3)).await.ok(); let _ = tx.send(Msg::Poll(k, g, b)); });
        }
        for (n, v) in nets { if self.dex.insert(n.clone()) { let tx = self.tx.clone(); tokio::spawn(async move { let t = Instant::now(); let r = feed::dex(&n, &v).await; tokio::time::sleep(Duration::from_millis(1900).saturating_sub(t.elapsed())).await; let _ = tx.send(Msg::Dex(n, r)); }); } }
    }
    fn stop(&mut self, id: &str) { if let Some(r) = self.rules.remove(id) { self.ended.insert(id.into(), (r.user, r.born, Instant::now(), src_of(&r.kind))); match r.kind { Kind::Price { key, .. } => self.shut(&key, id), Kind::Multi { keys, .. } => for k in keys { self.shut(&k.key, id); } } } }
    /// deixa as regras do escopo (uma conta, os alertas-teste ou todas as contas) iguais às do banco
    fn apply(&mut self, scope: Option<String>, rows: Vec<Row>) {
        let within = |u: &str| match &scope { Some(s) => u == s, None => u != CANARY }; let ids: HashSet<&str> = rows.iter().map(|r| r.id.as_str()).collect(); let gone: Vec<String> = self.rules.iter().filter(|(id, r)| within(&r.user) && !ids.contains(id.as_str())).map(|x| x.0.clone()).collect(); for id in gone { self.stop(&id); }
        if scope.is_none() { self.skipped.clear(); } if let Some(u) = &scope { self.skipped.remove(u); }
        for r in rows {
            let sg = sig(&r); if self.rules.get(&r.id).is_some_and(|x| x.sig == sg) { continue; } self.stop(&r.id); let Some(mut kind) = build(&r) else { self.skipped.entry(r.user).or_default().insert(r.id); continue };
            match &mut kind { Kind::Price { key, prev, .. } => { let c = self.open(key, Some(&r.id)); if !prev.is_finite() { *prev = c; } } Kind::Multi { keys, .. } => for k in keys { self.open(&k.key, None); } } self.rules.insert(r.id, Rule { user: r.user, sig: sg, born: Instant::now(), kind });
        }
    }
    /// a série tem preço recente? (as que só vêm por consulta esperam duas rodadas)
    fn fresh(&self, k: &Key) -> bool { let max = if k.conn().is_none() { (so::poll_s(k.src).0 * 2 + 30).max(90) } else { 90 }; self.series.get(k).is_some_and(|s| !s.bars.is_empty() && s.upd.is_some_and(|t| t.elapsed() < Duration::from_secs(max))) }
    /// quais regras este motor decide agora; as outras ficam com o Node. Avisa logo quando muda e, sem mudança, a cada 2 s
    fn claim(&mut self, beat: bool) {
        if self.out.is_none() { return; }
        /* ficou parado (máquina congelada, por exemplo): o Node já assumiu. Descansa uns segundos para não disparar o que se acumulou */
        if self.beat.elapsed() > STALL { self.rest = Some(Instant::now()); } let rest = self.rest.is_some_and(|t| t.elapsed() < Duration::from_secs(4)); let mut own = HashSet::new(); let mut skip: BTreeSet<String> = self.skipped.values().flatten().cloned().collect();
        for (id, r) in &self.rules { if r.user == CANARY { continue; } let ok = !rest && match &r.kind { Kind::Price { key, .. } => self.fresh(key), Kind::Multi { keys, .. } => keys.iter().all(|k| self.fresh(&k.key)) }; if ok { own.insert(id.clone()); } else { skip.insert(id.clone()); } }
        self.own = own; let ch = skip != self.skip; if ch { self.skip = skip; } if ch || beat { self.beat = Instant::now(); if let Some(o) = &self.out { let _ = o.send(Out::Beat(json!({ "at": now(), "skip": self.skip }))); } }
    }
    /// vela nova ou atualizada: confere os alertas de preço dessa série
    fn tick_price(&mut self, k: &Key) {
        let Some(s) = self.series.get(k) else { return }; let Some(c) = s.bars.back().map(|b| b.c) else { return }; let mut out: Vec<(String, String, bool)> = vec![];
        for id in &s.price { if let Some(Rule { kind: Kind::Price { cond, level, prev, once, text, .. }, .. }) = self.rules.get_mut(id) { self.evals += 1; let hit = cross(cond, *level, *prev, c); *prev = c; if hit { out.push((id.clone(), text.clone(), *once)); } } }
        for (id, text, once) in out { self.fire(&id, text, false, once); if once { self.stop(&id); } }
    }
    /// a cada segundo: Multi Alerts RSI
    fn tick_rsi(&mut self) {
        let t = now(); let mut out = vec![];
        for (id, r) in self.rules.iter_mut() { let Kind::Multi { p, keys, first, bar } = &mut r.kind else { continue }; let nb = bucket(p.chart, t); let closed = nb != *bar; let mut hits = vec![];
            for (i, k) in keys.iter_mut().enumerate() { let cur = self.series.get_mut(&k.key).map_or(f64::NAN, |s| s.rsi(&p.src, p.len)); self.evals += 1; if r.user == CANARY { if k.tr.len() > 24 { k.tr.pop_front(); } k.tr.push_back((t, cur)); } if !cur.is_finite() { continue; } if !k.lock.prev.is_finite() { k.lock.prev = cur; continue; } if let Some(l) = step(p, &mut k.lock, cur, if closed { *bar } else { nb }, closed) { hits.push((i, l)); } }
            for (i, l) in hits { let k = &keys[i]; let q = keys.iter().find(|x| x.sym == k.sym && x.tf == *first).unwrap_or(k); let px = self.series.get(&q.key).and_then(|s| s.bars.back()).map_or(f64::NAN, |b| src_val(b, &p.src)); out.push((id.clone(), format!("📈 {} | RSI {} | {} | {} · Multi Alerts RSI", symbol_txt(&k.sym), (l + 0.5).floor(), k.lab, price(px)))); }
            if closed { *bar = nb; } }
        for (id, x) in out { self.fire(&id, x, true, false); }
    }
    fn fire(&mut self, id: &str, text: String, multi: bool, once: bool) {
        self.fired += 1; if let Some(o) = self.out.as_ref().filter(|_| self.beat.elapsed() < STALL && self.own.contains(id)) { self.queued += 1; let _ = o.send(Out::Fire(json!({ "r": id, "x": text, "at": now(), "once": once }))); }
        self.saw(false, id, &text, multi, now()); }
    /// só conta quando os dois motores já estavam rodando a regra
    fn saw(&mut self, node: bool, id: &str, text: &str, multi: bool, at: i64) {
        /* "uma vez" encerra aqui antes de o aviso do Node chegar: a regra ainda conta por alguns segundos */
        let Some((ru, born, src)) = self.rules.get(id).map(|r| (&r.user, r.born, src_of(&r.kind))).or_else(|| self.ended.get(id).map(|e| (&e.0, e.1, e.3))) else { return }; let user = ru != CANARY;
        /* no RSI, o valor de referência só fica igual nos dois depois de fechar uma vela inteira do gráfico */
        let warm = if multi { WARM_RSI } else { WARM }; if born.elapsed() < warm || self.node_at.is_none_or(|t| t.elapsed() > Duration::from_secs(12)) || (!user && self.canary.1.is_none_or(|t| t.elapsed() < warm)) { return; }
        let key = if multi { text.split(" | ").take(3).collect::<Vec<_>>().join(" | ") } else { text.to_string() }; self.cmp.add(Seen { node, rule: id.into(), key, at, multi, user, src });
    }
    /// disparos sem par. No RSI, anota o quanto o valor chegou perto do nível naquele momento: perto de zero = só encostou, e cada motor olhou num instante
    fn sweep(&mut self) {
        for w in self.cmp.sweep(now()) { let near = (|| { let mut p = w.key.split(" | "); let (sym, lv, lab) = (p.next()?.strip_prefix("📈 ")?, p.next()?.strip_prefix("RSI ")?.parse::<f64>().ok()?, p.next()?); let Kind::Multi { keys, .. } = &self.rules.get(&w.rule)?.kind else { return None };
            keys.iter().filter(|k| symbol_txt(&k.sym) == sym && k.lab == lab).flat_map(|k| k.tr.iter()).filter(|x| (x.0 - w.at).abs() < 3000).map(|x| (x.1 - lv).abs()).min_by(f64::total_cmp).map(|x| (x * 1000.0).round() / 1000.0) })(); self.cmp.note(&w, near); }
    }
    fn on(&mut self, m: Msg) { match m {
        Msg::Hist(k, g, b, resync) => { let Some(s) = self.series.get_mut(&k).filter(|s| s.gen == g) else { return }; if b.is_empty() { return; } s.bars = b.into(); s.ver += 1; if resync { self.moved(&k, true); } else { let c = s.bars.back().unwrap().c; for id in &s.price { if let Some(Rule { kind: Kind::Price { prev, .. }, .. }) = self.rules.get_mut(id) { if !prev.is_finite() { *prev = c; } } } self.rejoin(&k, true, false); } }
        Msg::Poll(k, g, b) => { let Some(s) = self.series.get_mut(&k).filter(|s| s.gen == g) else { return }; s.busy = false; let Some(b) = b.filter(|b| !b.is_empty()) else { return }; if s.bars.is_empty() { return; } s.upd = Some(Instant::now()); let live = s.tick.is_some_and(|t| t.elapsed() < Duration::from_secs(90)); let mut ch = false;
            for mut n in b.into_iter().rev().take(3).rev() { if let Some(l) = s.bars.back().filter(|l| live && l.t == n.t) { n = Bar { h: n.h.max(l.h), l: n.l.min(l.l), c: l.c, ..n }; } ch |= s.apply(n); } if ch { self.moved(&k, false); } }
        Msg::Dex(n, v) => { self.dex.remove(&n); let t = now(); let v: HashMap<String, [f64; 2]> = v.into_iter().collect(); let ks: Vec<Key> = self.series.iter().filter(|(k, s)| s.kid.is_none() && matches!(k.src, "pcs" | "uni" | "met") && so::dex_net(&k.sym) == n).map(|x| x.0.clone()).collect(); for k in ks { if let Some(p) = v.get(&so::dex_id(&k.sym)).zip(self.series[&k].bars.back()).and_then(|(x, b)| so::dex_side(*x, b.c)) { self.live.insert(k.src, Instant::now()); self.tick(&k, p, t); } } }
        Msg::Rules(s, v) => { self.apply(s, v); self.claim(false); }
        Msg::Canary(g, v) => { self.canary = (g, None); self.apply(Some(CANARY.into()), v); }
        Msg::Node(v) => if let (Some(r), Some(x), Some(at)) = (v["r"].as_str(), v["x"].as_str(), v["at"].as_i64()) { self.saw(true, r, x, v["m"] == 1, at); }
        Msg::Diag(v) => { if v["leader"] == true { self.node_at = Some(Instant::now()); } if self.canary.0 > 0 && v["canary"].as_u64() == Some(self.canary.0) { if self.canary.1.is_none() { self.canary.1 = Some(Instant::now()); } } else { self.canary.1 = None; } }
    } }
    fn feed(&mut self, e: Ev) { match e {
        Ev::Bar(k, b) => { self.live.insert(k.src, Instant::now()); if let Some(s) = self.series.get_mut(&k) { s.upd = Some(Instant::now()); if s.apply(b) { self.moved(&k, false); } } }
        Ev::Tick(k, p, t) => { self.live.insert(k.src, Instant::now()); self.tick(&k, p, t); }
        /* reconectou: recarrega o histórico, pode ter perdido velas */
        Ev::Open(c) => if self.errs.get(c).is_some_and(|e| e.0 > 0) { for (k, g) in self.series.iter().filter(|(k, s)| s.kid.is_none() && k.conn() == Some(c)).map(|(k, s)| (k.clone(), s.gen)).collect::<Vec<_>>() { self.fetch(k, g, true); } }
        Ev::Closed(c, why) => { let e = self.errs.entry(c).or_default(); e.0 += 1; e.1 = why; }
    } }
    fn report(&self) -> Value {
        let n = |multi: bool| self.rules.values().filter(|r| r.user != CANARY && matches!(r.kind, Kind::Multi { .. }) == multi).count(); let c = &self.cmp; let tot = |v: [u64; 2]| json!({ "price": v[0], "rsi": v[1] }); let m = c.ok[0] + c.ok[1];
        /* por fonte: quantas séries, quantas com vela recente e há quantos segundos chegou algo pelo canal ao vivo (null = só por consulta) */
        let mut src: Map<String, Value> = Map::new(); for (k, s) in &self.series { let e = src.entry(k.src).or_insert_with(|| json!([0, 0, self.live.get(k.src).map(|t| t.elapsed().as_secs())])); e[0] = json!(e[0].as_u64().unwrap_or(0) + 1); if s.upd.is_some_and(|t| t.elapsed() < Duration::from_secs(120)) { e[1] = json!(e[1].as_u64().unwrap_or(0) + 1); } }
        json!({ "mode": if self.out.is_some() { "primary" } else { "shadow" }, "decides": self.own.len(), "leftToNode": self.skip.len(), "queued": self.queued, "upS": self.up.elapsed().as_secs(), "rules": { "price": n(false), "multirsi": n(true), "onlyNode": self.skipped.values().map(HashSet::len).sum::<usize>() }, "testRules": self.rules.values().filter(|r| r.user == CANARY).count(), "series": self.series.len(), "stale": self.series.iter().filter(|(k, _)| !matches!(k.src, "bc" | "fg")).filter(|(_, s)| s.upd.is_none_or(|t| t.elapsed() > Duration::from_secs(120))).count(),
          "wsCloses": self.errs.iter().map(|(k, e)| (k.to_string(), json!([e.0, e.1.chars().take(120).collect::<String>()]))).collect::<Map<_, _>>(), "evals": self.evals, "fired": self.fired, "busyMs": self.busy.as_millis() as u64,
          "sources": src, "compare": { "bySource": self.cmp.by.iter().map(|(k, v)| (k.to_string(), json!(v))).collect::<Map<_, _>>(), "since": crate::db::iso(c.since), "nodeAlive": self.node_at.is_some_and(|t| t.elapsed() < Duration::from_secs(12)), "same": tot(c.ok), "onlyNode": tot(c.only_node), "onlyRust": tot(c.only_rust), "rustAheadMs": if m > 0 { Some(-c.delay / m as i64) } else { None }, "userSame": c.user_ok, "userDiff": c.user_diff, "last": c.last } })
    }
}

/// regras ativas de preço e Multi RSI, de uma conta ou de todas
async fn load(a: &App, u: Option<uuid::Uuid>) -> Option<Vec<Row>> { Some(a.q("SELECT id::text, user_id::text, kind, params, state FROM alert_rules WHERE active AND kind IN ('price', 'multirsi') AND ($1::uuid IS NULL OR user_id = $1)", &[&u]).await?.iter().map(|r| Row { id: r.get(0), user: r.get(1), kind: r.get(2), params: r.get(3), state: r.get(4) }).collect()) }
/// alertas-teste: níveis perto do preço de agora e RSI perto do meio, para haver bastante disparo a comparar. Não avisam ninguém
async fn canary(g: u64) -> Vec<Row> {
    let mut v = vec![]; let mut put = |kind: &str, params: Value| { let id = format!("t{g}:{}", v.len()); v.push(Row { id, user: CANARY.into(), kind: kind.into(), params, state: json!({}) }); };
    /* Binance e Bybit, 10 níveis cada; uma amostra de cada uma das outras fontes, 3 níveis */
    let main = ["BINANCE:BTCUSDT.P", "BINANCE:ETHUSDT.P", "BINANCE:SOLUSDT.P", "BINANCE:BTCUSDT", "BINANCE:ETHUSDT", "BYBIT:BTCUSDT.P", "BYBIT:SOLUSDT.P", "BYBIT:BTCUSDT"];
    let more = ["OKX:BTCUSDT.P", "OKX:ETHUSDT", "BITGET:BTCUSDT.P", "BITGET:ETHUSDT", "BINGX:BTCUSDT.P", "COINBASE:BTCUSD", "HYPERLIQUID:BTCUSDC.P", "BINANCEUS:BTCUSDT", "UPBIT:BTCKRW", "GATE:BTCUSDT", "GATE:BTCUSDT.P", "KUCOIN:BTCUSDT", "MEXC:BTCUSDT", "MEXC:BTCUSDT.P", "HTX:BTCUSDT", "CRYPTO:BTCUSDT", "BITFINEX:BTCUSD", "KRAKEN:BTCUSD", "GEMINI:BTCUSD", "DEEPCOIN:BTCUSDT.P", "DEEPCOIN:BTCUSDT", "POLONIEX:BTCUSDT", "FOXBIT:BTCBRL", "MERCADOBITCOIN:BTCBRL", "XT:BTCUSDT", "DERIBIT:BTCUSD.P", "ASTER:BTCUSDT.P", "PRIMEXBT:BTCUSDT", "FX:EURUSD", "UNISWAP:0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640", "PANCAKESWAP:0x36696169c63e42cd08ce11f5deebbcebae652050"];
    let last = futures_util::future::join_all(main.iter().chain(&more).map(|n| async move { let (src, sym) = so::feed_of(n, None)?; feed::history(&Key { src, sym, tf: "1" }, None).await.ok()?.last().map(|b| b.c) })).await;
    for (i, name) in main.iter().chain(&more).enumerate() { let Some(c) = last[i] else { continue }; let n = if i < main.len() { 10i32 } else { 3 };
        for i in 0..n { let l = c * (1.0 + (i as f64 - (n - 1) as f64 / 2.0) * 0.0002); let (l, cond) = ((l * 1e6).round() / 1e6, ["cross", "up", "down"][(i + 1) as usize % 3]); put("price", json!({ "symbol": name, "price": l, "cond": cond, "once": false, "note": "" })); }
    }
    for reset in [false, true] { put("multirsi", json!({ "src": "close", "rsiLen": 14, "rsitop": 55, "rsibot": 45, "rsitopbool": true, "rsibotbool": true, "resetLevel": 1, "resetbool": reset, "alertbool": false, "chartTf": "1", "s1": "BINANCE:BTCUSDT.P", "m1": true, "s2": "BINANCE:ETHUSDT.P", "m2": true, "s3": "BYBIT:SOLUSDT.P", "m3": true, "s4": "BINANCE:ETHUSDT", "m4": true, "tf1": "1", "tp1": true, "tf2": "5", "tp2": true, "tf3": "15", "tp3": true, "tf4": "60", "tp4": true, "feeds": {} })); } v
}
async fn publish(a: &App, ch: &str, v: Value) { let _: redis::RedisResult<()> = redis::cmd("PUBLISH").arg(ch).arg(v.to_string()).query_async(&mut a.redis.clone()).await; }

pub async fn run(a: App, url: String) {
    #[allow(deprecated)] let _ = rustls::crypto::ring::default_provider().install_default(); while !a.booted.load(std::sync::atomic::Ordering::Relaxed) { tokio::time::sleep(Duration::from_millis(300)).await; }
    let mut set = tokio::task::JoinSet::new();   // se o motor parar, as tarefas dele param junto
    let (tx, mut rx) = mpsc::unbounded_channel(); let (etx, mut erx) = mpsc::channel(4096); 
    let (ltx, mut lrx) = mpsc::unbounded_channel::<Option<uuid::Uuid>>();
    /* uma carga por vez, na ordem: uma carga geral antiga não desfaz o que a conta acabou de salvar */
    { let (a, tx) = (a.clone(), tx.clone()); set.spawn(async move { while let Some(u) = lrx.recv().await { if let Some(v) = load(&a, u).await { let _ = tx.send(Msg::Rules(u.map(|u| u.to_string()), v)); } } }); }
    { let l = ltx.clone(); set.spawn(async move { loop { if l.send(None).is_err() { return; } tokio::time::sleep(Duration::from_secs(60)).await; } }); }
    /* canais do Redis: recarga de uma conta, disparos do Node e situação do motor de lá */
    { let (tx, ltx) = (tx.clone(), ltx.clone()); set.spawn(async move { loop {
        let r: redis::RedisResult<()> = async { let mut s = redis::Client::open(url.as_str())?.get_async_pubsub().await?; s.subscribe(&["alerts:cmd", "alerts:cmp", "alerts:diag"]).await?; let mut m = s.on_message();
            while let Some(m) = m.next().await { let p: String = m.get_payload()?; let Ok(v) = serde_json::from_str::<Value>(&p) else { continue }; match m.get_channel_name() { "alerts:cmp" => { let _ = tx.send(Msg::Node(v)); } "alerts:diag" => { let _ = tx.send(Msg::Diag(json!({ "leader": v["leader"], "canary": v["canary"] }))); } _ => if v["op"] == "reload" { if let Some(u) = v["u"].as_str().and_then(|u| uuid::Uuid::parse_str(u).ok()) { let _ = ltx.send(Some(u)); } } } } Ok(()) }.await;
        if let Err(e) = r { eprintln!("[motor] Redis: {e}"); } tokio::time::sleep(Duration::from_secs(1)).await; } }); }
    let mut e = Engine { a: a.clone(), tx: tx.clone(), etx, set, feeds: HashMap::new(), live: HashMap::new(), dex: HashSet::new(), rules: HashMap::new(), ended: HashMap::new(), series: HashMap::new(), gen: 0, skipped: HashMap::new(), own: HashSet::new(), skip: BTreeSet::new(), out: None, queued: 0, beat: Instant::now(), rest: None, cmp: Cmp { since: now(), ..Default::default() }, node_at: None, canary: (0, None), errs: HashMap::new(), fired: 0, evals: 0, busy: Duration::ZERO, up: Instant::now() };
    { let (a, tx) = (a.clone(), tx.clone()); let on = std::env::var("ALERTS_CANARY").map_or(true, |v| v != "false"); e.set.spawn(async move { let mut g = 0u64; while on { tokio::time::sleep(if g == 0 { Duration::from_secs(20) } else { Duration::ZERO }).await; g = now() as u64 / 1000; let v = canary(g).await; let r: Vec<Value> = v.iter().map(|r| json!({ "id": r.id, "kind": r.kind, "params": r.params })).collect(); let m = json!({ "op": "canary", "u": CANARY, "g": g, "rules": r }); let _ = tx.send(Msg::Canary(g, v));
        /* o motor de lá pode reiniciar: repete o pedido de tempos em tempos (se já tem, não muda nada) */
        let t = Instant::now(); while t.elapsed() < ROTATE { publish(&a, "alerts:cmd", m.clone()).await; tokio::time::sleep(Duration::from_secs(10)).await; } } }); }
    if primary() { let (o, mut r) = mpsc::unbounded_channel(); e.out = Some(o); let a = a.clone(); e.set.spawn(async move { while let Some(m) = r.recv().await { match m {
        Out::Beat(v) => publish(&a, "alerts:rust", v).await,
        /* disparo não se perde: insiste enquanto o Redis não responde, até o aviso ficar velho */
        Out::Fire(v) => { let s = v.to_string(); while now() - v["at"].as_i64().unwrap_or(0) < 300_000 { let r: redis::RedisResult<()> = redis::cmd("LPUSH").arg("alerts:fire").arg(&s).query_async(&mut a.redis.clone()).await; match r { Ok(()) => break, Err(e) => { eprintln!("[motor] fila de envio: {e}"); tokio::time::sleep(Duration::from_secs(1)).await; } } } }
    } } }); eprintln!("[motor] decidindo os alertas de preço e RSI; o Node envia"); }
    /* sempre no meio do segundo do relógio, como no motor em Node: os dois leem o RSI no mesmo instante e a comparação não acusa só a diferença de fase */
    let half = || tokio::time::Instant::now() + Duration::from_millis(to_half(now())); let mut sec = half(); let mut n = 0u64;
    loop {
        tokio::select! {
            m = rx.recv() => { let Some(m) = m else { return }; let t = Instant::now(); e.on(m); e.busy += t.elapsed(); }
            m = erx.recv() => { let Some(m) = m else { return }; let t = Instant::now(); e.feed(m); e.busy += t.elapsed(); }
            _ = tokio::time::sleep_until(sec) => { sec = half(); let t = Instant::now(); e.claim(n % 2 == 0); e.tick_rsi(); e.ended.retain(|_, x| x.2.elapsed() < Duration::from_secs(10)); e.sweep(); e.poll(); e.busy += t.elapsed(); n += 1; if n % 2 == 0 { *e.a.engine.lock().unwrap_or_else(|p| p.into_inner()) = e.report(); } }
        }
    }
}
