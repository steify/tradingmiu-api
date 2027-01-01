/* gerado de steify/Pineapple (TypeScript) — não editar aqui, ver ORIGEM.md */
/* Pineapple Compiler — execução de um script compilado sobre velas: histórico (todas as velas fechadas) e ao vivo (tick a tick, com volta do
 * estado a cada tick e fechamento da vela), request.security com contextos próprios e compartilháveis.
 *
 * feeds: (sym, tf) → { bars: [{t,o,h,l,c,v}], ms } (bars pode crescer; a última pode estar em formação)
 * symInfo: (sym) → { mintick, ticker, tickerid, prefix, description, currency, basecurrency, type, root } */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const core = require('./rt/core');
const { F, V } = require('./rt/lib');
const { compile } = require('./codegen');
const STRAT = require('./rt/strategy');
const { NA, isNa, newState, ser, cs, cloneState, varipFields, Unsupported, PineRuntimeError, args, } = core;
const TFMS = (tf) => {
    const s = String(tf).toUpperCase();
    let m;
    if ((m = /^(\d*)S$/.exec(s)))
        return (+m[1] || 1) * 1000;
    if ((m = /^(\d*)D$/.exec(s)))
        return (+m[1] || 1) * 864e5;
    if ((m = /^(\d*)W$/.exec(s)))
        return (+m[1] || 1) * 6048e5;
    if ((m = /^(\d*)M$/.exec(s)))
        return (+m[1] || 1) * 2592e6;
    if (/^\d+$/.test(s))
        return +s * 60000;
    return NaN;
};
/* 0.53.2: período de calendário de uma vela, como no TradingView — semana começa na segunda (UTC) e mês é o
   mês do calendário. Antes era floor(t / 7 dias) (semana de quinta a quinta) e mês = 30 dias: timeframe.change("W") e time("W")
   saíam errados (Auto key levels: perfil da semana anterior). */
const W0 = 4 * 864e5; /* 05/01/1970 foi segunda */
const periodKey = (t, tf) => {
    const s = String(tf).toUpperCase();
    let m;
    if ((m = /^(\d*)W$/.exec(s)))
        return Math.floor((t - W0) / ((+m[1] || 1) * 6048e5));
    if ((m = /^(\d*)M$/.exec(s))) {
        const d = new Date(t);
        return Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / (+m[1] || 1));
    }
    return Math.floor(t / TFMS(s));
};
const periodStart = (t, tf) => {
    const s = String(tf).toUpperCase();
    let m;
    if ((m = /^(\d*)W$/.exec(s)))
        return periodKey(t, s) * (+m[1] || 1) * 6048e5 + W0;
    if ((m = /^(\d*)M$/.exec(s))) {
        const k = periodKey(t, s) * (+m[1] || 1);
        return Date.UTC(Math.floor(k / 12), k % 12, 1);
    }
    const ms = TFMS(s);
    return Math.floor(t / ms) * ms;
};
/* timeframe.period como o TradingView devolve: na v6 sempre com o multiplicador ("1D", "1W", "1M"); até a v5 sem ("D", "W", "M").
   (RSI Bands: na v6 o script compara timeframe.period com input.timeframe('1D') — com "D" a cor do fundo
   no 1D e no 1W não batia.) Minutos e segundos são iguais nas duas ("60", "15", "30S"). */
const periodOf = (tf, version) => {
    const s = String(tf).toUpperCase();
    if ((+version || 0) >= 6)
        return /^[DWM]$/.test(s) ? '1' + s : s;
    return s === '1D' ? 'D' : s === '1W' ? 'W' : s === '1M' ? 'M' : s;
};
/* tipos de método embutido pelo objeto */
function methodOf(name, obj) {
    if (Array.isArray(obj))
        return 'array.' + name;
    if (obj instanceof Map)
        return 'map.' + name;
    if (typeof obj === 'string')
        return 'str.' + name;
    if (obj && obj.__mat)
        return 'matrix.' + name;
    if (obj && obj.__kind)
        return obj.__kind + '.' + name;
    if (obj && 'price' in obj && 'index' in obj)
        return 'chart.point.' + name;
    return null;
}
/* metadados de uma entrada, no formato que a janela de configurações do app usa (id in_<n>, tipo, padrão…) */
const IN_ARGS = {
    generic: [
        'defval',
        'title',
        'tooltip',
        'inline',
        'group',
        'display',
        'active',
        'confirm',
    ],
    num: [
        'defval',
        'title',
        'minval',
        'maxval',
        'step',
        'tooltip',
        'inline',
        'group',
        'confirm',
        'display',
        'active',
    ],
    numopt: [
        'defval',
        'title',
        'options',
        'tooltip',
        'inline',
        'group',
        'confirm',
        'display',
        'active',
    ],
    opt: [
        'defval',
        'title',
        'options',
        'tooltip',
        'inline',
        'group',
        'confirm',
        'display',
        'active',
    ],
    plain: [
        'defval',
        'title',
        'tooltip',
        'inline',
        'group',
        'confirm',
        'display',
        'active',
    ],
    source: [
        'defval',
        'title',
        'tooltip',
        'inline',
        'group',
        'display',
        'active',
        'confirm',
    ],
    text_area: [
        'defval',
        'title',
        'tooltip',
        'group',
        'confirm',
        'display',
        'active',
    ],
};
const SOURCES = [
    'open',
    'high',
    'low',
    'close',
    'hl2',
    'hlc3',
    'hlcc4',
    'ohlc4',
];
/* constantes do Pine guardadas pelo nome (position.top_right…): na janela vão sem o prefixo, como no TradingView */
const NSCONST = /^(position|size|text|xloc|yloc|extend|shape|location|font|line|label|plot|hline|display|format|scale|order|currency|barmerge|alert|dayofweek|session)\./;
const unNs = (v) => typeof v === 'string' && NSCONST.test(v) ? v.slice(v.indexOf('.') + 1) : v;
const hexA = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)
    ? (c + 'FF').toUpperCase()
    : typeof c === 'string' && /^#[0-9a-f]{8}$/i.test(c)
        ? c.toUpperCase()
        : c;
