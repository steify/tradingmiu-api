/* gerado de steify/Pineapple (TypeScript) — não editar aqui, ver ORIGEM.md */
/* Pineapple Compiler — funções e variáveis embutidas (exceto ta.*): math, str, array, map, color, input, plot, alert, desenhos, syminfo…
 * F[nome](R, st, pos, named) → valor.  V(R, nome) → variável embutida (barstate.islast, color.red, syminfo.mintick…). */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const { NA, isNa, args, sliceView, numToStr, numFormat, Unsupported, PineRuntimeError, } = require('./core');
const { T } = require('./ta');
const TM = require('./time');
const F = Object.create(null);
const def = (name, names, fn) => {
    F[name] = (R, st, pos, named) => fn(R, st, ...args(pos, named, names));
};
for (const k of Object.keys(T))
    F['ta.' + k] = T[k];
/* ---------- math ---------- */
const m1 = (n, f) => def('math.' + n, ['x'], (R, st, x) => f(x));
m1('abs', Math.abs);
m1('ceil', Math.ceil);
m1('floor', Math.floor);
m1('sqrt', Math.sqrt);
m1('exp', Math.exp);
m1('log', Math.log);
m1('log10', Math.log10);
m1('sin', Math.sin);
m1('cos', Math.cos);
m1('tan', Math.tan);
m1('asin', Math.asin);
m1('acos', Math.acos);
m1('atan', Math.atan);
m1('sign', Math.sign);
m1('todegrees', (x) => (x * 180) / Math.PI);
m1('toradians', (x) => (x * Math.PI) / 180);
def('math.round', ['number', 'precision'], (R, st, x, p) => {
    if (isNa(x))
        return NA;
    if (p === undefined)
        return Math.sign(x) * Math.round(Math.abs(x));
    const f = 10 ** p;
    return (Math.sign(x) * Math.round(Math.abs(x) * f)) / f;
});
def('math.pow', ['base', 'exponent'], (R, st, a, b) => a ** b);
F['math.max'] = (R, st, pos) => (pos.some(isNa) ? NA : Math.max(...pos));
F['math.min'] = (R, st, pos) => (pos.some(isNa) ? NA : Math.min(...pos));
F['math.avg'] = (R, st, pos) => pos.reduce((a, b) => a + b, 0) / pos.length;
def('math.sum', ['source', 'length'], (R, st, s, n) => T.sum(R, st, [s, n]));
def('math.round_to_mintick', ['number'], (R, st, x) => {
    const mt = R.syminfo.mintick;
    return Math.round(x / mt) * mt;
});
/* com semente: sequência repetível por ponto de chamada (mulberry32) */
def('math.random', ['min', 'max', 'seed'], (R, st, a = 0, b = 1, seed) => {
    if (seed === undefined || isNa(seed))
        return a + Math.random() * (b - a);
    if (st.rnd === undefined)
        st.rnd = seed | 0;
    st.rnd = (st.rnd + 0x6d2b79f5) | 0;
    let t = Math.imul(st.rnd ^ (st.rnd >>> 15), 1 | st.rnd);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return a + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (b - a);
});
def('nz', ['source', 'replacement'], (R, st, x, y) => isNa(x) ? (y === undefined ? (typeof x === 'boolean' ? false : 0) : y) : x);
def('na', ['x'], (R, st, x) => isNa(x));
def('fixnan', ['source'], (R, st, x) => {
    if (!isNa(x)) {
        st.last = x;
        return x;
    }
    return st.last === undefined ? NA : st.last;
});
def('int', ['x'], (R, st, x) => (isNa(x) ? NA : Math.trunc(x)));
def('float', ['x'], (R, st, x) => x);
def('bool', ['x'], (R, st, x) => (isNa(x) ? false : !!x));
def('string', ['x'], (R, st, x) => x);
def('color', ['x'], (R, st, x) => x);
def('max_bars_back', ['var', 'num'], () => undefined);
/* conversões de tipo de objeto: line(na), label(x)… */
for (const k of ['line', 'label', 'box', 'table', 'linefill', 'polyline'])
    def(k, ['x'], (R, st, x) => x);
