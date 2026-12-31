/* gerado de steify/Pineapple (TypeScript) — não editar aqui, ver ORIGEM.md */
/* Pineapple Compiler — núcleo do runtime: séries (histórico), estado com volta atrás por tick, na, argumentos, formatação de números. */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
class Unsupported extends Error {
    constructor(what) {
        super(`não suportado ainda: ${what}`);
        this.name = 'Unsupported';
        this.what = what;
    }
}
class PineRuntimeError extends Error {
    constructor(msg) {
        super(msg);
        this.name = 'PineRuntimeError';
    }
}
const NA = NaN;
const isNa = (x) => x === null || x === undefined || (typeof x === 'number' && x !== x);
const nz = (x, y = 0) => (isNa(x) ? y : x);
/* Série: histórico já fechado (h, compartilhado entre cópias do estado) + valor da vela atual (c).
 * touched: o escopo da série foi avaliado nesta execução (só então o valor entra no histórico ao fechar a vela). */
class Series {
    constructor() {
        this.h = [];
        this.c = NA;
        this.t = false;
    }
    set(v) {
        this.c = v;
        this.t = true;
        return v;
    }
    get(k) {
        if (k === 0)
            return this.c;
        const i = this.h.length - k;
        return i >= 0 ? this.h[i] : NA;
    }
    commit(max) {
        /* vela em que o trecho não rodou: vale o último valor gravado, como no Pine — em escopo local, x[5] é o último valor
           avaliado até 5 velas atrás, e não a 5ª avaliação anterior */
        if (this.t)
            this.h.push(this.c);
        else if (this.h.length)
            this.h.push(this.h[this.h.length - 1]);
        else
            return;
        if (this.h.length > max + 64)
            this.h.splice(0, this.h.length - max);
        this.t = false;
    }
}
/* estado de uma execução: v (var), s (séries), c (estado por ponto de chamada), ser (todas as séries, para fechar a vela) */
const newState = () => ({
    v: {},
    c: {},
    s: {},
    vp: { __noclone: true },
    ser: [],
});
const ser = (S, box, key) => {
    let s = box[key];
    if (!s) {
        s = box[key] = new Series();
        S.ser.push(s);
    }
    return s;
};
const cs = (box, id) => box[id] || (box[id] = { c: {}, v: {}, s: {}, vp: { __noclone: true } });
/* array.slice: janela sobre a lista original — mudar um lado muda o outro; incluir ou remover na fatia mexe na original */
function sliceView(of, from, to) {
    const w = { of, from, len: to - from };
    const len = () => Math.max(0, Math.min(w.len, of.length - from));
    const idx = (k) => (typeof k === 'string' && /^\d+$/.test(k) ? +k : -1);
    return new Proxy([], {
        get(t, k) {
            if (k === '__slice')
                return w;
            if (k === 'length')
                return len();
            const i = idx(k);
            return i < 0 ? t[k] : i < len() ? of[from + i] : undefined;
        },
        set(t, k, v) {
            const n = len();
            if (k === 'length') {
                if (v < n)
                    of.splice(from + v, n - v);
                w.len = v;
                return true;
            }
            const i = idx(k);
            if (i < 0)
                return false;
            if (i < n)
                of[from + i] = v;
            else {
                of.splice(from + n, 0, v);
                w.len = n + 1;
            }
            return true;
        },
        has: (t, k) => (idx(k) < 0 ? k in t : idx(k) < len()),
        deleteProperty: () => true,
    });
}
/* campos varip de um objeto do usuário: os valores ficam fora da cópia feita a cada tick, então não voltam atrás */
function varipFields(o, fields, vals) {
    for (const f of fields)
        Object.defineProperty(o, f, {
            enumerable: true,
            configurable: true,
            get: () => vals[f],
            set: (v) => {
                vals[f] = v;
            },
        });
    Object.defineProperty(o, '__varip', { value: { fields, vals } });
    return o;
}
/* cópia profunda do estado (volta atrás a cada tick); séries copiam só o valor atual — o histórico é o mesmo */
function cloneState(x, memo = new Map()) {
    if (x === null || typeof x !== 'object')
        return x;
    if (memo.has(x))
        return memo.get(x);
    let y;
    if (x instanceof Series) {
        y = Object.create(Series.prototype);
        y.h = x.h;
        y.c = x.c;
        y.t = x.t;
        memo.set(x, y);
        return y;
    }
    if (Array.isArray(x)) {
        const w = x.__slice;
        if (w) {
            y = sliceView(cloneState(w.of, memo), w.from, w.from + w.len);
            memo.set(x, y);
            return y;
        }
        y = new Array(x.length);
        memo.set(x, y);
        for (let i = 0; i < x.length; i++)
            y[i] = cloneState(x[i], memo);
        return y;
    }
    if (x instanceof Map) {
        y = new Map();
        memo.set(x, y);
        for (const [k, v] of x)
            y.set(k, cloneState(v, memo));
        return y;
    }
    if (x.__noclone)
        return x;
    if (x.__varip) {
        y = {};
        memo.set(x, y);
        const { fields, vals } = x.__varip;
        for (const k of Object.keys(x))
            if (!fields.includes(k))
                y[k] = cloneState(x[k], memo);
        return varipFields(y, fields, vals);
    }
    y = Object.create(Object.getPrototypeOf(x));
    memo.set(x, y);
    for (const k of Object.keys(x))
        y[k] = cloneState(x[k], memo);
    return y;
}
/* argumentos posicionais + nomeados → lista na ordem dos parâmetros */
function args(pos, named, names = []) {
    if (!named)
        return pos;
    const out = pos.slice();
    for (const k of Object.keys(named)) {
        const i = names.indexOf(k);
        if (i < 0)
            continue;
        out[i] = named[k];
    }
    return out;
}
/* ---- números como texto, no formato do TradingView ---- */
/* str.tostring(x) sem formato: até 10 casas significativas, sem zeros à direita */
function numToStr(x) {
    if (isNa(x))
        return 'NaN';
    if (typeof x === 'boolean')
        return x ? 'true' : 'false';
    if (typeof x !== 'number')
        return String(x);
    if (Number.isInteger(x))
        return String(x);
    let s = x.toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
    if (s === '-0')
        s = '0';
    return s;
}
/* formato com # e 0 ("#.##", "0.000", "##", "#,###.00"); "0.01" vale como "0.00"; outros caracteres são literais */
function numFormat(x, fmt) {
    if (isNa(x))
        return 'NaN';
    if (fmt === 'mintick' || fmt === 'format.mintick')
        return null; /* resolvido por quem chama (precisa do mintick) */
    if (fmt === 'percent' || fmt === 'format.percent')
        return numFormat(x, '#.##') + '%';
    if (fmt === 'volume' || fmt === 'format.volume')
        return volFmt(x);
    if (fmt === 'inherit' || fmt === 'format.inherit')
        return numToStr(x);
    /* str.tostring(preço, str.tostring(syminfo.mintick)): "0.01" ou "1" é a precisão do ativo, não um "1" literal no fim */
    if (/^(0?\.0*)?1$/.test(fmt))
        fmt = fmt.replace('1', '0');
    const m = /^([^#0.,]*)([#0,]*)(?:(\.)([#0]*))?(.*)$/.exec(fmt);
    if (!m)
        return numToStr(x);
    const unq = (t) => t.replace(/'([^']*)'/g, (q, l) => l || "'");
    const [, pre0, ip, dot, fp = '', post0] = m, pre = unq(pre0), post = unq(post0);
    /* "%" no fim do padrão multiplica por 100 */
    if (post.endsWith('%'))
        x *= 100;
    const minF = (fp.match(/0/g) || []).length, maxF = fp.length;
    const r = Math.abs(x).toFixed(maxF);
    let [i, f = ''] = r.split('.');
    while (f.length > minF && f.endsWith('0'))
        f = f.slice(0, -1);
    const minI = (ip.replace(/,/g, '').match(/0/g) || []).length;
    if (i === '0' && minI === 0 && (f.length || ip.length))
        i = ip.length ? (ip.includes('0') ? i : '0') : i;
    while (i.length < minI)
        i = '0' + i;
    if (ip.includes(','))
        i = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const neg = x < 0 && (Number(i) !== 0 || Number(f || 0) !== 0);
    /* padrão com ponto e sem casas ("0.x"): o ponto fica, junto com o texto literal */
    return ((neg ? '-' : '') + pre + i + (f ? '.' + f : dot && post ? '.' : '') + post);
}
function volFmt(x) {
    const a = Math.abs(x);
    const u = a >= 1e12
        ? [1e12, 'T']
        : a >= 1e9
            ? [1e9, 'B']
            : a >= 1e6
                ? [1e6, 'M']
                : a >= 1e3
                    ? [1e3, 'K']
                    : [1, ''];
    return numFormat(x / u[0], '#.###') + u[1];
}
module.exports = {
    Unsupported,
    PineRuntimeError,
    NA,
    isNa,
    nz,
    Series,
    newState,
    ser,
    cs,
    cloneState,
    sliceView,
    varipFields,
    args,
    numToStr,
    numFormat,
};
