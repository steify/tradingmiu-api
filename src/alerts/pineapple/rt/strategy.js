/* gerado de steify/Pineapple (TypeScript) — não editar aqui, ver ORIGEM.md */
/* Pineapple Compiler — estratégias: o "corretor" que executa as ordens de strategy.*() nas velas, no modelo do TradingView.
 *
 * - Ordens dadas numa vela são executadas na vela seguinte: a mercado na abertura; stop/limite quando o caminho da vela passa
 *   pelo preço (abertura → máxima/mínima mais próxima → a outra → fechamento). process_orders_on_close executa as ordens a mercado
 *   no fechamento da própria vela; strategy.close(…, immediately=true) executa na hora.
 * - strategy.entry inverte a posição (fecha a contrária e abre a nova) e respeita pyramiding; strategy.order só soma/subtrai.
 * - strategy.exit: alvo/stop/trailing por entrada (em ticks ou preço), com OCA entre as pernas.
 * - Operações fechadas em FIFO (ou pelo id da entrada em close/exit), com comissão, deslizamento, drawdown/runup por operação.
 * O estado fica em S.strat (objeto simples): a cópia do estado a cada tick ao vivo também volta atrás as ordens. */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const { NA, isNa, args, Unsupported } = require('./core');
const CFG_NAMES = [
    'title',
    'shorttitle',
    'overlay',
    'format',
    'precision',
    'scale',
    'pyramiding',
    'calc_on_order_fills',
    'calc_on_every_tick',
    'max_bars_back',
    'backtest_fill_limits_assumption',
    'default_qty_type',
    'default_qty_value',
    'initial_capital',
    'currency',
    'slippage',
    'commission_type',
    'commission_value',
    'process_orders_on_close',
    'close_entries_rule',
    'margin_long',
    'margin_short',
    'explicit_plot_zorder',
    'max_lines_count',
    'max_labels_count',
    'max_boxes_count',
    'calc_bars_count',
    'risk_free_rate',
    'use_bar_magnifier',
    'fill_orders_on_standard_ohlc',
    'max_polylines_count',
    'dynamic_requests',
    'behind_chart',
];
const strip = (s, p) => typeof s === 'string' && s.startsWith(p) ? s.slice(p.length) : s;
function config(pos, named, version = 6) {
    const a = args(pos, named, CFG_NAMES), g = (i, d) => (a[i] === undefined || isNa(a[i]) ? d : a[i]);
    return {
        title: g(0, ''),
        shorttitle: g(1, ''),
        overlay: !!g(2, false),
        format: strip(String(g(3, 'inherit')), 'format.'),
        precision: g(4, undefined),
        scale: strip(String(g(5, 'scale.right')), 'scale.'),
        pyramiding: g(6, 1),
        calc_on_order_fills: !!g(7, false),
        calc_on_every_tick: !!g(8, false),
        backtest_fill_limits_assumption: g(10, 0),
        default_qty_type: strip(String(g(11, 'fixed')), 'strategy.'),
        default_qty_value: g(12, 1),
        initial_capital: g(13, 1000000),
        currency: strip(String(g(14, 'USD')), 'currency.'),
        slippage: g(15, 0),
        commission_type: strip(String(g(16, 'percent')), 'strategy.commission.'),
        commission_value: g(17, 0),
        process_orders_on_close: !!g(18, false),
        close_entries_rule: String(g(19, 'FIFO')).toUpperCase(),
        /* margem padrão: 100% na v6, sem margem (0) até a v5 */
        margin_long: g(20, version < 6 ? 0 : 100),
        margin_short: g(21, version < 6 ? 0 : 100),
        v5: version < 6,
        risk_free_rate: g(27, 2),
        max_lines_count: g(23, 50),
        max_labels_count: g(24, 50),
        max_boxes_count: g(25, 50),
        max_polylines_count: g(30, 50),
    };
}
function newBroker(cfg) {
    return {
        cfg,
        open: [],
        closed: [],
        pend: [],
        exits: [],
        seq: 0,
        oseq: 0,
        net: 0,
        gp: 0,
        gl: 0,
        wins: 0,
        losses: 0,
        even: 0,
        peak: cfg.initial_capital,
        trough: cfg.initial_capital,
        maxDD: 0,
        maxRU: 0,
        maxDDpct: 0,
        maxRUpct: 0,
        firstPrice: NA,
        firstQty: NA,
        held: 0,
        heldL: 0,
        heldS: 0,
        allow: 'all',
        maxPos: NA,
        risk: {},
        rk: {
            day: null,
            start: cfg.initial_capital,
            max: cfg.initial_capital,
            fills: 0,
            peak: cfg.initial_capital,
            blocked: null,
            halted: false,
            prevEnd: cfg.initial_capital,
            cons: 0,
        },
        months: [],
        monthKey: null,
        lastEq: cfg.initial_capital,
        lastClose: NA,
    };
}
/* ---------- contas ---------- */
const posSize = (B) => B.open.reduce((s, t) => s + t.size, 0);
const avgPrice = (B) => {
    const q = posSize(B);
    if (!q)
        return NA;
    return B.open.reduce((s, t) => s + t.entry_price * t.size, 0) / q;
};
const openProfit = (B, price) => B.open.reduce((s, t) => s + (price - t.entry_price) * t.size, 0);
const pv = (R) => R.syminfo.pointvalue || 1;
function commissionOf(B, qty, price) {
    const c = B.cfg, v = c.commission_value || 0;
    if (!v)
        return 0;
    if (c.commission_type === 'cash_per_contract')
        return Math.abs(qty) * v;
    if (c.commission_type === 'cash_per_order')
        return v;
    return (Math.abs(qty) * price * v) / 100;
}
const equityAt = (B, R, price) => B.cfg.initial_capital + B.net + openProfit(B, price) * pv(R);
/* quantidade padrão de uma ordem (no preço dado, normalmente o fechamento da vela em que ela foi dada) */
function defaultQty(B, R, price) {
    const c = B.cfg, v = c.default_qty_value;
    let q;
    if (c.default_qty_type === 'cash')
        q = v / (price * pv(R));
    else if (c.default_qty_type === 'percent_of_equity')
        q = (equityAt(B, R, price) * v) / 100 / (price * pv(R));
    else
        return v;
    return roundQty(R, q);
}
/* ativos com fração (cripto): o TradingView arredonda para baixo na precisão do contrato */
function roundQty(R, q) {
    if (!(q > 0))
        return 0;
    const step = R.syminfo.mincontract ||
        (R.syminfo.type === 'crypto' || !R.syminfo.type ? 1e-6 : 1);
    return Math.floor(q / step + 1e-9) * step;
}
/* ---------- operações ---------- */
function openTrade(B, R, o, qty, price, bar) {
    const t = {
        id: 'trade_' + ++B.seq,
        entry_id: o.id,
        entry_comment: o.comment ?? o.id,
        entry_price: price,
        entry_time: bar.time,
        entry_bar_index: R.bi,
        size: o.dir * qty,
        commission: commissionOf(B, qty, price),
        max_drawdown: 0,
        max_runup: 0,
        entry_qty: qty,
        exit_price: NA,
        exit_time: NA,
        exit_bar_index: NA,
        exit_id: '',
        exit_comment: '',
        profit: NA,
    };
    B.open.push(t);
    if (isNa(B.firstPrice)) {
        B.firstPrice = price;
        B.firstQty = qty;
    }
    const ps = Math.abs(posSize(B));
    B.held = Math.max(B.held, ps);
    if (o.dir > 0)
        B.heldL = Math.max(B.heldL, ps);
    else
        B.heldS = Math.max(B.heldS, ps);
    return t;
}
/* fecha (parte de) uma operação */
function closeTrade(B, R, t, qty, price, bar, exitId, comment) {
    qty = Math.min(qty, Math.abs(t.size));
    if (qty <= 0)
        return 0;
    const frac = qty / Math.abs(t.size), sign = Math.sign(t.size);
    const entryCom = t.commission * frac, exitCom = commissionOf(B, qty, price);
    const profit = (price - t.entry_price) * qty * sign * pv(R) - entryCom - exitCom;
    const c = Object.assign({}, t, {
        size: sign * qty,
        commission: entryCom + exitCom,
        exit_price: price,
        exit_time: bar.time,
        exit_bar_index: R.bi,
        exit_id: exitId,
        exit_comment: comment ?? exitId,
        profit,
        max_drawdown: t.max_drawdown * frac,
        max_runup: t.max_runup * frac,
    });
    B.closed.push(c);
    B.net += profit;
    if (profit > 0) {
        B.gp += profit;
        B.wins++;
    }
    else if (profit < 0) {
        B.gl += -profit;
        B.losses++;
    }
    else
        B.even++;
    if (frac >= 1 - 1e-12)
        B.open.splice(B.open.indexOf(t), 1);
    else {
        t.size -= sign * qty;
        t.commission -= entryCom;
        t.max_drawdown -= t.max_drawdown * frac;
        t.max_runup -= t.max_runup * frac;
    }
    return qty;
}
/* de quais operações sai uma ordem de fechamento: na regra FIFO, sempre das mais antigas da posição, mesmo que o id seja de outra */
const closeFrom = (B, trades) => B.cfg.close_entries_rule === 'ANY' ? trades : B.open;
/* fecha qty (ou tudo) das operações escolhidas, na ordem da regra de fechamento */
function closeQty(B, R, trades, qty, price, bar, exitId, comment) {
    let left = qty === undefined ? Infinity : qty, done = 0;
    for (const t of trades.slice()) {
        if (left <= 1e-12)
            break;
        const q = closeTrade(B, R, t, Math.min(left, Math.abs(t.size)), price, bar, exitId, comment);
        left -= q;
        done += q;
    }
    return done;
}
/* ---------- execução de uma ordem ---------- */
const slip = (B, R, price, dir) => price + dir * (B.cfg.slippage || 0) * R.syminfo.mintick;
const RISK_ID = {
    fo: 'Close Position (Max number of filled orders in one day)',
    dd: 'Close Position (Max Drawdown)',
    il: 'Close Position (Max intraday Loss)',
    cl: 'Close Position (Max consecutive loss days)',
};
const stopped = (B) => !!B.rk.halted || (B.rk.blocked !== null && B.rk.blocked === B.rk.day);
/* regra de risco atingida: fecha a posição no preço do momento, cancela as ordens e para (no dia, ou de vez) */
function riskStop(B, R, why, price, bar, forever) {
    B.rk.closing = true;
    if (B.open.length)
        closeQty(B, R, B.open, undefined, price, bar, RISK_ID[why], RISK_ID[why]);
    B.rk.closing = false;
    B.pend = [];
    if (forever)
        B.rk.halted = true;
    else
        B.rk.blocked = B.rk.day;
}
/* depois de cada execução: ordens do dia e drawdown máximo */
function riskAfterFill(B, R, price, bar) {
    const r = B.risk, k = B.rk;
    if (k.closing || stopped(B) || !Object.keys(r).length)
        return;
    k.fills++;
    const real = B.cfg.initial_capital + B.net;
    k.peak = Math.max(k.peak, real);
    if (r.dd) {
        const d = k.peak - real;
        if (r.dd.pct ? (100 * d) / k.peak >= r.dd.v - 1e-12 : d >= r.dd.v - 1e-9)
            return riskStop(B, R, 'dd', price, bar, true);
    }
    if (r.fo && k.fills >= r.fo)
        return riskStop(B, R, 'fo', price, bar, false);
    riskIntraday(B, R, price, bar);
}
/* perda no dia (com a posição no preço do momento) */
function riskIntraday(B, R, price, bar) {
    const r = B.risk.il, k = B.rk;
    if (!r || stopped(B) || k.closing)
        return false;
    const eq = B.open.length
        ? equityAt(B, R, price)
        : B.cfg.initial_capital + B.net;
    k.max = Math.max(k.max, eq);
    const loss = k.start - eq, lim = r.pct ? (r.v / 100) * k.max : r.v;
    if (loss >= lim - 1e-9) {
        riskStop(B, R, 'il', price, bar, false);
        return true;
    }
    return false;
}
/* começo de um dia novo (UTC): capital de partida do dia, contagem de ordens, dias seguidos de perda */
function riskDay(B, R, bar) {
    const k = B.rk, day = Math.floor(bar.time / 864e5);
    if (day === k.day)
        return;
    if (k.day !== null && B.risk.cl && !k.halted) {
        const eq = B.lastEq;
        k.cons = eq < k.prevEnd - 1e-9 ? k.cons + 1 : 0;
        if (k.cons >= B.risk.cl) {
            if (B.open.length) {
                const pos = posSize(B);
                B.pend = [
                    {
                        kind: 'close',
                        id: 'risk',
                        all: true,
                        dir: pos > 0 ? -1 : 1,
                        exitId: RISK_ID.cl,
                        comment: RISK_ID.cl,
                        limit: NA,
                        stop: NA,
                        market: true,
                        bar: R.bi - 1,
                    },
                ];
            }
            k.halted = 'cl';
        }
        k.prevEnd = eq;
    }
    k.day = day;
    k.fills = 0;
    k.start = k.max = equityAt(B, R, bar.open);
}
function fill(B, R, o, price, bar) {
    if (stopped(B) && !(B.rk.halted === 'cl' && o.id === 'risk'))
        return false;
    const pos = posSize(B);
    /* slippage só em ordens a mercado e stop: a limite executa no preço dela ou melhor */
    const px = o.byLimit ? price : slip(B, R, price, o.dir);
    let did = false;
    if (o.kind === 'entry') {
        let qty = o.qty;
        const allowed = B.allow === 'all' || (B.allow === 'long' ? o.dir > 0 : o.dir < 0);
        if (pos * o.dir < 0) {
            closeQty(B, R, B.open, undefined, px, bar, o.id, o.comment);
            did = true;
        }
        if (allowed) {
            /* risk.max_position_size: a entrada é reduzida para caber no limite */
            if (!isNa(B.maxPos))
                qty = Math.min(qty, roundQty(R, B.maxPos - Math.abs(posSize(B))));
            const same = B.open.filter((t) => Math.sign(t.size) === o.dir).length;
            if ((pos * o.dir <= 0 || same < B.cfg.pyramiding) && qty > 0) {
                openTrade(B, R, o, qty, px, bar);
                did = true;
            }
        }
    }
    else if (o.kind === 'order') {
        let qty = o.qty;
        if (pos * o.dir < 0) {
            const q = closeQty(B, R, B.open, qty, px, bar, o.id, o.comment);
            qty -= q;
            did = q > 0;
        }
        if (qty > 1e-12) {
            openTrade(B, R, o, qty, px, bar);
            did = true;
        }
    }
    else if (o.kind === 'close') {
        const tr = B.open.filter((t) => o.all || t.entry_id === o.from);
        const tot = tr.reduce((s, t) => s + Math.abs(t.size), 0);
        const q = o.qty !== undefined && !isNa(o.qty)
            ? Math.min(o.qty, tot)
            : o.qtyPct !== undefined && !isNa(o.qtyPct)
                ? roundQty(R, (tot * o.qtyPct) / 100)
                : tot;
        if (q > 0)
            did =
                closeQty(B, R, closeFrom(B, tr), q, px, bar, o.exitId, o.comment) > 0;
    }
    if (did) {
        oca(B, o);
        if (o.kind !== 'close')
            B.entryBar = R.bi;
        riskAfterFill(B, R, px, bar);
    }
    return did;
}
/* grupos OCA: ao executar uma, cancela (ou reduz) as outras do grupo */
function oca(B, o) {
    if (!o.oca || o.ocaType === 'none')
        return;
    for (const x of B.pend.slice()) {
        if (x === o || x.oca !== o.oca)
            continue;
        if (o.ocaType === 'cancel')
            B.pend.splice(B.pend.indexOf(x), 1);
        else if (o.ocaType === 'reduce') {
            x.qty -= o.qty;
            if (!(x.qty > 1e-12))
                B.pend.splice(B.pend.indexOf(x), 1);
        }
    }
}
/* ---------- ordens condicionais (stop/limite) e saídas ---------- */
/* condições de disparo de uma ordem pendente com stop/limite: [preço, lado] — lado +1 dispara subindo até o preço, −1 descendo */
function legsOf(B, R, o) {
    const buy = o.dir > 0, L = [];
    if (!isNa(o.stop) && !o.stopHit)
        L.push({ px: o.stop, up: buy, stop: true });
    else if (!isNa(o.limit)) {
        const f = (B.cfg.backtest_fill_limits_assumption || 0) * R.syminfo.mintick;
        L.push({
            px: o.limit,
            up: !buy,
            lim: true,
            need: buy ? o.limit - f : o.limit + f,
        });
    }
    return L;
}
/* níveis da saída (alvo, stop, trailing) para uma operação */
function exitLevels(B, R, x, t) {
    const mt = R.syminfo.mintick, long = t.size > 0, e = t.entry_price, d = long ? 1 : -1;
    const tk = (v) => Math.ceil(v - 1e-9);
    /* preço absoluto e distância em ticks juntos: na v6 vale o que o preço alcança primeiro; até a v5, o absoluto */
    const both = (abs, rel, near) => isNa(abs) ? rel : isNa(rel) || B.cfg.v5 ? abs : near(abs, rel);
    const ticks = (v, sign) => (isNa(v) ? NA : e + sign * d * tk(v) * mt);
    const nearUp = long ? Math.min : Math.max, nearDn = long ? Math.max : Math.min;
    /* a saída de uma compra é uma venda: alvo (limite) para cima, stop para baixo; de uma venda, o contrário */
    const tp = onTick(R, both(x.limit, ticks(x.profit, 1), nearUp), long);
    const sl = onTick(R, both(x.stop, ticks(x.loss, -1), nearDn), !long);
    const act = both(x.trailPrice, ticks(x.trailPoints, 1), nearUp);
    return {
        tp,
        sl,
        act,
        off: isNa(x.trailOffset) ? NA : tk(x.trailOffset) * mt,
        long,
    };
}
function exitTargets(B, x) {
    return B.open.filter((t) => x.from === '' || isNa(x.from) || t.entry_id === x.from);
}
const hasLevels = (x) => [x.limit, x.profit, x.stop, x.loss].some((v) => !isNa(v)) ||
    (!isNa(x.trailOffset) && !(isNa(x.trailPrice) && isNa(x.trailPoints)));