/* ---------- str ---------- */
/* valor como texto: listas "[1, 2]", matrizes (uma linha por linha) e membros de enum (pelo título) */
const toText = (R, v, f = undefined) => {
    if (Array.isArray(v))
        return '[' + v.map((x) => toText(R, x, f)).join(', ') + ']';
    if (v && v.__mat)
        return v.d.map((x) => toText(R, x, f)).join('\n');
    if (typeof v === 'string')
        return enumTitle(R, v) ?? v;
    if (f === undefined || typeof v !== 'number')
        return numToStr(v);
    if (f === 'mintick' || f === 'format.mintick')
        return numFormat(v, mintickFmt(R.syminfo.mintick));
    return numFormat(v, f);
};
const enumTitle = (R, v) => {
    const i = v.lastIndexOf('.'), E = i > 0 && R.run && R.run.prog.enums && R.run.prog.enums[v.slice(0, i)];
    const m = E && E.find((x) => x.name === v.slice(i + 1));
    return m ? (m.title ?? m.name) : undefined;
};
def('str.tostring', ['value', 'format'], (R, st, v, f) => toText(R, v, f));
const mintickFmt = (mt) => {
    const d = Math.max(0, Math.round(-Math.log10(mt)));
    return d ? '0.' + '0'.repeat(d) : '0';
};
def('str.tonumber', ['string'], (R, st, s) => {
    if (typeof s !== 'string')
        return NA;
    const t = s.trim();
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t))
        return NA;
    return Number(t);
});
def('str.length', ['string'], (R, st, s) => (isNa(s) ? NA : s.length));
def('str.contains', ['source', 'str'], (R, st, s, x) => !isNa(s) && s.includes(x));
def('str.startswith', ['source', 'str'], (R, st, s, x) => !isNa(s) && s.startsWith(x));
def('str.endswith', ['source', 'str'], (R, st, s, x) => !isNa(s) && s.endsWith(x));
def('str.pos', ['source', 'str'], (R, st, s, x) => {
    const i = s.indexOf(x);
    return i < 0 ? NA : i;
});
def('str.lower', ['source'], (R, st, s) => s.toLowerCase());
def('str.upper', ['source'], (R, st, s) => s.toUpperCase());
def('str.trim', ['source'], (R, st, s) => s.trim());
def('str.repeat', ['source', 'repeat', 'separator'], (R, st, s, n, sep = '') => {
    if (!(n >= 0) || n * (s.length + sep.length) > 1e6)
        throw new PineRuntimeError('String is too long.');
    return Array(n).fill(s).join(sep);
});
def('str.substring', ['source', 'begin_pos', 'end_pos'], (R, st, s, a, b) => s.substring(a, b));
def('str.replace', ['source', 'target', 'replacement', 'occurrence'], (R, st, s, t, r, occ = 0) => {
    if (isNa(s))
        return s;
    let i = -1;
    for (let k = 0; k <= occ; k++) {
        i = s.indexOf(t, i + 1);
        if (i < 0)
            return s;
    }
    return s.slice(0, i) + r + s.slice(i + t.length);
});
def('str.replace_all', ['source', 'target', 'replacement'], (R, st, s, t, r) => isNa(s) ? s : s.split(t).join(r));
def('str.split', ['string', 'separator'], (R, st, s, sep) => sep === '' ? [...s] : s.split(sep));
/* expressão regular do usuário: fora do servidor (risco de travar o processo com padrões patológicos) */
def('str.match', ['source', 'regex'], (R, st, s, re) => {
    if (R.untrusted)
        throw new Unsupported('str.match no servidor');
    const m = new RegExp(re).exec(s);
    return m ? m[0] : '';
});
/* {i}, {i,number,…}, {i,date,…}, {i,time,…}; texto entre aspas simples é literal e '' é uma aspa */
const fmtArg = (R, v, type, style) => {
    if (Array.isArray(v))
        return '[' + v.map((x) => fmtArg(R, x, type, style)).join(', ') + ']';
    if (typeof v !== 'number')
        return toText(R, v);
    if (isNa(v))
        return 'NaN';
    if (type === 'date')
        return TM.formatTime(v, style || 'MMM d, y', 'UTC');
    if (type === 'time')
        return TM.formatTime(v, style || 'h:mm:ss a', 'UTC');
    if (!style)
        return numFormat(v, '#,###.###');
    if (style === 'integer')
        return numFormat(v, '#,###');
    if (style === 'percent')
        return numFormat(v * 100, '#,###') + '%';
    if (style === 'currency')
        return (v < 0 ? '-$' : '$') + numFormat(Math.abs(v), '#,##0.00');
    return numFormat(v, style);
};
const strFormat = (R, fmt, vals) => {
    const s = String(fmt);
    let out = '', i = 0;
    while (i < s.length) {
        const c = s[i];
        if (c === "'") {
            if (s[i + 1] === "'") {
                out += "'";
                i += 2;
                continue;
            }
            const j = s.indexOf("'", i + 1);
            out += s.slice(i + 1, j < 0 ? s.length : j);
            i = j < 0 ? s.length : j + 1;
            continue;
        }
        if (c === '{') {
            const j = s.indexOf('}', i), m = j > 0 &&
                /^\{\s*(\d+)\s*(?:,\s*(number|date|time)\s*(?:,\s*([\s\S]*?)\s*)?)?\}$/.exec(s.slice(i, j + 1));
            if (m) {
                out += +m[1] < vals.length ? fmtArg(R, vals[+m[1]], m[2], m[3]) : m[0];
                i = j + 1;
                continue;
            }
        }
        out += c;
        i++;
    }
    return out;
};
F['str.format'] = (R, st, pos, named) => {
    const p = named && 'formatString' in named ? [named.formatString, ...pos] : pos;
    return strFormat(R, p[0], p.slice(1));
};
def('str.format_time', ['time', 'format', 'timezone'], (R, st, t, f = "yyyy-MM-dd'T'HH:mm:ssZ", tz = 'UTC') => TM.formatTime(t, f, tz));
/* ---------- color ---------- */
const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
const parseC = (c) => {
    if (isNa(c))
        return null;
    const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c);
    if (!m)
        return null;
    const n = parseInt(m[1], 16);
    return {
        r: n >> 16,
        g: (n >> 8) & 255,
        b: n & 255,
        a: m[2] ? parseInt(m[2], 16) : 255,
    };
};
const mkC = (r, g, b, transp) => '#' +
    hex2(r) +
    hex2(g) +
    hex2(b) +
    (transp ? hex2((255 * (100 - transp)) / 100) : '');
def('color.new', ['color', 'transp'], (R, st, c, t) => {
    const x = parseC(c);
    return x ? mkC(x.r, x.g, x.b, t) : NA;
});
def('color.rgb', ['red', 'green', 'blue', 'transp'], (R, st, r, g, b, t = 0) => mkC(r, g, b, t));
def('color.r', ['color'], (R, st, c) => parseC(c)?.r ?? NA);
def('color.g', ['color'], (R, st, c) => parseC(c)?.g ?? NA);
def('color.b', ['color'], (R, st, c) => parseC(c)?.b ?? NA);
def('color.t', ['color'], (R, st, c) => {
    const x = parseC(c);
    return x ? Math.round(100 * (1 - x.a / 255)) : NA;
});
def('color.from_gradient', ['value', 'bottom_value', 'top_value', 'bottom_color', 'top_color'], (R, st, v, lo, hi, cl, ch) => {
    const a = parseC(cl), b = parseC(ch);
    if (!a || !b || isNa(v))
        return NA;
    const f = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
    const mix = (x, y) => x + (y - x) * f;
    return mkC(mix(a.r, b.r), mix(a.g, b.g), mix(a.b, b.b), 100 * (1 - mix(a.a, b.a) / 255));
});
const COLORS = {
    aqua: '#00BCD4',
    black: '#363A45',
    blue: '#2962FF',
    fuchsia: '#E040FB',
    gray: '#787B86',
    green: '#4CAF50',
    lime: '#00E676',
    maroon: '#880E4F',
    navy: '#311B92',
    olive: '#808000',
    orange: '#FF9800',
    purple: '#9C27B0',
    red: '#F23645',
    silver: '#B2B5BE',
    teal: '#089981',
    white: '#FFFFFF',
    yellow: '#FDD835',
};
const COLORS_V5 = { red: '#FF5252', teal: '#00897B', yellow: '#FFEB3B' };
/* ---------- array ---------- */
const MAXA = 100000;
const cap = (a) => {
    if (a.length > MAXA)
        throw new PineRuntimeError(`Array is too large. Maximum size is ${MAXA}.`);
    return a;
};
const arrNew = (n = 0, v = NA) => {
    if (isNa(n))
        n = 0;
    if (!(n >= 0) || n > MAXA)
        throw new PineRuntimeError(`Array is too large. Maximum size is ${MAXA}.`);
    return Array.from({ length: n }, () => v);
};
for (const t of [
    '',
    '_float',
    '_int',
    '_bool',
    '_string',
    '_color',
    '_line',
    '_label',
    '_box',
    '_table',
    '_linefill',
])
    def('array.new' + t, ['size', 'initial_value'], (R, st, n, v) => arrNew(n, v === undefined ? (t === '_bool' ? false : NA) : v));