function enumOf(prog, v) {
    if (typeof v !== 'string')
        return null;
    const i = v.lastIndexOf('.');
    if (i < 0)
        return null;
    const n = v.slice(0, i), E = prog.enums && (prog.enums[n] || prog.enums[n.replace(/^__L\w+__/, '')]);
    return E ? { name: n, members: E, m: v.slice(i + 1) } : null;
}
function inputMeta(info, site, def, kind, pos, named, generic, prog) {
    if (generic && kind === 'float')
        kind =
            typeof def === 'boolean'
                ? 'bool'
                : typeof def === 'string'
                    ? /^#[0-9a-f]{6,8}$/i.test(def)
                        ? 'color'
                        : 'string'
                    : kind;
    let names;
    if (generic)
        names = IN_ARGS.generic;
    else if (kind === 'int' || kind === 'float')
        names =
            Array.isArray(pos[2]) || Array.isArray(named.options)
                ? IN_ARGS.numopt
                : IN_ARGS.num;
    else if (kind === 'string' ||
        kind === 'timeframe' ||
        kind === 'session' ||
        kind === 'enum')
        names = IN_ARGS.opt;
    else if (kind === 'source')
        names = IN_ARGS.source;
    else if (kind === 'text_area')
        names = IN_ARGS.text_area;
    else
        names = IN_ARGS.plain;
    const a = args(pos, named, names), g = (n) => {
        const i = names.indexOf(n);
        return i < 0 ? undefined : a[i];
    };
    const m = {
        id: 'in_' + site,
        name: g('title') ?? '',
        type: kind,
        defval: kind === 'source'
            ? info.srcName || 'close'
            : kind === 'color'
                ? hexA(def)
                : unNs(def),
    };
    if (g('title') !== undefined)
        m.title = m.name;
    const en = kind === 'enum' ? enumOf(prog, def) : null;
    if (en) {
        const t = (x) => x.title ?? x.name;
        m.defval = t(en.members.find((x) => x.name === en.m) || { name: en.m });
        m.options = en.members.map(t);
        m.enum = en.name;
    }
    for (const k of ['group', 'inline', 'tooltip', 'minval', 'maxval', 'step']) {
        const v = g(k);
        if (v !== undefined && !(typeof v === 'number' && v !== v))
            m[k] = v;
    }
    const opts = g('options');
    if (Array.isArray(opts)) {
        const eo = kind === 'enum' && opts.length ? enumOf(prog, opts[0]) : null;
        m.options = eo
            ? opts.map((o) => {
                const x = eo.members.find((y) => y.name === String(o).slice(String(o).lastIndexOf('.') + 1));
                return x ? (x.title ?? x.name) : o;
            })
            : opts.map(unNs);
    }
    if (kind === 'source' && !m.options)
        m.options = SOURCES.slice();
    if (g('confirm') === true)
        m.confirm = true;
    const act = g('active');
    if (act === false)
        m.active = false;
    const disp = g('display');
    m.display =
        disp === undefined
            ? kind === 'bool' || kind === 'color' || kind === 'text_area'
                ? 'none'
                : 'all'
            : disp === ''
                ? 'none'
                : String(disp);
    return m;
}
/* um passo das variáveis ta.* acumuladas: vela, vela anterior e valor anterior (undefined no começo) */
function taStep(k, b, pb, p) {
    const v = b.volume, c = b.close, pc = pb ? pb.close : NA, rng = b.high - b.low;
    switch (k) {
        case 'ta.accdist':
            return (p || 0) + (rng === 0 ? 0 : ((2 * c - b.low - b.high) / rng) * v);
        case 'ta.obv':
            return pb
                ? (isNa(p) || p === undefined ? 0 : p) + (c > pc ? v : c < pc ? -v : 0)
                : NA;
        case 'ta.pvt':
            return pb
                ? (isNa(p) || p === undefined ? 0 : p) + ((c - pc) / pc) * v
                : NA;
        case 'ta.nvi':
        case 'ta.pvi': {
            if (!pb)
                return 1;
            const base = isNa(p) || p === undefined ? 1 : p;
            return (k === 'ta.nvi' ? v < pb.volume : v > pb.volume)
                ? base + ((c - pc) / pc) * base
                : base;
        }
        case 'ta.wad': {
            if (!pb)
                return 0;
            const gain = c > pc
                ? c - Math.min(b.low, pc)
                : c < pc
                    ? c - Math.max(b.high, pc)
                    : 0;
            return (p || 0) + gain;
        }
        case 'ta.wvad':
            return ((c - b.open) / rng) * v;
        case 'ta.iii':
            return (2 * c - b.high - b.low) / (rng * v);
        default: {
            /* ta.vwap: hlc3 ancorado no dia (sessão 24x7 em UTC) */
            const src = (b.high + b.low + c) / 3, isNew = !pb ||
                !p ||
                Math.floor(pb.time / 864e5) !== Math.floor(b.time / 864e5);
            return isNew ? { pv: src * v, v } : { pv: p.pv + src * v, v: p.v + v };
        }
    }
}
const taValue = (k, x) => (k === 'ta.vwap' ? x.pv / x.v : x);
class Ctx {
    /* um contexto de execução: o gráfico principal ou um request.security (outro ativo/tempo) */
    constructor(run, sym, tf, fn, isMain) {
        this.run = run;
        this.sym = sym;
        this.tf = String(tf);
        this.fn = fn;
        this.isMain = isMain;
        const f = run.feedOf(sym, this.tf);
        this.feed = f;
        this.tfMs = f.ms || TFMS(this.tf);
        this.version = run.prog.version;
        this.tfPeriod = periodOf(this.tf, this.version);
        this.tfMultiplier = parseInt(this.tfPeriod, 10) || 1;
        this.syminfo = run.symInfo(String(sym).replace(/^HA@/, ''));
        this.S = newState();
        this.C = null;
        this.bi = -1;
        this.bar = null;
        this.realtime = false;
        this.confirmed = true;
        this.isNew = true;
        this.isLast = false;
        this.isLastConfirmedHistory = false;
        this.vals = [];
        this.cur =
            NA; /* request.security: valor final por vela + valor da vela em formação */
        this.done = 0; /* velas já fechadas e processadas */
    }
    get bars() {
        return this.feed.bars;
    }
    /* 0.53.8: last_bar_index / last_bar_time — nunca eram preenchidos (vinham na): os padrões gráficos e
       qualquer script que limita a análise às últimas N barras não desenhavam nada */
    get lastBi() {
        const b = this.feed.bars;
        return b && b.length ? b.length - 1 : NaN;
    }
    get lastTime() {
        const b = this.feed.bars;
        return b && b.length ? b[b.length - 1].t : NaN;
    }
    /* limite de laços: 500 mil voltas ou 2 s por execução (laço infinito não trava o servidor) */
    lp() {
        if (++this.loops > 500000 ||
            ((this.loops & 1023) === 0 && Date.now() - this.t0 > 2000))
            throw new PineRuntimeError('Loop is too long (o laço passou do limite de execução).');
    }
    get untrusted() {
        return this.run.untrusted;
    }
    /* ---- usado pelo código gerado ---- */
    F(name, st, pos, named, site) {
        const f = F[name];
        if (!f)
            throw new Unsupported(name + '()');
        return f(this, st, pos, named, site);
    }
    V(name) {
        return V(this, name);
    }
    M(name, st, obj, pos, named) {
        /* método de desenho num id na (ex.: linha ainda não criada): como no TradingView, não faz nada e devolve na */
        if ((obj === undefined ||
            obj === null ||
            (typeof obj === 'number' && obj !== obj)) &&
            ['line', 'label', 'box', 'table', 'linefill', 'polyline', 'matrix'].some((d) => F[d + '.' + name]))
            return NA;
        const k = methodOf(name, obj);
        const f = k && F[k];
        if (!f && name === 'copy' && obj && typeof obj === 'object')
            return this.ucopy(obj);
        if (!f)
            throw new Unsupported('método .' + name + '()');
        return f(this, st, [obj, ...pos], named);
    }
    cs(box, id) {
        return cs(box, id);
    }
    ser(S, box, key) {
        return ser(S, box, key);
    }
    /* índice do histórico fracionário (ex.: x[len/2]) é truncado */
    sg(S, box, key, k) {
        const s = box[key];
        return s ? s.get(Math.trunc(k)) : NA;
    }
    th(S, box, id, v, k) {
        const s = ser(S, box, 't' + id);
        s.set(v);
        return s.get(Math.trunc(k));
    }
    /* histórico gravado uma vez por vela, no fim do script: vs/vh de variável embutida, xs/xh de expressão global */
    xs(S, key, f) {
        let v;
        try {
            v = f();
        }
        catch (e) {
            /* não suportada: o erro aparece só se o script chegar a usá-la */
            if (e instanceof Unsupported)
                return;
            throw e;
        }
        ser(S, S.s, key).set(v);
    }
    xh(S, key, v, k) {
        const i = Math.trunc(k);
        return i === 0 ? v : ser(S, S.s, key).get(i);
    }
    vs(S, name) {
        this.xs(S, 'v:' + name, () => V(this, name));
    }
    vh(S, name, k) {
        return this.xh(S, 'v:' + name, V(this, name), k);
    }
    and(a, b) {
        return !!a && !!b;
    }
    or(a, b) {
        return !!a || !!b;
    }
    /* bool nunca é na na v6: sem valor, vale false */
    bl(x) {
        return x === undefined || x !== x ? false : x;
    }
    eq(a, b) {
        return a === b;
    }
    ne(a, b) {
        return a !== b && a === a && b === b;
    }
    /* for … in: mapa (chave, valor), matriz (linhas), array */
    values(x) {
        return x instanceof Map ? x.values() : x && x.__mat ? x.d : x;
    }
    entries(x) {
        return x instanceof Map
            ? x.entries()
            : x && x.__mat
                ? x.d.entries()
                : x.entries();
    }
    price(n) {
        return n === 'volume' ? this.bar.volume : this.bar[n];
    }
    vol() {
        return this.bar.volume;
    }
    ph(n, k) {
        const i = this.bi - Math.trunc(k);
        if (i < 0)
            return NA;
        const b = i === this.bi ? this.bar : this.barAt(i);
        if (!b)
            return NA;
        switch (n) {
            case 'hl2':
                return (b.high + b.low) / 2;
            case 'hlc3':
                return (b.high + b.low + b.close) / 3;
            case 'ohlc4':
                return (b.open + b.high + b.low + b.close) / 4;
            case 'hlcc4':
                return (b.high + b.low + 2 * b.close) / 4;
            case 'bar_index':
                return i;
            case 'time_close':
                return this.closeTime(b.time);
            default:
                return b[n];
        }
    }
    priceHist(n, k) {
        return this.ph(n, k);
    }
    barAt(i) {
        const x = this.bars[i];
        return x
            ? { time: x.t, open: x.o, high: x.h, low: x.l, close: x.c, volume: x.v }
            : null;
    }
    newDay() {
        const p = this.ph('time', 1);
        return (isNa(p) || Math.floor(p / 864e5) !== Math.floor(this.bar.time / 864e5));
    }
    tfSeconds(tf) {
        const s = String(tf === undefined || tf === '' ? this.tf : tf).toUpperCase(), m = /^(\d*)M$/.exec(s);
        return m ? (+m[1] || 1) * 2628003 : TFMS(s) / 1000;
    }
    tfChange(st, tf) {
        const k = periodKey(this.bar.time, tf || this.tf);
        const p = st.k === undefined || st.b === this.bi ? st.pk : st.k;
        if (st.b !== this.bi) {
            st.pk = st.k;
            st.b = this.bi;
        }
        st.k = k;
        return p !== undefined && p !== k;
    }
    /* fechamento da vela que abre em t (o mês tem o tamanho do calendário) */
    closeTime(t) {
        if (this.monthly === undefined)
            this.monthly = /M$/i.test(this.tf);
        return this.monthly ? this.timeCloseOf(this.tf, t) : t + this.tfMs;
    }
    /* abertura da vela de n velas atrás (n < 0: vela futura, pelo tempo do gráfico) */
    timeAt(n) {
        if (!n)
            return this.bar.time;
        const k = Math.trunc(n);
        return k > 0 ? this.ph('time', k) : this.bar.time - k * this.tfMs;
    }
    timeCloseOf(tf, t = this.bar.time, back = 0) {
        const s = String(tf || this.tf).toUpperCase();
        const st = this.timeOf(tf, t, back);
        if (/^\d*M$/.test(s)) {
            const d = new Date(st);
            return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + (+s.slice(0, -1) || 1), 1);
        }
        return st + TFMS(s);
    }
    timeOf(tf, t = this.bar.time, back = 0) {
        /* o próprio tempo do gráfico: a abertura da vela (as velas de 1W/1M já vêm alinhadas pela fonte) */
        const own = !tf || String(tf) === String(this.tf) || tf === this.tfPeriod;
        if (own && !back)
            return t;
        const s = String(tf || this.tf).toUpperCase();
        let r = own ? t : periodStart(t, s);
        if (back) {
            const m = /^(\d*)M$/.exec(s);
            if (m) {
                const d = new Date(r);
                r = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - (+m[1] || 1) * back, 1);
            }
            else
                r -= back * TFMS(s);
        }
        return r;
    }
    udt(T, pos, named) {
        const o = {};
        const d = T.defaults();
        T.fields.forEach((f, i) => {
            o[f] = d[i];
        });
        const a = args(pos, named, T.fields);
        T.fields.forEach((f, i) => {
            if (a[i] !== undefined)
                o[f] = a[i];
        });
        if (!T.varip.length)
            return o;
        const vals = {};
        for (const f of T.varip)
            vals[f] = o[f];
        return varipFields(o, T.varip, vals);
    }
    /* cópia rasa de um objeto do usuário */
    ucopy(x) {
        if (!x || typeof x !== 'object')
            return NA;
        const o = { ...x };
        if (!x.__varip)
            return o;
        const { fields, vals } = x.__varip;
        return varipFields(o, fields, { ...vals });
    }
    /* variáveis ta.* (ta.obv, ta.accdist, ta.vwap…): calculadas em todas as velas, mesmo que o script só as leia em algumas */
    taVar(name) {
        const tv = this._tv || (this._tv = {}), st = tv[name] || (tv[name] = { i: -1, p: undefined });
        if (st.i >= this.bi) {
            st.i = -1;
            st.p = undefined;
        }
        for (let i = st.i + 1; i < this.bi; i++) {
            st.p = taStep(name, this.barAt(i), i ? this.barAt(i - 1) : null, st.p);
            st.i = i;
        }
        const pb = this.bi ? this.barAt(this.bi - 1) : null;
        return taValue(name, taStep(name, this.bar, pb, st.p));
    }
    draw(kind, pos, named) {
        return { __kind: kind, pos, named };
    }
    /* indicator(…): título, sobreposição, formato, limites de desenhos */
    meta(kind, pos, named) {
        if (!this.isMain || this.run.indicator)
            return;
        if (kind === 'strategy') {
            const c = STRAT.config(pos, named, this.version || 5);
            this.run.stratCfg = c;
            this.run.indicator = {
                title: c.title,
                shorttitle: c.shorttitle,
                overlay: c.overlay,
                format: c.format,
                precision: c.precision,
                scale: c.scale,
            };
            this.run.limits = {
                label: c.max_labels_count,
                line: c.max_lines_count,
                box: c.max_boxes_count,
                polyline: c.max_polylines_count,
            };
            return;
        }
        const a = args(pos, named, [
            'title',
            'shorttitle',
            'overlay',
            'format',
            'precision',
            'scale',
            'max_bars_back',
            'timeframe',
            'timeframe_gaps',
            'explicit_plot_zorder',
            'max_lines_count',
            'max_labels_count',
            'max_boxes_count',
            'calc_bars_count',
            'max_polylines_count',
        ]);
        const I = {
            title: a[0] ?? '',
            shorttitle: a[1] ?? '',
            overlay: !!a[2],
            format: String(a[3] ?? 'format.inherit').replace('format.', ''),
            precision: a[4],
            scale: String(a[5] ?? 'scale.points').replace('scale.', ''),
        };
        this.run.indicator = I;
        this.run.limits = {
            label: a[11] || 50,
            line: a[10] || 50,
            box: a[12] || 50,
            polyline: a[14] || 50,
        };
    }
    input(site, def, kind, pos, named, generic) {
        if (this.run.metaOut && this.isMain && !(site in this.run.metaOut))
            this.run.metaOut[site] = inputMeta(this.run.prog.inputs[site] || {}, site, def, kind, pos || [], named || {}, generic, this.run.prog);
        /* valor dado pelo usuário: por posição (in_<n>, como o app e o TradingView) ou pelo título da entrada */
        let ov = this.run.inputs['in_' + site];
        if (ov === undefined) {
            const meta = this.run.prog.inputs[site];
            if (meta && meta.title && meta.title in this.run.inputs)
                ov = this.run.inputs[meta.title];
        }
        if (ov === undefined || ov === null || ov === '')
            return kind === 'source' ? def : def;
        if (kind === 'source' && typeof ov === 'string')
            return V(this, ov);
        if (kind === 'int' ||
            kind === 'float' ||
            kind === 'price' ||
            kind === 'time')
            return Number(ov);
        if (kind === 'bool')
            return ov === true || ov === 'true';
        /* valor vindo da janela sem o prefixo (bottom_right) ou pelo título do enum: volta para o formato interno */
        if (typeof ov === 'string' && typeof def === 'string') {
            if (NSCONST.test(def) && !NSCONST.test(ov))
                return def.slice(0, def.indexOf('.') + 1) + ov;
            const en = enumOf(this.run.prog, def);
            if (en) {
                const x = en.members.find((y) => (y.title ?? y.name) === ov || y.name === ov);
                return x ? en.name + '.' + x.name : def;
            }
        }
        return ov;
    }
    plot(kind, site, pos, named) {
        if (this.isMain)
            this.run.recPlot(kind, site, pos, named, this);
        return { __plot: site };
    }
    /* log.info/warning/error: console do script no app ("[horário da vela] mensagem") */
    log(lvl, msg) {
        if (!this.isMain || !this.run.chart)
            return;
        const L = this.run.logs;
        L.push({ lvl, msg: `[${new Date(this.bar.time).toISOString()}] ${msg}` });
        if (L.length > 600)
            L.splice(0, 300);
    }
    alert(st, msg, freq) {
        if (this.isMain)
            this.run.recAlert(st, msg, freq, this);
    }
    sec(k, sym, tf, cap, opt) {
        return this.run.security(this, k, sym, tf, cap, opt);
    }
    secl(k, sym, tf, cap, opt) {
        return this.run.securityLower(this, k, sym, tf, cap, opt);
    }
    /* ---- execução ---- */
    setBar(i) {
        const b = this.bars[i];
        this.bi = i;
        this.bar = {
            time: b.t,
            open: b.o,
            high: b.h,
            low: b.l,
            close: b.c,
            volume: b.v,
        };
    }
    exec(S, cap) {
        this.loops = 0;
        this.t0 = Date.now();
        this.curS = S;
        if (this.isMain) {
            const sc = this.run.stratCfg;
            if (!sc) {
                const v = this.fn.main(S, this);
                if (this.run.stratCfg)
                    STRAT.endBar(S.strat || (S.strat = STRAT.newBroker(this.run.stratCfg)), this, this.bar);
                return v;
            }
            const B = S.strat || (S.strat = STRAT.newBroker(sc));
            STRAT.process(B, this, this.bar);
            const v = this.fn.main(S, this);
            STRAT.endBar(B, this, this.bar);
            return v;
        }
        return this.fn.SEC[this.secK](S, this, cap);
    }
    /* executa as velas fechadas ainda não processadas (histórico): sem volta atrás, estado definitivo */
    history(upTo, cap) {
        const S = this.C || this.S;
        for (let i = this.done; i < upTo; i++) {
            this.setBar(i);
            this.isNew = true;
            this.confirmed = true;
            this.realtime = false;
            this.isLast = i === this.run.lastIndexFor(this, i);
            this.isLastConfirmedHistory = i === upTo - 1;
            const v = this.exec(S, cap);
            if (!this.isMain)
                this.vals[i] = v;
            for (const s of S.ser)
                s.commit(5000);
        }
        this.done = Math.max(this.done, upTo);
        this.C = S;
    }
    /* vela em formação (índice i): executa numa cópia do estado (volta atrás no próximo tick) */
    tick(i, cap, isNew) {
        this.setBar(i);
        this.isNew = isNew;
        this.confirmed = false;
        this.realtime = true;
        this.isLast = true;
        this.isLastConfirmedHistory = false;
        const S = cloneState(this.C || this.S);
        const v = this.exec(S, cap);
        if (!this.isMain)
            this.cur = v;
        return v;
    }
}
class Run {
    constructor(src, o) {
        this.prog =
            typeof src === 'string'
                ? compile(src, { libResolver: o.libResolver })
                : src;
        this.fn = new Function(this.prog.js)();
        this.feeds = o.feeds;
        this.symInfo = o.symInfo;
        this.inputs = o.inputs || {};
        this.sym = o.sym;
        this.tf = String(o.tf);
        this.untrusted = !!o.untrusted;
        this.noPlots = !!o.noPlots;
        this.live = false;
        this.main = new Ctx(this, this.sym, this.tf, this.fn, true);
        this.secs = new Map();
        /* limite opcional de chamadas únicas de request.*() (mesmo critério do TradingView: ponto do código + ativo + tempo).
           Sem limite por padrão. Referência para não perder desempenho: o TradingView aceita 40 nos planos comuns e 64 nos
           profissionais (Pine v6). O TradingMiu passa maxSecs: 64 (app e servidor). */
        this.maxSecs = o.maxSecs > 0 ? o.maxSecs : Infinity;
        this.plots = {};
        this.alerts = [];
        this.alertSink = o.onAlert || null;
        this.alertState = new Map();
        this.limits = { label: 50, line: 50, box: 50, polyline: 50 };
        this.indicator = null;
        this.chart = !!o.chart;
        this.cplots = {};
        this.ckeys = {};
        this.logs = [];
        this.chartBg = o.bg;
        /* 0.50.2: área visível do gráfico (ms) para chart.left/right_visible_bar_time; a direita pode passar da última vela (borda da escala de preços) */
        this.visL = o.visL;
        this.visR = o.visR;
        this.chartFg = o.fg;
        if (this.chart)
            this.alertHistory = true;
    }
    lastIndexFor(ctx, _i) {
        return ctx.bars.length - 1;
    }
    /* velas de um ativo; "HA@<ativo>" (ticker.heikinashi) = velas Heikin Ashi calculadas das velas normais */
    feedOf(sym, tf) {
        if (typeof sym === 'string' && sym.startsWith('HA@')) {
            const base = this.feedOf(sym.slice(3), tf);
            let key = '', cache = [];
            return {
                ms: base.ms,
                get bars() {
                    const b = base.bars, k = b.length +
                        ':' +
                        (b.length ? b[b.length - 1].c + ':' + b[b.length - 1].t : '');
                    if (k === key)
                        return cache;
                    key = k;
                    cache = [];
                    for (let i = 0; i < b.length; i++) {
                        const x = b[i], c = (x.o + x.h + x.l + x.c) / 4, p = cache[i - 1], o = p ? (p.o + p.c) / 2 : (x.o + x.c) / 2;
                        cache.push({
                            t: x.t,
                            o,
                            h: Math.max(x.h, o, c),
                            l: Math.min(x.l, o, c),
                            c,
                            v: x.v,
                        });
                    }
                    return cache;
                },
            };
        }
        return this.feeds(sym, tf);
    }
    /* ---- saídas ---- */
    recPlot(kind, site, pos, named, ctx) {
        if (this.noPlots)
            return;
        if (this.chart)
            return this.recChart(kind, site, pos, named, ctx);
        if (kind === 'fill' || kind === 'barcolor')
            return;
        const meta = this.prog.plots[site];
        /* sem título: "#<n>" para plot (n = posição entre todas as saídas) e "<tipo>#<n>" para os demais (n = posição entre os do mesmo tipo) */
        const key = meta.title
            ? meta.title
            : kind === 'plot' || kind === 'hline'
                ? '#' + site
                : kind + '#' + meta.kindIdx;
        const p = this.plots[key] || (this.plots[key] = { kind, v: [], c: [] });
        let v, c;
        if (kind === 'hline') {
            const a = args(pos, named, ['price', 'title', 'color']);
            v = a[0];
            c = a[2];
        }
        else if (kind === 'bgcolor') {
            const a = args(pos, named, ['color']);
            v = NA;
            c = a[0];
        }
        else if (kind === 'plotcandle' || kind === 'plotbar') {
            const a = args(pos, named, ['open', 'high', 'low', 'close']);
            v = a[3];
        }
        else {
            const a = args(pos, named, ['series', 'title', 'color']);
            v = a[0];
            c = kind === 'plot' ? a[2] : undefined;
        }
        if (typeof v === 'boolean')
            v = v ? 1 : 0;
        /* offset (deslocamento na tela) não muda o valor da vela: fica para a etapa dos gráficos */
        const at = ctx.bi;
        p.v[at] = isNa(v) ? null : v;
        if (c !== undefined)
            p.c[at] = isNa(c) ? null : c;
    }
    recAlert(st, msg, freq, ctx) {
        if (!ctx.realtime && !this.alertHistory)
            return;
        /* frequência: freq_all a cada execução; freq_once_per_bar só a 1ª da vela (por ponto de chamada); freq_once_per_bar_close só no fechamento */
        if (freq === 'alert.freq_once_per_bar_close' && !ctx.confirmed)
            return;
        /* execução de fechamento (roda quando a vela seguinte chega, com os dados do último tick): só os alertas "no fechamento" —
           os demais já tiveram a vez no último tick, que no TradingView é a própria execução de fechamento */
        if (ctx.closing && freq !== 'alert.freq_once_per_bar_close')
            return;
        if (freq === 'alert.freq_once_per_bar') {
            const k = st;
            const last = this.alertState.get(k);
            if (last === ctx.bi)
                return;
            this.alertState.set(k, ctx.bi);
        }
        const a = { time: ctx.bar.time, bi: ctx.bi, msg: String(msg), freq };
        if (this.chart && this.alerts.length > 2000)
            this.alerts.shift();
        this.alerts.push(a);
        if (this.alertSink)
            this.alertSink(a);
    }
    /* ---- gráfico do app: saída no formato que a tela desenha ---- */
    recChart(kind, site, pos, named, ctx) {
        const meta = this.prog.plots[site];
        const key = meta.title
            ? meta.title
            : kind === 'plot' || kind === 'hline'
                ? '#' + site
                : kind === 'fill' && meta.kindIdx === 0
                    ? 'fill'
                    : kind + '#' + meta.kindIdx;
        this.ckeys[site] = key;
        const t = ctx.bar.time;
        const disp = (v) => v === undefined ? undefined : v === '' || isNa(v) ? 'none' : String(v);
        const col = (c) => (isNa(c) ? null : c);
        let P = this.cplots[key], o, entry;
        const first = !P;
        switch (kind) {
            case 'plot': {
                const [series, , color, linewidth, style, , , offset, , , , display, , , , linestyle,] = args(pos, named, [
                    'series',
                    'title',
                    'color',
                    'linewidth',
                    'style',
                    'trackprice',
                    'histbase',
                    'offset',
                    'join',
                    'editable',
                    'show_last',
                    'display',
                    'format',
                    'precision',
                    'force_overlay',
                    'linestyle',
                ]);
                if (first)
                    o = {
                        color: col(color) ?? undefined,
                        linewidth,
                        style: style ? String(style).replace('plot.', '') : undefined,
                        offset,
                        display: disp(display),
                        linestyle: linestyle
                            ? String(linestyle).replace(/^plot\.linestyle_/, '')
                            : undefined,
                    };
                entry = {
                    time: t,
                    value: typeof series === 'boolean'
                        ? +series
                        : isNa(series)
                            ? null
                            : series,
                    options: color === undefined
                        ? { color: '#2962ff' }
                        : isNa(color)
                            ? {}
                            : { color },
                };
                if (offset)
                    entry.options.offset = offset;
                break;
            }
            case 'hline': {
                const [price, , color, linestyle, linewidth, , display] = args(pos, named, [
                    'price',
                    'title',
                    'color',
                    'linestyle',
                    'linewidth',
                    'editable',
                    'display',
                ]);
                if (first)
                    o = {
                        color: col(color) ?? '#787B86',
                        linestyle: linestyle
                            ? String(linestyle).replace('hline.style_', '')
                            : undefined,
                        linewidth,
                        style: 'hline',
                        display: disp(display),
                    };
                entry = { time: t, value: price, options: { color: col(color) } };
                break;
            }
            case 'fill': {
                const grad = typeof pos[2] === 'number' || (named && 'top_value' in named);
                const a = grad
                    ? args(pos, named, [
                        'plot1',
                        'plot2',
                        'top_value',
                        'bottom_value',
                        'top_color',
                        'bottom_color',
                        'title',
                        'display',
                    ])
                    : args(pos, named, [
                        'plot1',
                        'plot2',
                        'color',
                        'title',
                        'editable',
                        'show_last',
                        'fillgaps',
                        'display',
                    ]);
                const k1 = a[0] && this.ckeys[a[0].__plot], k2 = a[1] && this.ckeys[a[1].__plot];
                const c = grad ? (a[4] ?? a[5]) : a[2];
                if (first)
                    o = grad
                        ? {
                            plot1: k1,
                            plot2: k2,
                            style: 'fill',
                            gradient: true,
                            display: disp(a[7]),
                        }
                        : {
                            plot1: k1,
                            plot2: k2,
                            color: col(c),
                            style: 'fill',
                            display: disp(a[7]),
                        };
                entry = {
                    time: t,
                    value: null,
                    options: grad ? {} : { color: col(c) },
                };
                break;
            }
            case 'plotshape':
            case 'plotchar': {
                const names = kind === 'plotshape'
                    ? [
                        'series',
                        'title',
                        'style',
                        'location',
                        'color',
                        'offset',
                        'text',
                        'textcolor',
                        'editable',
                        'size',
                        'show_last',
                        'display',
                    ]
                    : [
                        'series',
                        'title',
                        'char',
                        'location',
                        'color',
                        'offset',
                        'text',
                        'textcolor',
                        'editable',
                        'size',
                        'show_last',
                        'display',
                    ];
                const [series, , sh, loc, color, offset, text, textcolor, , size, , display,] = args(pos, named, names);
                const SH = {
                    xcross: 'xcross',
                    cross: 'cross',
                    triangleup: 'triangle_up',
                    triangledown: 'triangle_down',
                    flag: 'flag',
                    circle: 'circle',
                    arrowup: 'arrow_up',
                    arrowdown: 'arrow_down',
                    labelup: 'label_up',
                    labeldown: 'label_down',
                    square: 'square',
                    diamond: 'diamond',
                };
                const LOC = {
                    abovebar: 'AboveBar',
                    belowbar: 'BelowBar',
                    top: 'Top',
                    bottom: 'Bottom',
                    absolute: 'Absolute',
                };
                const location = LOC[String(loc ?? 'location.abovebar').replace('location.', '')] ||
                    'AboveBar';
                const shape = kind === 'plotshape'
                    ? 'shape_' +
                        (SH[String(sh ?? 'shape.xcross').replace('shape.', '')] ||
                            'xcross')
                    : undefined;
                const chr = kind === 'plotchar' ? (sh ?? '★') : undefined;
                const sz = size ? String(size).replace('size.', '') : undefined;
                if (first)
                    o = {
                        style: kind === 'plotshape' ? 'shape' : 'char',
                        location,
                        color: col(color) ?? '#2962FF',
                        size: sz,
                        text,
                        textcolor: col(textcolor) ?? undefined,
                        shape,
                        char: chr,
                        offset,
                        display: disp(display),
                    };
                entry = {
                    time: t,
                    value: isNa(series) ? null : series,
                    options: {
                        color: col(color) ?? '#2962FF',
                        shape,
                        char: chr,
                        location,
                        text,
                        textcolor: col(textcolor) ?? undefined,
                        size: sz,
                    },
                };
                if (offset)
                    entry.options.offset = offset;
                break;
            }
            case 'plotarrow': {
                const [series, , colorup, colordown, offset, , , , , display] = args(pos, named, [
                    'series',
                    'title',
                    'colorup',
                    'colordown',
                    'offset',
                    'minheight',
                    'maxheight',
                    'editable',
                    'show_last',
                    'display',
                ]);
                if (first)
                    o = {
                        style: 'shape',
                        colorup: col(colorup) ?? '#4CAF50',
                        colordown: col(colordown) ?? '#FF5252',
                        offset,
                        display: disp(display),
                    };
                entry = {
                    time: t,
                    value: isNa(series) ? null : series,
                    options: {
                        color: series >= 0
                            ? (col(colorup) ?? '#4CAF50')
                            : (col(colordown) ?? '#FF5252'),
                    },
                };
                break;
            }
            case 'plotcandle':
            case 'plotbar': {
                const names = kind === 'plotcandle'
                    ? [
                        'open',
                        'high',
                        'low',
                        'close',
                        'title',
                        'color',
                        'wickcolor',
                        'editable',
                        'show_last',
                        'bordercolor',
                        'display',
                    ]
                    : [
                        'open',
                        'high',
                        'low',
                        'close',
                        'title',
                        'color',
                        'editable',
                        'show_last',
                        'display',
                    ];
                const a = args(pos, named, names);
                const color = a[5], wick = kind === 'plotcandle' ? a[6] : undefined, border = kind === 'plotcandle' ? a[9] : undefined;
                if (first)
                    o = {
                        style: kind === 'plotcandle' ? 'candle' : 'bar',
                        color: col(color) ?? '#2962FF',
                        wickcolor: col(wick) ?? undefined,
                        bordercolor: col(border) ?? undefined,
                        display: disp(kind === 'plotcandle' ? a[10] : a[8]),
                    };
                const q = [a[0], a[1], a[2], a[3]];
                entry = {
                    time: t,
                    value: q.some(isNa) ? null : q,
                    options: {
                        color: col(color),
                        wickcolor: col(wick) ?? undefined,
                        bordercolor: col(border) ?? undefined,
                    },
                };
                break;
            }
            case 'bgcolor':
            case 'barcolor': {
                const [color, offset, , , , display] = args(pos, named, [
                    'color',
                    'offset',
                    'editable',
                    'show_last',
                    'title',
                    'display',
                ]);
                if (first)
                    o = {
                        color: null,
                        style: kind === 'bgcolor' ? 'background' : 'barcolor',
                        offset,
                        display: disp(display),
                    };
                entry = { time: t, value: null, options: { color: col(color) } };
                break;
            }
            default:
                return;
        }
        if (first) {
            for (const k of Object.keys(o))
                if (o[k] === undefined)
                    delete o[k];
            P = this.cplots[key] = { options: o, data: [] };
        }
        if (entry.options)
            for (const k of Object.keys(entry.options))
                if (entry.options[k] === undefined)
                    delete entry.options[k];
        const d = P.data;
        if (d.length && d[d.length - 1].time === t)
            d[d.length - 1] = entry;
        else
            d.push(entry);
    }
    /* resultado: {plots, indicator, strategy, alerts, warnings, times} */
    chartResult() {
        const m = this.main, S = m.C || m.S;
        const { drawingsOut } = require('./rt/draw');
        const times = m.bars
            .slice(0, Math.max(m.done, m.lastTickBar === undefined ? 0 : m.lastTickBar + 1))
            .map((b) => b.t);
        const plots = Object.assign({}, this.cplots, drawingsOut(S, times[times.length - 1]));
        const title = this.prog.title || '';
        return {
            plots,
            indicator: this.indicator || {
                title,
                shorttitle: '',
                overlay: false,
                format: 'inherit',
                scale: 'points',
            },
            strategy: this.stratCfg && S.strat
                ? STRAT.result(S.strat, m, m.bars[Math.max(0, times.length - 1)].c)
                : null,
            alerts: this.alerts.map((a) => ({ time: a.time, message: a.msg, title })),
            warnings: [],
            times,
        };
    }
    /* ---- request.security ---- */
    security(from, k, sym, tf, cap, opt) {
        const key = k + '|' + sym + '|' + tf;
        let c = this.secs.get(key);
        if (!c) {
            if (this.secs.size >= this.maxSecs)
                throw new PineRuntimeError(`o script executa chamadas únicas demais de request.*() (máximo ${this.maxSecs})`);
            c = new Ctx(this, sym, tf === '' ? from.tf : tf, this.fn, false);
            c.secK = k;
            c.cap = cap;
            c.ptr = 0;
            this.secs.set(key, c);
        }
        const T = from.closeTime(from.bar.time); /* fechamento da vela do gráfico */
        const bars = c.bars;
        /* gráfico do app: a última vela está em formação — o outro tempo também entra com a vela em formação (como no TradingView) */
        const chartLast = this.chart &&
            from.isMain &&
            from.bi === from.bars.length - 1 &&
            !opt.lookahead;
        if (chartLast) {
            const n0 = c.done;
            let n = n0;
            while (n < bars.length && c.closeTime(bars[n].t) <= T)
                n++;
            if (n > c.done)
                c.history(n, cap);
            if (n < bars.length && bars[n].t <= from.bar.time) {
                c.tick(n, cap, true);
                return c.cur;
            }
            return n > 0 ? c.vals[n - 1] : NA;
        }
        if (!from.realtime) {
            /* histórico: processa as velas fechadas até o fechamento desta vela do gráfico */
            let n = c.done;
            while (n < bars.length && c.closeTime(bars[n].t) <= T)
                n++;
            if (opt.lookahead) {
                while (n < bars.length && bars[n].t <= from.bar.time)
                    n++;
            }
            if (n > c.done)
                c.history(n, cap);
            const j = opt.lookahead ? n - 1 : n - 1;
            if (j < 0)
                return NA;
            if (opt.gaps && c.lastJ === j && c.lastFrom !== from.bi) {
                c.lastFrom = from.bi;
                return NA;
            }
            c.lastJ = j;
            c.lastFrom = from.bi;
            return c.vals[j];
        }
        /* ao vivo: velas fechadas do outro tempo + a vela em formação (valor em desenvolvimento) */
        /* execução de fechamento: vale a hora em que a vela do gráfico fechou, e não a do tick que abriu a seguinte — senão a
           vela do outro tempo que fechou junto já contava como anterior, uma vela antes do histórico */
        const end = this.closeAt;
        const now = end === undefined ? this.now : end;
        let n = c.done;
        while (n < bars.length && c.closeTime(bars[n].t) <= now)
            n++;
        if (n > c.done)
            c.history(n, cap);
        if (end !== undefined)
            while (n > 0 && bars[n - 1].t >= end)
                n--;
        if (n >= c.done &&
            n < bars.length &&
            (end === undefined || bars[n].t < end)) {
            if (c.tickAt !== this.tickNo) {
                c.tickAt = this.tickNo;
                c.tick(n, cap, n !== c.lastTickBar);
                c.lastTickBar = n;
            }
            return c.cur;
        }
        return n > 0 ? c.vals[n - 1] : NA;
    }
    /* ---- request.security_lower_tf: os valores de cada vela do tempo menor dentro da vela do gráfico (array; tupla → tupla de arrays) ---- */
    securityLower(from, k, sym, tf, cap, opt) {
        tf = tf === '' ? from.tf : String(tf);
        if (TFMS(tf) > from.tfMs)
            throw new PineRuntimeError(`request.security_lower_tf: o tempo ${tf} é maior que o do gráfico`);
        const key = 'L' + k + '|' + sym + '|' + tf;
        let c = this.secs.get(key);
        if (!c) {
            if (this.secs.size >= this.maxSecs)
                throw new PineRuntimeError(`o script executa chamadas únicas demais de request.*() (máximo ${this.maxSecs})`);
            c = new Ctx(this, sym, tf, this.fn, false);
            c.secK = k;
            c.cap = cap;
            this.secs.set(key, c);
        }
        const bars = c.bars, t0 = from.bar.time, T = from.closeTime(t0);
        const live = from.realtime ||
            (this.chart && from.isMain && from.bi === from.bars.length - 1);
        const lim = live && this.now !== undefined ? Math.min(T, this.now) : T;
        let n = c.done;
        while (n < bars.length && c.closeTime(bars[n].t) <= lim)
            n++;
        if (n > c.done)
            c.history(n, cap);
        /* primeira vela do tempo menor dentro desta vela do gráfico */
        let i = n;
        while (i > 0 && bars[i - 1].t >= t0)
            i--;
        const vs = [];
        for (let j = i; j < n; j++)
            vs.push(c.vals[j]);
        if (live && n < bars.length && bars[n].t >= t0 && bars[n].t < T) {
            if (c.tickAt !== this.tickNo || this.tickNo === undefined) {
                c.tickAt = this.tickNo;
                c.tick(n, cap, n !== c.lastTickBar);
                c.lastTickBar = n;
            }
            vs.push(c.cur);
        }
        if (!opt.tuple)
            return vs;
        const out = [];
        for (let q = 0; q < opt.tuple; q++)
            out.push(vs.map((v) => (Array.isArray(v) ? v[q] : NA)));
        return out;
    }
    /* ---- varip (travas que não voltam atrás): exportar/restaurar, para um reinício não esquecer o que já disparou ---- */
    exportVarip() {
        const out = {}, S = this.main.C || this.main.S;
        const enc = (v) => v instanceof Map
            ? { __map: [...v.entries()].map(([k, x]) => [k, enc(x)]) }
            : Array.isArray(v)
                ? v.map(enc)
                : typeof v === 'number' && v !== v
                    ? { __nan: 1 }
                    : v;
        const box = (b, path) => {
            const o = {};
            let n = 0;
            for (const k of Object.keys(b)) {
                if (k === '__noclone')
                    continue;
                o[k] = enc(b[k]);
                n++;
            }
            if (n)
                out[path] = o;
        };
        const walkC = (c, path) => {
            for (const id of Object.keys(c)) {
                const x = c[id];
                if (x && x.vp)
                    box(x.vp, path + id);
                if (x && x.c)
                    walkC(x.c, path + id + '/');
            }
        };
        box(S.vp, '');
        walkC(S.c, '/');
        return {
            bar: this.main.bars[this.main.done - 1]?.t ?? null,
            vp: out,
            once: [...this.alertState.entries()],
        };
    }
    importVarip(snap) {
        if (!snap || !snap.vp)
            return 0;
        const S = this.main.C || this.main.S;
        const dec = (v) => v && v.__map
            ? new Map(v.__map.map(([k, x]) => [k, dec(x)]))
            : v && v.__nan
                ? NaN
                : Array.isArray(v)
                    ? v.map(dec)
                    : v;
        let n = 0;
        for (const [path, o] of Object.entries(snap.vp)) {
            let b;
            if (path === '')
                b = S.vp;
            else {
                let c = S.c;
                const ids = path.slice(1).split('/');
                let x = null;
                for (const id of ids) {
                    x = c && c[id];
                    if (!x)
                        break;
                    c = x.c;
                }
                b = x && x.vp;
            }
            if (!b)
                continue;
            for (const k of Object.keys(o)) {
                b[k] = dec(o[k]);
                n++;
            }
        }
        return n;
    }
    /* ---- histórico completo (todas as velas fechadas) ---- */
    runHistory(upTo) {
        const m = this.main;
        m.history(upTo === undefined ? m.bars.length : upTo);
        return this;
    }
    /* ---- ao vivo: chamar a cada tick; as velas do gráfico (e dos outros ativos) já atualizadas nos feeds ---- */
    tick(now) {
        this.live = true;
        this.now = now;
        this.tickNo = (this.tickNo || 0) + 1;
        const m = this.main, last = m.bars.length - 1;
        /* velas que fecharam desde o último tick: fecha com uma execução confirmada (alertas "no fechamento") */
        while (m.done < last) {
            const i = m.done;
            if (m.lastTickBar === i) {
                m.setBar(i);
                m.isNew = false;
                m.confirmed = true;
                m.realtime = true;
                m.isLast = false;
                m.closing = true;
                this.closeAt = m.closeTime(m.bar.time);
                const S = cloneState(m.C || m.S);
                try {
                    m.exec(S);
                }
                finally {
                    m.closing = false;
                    this.closeAt = undefined;
                    /* o tick que abriu a vela seguinte recalcula os outros tempos com a hora dele */
                    this.tickNo++;
                }
                for (const s of S.ser)
                    s.commit(5000);
                m.C = S;
                m.done = i + 1;
            }
            else
                m.history(i + 1);
        }
        const isNew = m.lastTickBar !== last;
        m.lastTickBar = last;
        m.tick(last, undefined, isNew);
    }
}
/* entradas do script (para a janela de configurações): roda a primeira vela com dados fictícios e anota cada input.* */
function inputsMeta(src, opts = {}) {
    const prog = typeof src === 'string'
        ? compile(src, { libResolver: opts.libResolver })
        : src;
    const t0 = Date.UTC(2024, 0, 1), bars = [0, 1].map((i) => ({
        t: t0 + i * 864e5,
        o: 1,
        h: 1,
        l: 1,
        c: 1,
        v: 1,
    }));
    const run = new Run(prog, {
        feeds: (s, tf) => ({ bars, ms: TFMS(String(tf || 'D')) }),
        symInfo: () => ({
            mintick: 0.01,
            ticker: 'X',
            tickerid: 'X:X',
            type: 'crypto',
            currency: 'USD',
        }),
        sym: 'X:X',
        tf: 'D',
        noPlots: true,
    });
    run.metaOut = {};
    let err = null;
    try {
        run.main.history(1);
    }
    catch (e) {
        err = e;
    }
    const out = Object.keys(run.metaOut)
        .map(Number)
        .sort((x, y) => x - y)
        .map((k) => run.metaOut[k]);
    /* entradas que não rodaram na primeira vela (dentro de if/função não chamada): ficam de fora → quem chamou decide */
    return {
        inputs: out,
        total: prog.inputs.length,
        complete: out.length === prog.inputs.length,
        error: err ? String(err.message || err) : null,
    };
}
module.exports = { Run, Ctx, TFMS, compile, inputsMeta };