const exitKey = (x) => x.id + '\u0000' + x.from;
/* quantidade que a saída x fecha da operação t: a pedida (qty/qty_percent da entrada original), menos o que as saídas dadas antes
   dela já reservaram. Cada saída executa uma vez só por operação. */
function exitQty(B, R, x, t) {
    let left = Math.abs(t.size);
    for (const y of B.exits) {
        const mine = y === x;
        if ((t.exited && t.exited[exitKey(y)]) || !hasLevels(y)) {
            if (mine)
                return 0;
            continue;
        }
        const tr = exitTargets(B, y);
        if (!tr.includes(t))
            continue;
        let q = left;
        if (y.qty !== undefined && !isNa(y.qty)) {
            const tot = tr.reduce((s, k) => s + k.entry_qty, 0);
            q = (y.qty * t.entry_qty) / tot;
        }
        else if (y.qtyPct !== undefined && !isNa(y.qtyPct))
            q = roundQty(R, (t.entry_qty * y.qtyPct) / 100) || t.entry_qty;
        q = Math.min(q, left);
        if (mine)
            return q;
        left -= q;
        if (left <= 1e-12)
            return 0;
    }
    return 0;
}
/* margem exigida (0 = sem margem) pela posição atual */
const marginRatio = (B) => (posSize(B) >= 0 ? B.cfg.margin_long : B.cfg.margin_short) / 100 || 0;
/* chamada de margem: se o capital não cobre a margem no preço dado, fecha 4 vezes o que falta (contas do manual do Pine) */
function marginCall(B, R, price, bar) {
    const pos = posSize(B), ratio = marginRatio(B);
    if (!pos || !(ratio > 0))
        return;
    const free = equityAt(B, R, price) - Math.abs(pos) * price * pv(R) * ratio;
    if (free >= 0)
        return;
    const cover = roundQty(R, -free / ratio / (price * pv(R)));
    if (!(cover > 0))
        return;
    closeQty(B, R, B.open, Math.min(cover * 4, Math.abs(pos)), price, bar, 'Margin call', 'Margin call');
}
/* há capital para a ordem? (a margem da posição que ela deixaria, no preço da ordem) */
function affordable(B, R, o, price) {
    const ratio = (o.dir > 0 ? B.cfg.margin_long : B.cfg.margin_short) / 100 || 0;
    if (!(ratio > 0))
        return true;
    const pos = posSize(B), same = pos * o.dir > 0 ? Math.abs(pos) : 0, add = o.kind === 'order' && pos * o.dir < 0
        ? Math.max(0, o.qty - Math.abs(pos))
        : o.qty;
    if (!(add > 0))
        return true;
    const eq = equityAt(B, R, price);
    return (same + add) * price * pv(R) * ratio <= eq * (1 + 1e-9);
}
/* percorre a vela: abertura, máxima/mínima (a mais próxima da abertura primeiro), a outra, fechamento */
function process(B, R, bar) {
    B.lastClose = bar.close;
    if (Object.keys(B.risk).length)
        riskDay(B, R, bar);
    const o0 = bar.open, path = Math.abs(bar.high - o0) <= Math.abs(o0 - bar.low)
        ? [o0, bar.high, bar.low, bar.close]
        : [o0, bar.low, bar.high, bar.close];
    eqPoint(B, R, o0, bar);
    /* a mercado: na abertura, na ordem em que foram dadas */
    for (const o of B.pend.slice()) {
        if (!B.pend.includes(o) || !o.market || o.bar >= R.bi)
            continue;
        B.pend.splice(B.pend.indexOf(o), 1);
        fill(B, R, o, o0, bar);
        eqPoint(B, R, o0, bar);
    }
    marginCall(B, R, o0, bar);
    /* condicionais: em cada trecho do caminho, a que o preço alcança primeiro */
    for (let s = 0; s < 3; s++) {
        let a = s === 0 ? o0 : path[s];
        const b = path[s + 1], up = b >= a;
        for (let guard = 0; guard < 200; guard++) {
            let best = null;
            const consider = (px, dirUp, gapOk, run) => {
                /* gap: já do outro lado do preço no começo do trecho → executa no começo */
                let at;
                if (dirUp) {
                    if (a >= px && gapOk)
                        at = a;
                    else if (up && b >= px && a <= px)
                        at = px;
                    else
                        return;
                }
                else {
                    if (a <= px && gapOk)
                        at = a;
                    else if (!up && b <= px && a >= px)
                        at = px;
                    else
                        return;
                }
                const dist = Math.abs(at - a);
                if (!best || dist < best.dist)
                    best = { dist, at, run };
            };
            for (const o of B.pend) {
                /* depois que uma entrada/ordem foi executada nesta vela, as outras só na próxima (o script ainda não recalculou) */
                if (o.market ||
                    o.bar >= R.bi ||
                    (B.entryBar === R.bi && o.kind !== 'close'))
                    continue;
                for (const l of legsOf(B, R, o)) {
                    if (l.stop)
                        consider(l.px, l.up, s === 0, (px) => {
                            if (isNa(o.limit)) {
                                B.pend.splice(B.pend.indexOf(o), 1);
                                fill(B, R, o, px, bar);
                            }
                            else
                                o.stopHit = true;
                        });
                    else {
                        const need = l.need;
                        consider(need, l.up, s === 0, (px) => {
                            B.pend.splice(B.pend.indexOf(o), 1);
                            o.byLimit = true;
                            fill(B, R, o, l.up ? Math.max(px, o.limit) : Math.min(px, o.limit), bar);
                        });
                    }
                }
            }
            for (const x of B.exits) {
                if (x.bar >= R.bi)
                    continue;
                for (const t of exitTargets(B, x)) {
                    const q = exitQty(B, R, x, t);
                    if (!(q > 0))
                        continue;
                    const lv = exitLevels(B, R, x, t), done = (px, why) => {
                        (t.exited || (t.exited = {}))[exitKey(x)] = true;
                        closeQty(B, R, closeFrom(B, [t]), q, why === 'tp' ? px : slip(B, R, px, lv.long ? -1 : 1), bar, x.id, why === 'tp'
                            ? (x.commentProfit ?? x.comment)
                            : why === 'sl'
                                ? (x.commentLoss ?? x.comment)
                                : (x.commentTrailing ?? x.comment));
                        x.used = true;
                    };
                    const gap = s === 0 && t.entry_bar_index !== R.bi;
                    if (!isNa(lv.tp))
                        consider(lv.tp, lv.long, gap, (px) => done(lv.long ? Math.max(px, lv.tp) : Math.min(px, lv.tp), 'tp'));
                    if (!isNa(lv.sl))
                        consider(lv.sl, !lv.long, gap, (px) => done(px, 'sl'));
                    if (!isNa(lv.act) && !isNa(lv.off)) {
                        const tk = t.trail || (t.trail = {});
                        if (!tk.on)
                            consider(lv.act, lv.long, gap, (px) => {
                                tk.on = true;
                                tk.ext = px;
                            });
                        else {
                            const stp = lv.long ? tk.ext - lv.off : tk.ext + lv.off;
                            consider(stp, !lv.long, gap, (px) => done(px, 'tr'));
                        }
                    }
                }
            }
            if (!best)
                break;
            best.run(best.at);
            a = best.at;
            eqPoint(B, R, a, bar);
            /* trailing: o extremo acompanha o preço até onde a vela chegou */
            trailTo(B, a);
        }
        trailTo(B, b);
        marginCall(B, R, b, bar);
        eqPoint(B, R, b, bar);
    }
    /* saídas sem operações abertas (já usadas) saem da lista */
    B.exits = B.exits.filter((x) => !x.used || exitTargets(B, x).length);
    stats(B, R, bar);
}
/* drawdown/runup da conta como o TradingView: em cada ponto do caminho da vela, o capital com as posições naquele preço;
   o pico só sobe até o capital realizado (e o vale só desce até ele) */