const A = (n, names, f) => def('array.' + n, names, f);
A('from', [], () => []);
F['array.from'] = (R, st, pos) => pos.slice();
A('size', ['id'], (R, st, a) => (a ? a.length : NA));
const at = (a, i, end = a.length) => {
    const k = i < 0 ? i + a.length : i;
    if (!(k >= 0 && k < end))
        throw new PineRuntimeError(`Index ${i} is out of bounds. Array size is ${a.length}.`);
    return Math.trunc(k);
};
const filled = (a, fn) => {
    if (!a.length)
        throw new PineRuntimeError(`Cannot use ${fn}() if array is empty.`);
};
A('get', ['id', 'index'], (R, st, a, i) => a[at(a, i)]);
A('set', ['id', 'index', 'value'], (R, st, a, i, v) => {
    a[at(a, i)] = v;
});
A('push', ['id', 'value'], (R, st, a, v) => {
    a.push(v);
    cap(a);
});
A('pop', ['id'], (R, st, a) => {
    filled(a, 'array.pop');
    return a.pop();
});
A('shift', ['id'], (R, st, a) => {
    filled(a, 'array.shift');
    return a.shift();
});
A('unshift', ['id', 'value'], (R, st, a, v) => {
    a.unshift(v);
    cap(a);
});
A('insert', ['id', 'index', 'value'], (R, st, a, i, v) => {
    a.splice(at(a, i, a.length + 1), 0, v);
    cap(a);
});
A('remove', ['id', 'index'], (R, st, a, i) => a.splice(at(a, i), 1)[0]);
A('clear', ['id'], (R, st, a) => {
    a.length = 0;
});
A('first', ['id'], (R, st, a) => {
    filled(a, 'array.first');
    return a[0];
});
A('last', ['id'], (R, st, a) => {
    filled(a, 'array.last');
    return a[a.length - 1];
});
A('copy', ['id'], (R, st, a) => a.slice());
A('slice', ['id', 'index_from', 'index_to'], (R, st, a, f, t = a.length) => {
    if (!(f < t))
        throw new PineRuntimeError("Index 'from' should be less than index 'to'.");
    if (!(f >= 0 && t <= a.length))
        throw new PineRuntimeError(`Slice is out of bounds of the parent array. Array size is ${a.length}.`);
    return sliceView(a, Math.trunc(f), Math.trunc(t));
});
A('concat', ['id1', 'id2'], (R, st, a, b) => {
    for (const x of b)
        a.push(x);
    return cap(a);
});
A('reverse', ['id'], (R, st, a) => {
    a.reverse();
});
A('includes', ['id', 'value'], (R, st, a, v) => a.includes(v));
A('indexof', ['id', 'value'], (R, st, a, v) => a.indexOf(v));
A('lastindexof', ['id', 'value'], (R, st, a, v) => a.lastIndexOf(v));
A('fill', ['id', 'value', 'index_from', 'index_to'], (R, st, a, v, f = 0, t = a.length) => {
    a.fill(v, f, t);
});
A('join', ['id', 'separator'], (R, st, a, s = '') => a.map((x) => (typeof x === 'number' ? numToStr(x) : String(x))).join(s));
/* fatia lida direto da lista original (bem mais rápido do que pela janela) */
const raw = (a) => {
    const w = a.__slice;
    return w ? raw(w.of).slice(w.from, w.from + a.length) : a;
};
const nums = (a) => raw(a).filter((x) => !isNa(x));
A('sum', ['id'], (R, st, a) => nums(a).reduce((x, y) => x + y, 0));
A('avg', ['id'], (R, st, a) => {
    const n = nums(a);
    return n.length ? n.reduce((x, y) => x + y, 0) / n.length : NA;
});
A('max', ['id', 'nth'], (R, st, a, k = 0) => {
    const n = nums(a).sort((x, y) => y - x);
    return n.length > k ? n[k] : NA;
});
A('min', ['id', 'nth'], (R, st, a, k = 0) => {
    const n = nums(a).sort((x, y) => x - y);
    return n.length > k ? n[k] : NA;
});
A('range', ['id'], (R, st, a) => {
    const n = nums(a);
    return n.length ? Math.max(...n) - Math.min(...n) : NA;
});
A('stdev', ['id', 'biased'], (R, st, a, b = true) => {
    const n = nums(a);
    const m = n.reduce((x, y) => x + y, 0) / n.length;
    return Math.sqrt(n.reduce((s, x) => s + (x - m) ** 2, 0) / (b ? n.length : n.length - 1));
});
A('median', ['id'], (R, st, a) => {
    const n = nums(a).sort((x, y) => x - y);
    const k = n.length;
    return k ? (k % 2 ? n[(k - 1) / 2] : (n[k / 2 - 1] + n[k / 2]) / 2) : NA;
});
/* na (e texto vazio) vai para o fim na ordem crescente e para o começo na decrescente */
const cmpOf = (R, a, o, field) => {
    const d = o === 'order.descending' ? -1 : 1;
    const x0 = a.find((x) => x && typeof x === 'object');
    const key = x0 === undefined
        ? (x) => x
        : (x) => x[typeof field === 'string' ? field : Object.keys(x0)[field || 0]];
    const empty = (v) => isNa(v) || v === '' || v === undefined;
    return (p, q) => {
        const x = key(p), y = key(q), ex = empty(x), ey = empty(y);
        if (ex || ey)
            return ex === ey ? 0 : ex ? d : -d;
        return x < y ? -d : x > y ? d : 0;
    };
};
A('sort', ['id', 'order', 'sort_field'], (R, st, a, o = 'order.ascending', field) => {
    const b = raw(a)
        .slice()
        .sort(cmpOf(R, a, o, field));
    for (let i = 0; i < b.length; i++)
        a[i] = b[i];
});
A('sort_indices', ['id', 'order', 'sort_field'], (R, st, a, o = 'order.ascending', field) => {
    const c = cmpOf(R, a, o, field), b = raw(a);
    return b.map((v, i) => i).sort((i, j) => c(b[i], b[j]));
});
const mean = (n) => n.reduce((x, y) => x + y, 0) / n.length;
A('abs', ['id'], (R, st, a) => raw(a).map((x) => Math.abs(x)));
A('mode', ['id'], (R, st, a) => modeOf(nums(a)));
A('variance', ['id', 'biased'], (R, st, a, b = true) => {
    const n = nums(a), m = mean(n);
    return (n.reduce((s, x) => s + (x - m) ** 2, 0) / (b ? n.length : n.length - 1));
});
A('covariance', ['id1', 'id2', 'biased'], (R, st, a, b, biased = true) => {
    const x = [], y = [], p = raw(a), q = raw(b);
    for (let i = 0; i < Math.min(p.length, q.length); i++)
        if (!isNa(p[i]) && !isNa(q[i])) {
            x.push(p[i]);
            y.push(q[i]);
        }
    const mx = mean(x), my = mean(y);
    return (x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) /
        (biased ? x.length : x.length - 1));
});
A('standardize', ['id'], (R, st, a) => {
    const n = nums(a), m = mean(n), sd = Math.sqrt(n.reduce((s, x) => s + (x - m) ** 2, 0) / n.length);
    return raw(a).map((x) => (sd === 0 ? 0 : (x - m) / sd));
});
/* mais frequente; empate → o menor */
const modeOf = (list) => {
    const c = new Map();
    for (const x of list)
        c.set(x, (c.get(x) || 0) + 1);
    let best = NA, n = 0;
    for (const [x, k] of c)
        if (k > n || (k === n && x < best)) {
            n = k;
            best = x;
        }
    return best;
};
A('every', ['id'], (R, st, a) => a.every(Boolean));
A('some', ['id'], (R, st, a) => a.some(Boolean));
A('percentrank', ['id', 'index'], (R, st, a, i) => (100 * a.filter((x) => x <= a[i]).length - 100) / (a.length - 1));
A('binary_search', ['id', 'val'], (R, st, a, v) => a.indexOf(v));
A('binary_search_leftmost', ['id', 'val'], (R, st, a, v) => {
    let lo = 0, hi = a.length;
    while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (a[m] < v)
            lo = m + 1;
        else
            hi = m;
    }
    return a[lo] === v ? lo : lo - 1;
});
A('binary_search_rightmost', ['id', 'val'], (R, st, a, v) => {
    let lo = 0, hi = a.length;
    while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (a[m] <= v)
            lo = m + 1;
        else
            hi = m;
    }
    return a[lo - 1] === v ? lo - 1 : lo;
});
A('percentile_nearest_rank', ['id', 'percentage'], (R, st, a, p) => {
    const n = nums(a).sort((x, y) => x - y);
    if (!n.length)
        return NA;
    return n[Math.max(0, Math.ceil((p / 100) * n.length) - 1)];
});
A('percentile_linear_interpolation', ['id', 'percentage'], (R, st, a, p) => {
    const n = nums(a).sort((x, y) => x - y);
    if (!n.length)
        return NA;
    const r = (p / 100) * (n.length - 1), i = Math.floor(r);
    return n[i] + (n[Math.min(i + 1, n.length - 1)] - n[i]) * (r - i);
});
/* ---------- map ---------- */
def('map.new', [], () => new Map());
const M = (n, names, f) => def('map.' + n, names, f);
M('put', ['id', 'key', 'value'], (R, st, m, k, v) => {
    const o = m.get(k);
    m.set(k, v);
    if (m.size > 50000)
        throw new PineRuntimeError('Map is too large. Maximum size is 50000.');
    return o === undefined ? NA : o;
});
M('get', ['id', 'key'], (R, st, m, k) => {
    const v = m.get(k);
    return v === undefined ? NA : v;
});
M('contains', ['id', 'key'], (R, st, m, k) => m.has(k));
M('remove', ['id', 'key'], (R, st, m, k) => {
    const v = m.get(k);
    m.delete(k);
    return v === undefined ? NA : v;
});
M('size', ['id'], (R, st, m) => m.size);
M('keys', ['id'], (R, st, m) => [...m.keys()]);
M('values', ['id'], (R, st, m) => [...m.values()]);
M('clear', ['id'], (R, st, m) => {
    m.clear();
});
M('copy', ['id'], (R, st, m) => new Map(m));
M('put_all', ['id', 'id2'], (R, st, m, o) => {
    for (const [k, v] of o)
        m.set(k, v);
});
/* ---------- desenhos (etapa 4): por ora só objetos guardados, sem tela ---------- */
const drawing = (kind) => {
    def(kind + '.new', [], (R) => R.draw(kind));
    F[kind + '.new'] = (R, st, pos, named) => R.draw(kind, pos, named);
};
['label', 'line', 'box', 'table', 'linefill', 'polyline'].forEach(drawing);
const drawNoop = (R, st, pos) => pos[0] && typeof pos[0] === 'object' ? pos[0] : undefined;
for (const k of ['label', 'line', 'box', 'table', 'linefill', 'polyline'])
    for (const m of [
        'delete',
        'set_xy',
        'set_x',
        'set_y',
        'set_text',
        'set_textcolor',
        'set_color',
        'set_style',
        'set_size',
        'set_tooltip',
        'set_xloc',
        'set_yloc',
        'set_point',
        'set_textalign',
        'set_text_font_family',
        'set_text_formatting',
        'set_x1',
        'set_x2',
        'set_y1',
        'set_y2',
        'set_xy1',
        'set_xy2',
        'set_extend',
        'set_width',
        'set_first_point',
        'set_second_point',
        'set_lefttop',
        'set_rightbottom',
        'set_left',
        'set_right',
        'set_top',
        'set_bottom',
        'set_bgcolor',
        'set_border_color',
        'set_border_width',
        'set_border_style',
        'set_text_color',
        'set_text_size',
        'set_text_halign',
        'set_text_valign',
        'set_text_wrap',
        'set_top_left_point',
        'set_bottom_right_point',
        'cell',
        'cell_set_text',
        'cell_set_bgcolor',
        'cell_set_text_color',
        'cell_set_tooltip',
        'cell_set_text_size',
        'cell_set_width',
        'cell_set_height',
        'cell_set_text_halign',
        'cell_set_text_valign',
        'cell_set_text_font_family',
        'merge_cells',
        'clear',
        'set_position',
        'set_frame_color',
        'set_frame_width',
    ])
        F[k + '.' + m] = drawNoop;
