/* gerado de tradingmiu/compiler/src (TypeScript) em 7bd79a8 — não editar aqui (node scripts/sync-pineapple.js ../tradingmiu) */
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
        if (!this.t)
            return;
        this.h.push(this.c);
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
/* formato com # e 0 ("#.##", "0.000", "##", "#,###.00"); "1" depois do ponto e outros caracteres são literais */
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
    const m = /^([^#0.,]*)([#0,]*)(?:(\.)([#0]*))?(.*)$/.exec(fmt);
    if (!m)
        return numToStr(x);
    const [, pre, ip, dot, fp = '', post] = m;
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
    /* "0.1": o ponto fica e o "1" é literal (TradingView mostra 12345.1 para mintick 0.1) */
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
    args,
    numToStr,
    numFormat,
};
