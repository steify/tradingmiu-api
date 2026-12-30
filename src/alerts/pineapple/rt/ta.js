/* gerado de steify/Pineapple (TypeScript) — não editar aqui, ver ORIGEM.md */
/* Pineapple Compiler — biblioteca ta.* com estado por ponto de chamada.
 * Cada chamada guarda o necessário das velas anteriores. A "virada" de vela é preguiçosa: na 1ª chamada de uma vela nova, o valor
 * final da vela anterior passa para o histórico. Isso dá o comportamento do Pine nos ticks ao vivo (a vela em formação é
 * recalculada a partir do estado da vela anterior) sem precisar de rotina de fechamento por chamada.
 * Os históricos longos (janelas) ficam num objeto compartilhado entre cópias do estado (não é copiado a cada tick). */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const { NA, isNa, nz, args, Unsupported } = require('./core');
const KEEP = 5000;
/* histórico das chamadas de um valor: h.c = valor desta vela; A.v = valores finais das velas anteriores (compartilhado) */
function track(st, key, v, bar) {
    let h = st[key];
    if (!h)
        h = st[key] = { b: -1, c: NA, A: { __noclone: true, v: [], last: -1 } };
    if (h.b !== bar) {
        if (h.b >= 0 && h.A.last < h.b) {
            h.A.v.push(h.c);
            h.A.last = h.b;
            if (h.A.v.length > KEEP + 500)
                h.A.v.splice(0, 500);
        }
        h.b = bar;
    }
    h.c = v;
    return h;
}
/* janela "sem na": como no TradingView, um na na entrada não entra na janela (a média segue com os últimos n valores válidos) */
function trackNN(st, key, v, bar) {
    let h = st[key];
    if (!h)
        h = st[key] = {
            b: -1,
            c: NA,
            ok: false,
            A: { __noclone: true, v: [], last: -1 },
        };
    if (h.b !== bar) {
        if (h.b >= 0 && h.ok && h.A.last < h.b) {
            h.A.v.push(h.c);
            h.A.last = h.b;
            if (h.A.v.length > KEEP + 500)
                h.A.v.splice(0, 500);
        }
        h.b = bar;
    }
    h.c = v;
    h.ok = !isNa(v);
    return h;
}
const nget = (h, k) => {
    if (h.ok) {
        if (k === 0)
            return h.c;
        k--;
    }
    return k < h.A.v.length ? h.A.v[h.A.v.length - 1 - k] : NA;
};
const ncnt = (h) => h.A.v.length + (h.ok ? 1 : 0);
const hget = (h, k) => k === 0 ? h.c : k <= h.A.v.length ? h.A.v[h.A.v.length - k] : NA;
/* valor da vela anterior de um estado escalar (média exponencial etc.) */
function prevOf(st, bar) {
    if (st.b !== bar) {
        st.p = st.cur;
        st.b = bar;
    }
    return st.p;
}
const cnt = (h) => h.A.v.length + 1;
const T = Object.create(null);
/* parâmetros de comprimento são inteiros no Pine: um valor fracionário (ex.: length/2) é truncado */
const INTP = new Set([
    'length',
    'leftbars',
    'rightbars',
    'occurrence',
    'diLength',
    'adxSmoothing',
    'atrPeriod',
    'fastlen',
    'slowlen',
    'siglen',
    'short_length',
    'long_length',
]);
const def = (name, names, fn) => {
    const ints = names.map((n) => INTP.has(n));
    T[name] = (R, st, pos, named) => {
        const a = args(pos, named, names);
        for (let i = 0; i < a.length; i++)
            if (ints[i] && typeof a[i] === 'number' && a[i] === a[i])
                a[i] = Math.trunc(a[i]);
        return fn(R, st, ...a);
    };
    T[name].params = names;
};
def('sma', ['source', 'length'], (R, st, src, n) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (ncnt(h) < n)
        return NA;
    let s = 0;
    for (let k = 0; k < n; k++)
        s += nget(h, k);
    return s / n;
});
function emaLike(R, st, src, n, alpha) {
    const p = prevOf(st, R.bi);
    if (isNa(src)) {
        st.cur = p;
        return NA;
    }
    let v;
    if (isNa(p))
        v = T.sma(R, cs2(st), [src, n]);
    else
        v = alpha * src + (1 - alpha) * p;
    /* o Pine trata na na entrada como "segue o anterior" só depois de iniciado: alpha*na → na */
    st.cur = v;
    return v;
}
const cs2 = (st) => st.seed || (st.seed = {});
def('ema', ['source', 'length'], (R, st, src, n) => emaLike(R, st, src, n, 2 / (n + 1)));
def('rma', ['source', 'length'], (R, st, src, n) => emaLike(R, st, src, n, 1 / n));
def('wma', ['source', 'length'], (R, st, src, n) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (ncnt(h) < n)
        return NA;
    let s = 0, w = 0;
    for (let k = 0; k < n; k++) {
        const wt = n - k;
        s += nget(h, k) * wt;
        w += wt;
    }
    return s / w;
});
def('vwma', ['source', 'length'], (R, st, src, n) => {
    const a = T.sma(R, st.a || (st.a = {}), [src * R.vol(), n]), b = T.sma(R, st.b2 || (st.b2 = {}), [R.vol(), n]);
    return a / b;
});
def('swma', ['source'], (R, st, src) => {
    const h = track(st, 'x', src, R.bi);
    return (hget(h, 3) / 6 +
        (hget(h, 2) * 2) / 6 +
        (hget(h, 1) * 2) / 6 +
        hget(h, 0) / 6);
});
def('hma', ['source', 'length'], (R, st, src, n) => {
    const a = T.wma(R, st.a || (st.a = {}), [src, Math.floor(n / 2)]), b = T.wma(R, st.b2 || (st.b2 = {}), [src, n]);
    return T.wma(R, st.c2 || (st.c2 = {}), [2 * a - b, Math.floor(Math.sqrt(n))]);
});
def('alma', ['series', 'length', 'offset', 'sigma', 'floor'], (R, st, src, n, off = 0.85, sigma = 6, fl = false) => {
    const h = track(st, 'x', src, R.bi);
    if (cnt(h) < n)
        return NA;
    const m = fl ? Math.floor(off * (n - 1)) : off * (n - 1), s = n / sigma;
    let norm = 0, sum = 0;
    for (let i = 0; i < n; i++) {
        const w = Math.exp(-((i - m) ** 2) / (2 * s * s));
        norm += w;
        sum += hget(h, n - 1 - i) * w;
    }
    return sum / norm;
});
def('rsi', ['source', 'length'], (R, st, src, n) => {
    const h = track(st, 'x', src, R.bi);
    const ch = hget(h, 0) - hget(h, 1);
    const u = T.rma(R, st.u || (st.u = {}), [Math.max(ch, 0), n]);
    const d = T.rma(R, st.d || (st.d = {}), [Math.max(-ch, 0), n]);
    if (isNa(ch))
        return NA;
    return d === 0 ? 100 : u === 0 ? 0 : 100 - 100 / (1 + u / d);
});
def('change', ['source', 'length'], (R, st, src, n = 1) => {
    const h = track(st, 'x', src, R.bi);
    if (typeof src === 'boolean')
        return src !== hget(h, n);
    return hget(h, 0) - hget(h, n);
});
def('mom', ['source', 'length'], (R, st, src, n) => T.change(R, st, [src, n]));
def('roc', ['source', 'length'], (R, st, src, n) => {
    const h = track(st, 'x', src, R.bi);
    const p = hget(h, n);
    return (100 * (src - p)) / p;
});
function crossCore(R, st, a, b) {
    const ha = track(st, 'a', a, R.bi), hb = track(st, 'b', b, R.bi);
    return [hget(ha, 1), hget(hb, 1)];
}
def('crossover', ['source1', 'source2'], (R, st, a, b) => {
    const [pa, pb] = crossCore(R, st, a, b);
    return a > b && pa <= pb;
});
def('crossunder', ['source1', 'source2'], (R, st, a, b) => {
    const [pa, pb] = crossCore(R, st, a, b);
    return a < b && pa >= pb;
});
def('cross', ['source1', 'source2'], (R, st, a, b) => {
    const [pa, pb] = crossCore(R, st, a, b);
    return a > b !== pa > pb && !isNa(pa) && !isNa(pb) && !isNa(a) && !isNa(b);
});
function extreme(R, st, src, n, hi, bars) {
    if (n === undefined) {
        n = src;
        src = hi ? R.price('high') : R.price('low');
    }
    const h = track(st, 'x', src, R.bi);
    if (cnt(h) < n)
        return NA;
    let best = NA, at = 0;
    for (let k = 0; k < n; k++) {
        const v = hget(h, k);
        if (isNa(v))
            continue;
        if (isNa(best) || (hi ? v > best : v < best)) {
            best = v;
            at = k;
        }
    }
    return bars ? -at : best;
}
def('highest', ['source', 'length'], (R, st, s, n) => extreme(R, st, s, n, true, false));
def('lowest', ['source', 'length'], (R, st, s, n) => extreme(R, st, s, n, false, false));
def('highestbars', ['source', 'length'], (R, st, s, n) => extreme(R, st, s, n, true, true));
def('lowestbars', ['source', 'length'], (R, st, s, n) => extreme(R, st, s, n, false, true));
def('max', ['source'], (R, st, s) => {
    const p = prevOf(st, R.bi);
    st.cur = isNa(p) ? s : isNa(s) ? p : Math.max(p, s);
    return st.cur;
});
def('min', ['source'], (R, st, s) => {
    const p = prevOf(st, R.bi);
    st.cur = isNa(p) ? s : isNa(s) ? p : Math.min(p, s);
    return st.cur;
});
def('cum', ['source'], (R, st, s) => {
    const p = prevOf(st, R.bi);
    st.cur = isNa(s) ? p : isNa(p) ? s : p + s;
    return st.cur;
});
def('stdev', ['source', 'length', 'biased'], (R, st, src, n, biased = true) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (ncnt(h) < n)
        return NA;
    let m = 0;
    for (let k = 0; k < n; k++)
        m += nget(h, k);
    m /= n;
    let s = 0;
    for (let k = 0; k < n; k++) {
        const d = nget(h, k) - m;
        s += d * d;
    }
    return Math.sqrt(s / (biased ? n : n - 1));
});
def('variance', ['source', 'length', 'biased'], (R, st, src, n, biased = true) => {
    const v = T.stdev(R, st, [src, n, biased]);
    return v * v;
});
def('dev', ['source', 'length'], (R, st, src, n) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (ncnt(h) < n)
        return NA;
    let m = 0;
    for (let k = 0; k < n; k++)
        m += nget(h, k);
    m /= n;
    let s = 0;
    for (let k = 0; k < n; k++)
        s += Math.abs(nget(h, k) - m);
    return s / n;
});
def('tr', ['handle_na'], (R, st, hna = false) => {
    const pc = R.priceHist('close', 1), hi = R.price('high'), lo = R.price('low');
    if (isNa(pc))
        return hna ? hi - lo : NA;
    return Math.max(hi - lo, Math.abs(hi - pc), Math.abs(lo - pc));
});
def('atr', ['length'], (R, st, n) => T.rma(R, st, [T.tr(R, {}, [true]), n]));
def('cci', ['source', 'length'], (R, st, src, n) => {
    const m = T.sma(R, st.m || (st.m = {}), [src, n]), d = T.dev(R, st.d || (st.d = {}), [src, n]);
    return (src - m) / (0.015 * d);
});
def('stoch', ['source', 'high', 'low', 'length'], (R, st, src, hi, lo, n) => {
    const H = T.highest(R, st.h || (st.h = {}), [hi, n]), L = T.lowest(R, st.l || (st.l = {}), [lo, n]);
    return (100 * (src - L)) / (H - L);
});
def('macd', ['source', 'fastlen', 'slowlen', 'siglen'], (R, st, src, f, s, g) => {
    const m = T.ema(R, st.f || (st.f = {}), [src, f]) -
        T.ema(R, st.s2 || (st.s2 = {}), [src, s]);
    const sig = T.ema(R, st.g || (st.g = {}), [m, g]);
    return [m, sig, m - sig];
});
def('bb', ['series', 'length', 'mult'], (R, st, src, n, k) => {
    const m = T.sma(R, st.m || (st.m = {}), [src, n]), d = k * T.stdev(R, st.d || (st.d = {}), [src, n]);
    return [m, m + d, m - d];
});
def('bbw', ['series', 'length', 'mult'], (R, st, src, n, k) => {
    const [m, u, l] = T.bb(R, st, [src, n, k]);
    return ((u - l) / m) * 100;
});
def('barssince', ['condition'], (R, st, c) => {
    const p = prevOf(st, R.bi);
    st.cur = c ? 0 : isNa(p) ? NA : p + 1;
    return st.cur;
});
def('valuewhen', ['condition', 'source', 'occurrence'], (R, st, c, src, occ = 0) => {
    /* guarda só os valores quando a condição foi verdadeira */
    if (!st.list)
        st.list = { __noclone: true, v: [], last: -1 };
    const L = st.list;
    const cur = c ? src : undefined;
    st.c0 = cur;
    if (st.bb !== R.bi) {
        if (st.bb !== undefined && L.last < st.bb && st.pc !== undefined) {
            L.v.push(st.pc);
            L.last = st.bb;
        }
        st.bb = R.bi;
    }
    st.pc = cur;
    const all = cur !== undefined ? 1 : 0;
    if (occ < all)
        return cur;
    const i = L.v.length - 1 - (occ - all);
    return i >= 0 ? L.v[i] : NA;
});
function pivot(R, st, src, l, r, hi) {
    if (r === undefined) {
        r = l;
        l = src;
        src = hi ? R.price('high') : R.price('low');
    }
    const h = track(st, 'x', src, R.bi);
    if (cnt(h) < l + r + 1)
        return NA;
    const c = hget(h, r);
    if (isNa(c))
        return NA;
    for (let k = 0; k <= l + r; k++) {
        if (k === r)
            continue;
        const v = hget(h, k);
        if (hi ? (k < r ? v >= c : v > c) : k < r ? v <= c : v < c)
            return NA;
    }
    return c;
}
def('pivothigh', ['source', 'leftbars', 'rightbars'], (R, st, s, l, r) => pivot(R, st, s, l === undefined ? l : Math.trunc(l), r === undefined ? r : Math.trunc(r), true));
def('pivotlow', ['source', 'leftbars', 'rightbars'], (R, st, s, l, r) => pivot(R, st, s, l === undefined ? l : Math.trunc(l), r === undefined ? r : Math.trunc(r), false));
def('rising', ['source', 'length'], (R, st, src, n) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (isNa(src))
        return false;
    for (let k = 1; k <= n; k++)
        if (!(src > nget(h, k)))
            return false;
    return true;
});
def('falling', ['source', 'length'], (R, st, src, n) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (isNa(src))
        return false;
    for (let k = 1; k <= n; k++)
        if (!(src < nget(h, k)))
            return false;
    return true;
});
def('wpr', ['length'], (R, st, n) => {
    const H = T.highest(R, st.h || (st.h = {}), [R.price('high'), n]), L = T.lowest(R, st.l || (st.l = {}), [R.price('low'), n]);
    return (100 * (R.price('close') - H)) / (H - L);
});
def('mfi', ['series', 'length'], (R, st, src, n) => {
    const h = track(st, 'x', src, R.bi), ch = hget(h, 0) - hget(h, 1), v = R.vol();
    const up = T.sum(R, st.u || (st.u = {}), [v * (ch <= 0 ? 0 : src), n]), dn = T.sum(R, st.d || (st.d = {}), [v * (ch >= 0 ? 0 : src), n]);
    return 100 - 100 / (1 + up / dn);
});
def('sum', ['source', 'length'], (R, st, src, n) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (ncnt(h) < n)
        return NA;
    let s = 0;
    for (let k = 0; k < n; k++)
        s += nget(h, k);
    return s;
});
def('cmo', ['series', 'length'], (R, st, src, n) => {
    const h = track(st, 'x', src, R.bi), m = hget(h, 0) - hget(h, 1);
    const s1 = T.sum(R, st.a || (st.a = {}), [m >= 0 ? m : 0, n]), s2 = T.sum(R, st.b2 || (st.b2 = {}), [m >= 0 ? 0 : -m, n]);
    return s1 + s2 === 0 ? NA : (100 * (s1 - s2)) / (s1 + s2);
});
def('tsi', ['source', 'short_length', 'long_length'], (R, st, src, s, l) => {
    const h = track(st, 'x', src, R.bi), m = hget(h, 0) - hget(h, 1);
    const ds = (x, k) => T.ema(R, st['e' + k + 'b'] || (st['e' + k + 'b'] = {}), [
        T.ema(R, st['e' + k + 'a'] || (st['e' + k + 'a'] = {}), [x, l]),
        s,
    ]);
    const a = ds(m, 1), b = ds(Math.abs(m), 2);
    return b === 0 ? NA : a / b;
});
/* 0.53.4: ta.cog — centro de gravidade, como na referência do Pine: −Σ src[i]·(i+1) / Σ src[i] */
def('cog', ['source', 'length'], (R, st, src, n) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (ncnt(h) < n)
        return NA;
    let num = 0, sum = 0;
    for (let i = 0; i < n; i++) {
        const p = nget(h, i);
        num += p * (i + 1);
        sum += p;
    }
    return sum === 0 ? NA : -num / sum;
});
def('linreg', ['source', 'length', 'offset'], (R, st, src, n, off = 0) => {
    const h = track(st, 'x', src, R.bi);
    if (cnt(h) < n)
        return NA;
    let sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (let i = 0; i < n; i++) {
        const y = hget(h, n - 1 - i);
        sx += i;
        sy += y;
        sxy += i * y;
        sxx += i * i;
    }
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx), icpt = sy / n - (slope * sx) / n;
    return icpt + slope * (n - 1 - off);
});
def('correlation', ['source1', 'source2', 'length'], (R, st, a, b, n) => {
    const ha = trackNN(st, 'a', isNa(b) ? NA : a, R.bi), hb = trackNN(st, 'b', isNa(a) ? NA : b, R.bi);
    if (ncnt(ha) < n)
        return NA;
    let ma = 0, mb = 0;
    for (let k = 0; k < n; k++) {
        ma += nget(ha, k);
        mb += nget(hb, k);
    }
    ma /= n;
    mb /= n;
    let c = 0, va = 0, vb = 0;
    for (let k = 0; k < n; k++) {
        const x = nget(ha, k) - ma, y = nget(hb, k) - mb;
        c += x * y;
        va += x * x;
        vb += y * y;
    }
    return c / Math.sqrt(va * vb);
});
def('percentrank', ['source', 'length'], (R, st, src, n) => {
    const h = track(st, 'x', src, R.bi);
    if (cnt(h) < n + 1)
        return NA;
    let c = 0;
    if (isNa(src))
        return NA;
    for (let k = 1; k <= n; k++) {
        if (isNa(hget(h, k)))
            return NA;
        if (hget(h, k) <= src)
            c++;
    }
    return (100 * c) / n;
});
def('median', ['source', 'length'], (R, st, src, n) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (ncnt(h) < n)
        return NA;
    const a = [];
    for (let k = 0; k < n; k++)
        a.push(nget(h, k));
    a.sort((x, y) => x - y);
    return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
});
def('dmi', ['diLength', 'adxSmoothing'], (R, st, di, adxS) => {
    const hh = track(st, 'h', R.price('high'), R.bi), hl = track(st, 'l', R.price('low'), R.bi);
    const up = hget(hh, 0) - hget(hh, 1), dn = -(hget(hl, 0) - hget(hl, 1));
    const plusDM = isNa(up) ? NA : up > dn && up > 0 ? up : 0, minusDM = isNa(dn) ? NA : dn > up && dn > 0 ? dn : 0;
    const trur = T.rma(R, st.t || (st.t = {}), [T.tr(R, {}, [false]), di]);
    const plus = (100 * T.rma(R, st.p || (st.p = {}), [plusDM, di])) / trur, minus = (100 * T.rma(R, st.m || (st.m = {}), [minusDM, di])) / trur;
    const sum = plus + minus;
    const adx = 100 *
        T.rma(R, st.a || (st.a = {}), [
            Math.abs(plus - minus) / (sum === 0 ? 1 : sum),
            adxS,
        ]);
    return [plus, minus, adx];
});
def('supertrend', ['factor', 'atrPeriod'], (R, st, factor, per) => {
    /* equivalente em Pine do manual (ta.supertrend) */
    const src = (R.price('high') + R.price('low')) / 2, atr = T.atr(R, st.a || (st.a = {}), [per]);
    let up = src + factor * atr, lo = src - factor * atr;
    const p = prevOf(st, R.bi) || { lo: NA, up: NA, st: NA, atr: NA }, pc = R.priceHist('close', 1), c = R.price('close');
    const plo = nz(p.lo), pup = nz(p.up);
    lo = lo > plo || pc < plo ? lo : plo;
    up = up < pup || pc > pup ? up : pup;
    let dir;
    if (isNa(p.atr))
        dir = 1;
    else if (p.st === p.up)
        dir = c > up ? -1 : 1;
    else
        dir = c < lo ? 1 : -1;
    const sv = dir === -1 ? lo : up;
    st.cur = { lo, up, st: sv, atr };
    return [sv, dir];
});
/* ta.pivot_point_levels(tipo, âncora, developing): [P, R1, S1, R2, S2, R3, S3, R4, S4, R5, S5] do período anterior (ou do atual, se developing) */
function pivotLevels(type, H, L, C, O, Ocur) {
    const r = H - L, out = new Array(11).fill(NA);
    const t = String(type || 'Traditional');
    if (t === 'Traditional' ||
        t === 'Classic' ||
        t === 'Fibonacci' ||
        t === 'Camarilla') {
        const P = (H + L + C) / 3;
        out[0] = P;
        if (t === 'Traditional') {
            out[1] = 2 * P - L;
            out[2] = 2 * P - H;
            out[3] = P + r;
            out[4] = P - r;
            out[5] = 2 * P + (H - 2 * L);
            out[6] = 2 * P - (2 * H - L);
            out[7] = 3 * P + (H - 3 * L);
            out[8] = 3 * P - (3 * H - L);
            out[9] = 4 * P + (H - 4 * L);
            out[10] = 4 * P - (4 * H - L);
        }
        else if (t === 'Classic') {
            out[1] = 2 * P - L;
            out[2] = 2 * P - H;
            out[3] = P + r;
            out[4] = P - r;
            out[5] = P + 2 * r;
            out[6] = P - 2 * r;
            out[7] = P + 3 * r;
            out[8] = P - 3 * r;
        }
        else if (t === 'Fibonacci') {
            out[1] = P + 0.382 * r;
            out[2] = P - 0.382 * r;
            out[3] = P + 0.618 * r;
            out[4] = P - 0.618 * r;
            out[5] = P + r;
            out[6] = P - r;
        }
        else {
            out[1] = C + (1.1 * r) / 12;
            out[2] = C - (1.1 * r) / 12;
            out[3] = C + (1.1 * r) / 6;
            out[4] = C - (1.1 * r) / 6;
            out[5] = C + (1.1 * r) / 4;
            out[6] = C - (1.1 * r) / 4;
            out[7] = C + (1.1 * r) / 2;
            out[8] = C - (1.1 * r) / 2;
            out[9] = (H / L) * C;
            out[10] = C - (out[9] - C);
        }
    }
    else if (t === 'Woodie') {
        const P = (H + L + 2 * Ocur) / 4;
        out[0] = P;
        out[1] = 2 * P - L;
        out[2] = 2 * P - H;
        out[3] = P + r;
        out[4] = P - r;
        out[5] = H + 2 * (P - L);
        out[6] = L - 2 * (H - P);
        out[7] = out[5] + r;
        out[8] = out[6] - r;
    }
    else if (t === 'DM') {
        const X = C < O ? H + 2 * L + C : C > O ? 2 * H + L + C : H + L + 2 * C;
        out[0] = X / 4;
        out[1] = X / 2 - L;
        out[2] = X / 2 - H;
    }
    return out;
}
def('pivot_point_levels', ['type', 'anchor', 'developing'], (R, st, type, anchor, dev = false) => {
    const b = {
        o: R.price('open'),
        h: R.price('high'),
        l: R.price('low'),
        c: R.price('close'),
    };
    const p = prevOf(st, R.bi) || { cur: null, prev: null };
    let cur = p.cur, prev = p.prev;
    if (anchor === true || !cur) {
        if (anchor === true && cur)
            prev = cur;
        cur = { o: b.o, h: b.h, l: b.l, c: b.c };
    }
    else
        cur = {
            o: cur.o,
            h: Math.max(cur.h, b.h),
            l: Math.min(cur.l, b.l),
            c: b.c,
        };
    st.cur = { cur, prev };
    const src = dev === true ? cur : prev;
    if (!src)
        return new Array(11).fill(NA);
    return pivotLevels(type, src.h, src.l, src.c, src.o, cur.o);
});
def('kc', ['series', 'length', 'mult', 'useTrueRange'], (R, st, src, n, mult, useTR = true) => {
    const m = T.ema(R, st.m || (st.m = {}), [src, n]);
    const rng = useTR ? T.tr(R, {}, [true]) : R.price('high') - R.price('low');
    const r = T.ema(R, st.r || (st.r = {}), [rng, n]);
    return [m, m + r * mult, m - r * mult];
});
def('kcw', ['series', 'length', 'mult', 'useTrueRange'], (R, st, src, n, mult, useTR = true) => {
    const [m, u, l] = T.kc(R, st, [src, n, mult, useTR]);
    return (u - l) / m;
});
/* janela de n valores válidos (sem na) */
const windowOf = (R, st, src, n) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (ncnt(h) < n)
        return null;
    return Array.from({ length: n }, (_, k) => nget(h, k));
};
def('range', ['source', 'length'], (R, st, src, n) => {
    const w = windowOf(R, st, src, n);
    return w ? Math.max(...w) - Math.min(...w) : NA;
});
/* valor mais frequente da janela; empate → o menor */
def('mode', ['source', 'length'], (R, st, src, n) => {
    const w = windowOf(R, st, src, n);
    if (!w)
        return NA;
    const c = new Map();
    for (const x of w)
        c.set(x, (c.get(x) || 0) + 1);
    return [...c].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
});
def('vwap', ['source', 'anchor', 'stdev_mult'], (R, st, src, anchor, mult) => {
    /* âncora padrão: virada do dia (sessão 24x7 em UTC) */
    const isNew = anchor === undefined ? R.newDay() : !!anchor;
    const p = prevOf(st, R.bi) || { pv: 0, v: 0, p2: 0 };
    const v = R.vol();
    const cur = isNew
        ? { pv: src * v, v, p2: src * src * v }
        : { pv: p.pv + src * v, v: p.v + v, p2: p.p2 + src * src * v };
    st.cur = cur;
    const vw = cur.pv / cur.v;
    if (mult === undefined)
        return vw;
    /* com stdev_mult: [vwap, banda de cima, banda de baixo] (desvio padrão ponderado pelo volume desde a âncora) */
    const sd = Math.sqrt(Math.max(0, cur.p2 / cur.v - vw * vw));
    return [vw, vw + sd * mult, vw - sd * mult];
});
def('percentile_nearest_rank', ['source', 'length', 'percentage'], (R, st, src, n, p) => {
    const h = trackNN(st, 'x', src, R.bi);
    if (ncnt(h) < n)
        return NA;
    const a = [];
    for (let k = 0; k < n; k++)
        a.push(nget(h, k));
    a.sort((x, y) => x - y);
    return a[Math.max(0, Math.ceil((p / 100) * n) - 1)];
});
def('percentile_linear_interpolation', ['source', 'length', 'percentage'], (R, st, src, n, p) => {
    const h = track(st, 'x', src, R.bi);
    if (cnt(h) < n)
        return NA;
    const a = [];
    for (let k = 0; k < n; k++)
        a.push(hget(h, k));
    if (a.some(isNa))
        return NA;
    a.sort((x, y) => x - y);
    const r = (p / 100) * (n - 1), i = Math.floor(r);
    return a[i] + (a[Math.min(i + 1, n - 1)] - a[i]) * (r - i);
});
def('rci', ['source', 'length'], (R, st, src, n) => {
    /* correlação de postos de Spearman entre tempo e preço (empates com posto médio) */
    const h = trackNN(st, 'x', src, R.bi);
    if (ncnt(h) < n)
        return NA;
    const v = [];
    for (let k = 0; k < n; k++)
        v.push(nget(h, k));
    const rank = v.map((x) => {
        let less = 0, eq = 0;
        for (const y of v) {
            if (y > x)
                less++;
            else if (y === x)
                eq++;
        }
        return less + (eq + 1) / 2;
    });
    let d = 0;
    for (let k = 0; k < n; k++)
        d += (k + 1 - rank[k]) ** 2;
    return (1 - (6 * d) / (n * (n * n - 1))) * 100;
});
def('sar', ['start', 'inc', 'max'], (R, st, start, inc, max) => {
    /* equivalente em Pine do manual (ta.sar), passo a passo */
    const p = prevOf(st, R.bi) || { r: NA, mm: NA, af: NA, below: false, n: 0 };
    const hi = R.price('high'), lo = R.price('low'), c = R.price('close');
    const n = p.n + 1; /* velas já vistas (bar_index do manual = n − 1) */
    let { r, mm, af, below } = p, first = false;
    if (n === 2) {
        const pc = R.priceHist('close', 1);
        if (c > pc) {
            below = true;
            mm = hi;
            r = R.priceHist('low', 1);
        }
        else {
            below = false;
            mm = lo;
            r = R.priceHist('high', 1);
        }
        first = true;
        af = start;
    }
    r = r + af * (mm - r);
    if (below) {
        if (r > lo) {
            first = true;
            below = false;
            r = Math.max(hi, mm);
            mm = lo;
            af = start;
        }
    }
    else if (r < hi) {
        first = true;
        below = true;
        r = Math.min(lo, mm);
        mm = hi;
        af = start;
    }
    if (!first) {
        if (below) {
            if (hi > mm) {
                mm = hi;
                af = Math.min(af + inc, max);
            }
        }
        else if (lo < mm) {
            mm = lo;
            af = Math.min(af + inc, max);
        }
    }
    if (below) {
        r = Math.min(r, R.priceHist('low', 1));
        if (n > 2)
            r = Math.min(r, R.priceHist('low', 2));
    }
    else {
        r = Math.max(r, R.priceHist('high', 1));
        if (n > 2)
            r = Math.max(r, R.priceHist('high', 2));
    }
    st.cur = { r, mm, af, below, n };
    return r;
});
module.exports = { T, track, hget, prevOf, Unsupported };