for (const k of ['label', 'line', 'box']) {
    F[k + '.copy'] = (R, st, pos) => (pos[0] ? { ...pos[0] } : NA);
    for (const g of [
        'get_x',
        'get_y',
        'get_x1',
        'get_x2',
        'get_y1',
        'get_y2',
        'get_price',
        'get_text',
        'get_left',
        'get_right',
        'get_top',
        'get_bottom',
    ])
        F[k + '.' + g] = () => NA;
}
/* desenhos de verdade (rt/draw.js) por cima dos genéricos acima */
/* ---------- matrix: {__mat, d: linhas (arrays), nc: colunas} ---------- */
const MX = (n, names, f) => def('matrix.' + n, names, f);
const mNew = (r, c, v) => {
    r = isNa(r) ? 0 : r;
    c = isNa(c) ? 0 : c;
    if (r * c > MAXA)
        throw new PineRuntimeError(`Matrix is too large. Maximum size is ${MAXA} elements.`);
    return {
        __mat: 1,
        nc: c,
        d: Array.from({ length: r }, () => Array.from({ length: c }, () => v)),
    };
};
const mChk = (m, i, j = undefined) => {
    if (!(i >= 0 && i < m.d.length))
        throw new PineRuntimeError(`Row index ${i} is out of bounds. Matrix has ${m.d.length} rows.`);
    if (j !== undefined && !(j >= 0 && j < m.nc))
        throw new PineRuntimeError(`Column index ${j} is out of bounds. Matrix has ${m.nc} columns.`);
};
const mAll = (m) => [].concat(...m.d);
for (const t of [
    '',
    '_float',
    '_int',
    '_bool',
    '_string',
    '_color',
    '_line',
    '_label',
    '_box',
    '_table',
    '_linefill',
])
    MX('new' + t, ['rows', 'columns', 'initial_value'], (R, st, r, c, v) => mNew(r, c, v === undefined ? (t === '_bool' ? false : NA) : v));