function eqPoint(B, R, price, bar = undefined) {
    if (B.risk.il && bar)
        riskIntraday(B, R, price, bar);
    const p = B.open.reduce((q, t) => q + t.commission, 0), f = equityAt(B, R, price), d = B.cfg.initial_capital + B.net + p;
    B.peak = Math.max(B.peak, Math.min(d, f + p));
    B.trough = Math.min(B.trough, Math.max(d - p, f));
    const dd = B.peak - f, ru = f - B.trough;
    if (dd > B.maxDD)
        B.maxDD = dd;
    if (ru > B.maxRU)
        B.maxRU = ru;
    if (B.peak > 0)
        B.maxDDpct = Math.max(B.maxDDpct, (100 * dd) / B.peak);
    if (ru > 0 && B.trough > 0)
        B.maxRUpct = Math.max(B.maxRUpct, (100 * ru) / B.trough);
}
function trailTo(B, p) {
    for (const t of B.open)
        if (t.trail && t.trail.on)
            t.trail.ext =
                t.size > 0 ? Math.max(t.trail.ext, p) : Math.min(t.trail.ext, p);
}
/* drawdown/runup das operações abertas e da conta */
function stats(B, R, bar) {
    for (const t of B.open) {
        const fav = (t.size > 0 ? bar.high - t.entry_price : t.entry_price - bar.low) *
            Math.abs(t.size) *
            pv(R);
        const adv = (t.size > 0 ? t.entry_price - bar.low : bar.high - t.entry_price) *
            Math.abs(t.size) *
            pv(R);
        if (fav > t.max_runup)
            t.max_runup = fav;
        if (adv > t.max_drawdown)
            t.max_drawdown = adv;
    }
}
/* fim da vela: curva de capital (pico/vale), mês a mês para Sharpe/Sortino */
function endBar(B, R, bar) {
    if (B.cfg.process_orders_on_close)
        for (const o of B.pend.slice())
            if (o.market && o.bar === R.bi) {
                B.pend.splice(B.pend.indexOf(o), 1);
                fill(B, R, o, bar.close, bar);
            }
    const eq = equityAt(B, R, bar.close);
    eqPoint(B, R, bar.close);
    const d = new Date(bar.time), mk = d.getUTCFullYear() * 12 + d.getUTCMonth();
    if (B.monthKey === null) {
        B.monthKey = mk;
        B.monthStart = B.cfg.initial_capital;
    }
    if (mk !== B.monthKey) {
        B.months.push((B.lastEq - B.monthStart) / B.monthStart);
        B.monthKey = mk;
        B.monthStart = B.lastEq;
    }
    B.lastEq = eq;
}
/* ---------- funções e variáveis strategy.* ---------- */
const S = (R) => {
    const st = R.curS &&
        (R.curS.strat ||
            (R.run.stratCfg && (R.curS.strat = newBroker(R.run.stratCfg))));
    if (!st)
        throw new Unsupported('strategy.* sem strategy()');
    return st;
};
const dirOf = (d) => d === 'strategy.short' || d === 'short' || d === false ? -1 : 1;
const num = (x) => (x === undefined || x === null ? NA : x);
/* preço da ordem no passo do tick, sempre para o lado menos favorável: stop de compra e limite de venda para cima, os outros para baixo */
const tickDec = (mt) => {
    const t = String(mt);
    return t.includes('e-')
        ? +t.split('e-')[1] + (t.split('e-')[0].split('.')[1] || '').length
        : (t.split('.')[1] || '').length;
};
const onTick = (R, x, up) => {
    const mt = R.syminfo.mintick;
    if (isNa(x) || !(mt > 0))
        return x;
    const n = x / mt;
    return +((up ? Math.ceil(n - 1e-4) : Math.floor(n + 1e-4)) * mt).toFixed(tickDec(mt));
};
function place(R, o) {
    const B = S(R);
    if (!R.isMain)
        return;
    o.stop = onTick(R, o.stop, o.dir > 0);
    o.limit = onTick(R, o.limit, o.dir < 0);
    if (stopped(B))
        return;
    /* sem capital para a margem, o corretor não aceita a ordem */
    if ((o.kind === 'entry' || o.kind === 'order') &&
        !affordable(B, R, o, !isNa(o.limit) ? o.limit : !isNa(o.stop) ? o.stop : R.bar.close))
        return;
    o.bar = R.bi;
    o.seq = ++B.oseq;
    o.market = isNa(o.stop) && isNa(o.limit);
    /* mesmo id ainda pendente: a nova ordem substitui (modifica) a antiga */
    const i = B.pend.findIndex((x) => x.id === o.id &&
        x.kind === o.kind &&
        (o.kind !== 'close' || x.from === o.from));
    if (i >= 0) {
        if (o.market && B.pend[i].market && o.kind === 'close')
            return;
        B.pend.splice(i, 1);
    }
    B.pend.push(o);
}
const F = Object.create(null);
const def = (name, names, fn) => {
    /* "when" existe só até a v5: falso, o comando não faz nada */
    F[name] = (R, st, pos, named) => named && 'when' in named && !named.when
        ? undefined
        : fn(R, ...args(pos, named, names));
};
def('strategy.entry', [
    'id',
    'direction',
    'qty',
    'limit',
    'stop',
    'oca_name',
    'oca_type',
    'comment',
    'alert_message',
    'disable_alert',
], (R, id, dir, qty, limit, stop, ocaName, ocaType, comment) => {
    const B = S(R), q = isNa(num(qty)) ? defaultQty(B, R, R.bar.close) : qty;
    place(R, {
        kind: 'entry',
        id,
        dir: dirOf(dir),
        qty: q,
        limit: num(limit),
        stop: num(stop),
        oca: ocaName || '',
        ocaType: strip(String(ocaType || 'none'), 'strategy.oca.'),
        comment: isNa(comment) ? undefined : comment,
    });
});
def('strategy.order', [
    'id',
    'direction',
    'qty',
    'limit',
    'stop',
    'oca_name',
    'oca_type',
    'comment',
    'alert_message',
    'disable_alert',
], (R, id, dir, qty, limit, stop, ocaName, ocaType, comment) => {
    const B = S(R), q = isNa(num(qty)) ? defaultQty(B, R, R.bar.close) : qty;
    place(R, {
        kind: 'order',
        id,
        dir: dirOf(dir),
        qty: q,
        limit: num(limit),
        stop: num(stop),
        oca: ocaName || '',
        ocaType: strip(String(ocaType || 'none'), 'strategy.oca.'),
        comment: isNa(comment) ? undefined : comment,
    });
});
function closeNow(R, o) {
    const B = S(R);
    if (!R.isMain)
        return;
    fill(B, R, o, R.bar.close, R.bar);
}
def('strategy.close', [
    'id',
    'comment',
    'qty',
    'qty_percent',
    'alert_message',
    'immediately',
    'disable_alert',
], (R, id, comment, qty, qtyPct, am, now) => {
    const B = S(R);
    if (!B.open.some((t) => t.entry_id === id))
        return;
    const pos = posSize(B), o = {
        kind: 'close',
        id: 'close:' + id,
        from: id,
        dir: pos > 0 ? -1 : 1,
        qty: num(qty),
        qtyPct: num(qtyPct),
        exitId: 'Close entry(s) order ' + id,
        comment: isNa(comment) ? undefined : comment,
        limit: NA,
        stop: NA,
    };
    if (now === true)
        closeNow(R, o);
    else
        place(R, o);
});
def('strategy.close_all', ['comment', 'alert_message', 'immediately', 'disable_alert'], (R, comment, am, now) => {
    const B = S(R), pos = posSize(B);
    if (!pos)
        return;
    const o = {
        kind: 'close',
        id: 'close_all',
        all: true,
        dir: pos > 0 ? -1 : 1,
        exitId: 'Close position order',
        comment: isNa(comment) ? undefined : comment,
        limit: NA,
        stop: NA,
    };
    if (now === true)
        closeNow(R, o);
    else
        place(R, o);
});
def('strategy.exit', [
    'id',
    'from_entry',
    'qty',
    'qty_percent',
    'profit',
    'limit',
    'loss',
    'stop',
    'trail_price',
    'trail_points',
    'trail_offset',
    'oca_name',
    'comment',
    'comment_profit',
    'comment_loss',
    'comment_trailing',
    'alert_message',
    'alert_profit',
    'alert_loss',
    'alert_trailing',
    'disable_alert',
], (R, id, from, qty, qtyPct, profit, limit, loss, stop, trailPrice, trailPoints, trailOffset, ocaName, comment, cP, cL, cT) => {
    const B = S(R);
    if (!R.isMain)
        return;
    const x = {
        id,
        from: isNa(from) || from === undefined ? '' : from,
        qty: num(qty),
        qtyPct: num(qtyPct),
        profit: num(profit),
        limit: num(limit),
        loss: num(loss),
        stop: num(stop),
        trailPrice: num(trailPrice),
        trailPoints: num(trailPoints),
        trailOffset: num(trailOffset),
        comment: isNa(comment) || comment === undefined ? id : comment,
        commentProfit: isNa(cP) ? undefined : cP,
        commentLoss: isNa(cL) ? undefined : cL,
        commentTrailing: isNa(cT) ? undefined : cT,
        bar: R.bi,
    };
    const i = B.exits.findIndex((e) => e.id === id && e.from === x.from);
    if (i >= 0) {
        const old = B.exits[i];
        x.used = old.used;
        B.exits[i] = x;
        /* saída modificada (outros níveis): o trailing recomeça — precisa ser ativado de novo, como no TradingView */
        const same = [
            'profit',
            'limit',
            'loss',
            'stop',
            'trailPrice',
            'trailPoints',
            'trailOffset',
            'qty',
            'qtyPct',
        ].every((k) => (isNa(old[k]) && isNa(x[k])) || old[k] === x[k]);
        if (!same)
            for (const t of exitTargets(B, x))
                delete t.trail;
    }
    else
        B.exits.push(x);
});
def('strategy.cancel', ['id'], (R, id) => {
    const B = S(R);
    B.pend = B.pend.filter((o) => o.id !== id);
    B.exits = B.exits.filter((x) => x.id !== id);
});
def('strategy.cancel_all', [], (R) => {
    const B = S(R);
    B.pend = [];
    B.exits = [];
});
def('strategy.risk.allow_entry_in', ['value'], (R, v) => {
    S(R).allow = strip(String(v), 'strategy.direction.');
});
def('strategy.risk.max_position_size', ['contracts'], (R, v) => {
    S(R).maxPos = v;
});
def('strategy.risk.max_drawdown', ['value', 'type', 'alert_message'], (R, v, t) => {
    S(R).risk.dd = {
        v,
        pct: strip(String(t), 'strategy.') === 'percent_of_equity',
    };
});
def('strategy.risk.max_intraday_loss', ['value', 'type', 'alert_message'], (R, v, t) => {
    S(R).risk.il = {
        v,
        pct: strip(String(t), 'strategy.') === 'percent_of_equity',
    };
});
def('strategy.risk.max_intraday_filled_orders', ['count', 'alert_message'], (R, n) => {
    S(R).risk.fo = n;
});
def('strategy.risk.max_cons_loss_days', ['count', 'alert_message'], (R, n) => {
    S(R).risk.cl = n;
});
def('strategy.convert_to_account', ['value'], (R, v) => v);
def('strategy.convert_to_symbol', ['value'], (R, v) => v);
def('strategy.default_entry_qty', ['fill_price'], (R, p) => defaultQty(S(R), R, p));
/* strategy.closedtrades.entry_price(i) e companhia */
const TF = {
    entry_price: 'entry_price',
    entry_time: 'entry_time',
    entry_bar_index: 'entry_bar_index',
    entry_id: 'entry_id',
    entry_comment: 'entry_comment',
    exit_price: 'exit_price',
    exit_time: 'exit_time',
    exit_bar_index: 'exit_bar_index',
    exit_id: 'exit_id',
    exit_comment: 'exit_comment',
    profit: 'profit',
    commission: 'commission',
    size: 'size',
    max_drawdown: 'max_drawdown',
    max_runup: 'max_runup',
};
for (const kind of ['closedtrades', 'opentrades']) {
    const list = (R) => (kind === 'closedtrades' ? S(R).closed : S(R).open);
    for (const [fn, k] of Object.entries(TF)) {
        if (kind === 'opentrades' && fn.startsWith('exit_'))
            continue;
        def(`strategy.${kind}.${fn}`, ['trade_num'], (R, i) => {
            const t = list(R)[i];
            if (!t)
                return NA;
            if (kind === 'opentrades' && fn === 'profit')
                return (R.bar.close - t.entry_price) * t.size * pv(R) - t.commission;
            return t[k];
        });
    }
    def(`strategy.${kind}.profit_percent`, ['trade_num'], (R, i) => {
        const t = list(R)[i];
        if (!t)
            return NA;
        const p = kind === 'opentrades'
            ? (R.bar.close - t.entry_price) * t.size * pv(R) - t.commission
            : t.profit;
        return (p / (t.entry_price * Math.abs(t.size) * pv(R))) * 100;
    });
    for (const k of ['max_drawdown', 'max_runup'])
        def(`strategy.${kind}.${k}_percent`, ['trade_num'], (R, i) => {
            const t = list(R)[i];
            return t ? (t[k] / (t.entry_price * Math.abs(t.size) * pv(R))) * 100 : NA;
        });
}
/* média do resultado percentual das operações */
const pctOf = (R, list) => list.length
    ? list.reduce((s, t) => s + (100 * t.profit) / (t.entry_price * Math.abs(t.size) * pv(R)), 0) / list.length
    : NA;