MX('rows', ['id'], (R, st, m) => m.d.length);
MX('columns', ['id'], (R, st, m) => m.nc);
MX('elements_count', ['id'], (R, st, m) => m.d.length * m.nc);
MX('get', ['id', 'row', 'column'], (R, st, m, i, j) => {
    mChk(m, i, j);
    return m.d[i][j];
});
MX('set', ['id', 'row', 'column', 'value'], (R, st, m, i, j, v) => {
    mChk(m, i, j);
    m.d[i][j] = v;
});
MX('row', ['id', 'row'], (R, st, m, i) => {
    mChk(m, i);
    return m.d[i].slice();
});
MX('col', ['id', 'column'], (R, st, m, j) => {
    if (!(j >= 0 && j < m.nc))
        throw new PineRuntimeError(`Column index ${j} is out of bounds.`);
    return m.d.map((r) => r[j]);
});
MX('add_row', ['id', 'row', 'array_id'], (R, st, m, i, a) => {
    if (i === undefined || isNa(i))
        i = m.d.length;
    const row = a ? a.slice() : Array.from({ length: m.nc }, () => NA);
    if (a && m.d.length === 0 && m.nc === 0)
        m.nc = a.length;
    if (row.length !== m.nc)
        throw new PineRuntimeError('The array size does not match the number of columns in the matrix.');
    if ((m.d.length + 1) * m.nc > MAXA)
        throw new PineRuntimeError('Matrix is too large.');
    m.d.splice(i, 0, row);
});
MX('add_col', ['id', 'column', 'array_id'], (R, st, m, j, a) => {
    if (j === undefined || isNa(j))
        j = m.nc;
    if (a && m.nc === 0 && m.d.length === 0) {
        for (const v of a)
            m.d.push([v]);
        m.nc = 1;
        return;
    }
    if (a && a.length !== m.d.length)
        throw new PineRuntimeError('The array size does not match the number of rows in the matrix.');
    m.d.forEach((r, k) => r.splice(j, 0, a ? a[k] : NA));
    m.nc++;
});
MX('remove_row', ['id', 'row'], (R, st, m, i) => {
    if (i === undefined || isNa(i))
        i = m.d.length - 1;
    mChk(m, i);
    return m.d.splice(i, 1)[0];
});
MX('remove_col', ['id', 'column'], (R, st, m, j) => {
    if (j === undefined || isNa(j))
        j = m.nc - 1;
    if (!(j >= 0 && j < m.nc))
        throw new PineRuntimeError(`Column index ${j} is out of bounds.`);
    m.nc--;
    return m.d.map((r) => r.splice(j, 1)[0]);
});
MX('fill', ['id', 'value', 'from_row', 'to_row', 'from_column', 'to_column'], (R, st, m, v, r0 = 0, r1, c0 = 0, c1) => {
    r1 = r1 === undefined || isNa(r1) ? m.d.length : r1;
    c1 = c1 === undefined || isNa(c1) ? m.nc : c1;
    for (let i = r0; i < r1; i++)
        for (let j = c0; j < c1; j++)
            m.d[i][j] = v;
});
MX('copy', ['id'], (R, st, m) => ({
    __mat: 1,
    nc: m.nc,
    d: m.d.map((r) => r.slice()),
}));
MX('submatrix', ['id', 'from_row', 'to_row', 'from_column', 'to_column'], (R, st, m, r0 = 0, r1, c0 = 0, c1) => {
    r1 = r1 === undefined || isNa(r1) ? m.d.length : r1;
    c1 = c1 === undefined || isNa(c1) ? m.nc : c1;
    return {
        __mat: 1,
        nc: c1 - c0,
        d: m.d.slice(r0, r1).map((r) => r.slice(c0, c1)),
    };
});
MX('transpose', ['id'], (R, st, m) => ({
    __mat: 1,
    nc: m.d.length,
    d: Array.from({ length: m.nc }, (_, j) => m.d.map((r) => r[j])),
}));
MX('reshape', ['id', 'rows', 'columns'], (R, st, m, r, c) => {
    const a = mAll(m);
    if (r * c !== a.length)
        throw new PineRuntimeError('The new matrix size must equal the number of elements.');
    m.nc = c;
    m.d = Array.from({ length: r }, (_, i) => a.slice(i * c, i * c + c));
});
MX('reverse', ['id'], (R, st, m) => {
    m.d.reverse();
    m.d.forEach((r) => r.reverse());
});
MX('swap_rows', ['id', 'row1', 'row2'], (R, st, m, a, b) => {
    [m.d[a], m.d[b]] = [m.d[b], m.d[a]];
});
MX('swap_columns', ['id', 'column1', 'column2'], (R, st, m, a, b) => {
    m.d.forEach((r) => {
        [r[a], r[b]] = [r[b], r[a]];
    });
});
MX('concat', ['id1', 'id2'], (R, st, a, b) => {
    if (a.nc !== b.nc && a.d.length)
        throw new PineRuntimeError('The matrices must have the same number of columns.');
    if (!a.d.length)
        a.nc = b.nc;
    for (const r of b.d)
        a.d.push(r.slice());
    return a;
});
const mNums = (m) => mAll(m).filter((x) => !isNa(x));
MX('sum', ['id1', 'id2'], (R, st, a, b) => b && b.__mat
    ? {
        __mat: 1,
        nc: a.nc,
        d: a.d.map((r, i) => r.map((x, j) => x + b.d[i][j])),
    }
    : { __mat: 1, nc: a.nc, d: a.d.map((r) => r.map((x) => x + b)) });
MX('diff', ['id1', 'id2'], (R, st, a, b) => b && b.__mat
    ? {
        __mat: 1,
        nc: a.nc,
        d: a.d.map((r, i) => r.map((x, j) => x - b.d[i][j])),
    }
    : { __mat: 1, nc: a.nc, d: a.d.map((r) => r.map((x) => x - b)) });
MX('mult', ['id1', 'id2'], (R, st, a, b) => {
    if (Array.isArray(b))
        return a.d.map((r) => r.reduce((s, x, j) => s + x * b[j], 0));
    if (b && b.__mat) {
        if (a.nc !== b.d.length)
            throw new PineRuntimeError('The number of columns of the first matrix must equal the number of rows of the second.');
        return {
            __mat: 1,
            nc: b.nc,
            d: a.d.map((r) => Array.from({ length: b.nc }, (_, j) => r.reduce((s, x, k) => s + x * b.d[k][j], 0))),
        };
    }
    return { __mat: 1, nc: a.nc, d: a.d.map((r) => r.map((x) => x * b)) };
});
MX('avg', ['id'], (R, st, m) => {
    const a = mNums(m);
    return a.length ? a.reduce((s, x) => s + x, 0) / a.length : NA;
});
MX('max', ['id'], (R, st, m) => {
    const a = mNums(m);
    return a.length ? Math.max(...a) : NA;
});
MX('min', ['id'], (R, st, m) => {
    const a = mNums(m);
    return a.length ? Math.min(...a) : NA;
});
MX('median', ['id'], (R, st, m) => {
    const a = mNums(m).sort((x, y) => x - y);
    if (!a.length)
        return NA;
    const h = a.length >> 1;
    return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2;
});
MX('mode', ['id'], (R, st, m) => {
    const c = new Map();
    for (const x of mNums(m))
        c.set(x, (c.get(x) || 0) + 1);
    let best = NA, n = 0;
    for (const [x, k] of [...c].sort((p, q) => p[0] - q[0]))
        if (k > n) {
            n = k;
            best = x;
        }
    return best;
});
MX('is_square', ['id'], (R, st, m) => m.d.length === m.nc);
MX('is_zero', ['id'], (R, st, m) => mAll(m).every((x) => x === 0));
MX('is_identity', ['id'], (R, st, m) => m.d.length === m.nc &&
    m.d.every((r, i) => r.every((x, j) => x === (i === j ? 1 : 0))));
MX('trace', ['id'], (R, st, m) => m.d.reduce((s, r, i) => s + r[i], 0));
MX('sort', ['id', 'column', 'order'], (R, st, m, j = 0, o) => {
    const d = o === 'order.descending' ? -1 : 1;
    m.d.sort((p, q) => (isNa(p[j]) ? 1 : isNa(q[j]) ? -1 : (p[j] - q[j]) * d));
});
MX('det', ['id'], (R, st, m) => {
    const n = m.d.length, a = m.d.map((r) => r.slice());
    let det = 1;
    for (let i = 0; i < n; i++) {
        let p = i;
        for (let k = i + 1; k < n; k++)
            if (Math.abs(a[k][i]) > Math.abs(a[p][i]))
                p = k;
        if (!a[p][i])
            return 0;
        if (p !== i) {
            [a[p], a[i]] = [a[i], a[p]];
            det = -det;
        }
        det *= a[i][i];
        for (let k = i + 1; k < n; k++) {
            const f = a[k][i] / a[i][i];
            for (let j = i; j < n; j++)
                a[k][j] -= f * a[i][j];
        }
    }
    return det;
});
require('./matrix').install(MX);
const { D: DRAW, allOf } = require('./draw');
for (const k of Object.keys(DRAW))
    F[k] = DRAW[k];
F['chart.point.new'] = (R, st, pos, named) => {
    const [time, index, price] = args(pos, named, ['time', 'index', 'price']);
    return { time, index, price };
};
F['chart.point.from_index'] = (R, st, pos, named) => {
    const [index, price] = args(pos, named, ['index', 'price']);
    return { time: NA, index, price };
};
F['chart.point.from_time'] = (R, st, pos, named) => {
    const [time, price] = args(pos, named, ['time', 'price']);
    return { time, index: NA, price };
};
F['chart.point.now'] = (R, st, pos, named) => {
    const [price] = args(pos, named, ['price']);
    return {
        time: R.price('time'),
        index: R.bi,
        price: price === undefined ? R.price('close') : price,
    };
};
F['chart.point.copy'] = (R, st, pos) => ({ ...pos[0] });
/* ---------- saída: plot, hline, fill, bgcolor…, alertas ---------- */
for (const k of [
    'plot',
    'plotshape',
    'plotchar',
    'plotarrow',
    'plotcandle',
    'plotbar',
    'hline',
    'fill',
    'bgcolor',
    'barcolor',
])
    F[k] = (R, st, pos, named, site) => R.plot(k, site, pos, named);
F['alert'] = (R, st, pos, named, site) => {
    const [msg, freq = 'alert.freq_once_per_bar'] = args(pos, named, [
        'message',
        'freq',
    ]);
    return R.alert(site, msg, freq);
};
F['alertcondition'] = () => undefined;
F['indicator'] = (R, st, pos, named) => R.meta('indicator', pos, named);
F['library'] = () => undefined;
/* câmbio: o app só tem cripto; moedas de dólar (USD e stablecoins) valem 1 entre si; outras conversões ficam na */
const USDLIKE = new Set([
    'USD',
    'USDT',
    'USDC',
    'BUSD',
    'FDUSD',
    'TUSD',
    'DAI',
    'USDE',
    'USD1',
]);
def('request.currency_rate', ['from', 'to', 'ignore_invalid_currency'], (R, st, a, b) => {
    a = String(a || '')
        .replace(/^currency\./, '')
        .toUpperCase();
    b = String(b || '')
        .replace(/^currency\./, '')
        .toUpperCase();
    if (a === b ||
        (USDLIKE.has(a) && USDLIKE.has(b)) ||
        a === 'NONE' ||
        b === 'NONE')
        return 1;
    return NA;
});
F['strategy'] = (R, st, pos, named) => R.meta('strategy', pos, named);
const STRAT = require('./strategy');
Object.assign(F, STRAT.F);
def('runtime.error', ['message'], (R, st, m) => {
    throw new PineRuntimeError(m);
});
for (const k of ['info', 'warning', 'error'])
    F['log.' + k] = (R, st, pos) => R.log(k, pos.length > 1
        ? F['str.format'](R, st, pos)
        : typeof pos[0] === 'number'
            ? numToStr(pos[0])
            : String(pos[0]));
/* ---------- input.* (valor padrão, ou o valor dado pelo usuário em in_<n>) ---------- */
for (const k of [
    'int',
    'float',
    'bool',
    'string',
    'symbol',
    'timeframe',
    'session',
    'color',
    'text_area',
    'price',
    'time',
    'enum',
])
    F['input.' + k] = (R, st, pos, named, site) => R.input(site, args(pos, named, ['defval'])[0], k, pos, named);