function V(R, name) {
    if (R === null) {
        const k = name.slice(9);
        return k.includes('.') ? k.split('.')[1] : k;
    }
    const B = S(R), c = R.bar ? R.bar.close : NA;
    switch (name) {
        case 'strategy.position_size':
            return posSize(B);
        case 'strategy.position_avg_price':
            return avgPrice(B);
        case 'strategy.position_entry_name':
            return B.open.length ? B.open[B.open.length - 1].entry_id : '';
        case 'strategy.equity':
            return equityAt(B, R, c);
        case 'strategy.netprofit':
            return B.net;
        case 'strategy.netprofit_percent':
            return (B.net / B.cfg.initial_capital) * 100;
        case 'strategy.grossprofit':
            return B.gp;
        case 'strategy.grossprofit_percent':
            return (B.gp / B.cfg.initial_capital) * 100;
        case 'strategy.grossloss':
            return B.gl;
        case 'strategy.grossloss_percent':
            return (B.gl / B.cfg.initial_capital) * 100;
        case 'strategy.openprofit':
            return openProfit(B, c) * pv(R);
        case 'strategy.openprofit_percent':
            return ((openProfit(B, c) * pv(R)) / B.cfg.initial_capital) * 100;
        case 'strategy.initial_capital':
            return B.cfg.initial_capital;
        case 'strategy.account_currency':
            return B.cfg.currency;
        case 'strategy.opentrades':
            return B.open.length;
        case 'strategy.closedtrades':
            return B.closed.length;
        case 'strategy.closedtrades.first_index':
            return 0;
        case 'strategy.wintrades':
            return B.wins;
        case 'strategy.losstrades':
            return B.losses;
        case 'strategy.eventrades':
            return B.even;
        case 'strategy.max_drawdown':
            return B.maxDD;
        case 'strategy.max_drawdown_percent':
            return B.maxDDpct;
        case 'strategy.max_runup':
            return B.maxRU;
        case 'strategy.max_runup_percent':
            return B.maxRUpct;
        case 'strategy.max_contracts_held_all':
            return B.held;
        case 'strategy.max_contracts_held_long':
            return B.heldL;
        case 'strategy.max_contracts_held_short':
            return B.heldS;
        case 'strategy.margin_liquidation_price': {
            /* preço em que o capital fica igual à margem exigida */
            const q = Math.abs(posSize(B)), m = marginRatio(B);
            if (!q || !(m > 0))
                return NA;
            const real = B.cfg.initial_capital + B.net, e = avgPrice(B) * q * pv(R);
            if (posSize(B) > 0)
                return m >= 1 ? NA : Math.max(0, (e - real) / (q * pv(R) * (1 - m)));
            return (real + e) / (q * pv(R) * (1 + m));
        }
        case 'strategy.opentrades.capital_held': {
            const m = marginRatio(B);
            return B.cfg.margin_long > 0 || B.cfg.margin_short > 0
                ? Math.abs(posSize(B)) * c * pv(R) * m
                : NA;
        }
        case 'strategy.avg_trade_percent':
            return pctOf(R, B.closed);
        case 'strategy.avg_winning_trade_percent':
            return pctOf(R, B.closed.filter((t) => t.profit > 0));
        case 'strategy.avg_losing_trade_percent':
            return Math.abs(pctOf(R, B.closed.filter((t) => t.profit < 0)));
        case 'strategy.avg_trade':
            return B.closed.length ? B.net / B.closed.length : NA;
        case 'strategy.avg_winning_trade':
            return B.wins ? B.gp / B.wins : NA;
        case 'strategy.avg_losing_trade':
            return B.losses ? B.gl / B.losses : NA;
    }
    /* constantes */
    const k = name.slice(9);
    if (k === 'long' ||
        k === 'short' ||
        k === 'fixed' ||
        k === 'cash' ||
        k === 'percent_of_equity')
        return k;
    if (/^(direction|oca|commission)\./.test(k))
        return k.split('.')[1];
    throw new Unsupported('variável ' + name);
}
const CONST = /^strategy\.(long|short|fixed|cash|percent_of_equity|(direction|oca|commission)\.\w+)$/;
/* resultado para a tela (formato que a tela do app usa) */
function result(B, R, lastClose) {
    const c = B.cfg, tr = (x) => ({
        id: x.id,
        entry_id: x.entry_id,
        entry_comment: x.entry_comment,
        exit_comment: x.exit_comment,
        entry_price: x.entry_price,
        entry_time: x.entry_time,
        entry_bar_index: x.entry_bar_index,
        exit_id: x.exit_id,
        exit_price: isNa(x.exit_price) ? null : x.exit_price,
        exit_time: isNa(x.exit_time) ? null : x.exit_time,
        exit_bar_index: isNa(x.exit_bar_index) ? null : x.exit_bar_index,
        size: x.size,
        profit: isNa(x.profit) ? null : x.profit,
        commission: x.commission,
        max_drawdown: x.max_drawdown,
        max_runup: x.max_runup,
    });
    const open = B.open.map((t) => Object.assign(tr(t), {
        profit: (lastClose - t.entry_price) * t.size * pv(R) - t.commission,
    }));
    const op = openProfit(B, lastClose) * pv(R);
    const m = B.months.concat(B.monthKey !== null ? [(B.lastEq - B.monthStart) / B.monthStart] : []);
    const rf = (c.risk_free_rate || 0) / 100 / 12, mean = m.length ? m.reduce((s, x) => s + x, 0) / m.length : 0;
    const sd = m.length > 1
        ? Math.sqrt(m.reduce((s, x) => s + (x - mean) ** 2, 0) / (m.length - 1))
        : NA;
    const dd = m.length
        ? Math.sqrt(m.reduce((s, x) => s + Math.min(0, x - rf) ** 2, 0) / m.length)
        : NA;
    const bh = isNa(B.firstPrice)
        ? 0
        : ((lastClose - B.firstPrice) / B.firstPrice) * c.initial_capital;
    return {
        config: {
            title: c.title,
            shorttitle: c.shorttitle,
            overlay: c.overlay,
            initial_capital: c.initial_capital,
            currency: c.currency,
            default_qty_type: c.default_qty_type,
            default_qty_value: c.default_qty_value,
            commission_type: c.commission_type,
            commission_value: c.commission_value,
            pyramiding: c.pyramiding,
            slippage: c.slippage,
            margin_long: c.margin_long,
            margin_short: c.margin_short,
        },
        closed: B.closed.map(tr),
        open,
        netprofit: B.net,
        grossprofit: B.gp,
        grossloss: B.gl,
        openprofit: op,
        equity: c.initial_capital + B.net + op,
        max_drawdown: B.maxDD,
        max_runup: B.maxRU,
        max_dd_pct: B.maxDDpct,
        wins: B.wins,
        losses: B.losses,
        even: B.even,
        sharpe: sd > 0 ? (mean - rf) / sd : NA,
        sortino: dd > 0 ? (mean - rf) / dd : NA,
        bh,
        bh_pct: isNa(B.firstPrice)
            ? 0
            : ((lastClose - B.firstPrice) / B.firstPrice) * 100,
        cagr: NA,
        max_runup_pct: B.maxRUpct,
        position_size: posSize(B),
        max_held: B.held,
    };
}
module.exports = { F, V, CONST, config, newBroker, process, endBar, result };