F['input'] = (R, st, pos, named, site) => {
    const k = R.run.prog.inputs[site] ? R.run.prog.inputs[site].kind : 'float';
    return R.input(site, args(pos, named, ['defval'])[0], k, pos, named, true);
};
F['input.source'] = (R, st, pos, named, site) => R.input(site, args(pos, named, ['defval'])[0], 'source', pos, named);
/* ---------- syminfo/ticker/timeframe/request auxiliares ---------- */
def('syminfo.ticker', ['symbol'], (R, st, s) => String(s).split(':').pop());
def('syminfo.prefix', ['symbol'], (R, st, s) => String(s).includes(':') ? String(s).split(':')[0] : '');
def('ticker.new', ['prefix', 'ticker'], (R, st, p, t) => p + ':' + t);
def('ticker.standard', ['symbol'], (R, st, s = R.syminfo.tickerid) => s);
def('ticker.modify', ['tickerid'], (R, st, s) => s);
def('ticker.heikinashi', ['symbol'], (R, st, s) => 'HA@' + s);
def('ticker.inherit', ['from_tickerid', 'symbol'], (R, st, a, b) => b);
def('timeframe.in_seconds', ['timeframe'], (R, st, tf = R.tf) => R.tfSeconds(tf));
def('timeframe.from_seconds', ['seconds'], (R, st, s) => {
    if (isNa(s))
        return NA;
    if (s > 31622400)
        return '12M';
    if (s <= 45)
        return [1, 5, 10, 15, 30, 45].find((x) => x >= s) + 'S';
    const min = Math.ceil(s / 60);
    if (min < 1440)
        return String(min);
    /* exatamente n semanas → nW; senão, dias (604.799 s → 7D) */
    return s % 604800 === 0 ? s / 604800 + 'W' : Math.ceil(s / 86400) + 'D';
});
def('timeframe.change', ['timeframe'], (R, st, tf) => R.tfChange(st, tf));
F['timestamp'] = (R, st, pos, named) => {
    const first = pos[0];
    if (typeof first === 'string' && pos.length === 1 && !named)
        return TM.parseDate(first);
    if (named && typeof named.dateString === 'string')
        return TM.parseDate(named.dateString);
    const DATE = ['year', 'month', 'day', 'hour', 'minute', 'second'];
    const a = args(pos, named, typeof first === 'string' ? ['timezone', ...DATE] : DATE);
    const tz = typeof first === 'string' ? first : named && named.timezone;
    const [y, mo, d, h = 0, mi = 0, s = 0] = typeof first === 'string' ? a.slice(1) : a;
    return TM.toUtc(Date.UTC(y, mo - 1, d, h, mi, s), tz);
};
for (const [k, f] of Object.entries({
    year: 'getUTCFullYear',
    month: 'getUTCMonth',
    dayofmonth: 'getUTCDate',
    dayofweek: 'getUTCDay',
    hour: 'getUTCHours',
    minute: 'getUTCMinutes',
    second: 'getUTCSeconds',
}))
    def(k, ['time', 'timezone'], (R, st, t, tz) => {
        if (isNa(t))
            return NA;
        const v = TM.local(t, tz)[f]();
        return k === 'month' || k === 'dayofweek' ? v + 1 : v;
    });
def('weekofyear', ['time', 'timezone'], (R, st, t, tz) => {
    if (isNa(t))
        return NA;
    const d = TM.local(t, tz), j = Date.UTC(d.getUTCFullYear(), 0, 1);
    return Math.ceil(((d.getTime() - j) / 864e5 + new Date(j).getUTCDay() + 1) / 7);
});
/* time/time_close(tf, [sessão, [fuso]], [bars_back], [timeframe_bars_back]): na fora da sessão */
for (const k of ['time', 'time_close'])
    F[k] = (R, st, pos, named) => {
        const n = { ...(named || {}) }, rest = pos.slice(1);
        const strs = rest.filter((x) => typeof x === 'string'), ns = rest.filter((x) => typeof x === 'number');
        const tf = pos.length ? pos[0] : n.timeframe, session = strs[0] ?? n.session, tz = strs[1] ?? n.timezone, back = ns[0] ?? n.bars_back ?? 0, tfBack = ns[1] ?? n.timeframe_bars_back ?? 0;
        const t = R.timeAt(back);
        if (isNa(t) || !TM.inSession(t, session, tz))
            return NA;
        return k === 'time'
            ? R.timeOf(tf, t, tfBack)
            : R.timeCloseOf(tf, t, tfBack);
    };
/* ---------- variáveis embutidas ---------- */
function V(R, name) {
    switch (name) {
        case 'open':
        case 'high':
        case 'low':
        case 'close':
        case 'volume':
        case 'time':
            return R.price(name);
        case 'hl2':
            return (R.price('high') + R.price('low')) / 2;
        case 'hlc3':
            return (R.price('high') + R.price('low') + R.price('close')) / 3;
        case 'ohlc4':
            return ((R.price('open') +
                R.price('high') +
                R.price('low') +
                R.price('close')) /
                4);
        case 'hlcc4':
            return (R.price('high') + R.price('low') + 2 * R.price('close')) / 4;
        case 'bar_index':
            return R.bi;
        case 'last_bar_index':
            return R.lastBi;
        case 'last_bar_time':
            return R.lastTime;
        case 'time_close':
            return R.closeTime(R.price('time'));
        case 'time_tradingday':
            return (Math.floor(R.price('time') / 864e5) * 864e5); /* cripto 24x7: o dia de negociação começa às 00:00 UTC */
        case 'timenow':
            return Date.now();
        case 'na':
            return NA;
        case 'year':
        case 'month':
        case 'dayofmonth':
        case 'dayofweek':
        case 'hour':
        case 'minute':
        case 'second':
            return F[name](R, null, [R.price('time')]);
        case 'weekofyear':
            return F[name](R, null, [R.price('time')]);
        case 'barstate.isfirst':
            return R.bi === 0;
        case 'barstate.islast':
            return R.isLast;
        case 'ask':
        case 'bid':
            return NA; /* só existem no tempo de 1 tick (1T), que o app não tem */
        case 'barstate.ishistory':
            return !R.realtime;
        case 'barstate.isrealtime':
            return R.realtime;
        case 'barstate.isnew':
            return R.isNew;
        case 'barstate.isconfirmed':
            return R.confirmed;
        case 'barstate.islastconfirmedhistory':
            return R.isLastConfirmedHistory;
        case 'syminfo.target_price_average':
        case 'syminfo.target_price_high':
        case 'syminfo.target_price_low':
        case 'syminfo.target_price_median':
        case 'syminfo.target_price_estimates':
        case 'syminfo.target_price_date':
        case 'syminfo.recommendations_buy':
        case 'syminfo.recommendations_buy_strong':
        case 'syminfo.recommendations_sell':
        case 'syminfo.recommendations_sell_strong':
        case 'syminfo.recommendations_hold':
        case 'syminfo.recommendations_total':
        case 'syminfo.recommendations_date':
        case 'syminfo.shares_outstanding_float':
        case 'syminfo.shares_outstanding_total':
        case 'syminfo.employees':
        case 'syminfo.shareholders':
            return NA; /* dados de analistas/empresa: não existem para cripto */
        case 'syminfo.mintick':
            return R.syminfo.mintick;
        case 'syminfo.ticker':
            return R.syminfo.ticker;
        case 'syminfo.tickerid':
            return R.syminfo.tickerid;
        case 'syminfo.prefix':
            return R.syminfo.prefix;
        case 'syminfo.description':
            return R.syminfo.description;
        case 'syminfo.currency':
            return R.syminfo.currency;
        case 'syminfo.basecurrency':
            return R.syminfo.basecurrency;
        case 'syminfo.type':
            return R.syminfo.type;
        case 'syminfo.root':
            return R.syminfo.root;
        case 'syminfo.pointvalue':
            return 1;
        case 'syminfo.timezone':
            return 'Etc/UTC';
        case 'syminfo.session':
            return '24x7';
        case 'syminfo.volumetype':
            return 'base';
        case 'syminfo.pricescale':
            return Math.round(1 / R.syminfo.mintick);
        case 'syminfo.minmove':
            return 1;
        case 'syminfo.mincontract':
            return R.syminfo.mincontract || (R.syminfo.type === 'crypto' ? 1e-6 : 1);
        case 'syminfo.main_tickerid':
            return R.run.symInfo(R.run.sym).tickerid;
        case 'syminfo.country':
        case 'syminfo.sector':
        case 'syminfo.industry':
        case 'syminfo.current_contract':
        case 'syminfo.isin':
            return R.syminfo[name.slice(8)] || '';
        case 'syminfo.expiration_date':
        case 'dividends.future_amount':
        case 'dividends.future_ex_date':
        case 'dividends.future_pay_date':
        case 'earnings.future_eps':
        case 'earnings.future_period_end_time':
        case 'earnings.future_revenue':
        case 'earnings.future_time':
            return NA;
        case 'chart.is_heikinashi':
            return String(R.run.sym).startsWith('HA@');
        case 'chart.is_standard':
            return !String(R.run.sym).startsWith('HA@');
        case 'chart.is_kagi':
        case 'chart.is_linebreak':
        case 'chart.is_pnf':
        case 'chart.is_range':
        case 'chart.is_renko':
            return false;
        case 'timeframe.period':
            return R.tfPeriod;
        case 'timeframe.main_period':
            /* 0.53.1: dentro de um request.security o "main" é o tempo do GRÁFICO, como no TradingView
               (antes devolvia o tempo do request: o requestVolumeDelta do TradingView/ta zerava a cada vela de 1 min) */
            return R.run && R.run.main ? R.run.main.tfPeriod : R.tfPeriod;
        case 'timeframe.multiplier':
            return R.tfMultiplier;
        case 'timeframe.isintraday':
            return R.tfMs < 864e5;
        case 'timeframe.isminutes':
            return R.tfMs < 864e5 && R.tfMs % 60000 === 0;
        case 'timeframe.isseconds':
            return R.tfMs < 60000;
        case 'timeframe.isticks':
            return false;
        case 'timeframe.isdaily':
            return R.tfMs === 864e5 || /D$/.test(R.tfPeriod);
        case 'timeframe.isweekly':
            return /W$/.test(R.tfPeriod);
        case 'timeframe.ismonthly':
            return /M$/.test(R.tfPeriod);
        case 'timeframe.isdwm':
            return R.tfMs >= 864e5;
        case 'chart.bg_color':
            return R.run.chartBg || '#131722';
        case 'chart.fg_color':
            return R.run.chartFg || '#D1D4DC';
        case 'chart.left_visible_bar_time':
            return R.run.visL != null && isFinite(R.run.visL)
                ? R.run.visL
                : R.firstTime;
        case 'chart.right_visible_bar_time':
            return R.run.visR != null && isFinite(R.run.visR)
                ? R.run.visR
                : R.lastTime;
    }
    if (name.startsWith('strategy.'))
        return STRAT.CONST.test(name) ? STRAT.V(null, name) : STRAT.V(R, name);
    if (name.startsWith('color.')) {
        const c = name.slice(6);
        return (R.version < 6 && COLORS_V5[c]) || COLORS[c] || NA;
    }
    if (/^(label|line|box|table|linefill|polyline)\.all$/.test(name))
        return allOf(R, name.split('.')[0]);
    if (name === 'ta.tr')
        return T.tr(R, {}, [false]);
    if (/^ta\.(accdist|nvi|pvi|obv|pvt|wad|wvad|iii|vwap)$/.test(name))
        return R.taVar(name);
    /* 0.53.1: variáveis de sessão (antes caíam nas constantes e valiam sempre "verdadeiro": a VWAP ancorada na
       sessão recomeçava a cada vela). Cripto (24x7, fuso da corretora UTC): a sessão é o dia em UTC; no diário ou maior, cada vela é uma sessão. */
    if (name === 'session.isfirstbar' || name === 'session.isfirstbar_regular') {
        if (!(R.tfMs < 864e5))
            return true;
        if (R.bi === 0)
            return true;
        const pv = R.bars[R.bi - 1];
        return !pv || Math.floor(pv.t / 864e5) !== Math.floor(R.bar.time / 864e5);
    }
    if (name === 'session.islastbar' || name === 'session.islastbar_regular') {
        if (!(R.tfMs < 864e5))
            return true;
        return (R.bar.time + R.tfMs) % 864e5 === 0;
    }
    if (name === 'session.ismarket')
        return true;
    if (name === 'session.ispremarket' || name === 'session.ispostmarket')
        return false;
    /* constantes de enumeração (plot.style_line, shape.circle, alert.freq_all, position.top_right…): o próprio nome */
    if (/^(plot|shape|size|location|position|alert|extend|xloc|yloc|line|label|text|font|order|scale|display|format|barmerge|hline|currency|dividends|earnings|splits|adjustment|backadjustment|settlement_as_close|session|dayofweek)\./.test(name)) {
        /* display.*: somáveis (display.pane + display.status_line); display.none é o elemento neutro */
        if (name.startsWith('display.'))
            return name === 'display.none' ? '' : name.slice(8);
        if (name.startsWith('dayofweek.'))
            return {
                sunday: 1,
                monday: 2,
                tuesday: 3,
                wednesday: 4,
                thursday: 5,
                friday: 6,
                saturday: 7,
            }[name.slice(10)];
        if (name === 'barmerge.gaps_off' || name === 'barmerge.lookahead_off')
            return false;
        if (name === 'barmerge.gaps_on' || name === 'barmerge.lookahead_on')
            return true;
        return name;
    }
    if (name.startsWith('math.'))
        return {
            pi: Math.PI,
            e: Math.E,
            phi: 1.6180339887498948,
            rphi: 0.6180339887498948,
        }[name.slice(5)];
    throw new Unsupported('variável ' + name);
}
module.exports = { F, V, COLORS, Unsupported, PineRuntimeError };
