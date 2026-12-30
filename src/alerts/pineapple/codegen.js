/* gerado de steify/Pineapple (TypeScript) — não editar aqui, ver ORIGEM.md */
/* Pineapple Compiler — geração de código: AST (já resolvida) → JavaScript.
 *
 * O script vira uma função main(S, R) executada uma vez por vela (e por tick ao vivo):
 *  - S = estado que volta atrás a cada tick (var, séries, estado de cada ponto de chamada); S.vp = varip (não volta);
 *  - R = contexto de execução (vela atual, entradas, saídas, request.security…), ver run.js.
 * Variáveis comuns viram `let` do JavaScript; `var` guarda em S.v (ou no estado da chamada, dentro de funções); variáveis com
 * histórico (x[1]) ganham uma série. Cada chamada de ta.*, de função do usuário e de request.security tem um id: o estado
 * dela fica em box.c[id] (box = S no escopo global, ou o estado da chamada da função).
 * Cada request.security vira também uma função SEC[k](S, R, cap) com só os comandos globais de que a expressão depende
 * (fatia do script), executada nas velas do outro ativo/tempo. */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const { parse } = require('./parser');
const { resolve, BUILTIN_TOP } = require('./resolve');
const { inlineImports } = require('./imports');
const { F: BUILTIN_F } = require('./rt/lib');
const NAMESPACES = new Set([
    'ta',
    'math',
    'str',
    'array',
    'map',
    'matrix',
    'request',
    'input',
    'color',
    'line',
    'label',
    'box',
    'table',
    'polyline',
    'linefill',
    'chart',
    'ticker',
    'timeframe',
    'syminfo',
    'barstate',
    'strategy',
    'runtime',
    'log',
    'session',
    'plot',
    'shape',
    'size',
    'location',
    'position',
    'alert',
    'extend',
    'xloc',
    'yloc',
    'text',
    'font',
    'order',
    'scale',
    'display',
    'format',
    'barmerge',
    'hline',
    'currency',
    'dividends',
    'earnings',
    'splits',
    'adjustment',
    'backadjustment',
    'settlement_as_close',
    'dayofweek',
]);
const PLOTS = new Set([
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
]);
const PRICE = new Set(['open', 'high', 'low', 'close', 'volume', 'time']);
const PRICE_SRC = new Set([
    'open',
    'high',
    'low',
    'close',
    'volume',
    'hl2',
    'hlc3',
    'ohlc4',
    'hlcc4',
]);
/* nomes de campo proibidos (dariam acesso ao protótipo dos objetos do JavaScript) */
const BAD_PROP = (n) => /^__/.test(n) ||
    [
        'constructor',
        'prototype',
        'hasOwnProperty',
        'valueOf',
        'toString',
        'isPrototypeOf',
        'propertyIsEnumerable',
        'toLocaleString',
    ].includes(n);
class CompileError extends Error {
    constructor(msg, n) {
        super(n ? `${n.line}:${n.col}: ${msg}` : msg);
        this.name = 'CompileError';
    }
}
function compile(src, opts = {}) {
    const prog = inlineImports(parse(src), opts.libResolver);
    resolve(prog);
    let nextId = 0, plotIdx = 0, inputIdx = 0;
    const kindIdx = {};
    const plots = [], inputs = [], secs = [];
    const userFuncs = new Map(); /* nome → [FuncDecl] */
    const methods = new Map();
    const types = new Map(), enums = new Map();
    for (const s of prog.body) {
        if (s.k === 'FuncDecl') {
            const m = s.method ? methods : userFuncs;
            if (!m.has(s.name))
                m.set(s.name, []);
            m.get(s.name).push(s);
            s.jsName =
                (s.method ? '$m_' : '$f_') + s.name + '_' + m.get(s.name).length;
        }
        if (s.k === 'TypeDecl') {
            types.set(s.name, s);
            for (const f of s.fields)
                if (BAD_PROP(f.name))
                    throw new CompileError(`campo inválido: ${f.name}`, f);
        }
        if (s.k === 'EnumDecl')
            enums.set(s.name, s);
    }
    /* métodos também podem ser chamados como função: m(obj, …) */
    const asFunc = (n) => userFuncs.get(n) || methods.get(n);
    /* ---- 1ª passada: ids de chamadas, índices de plot e input (ordem do código), variáveis com histórico ---- */
    const walk = (n, f) => {
        if (!n || typeof n !== 'object')
            return;
        if (Array.isArray(n)) {
            n.forEach((x) => walk(x, f));
            return;
        }
        if (n.k)
            f(n);
        for (const k in n)
            if (k !== 'ref' && k !== 'line' && k !== 'col' && k !== 'decls')
                walk(n[k], f);
    };
    const dotted = (e) => e.k === 'Ident'
        ? e.name
        : e.k === 'Member'
            ? dotted(e.obj)
                ? dotted(e.obj) + '.' + e.prop
                : null
            : null;
    walk(prog.body, (n) => {
        if (n.k === 'Call') {
            n.id = nextId++;
            const d = dotted(n.callee);
            if (d && PLOTS.has(d)) {
                n.plotIdx = plotIdx++;
                kindIdx[d] = (kindIdx[d] ?? -1) + 1;
                plots.push({
                    kind: d,
                    title: titleOf(n, d),
                    kindIdx: kindIdx[d],
                    line: n.line,
                });
            }
            if (d && (d === 'input' || d.startsWith('input.'))) {
                n.inputIdx = inputIdx++;
                const ta = n.args.find((a) => a.name === 'title') ||
                    n.args.filter((a) => !a.name)[1];
                const a0 = n.args.find((a) => a.name === 'defval') ||
                    n.args.filter((a) => !a.name)[0], v0 = a0 && a0.value;
                /* input(…) sem tipo: o tipo vem do valor padrão (preço → fonte) */
                const gk = !v0
                    ? 'float'
                    : v0.k === 'Str'
                        ? 'string'
                        : v0.k === 'Bool'
                            ? 'bool'
                            : v0.k === 'Color'
                                ? 'color'
                                : v0.k === 'Num'
                                    ? v0.int
                                        ? 'int'
                                        : 'float'
                                    : v0.k === 'Ident' && PRICE_SRC.has(v0.name)
                                        ? 'source'
                                        : 'float';
                inputs.push({
                    kind: d === 'input' ? gk : d.slice(6),
                    title: ta && ta.value.k === 'Str' ? ta.value.value : null,
                    line: n.line,
                    srcName: v0 && v0.k === 'Ident' && PRICE_SRC.has(v0.name)
                        ? v0.name
                        : undefined,
                });
            }
        }
        if (n.k === 'Index') {
            n.id = nextId++;
            /* (x)[1] é o mesmo que x[1] */
            let inner = n.obj;
            while (inner.k === 'Paren')
                inner = inner.expr;
            if (inner.k === 'Ident' || inner.k === 'Member')
                n.obj = inner;
            if (n.obj.k === 'Ident' &&
                n.obj.ref &&
                (n.obj.ref.kind === 'var' || n.obj.ref.kind === 'param'))
                n.obj.ref.decl.hist = true;
        }
        if (n.k === 'VarDecl' ||
            n.k === 'TupleDecl' ||
            n.k === 'For' ||
            n.k === 'ForIn')
            n.id = nextId++;
    });
    /* ---- escopo: cada declaração ganha uma chave única; quem está no escopo global ---- */
    const topOf = new Map(); /* nó de declaração → índice do comando global que o contém */
    prog.body.forEach((s, i) => walk(s, (n) => {
        if (!topOf.has(n))
            topOf.set(n, i);
    }));
    const isGlobalDecl = (d) => prog.body.includes(d) || (d && topOf.has(d) && !insideFunc(d));
    const funcOfNode = new Map();
    for (const s of prog.body)
        if (s.k === 'FuncDecl')
            walk(s, (n) => funcOfNode.set(n, s));
    const insideFunc = (n) => funcOfNode.has(n);
    void isGlobalDecl;
    /* nós dentro de escopo local (função, if, switch, laço): lá o histórico só recebe as velas em que o trecho roda, como no Pine */
    const localNodes = new Set();
    const LOCAL = new Set(['Block', 'FuncDecl', 'For', 'ForIn', 'While']);
    walk(prog.body, (n) => {
        if (LOCAL.has(n.k))
            walk(n, (x) => localNodes.add(x));
        if (n.k === 'Switch')
            for (const c of n.cases)
                walk(c.body, (x) => localNodes.add(x));
    });
    const reassigned = new Set();
    walk(prog.body, (n) => {
        if (n.k === 'Assign')
            walk(n.target, (x) => {
                if (x.k === 'Ident' && x.ref && x.ref.decl)
                    reassigned.add(x.ref.decl);
            });
    });
    /* expressão que dá o mesmo valor em qualquer ponto da vela: só contas com números, variáveis embutidas e variáveis globais nunca
       reatribuídas (sem chamadas de função, que em trecho condicional não rodam em toda vela nem no Pine) */
    const steady = (e) => {
        switch (e.k) {
            case 'Num':
                return true;
            case 'Paren':
                return steady(e.expr);
            case 'Unary':
                return steady(e.arg);
            case 'Binary':
                return steady(e.l) && steady(e.r);
            case 'Ident':
                return (!e.ref ||
                    e.ref.kind === 'builtin' ||
                    (e.ref.kind === 'var' &&
                        e.ref.decl.k === 'VarDecl' &&
                        prog.body.includes(e.ref.decl) &&
                        !reassigned.has(e.ref.decl)));
            case 'Member': {
                const d = dotted(e);
                return !!d && /^R\.V\("[^"]+"\)$/.test(member(e, null));
            }
            default:
                return false;
        }
    };
    /* ---- código ---- */
    const J = JSON.stringify;
    const vkey = (d, name) => J(name + '#' + d.id);
    const v6 = !(prog.version < 6);
    /* a expressão é bool? (na v6 um bool nunca é na: histórico antes da 1ª vela, if/switch sem caso e afins valem false) */
    const BOOL_F = /^(na|bool|input\.bool|ta\.(cross|crossover|crossunder|rising|falling)|str\.(contains|startswith|endswith)|timeframe\.change|array\.(includes|every|some)|map\.contains|matrix\.is_\w+)$/;
    const BOOL_V = /^(barstate\.\w+|session\.is\w+|timeframe\.is\w+|chart\.is_\w+)$/;
    const boolBusy = new Set();
    const lastOf = (b) => (b && b.k === 'Block' ? b.body[b.body.length - 1] : b);
    function isBool(e) {
        if (!e || boolBusy.has(e))
            return false;
        boolBusy.add(e);
        try {
            switch (e.k) {
                case 'Bool':
                    return true;
                case 'Paren':
                case 'ExprStmt':
                    return isBool(e.expr);
                case 'Unary':
                    return e.op === 'not';
                case 'Binary':
                    return ['==', '!=', '<', '>', '<=', '>=', 'and', 'or'].includes(e.op);
                case 'Ternary':
                    return isBool(e.cons) && isBool(e.alt);
                case 'Index':
                    return isBool(e.obj);
                case 'VarDecl':
                    return e.type ? tyName(e.type) === 'bool' : isBool(e.init);
                case 'If':
                    return isBool(lastOf(e.then)) && (!e.else || isBool(lastOf(e.else)));
                case 'Switch':
                    return (e.cases.length > 0 && e.cases.every((c) => isBool(lastOf(c.body))));
                case 'Ident': {
                    const d = e.ref && e.ref.decl;
                    if (!d || e.ref.kind === 'builtin')
                        return false;
                    if (e.ref.kind === 'param')
                        return d.type
                            ? tyName(d.type) === 'bool'
                            : !!d.default && isBool(d.default);
                    return d.k === 'VarDecl' && isBool(d);
                }
                case 'Member': {
                    const d = dotted(e);
                    return !!d && BOOL_V.test(d);
                }
                case 'Call': {
                    const d = dotted(e.callee);
                    if (e.callee.k === 'Ident' &&
                        e.callee.ref &&
                        e.callee.ref.kind === 'func') {
                        const list = asFunc(e.callee.name) || [];
                        return list.length > 0 && list.every((f) => isBool(lastOf(f.body)));
                    }
                    if (d === 'request.security') {
                        const x = e.args.find((a) => a.name === 'expression') ||
                            e.args.filter((a) => !a.name)[2];
                        return !!x && isBool(x.value);
                    }
                    return !!d && BOOL_F.test(d);
                }
                default:
                    return false;
            }
        }
        finally {
            boolBusy.delete(e);
        }
    }
    /* v5: divisão entre inteiros constantes é truncada (5 / 2 = 2) */
    const constInt = (e) => e.k === 'Num'
        ? e.int
        : e.k === 'Paren'
            ? constInt(e.expr)
            : e.k === 'Unary'
                ? e.op !== 'not' && constInt(e.arg)
                : e.k === 'Binary'
                    ? ['+', '-', '*', '/', '%'].includes(e.op) &&
                        constInt(e.l) &&
                        constInt(e.r)
                    : e.k === 'Ident' &&
                        !!e.ref &&
                        e.ref.kind === 'var' &&
                        e.ref.decl.k === 'VarDecl' &&
                        !e.ref.decl.mode &&
                        !reassigned.has(e.ref.decl) &&
                        !!e.ref.decl.init &&
                        constInt(e.ref.decl.init);
    /* ctx: box (expressão JS do estado do escopo: 'S' ou '$$st' — com dois $: um nome do usuário "st" vira "$st" e colidiria (0.50.2)), inFunc, sec (fatia: nomes capturados) */
    function expr(e, cx) {
        const js = exprJs(e, cx);
        return v6 &&
            ['Index', 'Call', 'If', 'Switch'].includes(e.k) &&
            !(e.k === 'Call' && BOOL_F.test(dotted(e.callee) || '')) &&
            isBool(e)
            ? `R.bl(${js})`
            : js;
    }
    function exprJs(e, cx) {
        switch (e.k) {
            case 'Num':
                return e.text.startsWith('.') ? '0' + e.text : e.text;
            case 'Str':
                return J(e.value);
            case 'Color':
                return J(e.value);
            case 'Bool':
                return String(e.value);
            case 'Paren':
                return '(' + expr(e.expr, cx) + ')';
            case 'Tuple':
                return '[' + e.items.map((x) => expr(x, cx)).join(', ') + ']';
            case 'Ident':
                return ident(e);
            case 'Member':
                return member(e, cx);
            case 'Call':
                return call(e, cx);
            case 'Index': {
                const k = expr(e.index, cx);
                if (e.obj.k === 'Ident' && e.obj.ref && e.obj.ref.kind === 'builtin') {
                    const n = e.obj.name;
                    if (PRICE.has(n) ||
                        [
                            'hl2',
                            'hlc3',
                            'ohlc4',
                            'hlcc4',
                            'bar_index',
                            'time_close',
                        ].includes(n))
                        return `R.ph(${J(n)}, ${k})`;
                }
                if (e.obj.k === 'Ident' &&
                    e.obj.ref &&
                    (e.obj.ref.kind === 'var' || e.obj.ref.kind === 'param')) {
                    const d = e.obj.ref.decl;
                    return `R.sg(S, ${boxOf(d, cx)}.s, ${vkey(d, e.obj.name)}, ${k})`;
                }
                const obj = expr(e.obj, cx);
                /* variável embutida (strategy.position_size[1], ta.tr[1]…): o histórico é gravado uma vez por vela no fim do script
                   (histJs), mesmo que este ponto não rode em todas (depois de "and", dentro de if ou de função) */
                const bv = /^R\.V\(("[^"]+")\)$/.exec(obj);
                if (bv) {
                    e.histVar = JSON.parse(bv[1]);
                    return `R.vh(S, ${bv[1]}, ${k})`;
                }
                /* (high - low)[1] no escopo global: gravado em toda vela, mesmo depois de um "and" que não chegou a ele */
                if (!localNodes.has(e) && steady(e.obj)) {
                    e.histExpr = obj;
                    return `R.xh(S, ${J('x:' + e.id)}, ${obj}, ${k})`;
                }
                return `R.th(S, ${cx.box}.s, ${e.id}, ${obj}, ${k})`;
            }
            case 'Unary':
                return e.op === 'not'
                    ? `!(${expr(e.arg, cx)})`
                    : `(${e.op}${expr(e.arg, cx)})`;
            case 'Binary': {
                const a = expr(e.l, cx), b = expr(e.r, cx);
                switch (e.op) {
                    /* v6: preguiçosos; até a v5 os dois lados sempre rodam */
                    case 'and':
                        return v6 ? `(!!(${a}) && !!(${b}))` : `R.and(${a}, ${b})`;
                    case 'or':
                        return v6 ? `(!!(${a}) || !!(${b}))` : `R.or(${a}, ${b})`;
                    case '/':
                        return !v6 && constInt(e.l) && constInt(e.r)
                            ? `Math.trunc(${a} / ${b})`
                            : `(${a} / ${b})`;
                    case '==':
                        return `R.eq(${a}, ${b})`;
                    case '!=':
                        return `R.ne(${a}, ${b})`;
                    default:
                        return `(${a} ${e.op} ${b})`;
                }
            }
            case 'Ternary':
                return `(${expr(e.test, cx)} ? ${expr(e.cons, cx)} : ${expr(e.alt, cx)})`;
            case 'If':
            case 'Switch':
            case 'For':
            case 'ForIn':
            case 'While':
                return `(() => {\n${valueStmt(e, cx, 'return ')}\n})()`;
            default:
                throw new CompileError('expressão ' + e.k, e);
        }
    }
    /* box onde mora a declaração d (S no global, $st na função) */
    function boxOf(d, cx) {
        return funcOfNode.has(d) ? '$$st' : cx.sec && cx.secBox ? cx.secBox : 'S';
    }
    function ident(e) {
        const r = e.ref;
        if (!r || r.kind === 'builtin') {
            if (e.name === 'na')
                return 'NaN';
            if (PRICE.has(e.name))
                return `R.bar.${e.name}`;
            return `R.V(${J(e.name)})`;
        }
        if (r.kind === 'var' || r.kind === 'param')
            return '$' + e.name;
        if (r.kind === 'enum' || r.kind === 'type')
            return J(e.name);
        throw new CompileError('nome ' + e.name, e);
    }
    function member(e, cx) {
        const d = dotted(e);
        if (d) {
            const root = d.split('.')[0];
            const rootRef = rootIdent(e);
            if (rootRef && rootRef.ref && rootRef.ref.kind === 'enum')
                return J(d);
            if (NAMESPACES.has(root) &&
                (!rootRef || !rootRef.ref || rootRef.ref.kind === 'builtin'))
                return `R.V(${J(d)})`;
            /* variável com nome de espaço embutido (ex.: input "timeframe") que não é objeto de tipo do usuário: timeframe.period é a embutida */
            if (NAMESPACES.has(root) &&
                rootRef &&
                rootRef.ref &&
                (rootRef.ref.kind === 'var' || rootRef.ref.kind === 'param') &&
                e.obj === rootRef) {
                const t = argType(rootRef), init = rootRef.ref.decl && rootRef.ref.decl.init;
                const isObj = (t && types.has(t)) ||
                    (init &&
                        init.k === 'Call' &&
                        init.callee.k === 'Member' &&
                        init.callee.prop === 'new' &&
                        init.callee.obj.k === 'Ident' &&
                        types.has(init.callee.obj.name));
                if (!isObj &&
                    ['string', 'int', 'float', 'bool', 'color'].includes(t ||
                        (init &&
                            init.k === 'Call' &&
                            /^input(\.|$)/.test(dotted(init.callee) || '')
                            ? 'string'
                            : '')))
                    return `R.V(${J(d)})`;
            }
        }
        if (BAD_PROP(e.prop))
            throw new CompileError(`campo inválido: ${e.prop}`, e);
        return `(${expr(e.obj, cx)}).${e.prop}`;
    }
    const rootIdent = (e) => e.k === 'Ident' ? e : e.k === 'Member' ? rootIdent(e.obj) : null;
    function argList(c, cx) {
        const pos = [], named = [];
        for (const a of c.args)
            (a.name ? named : pos).push(a.name ? `${J(a.name)}: ${expr(a.value, cx)}` : expr(a.value, cx));
        return [
            `[${pos.join(', ')}]`,
            named.length ? `{${named.join(', ')}}` : 'null',
        ];
    }
    function call(c, cx) {
        const d = dotted(c.callee);
        const cs = `R.cs(${cx.box}.c, ${c.id})`;
        /* função do usuário: f(…) */
        if (c.callee.k === 'Ident' && c.callee.ref && c.callee.ref.kind === 'func')
            return userCall(c, c.callee.name, null, cx);
        /* tipo do usuário: Tipo.new(…) / Tipo.copy(x) */
        if (c.callee.k === 'Member' &&
            c.callee.obj.k === 'Ident' &&
            types.has(c.callee.obj.name) &&
            (!c.callee.obj.ref || c.callee.obj.ref.kind === 'type')) {
            const [pos, named] = argList(c, cx);
            if (c.callee.prop === 'new')
                return `R.udt(TYPES[${J(c.callee.obj.name)}], ${pos}, ${named})`;
            if (c.callee.prop === 'copy')
                return `R.ucopy(${expr(c.args[0].value, cx)})`;
        }
        if (d === 'request.security')
            return securityCall(c, cx);
        if (d === 'request.security_lower_tf')
            return securityCall(c, cx, true);
        /* dados de empresa (balanço, dividendos, lucros, desdobramentos): não existem para cripto — na, como no TradingView */
        if (d === 'request.earnings' ||
            d === 'request.dividends' ||
            d === 'request.splits' ||
            d === 'request.financial' ||
            d === 'request.economic' ||
            d === 'request.quandl')
            return 'NaN';
        if (d === 'request.currency_rate') {
            const [pos, named] = argList(c, cx);
            return `R.F("request.currency_rate", ${cs}, ${pos}, ${named})`;
        }
        if (d && d.startsWith('request.'))
            throw new CompileError(d + ' (ainda não suportado)', c);
        /* embutida: ta.sma(…), plot(…), nz(…), color.new(…) */
        /* embutida mesmo se uma variável tiver o nome do espaço (ex.: variável "timeframe" e timeframe.change()) */
        const builtinRoot = c.callee.k === 'Ident'
            ? BUILTIN_TOP.has(c.callee.name)
            : d &&
                NAMESPACES.has(d.split('.')[0]) &&
                (!rootIdent(c.callee).ref ||
                    rootIdent(c.callee).ref.kind === 'builtin' ||
                    (BUILTIN_F[d] && c.callee.obj.k === 'Ident'));
        if (d && builtinRoot) {
            const [pos, named] = argList(c, cx);
            const site = c.plotIdx !== undefined
                ? c.plotIdx
                : c.inputIdx !== undefined
                    ? c.inputIdx
                    : c.id;
            /* array.new<bool>() e matrix.new<bool>() começam em false */
            const fn = v6 &&
                /^(array|matrix)\.new$/.test(d) &&
                c.typeArgs &&
                tyName(c.typeArgs[0]) === 'bool'
                ? d + '_bool'
                : d;
            return `R.F(${J(fn)}, ${cs}, ${pos}, ${named}, ${site})`;
        }
        /* método: obj.m(…) — do usuário ou embutido (array.push etc. pelo tipo do objeto) */
        if (c.callee.k === 'Member') {
            const name = c.callee.prop;
            if (methods.has(name) || userFuncs.has(name))
                return userCall(c, name, c.callee.obj, cx);
            const [pos, named] = argList(c, cx);
            return `R.M(${J(name)}, ${cs}, ${expr(c.callee.obj, cx)}, ${pos}, ${named})`;
        }
        throw new CompileError('chamada não reconhecida', c);
    }
    const tyName = (t) => !t
        ? null
        : t.args && t.args.length
            ? `${t.name}<${t.args.map(tyName).join(',')}>`
            : t.name;
    const PRICE_T = new Set([
        'open',
        'high',
        'low',
        'close',
        'volume',
        'hl2',
        'hlc3',
        'ohlc4',
        'hlcc4',
    ]);
    function argType(e) {
        if (!e)
            return null;
        if (e.k === 'Paren')
            return argType(e.expr);
        if (e.k === 'Str')
            return 'string';
        if (e.k === 'Bool')
            return 'bool';
        if (e.k === 'Color')
            return 'color';
        if (e.k === 'Num')
            return e.int ? 'int' : 'float';
        if (e.k === 'Binary' &&
            ['==', '!=', '<', '>', '<=', '>=', 'and', 'or'].includes(e.op))
            return 'bool';
        if (e.k === 'Unary' && e.op === 'not')
            return 'bool';
        if (e.k === 'Ident') {
            const r = e.ref;
            if (!r || r.kind === 'builtin')
                return PRICE_T.has(e.name)
                    ? 'float'
                    : e.name === 'time' || e.name === 'bar_index'
                        ? 'int'
                        : null;
            const d = r.decl;
            if (d && d.type)
                return tyName(d.type);
            if (d && d.k === 'VarDecl' && d.init)
                return argType(d.init);
        }
        return null;
    }
    function argsMatch(f, c, self) {
        let i = self ? 1 : 0;
        for (const a of c.args) {
            const p = a.name
                ? f.params.find((q) => q.name === a.name)
                : f.params[i++];
            if (!p || !p.type)
                continue;
            const at = argType(a.value), pt = tyName(p.type);
            if (!at || at === pt || (at === 'int' && pt === 'float'))
                continue;
            return false;
        }
        return true;
    }
    function userCall(c, name, self, cx) {
        const list = self ? methods.get(name) || userFuncs.get(name) : asFunc(name);
        const n = c.args.length + (self ? 1 : 0);
        const fits = list.filter((x) => x.params.length >= n &&
            x.params.slice(n).every((p) => p.default) &&
            c.args.every((a) => !a.name || x.params.some((p) => p.name === a.name)));
        /* sobrecargas: escolhe pela quantidade de argumentos e, se houver mais de uma, pelos tipos que dá para saber */
        const f = (fits.length > 1 ? fits.find((x) => argsMatch(x, c, self)) : null) ||
            fits[0] ||
            list[0];
        const out = new Array(f.params.length).fill('undefined');
        let i = 0;
        if (self)
            out[i++] = expr(self, cx);
        for (const a of c.args) {
            if (a.name) {
                const j = f.params.findIndex((p) => p.name === a.name);
                if (j < 0)
                    throw new CompileError(`parâmetro '${a.name}' não existe em ${name}()`, a);
                out[j] = expr(a.value, cx);
            }
            else
                out[i++] = expr(a.value, cx);
        }
        return `${f.jsName}(R.cs(${cx.box}.c, ${c.id}), ${out.join(', ')})`;
    }
    function writesOf(st) {
        const out = new Set();
        walk(st, (x) => {
            if (x.k === 'VarDecl' || x.k === 'TupleDecl')
                out.add(x);
            if (x.k === 'Assign')
                walk(x.target, (y) => {
                    if (y.k === 'Ident' && y.ref && y.ref.decl)
                        out.add(y.ref.decl);
                });
        });
        return out;
    }
    /* ---- request.security: fatia do script ---- */
    function securityCall(c, cx, ltf = false) {
        const names = ltf
            ? [
                'symbol',
                'timeframe',
                'expression',
                'ignore_invalid_symbol',
                'currency',
                'ignore_invalid_timeframe',
                'calc_bars_count',
            ]
            : [
                'symbol',
                'timeframe',
                'expression',
                'gaps',
                'lookahead',
                'ignore_invalid_symbol',
                'currency',
                'calc_bars_count',
            ];
        const a = {};
        c.args.forEach((x, i) => {
            a[x.name || names[i]] = x.value;
        });
        if (!a.expression)
            throw new CompileError('request.security sem expressão', c);
        const k = secs.length;
        /* 0.53.1: dentro de uma função, as variáveis locais de que a expressão depende são recalculadas no
           contexto pedido (como no TradingView) — os comandos anteriores da função entram na fatia. Antes eram capturadas com o
           valor do gráfico: o requestVolumeDelta do TradingView/ta devolvia o volume inteiro da vela (Volume Delta e CVD).
           Parâmetros (e locais declaradas em blocos internos) continuam capturados no momento da chamada. */
        const f = cx.inFunc;
        const localBody = [];
        const caps = [];
        if (f) {
            const isLocal = (d) => funcOfNode.get(d) === f;
            const localReads = (n) => {
                const out = new Set();
                walk(n, (x) => {
                    if (x.k === 'Ident' &&
                        x.ref &&
                        x.ref.kind === 'var' &&
                        isLocal(x.ref.decl))
                        out.add(x.ref.decl);
                });
                return out;
            };
            const fb = f.body && f.body.k === 'Block' ? f.body.body : [];
            let idx = fb.findIndex((st) => {
                let has = false;
                walk(st, (x) => {
                    if (x === c)
                        has = true;
                });
                return has;
            });
            if (idx < 0)
                idx = fb.length;
            const need = localReads(a.expression), take = new Set(), wrote = new Set();
            let changed = true;
            while (changed) {
                changed = false;
                for (let i = 0; i < idx; i++) {
                    const st = fb[i];
                    if (take.has(i) || st.k === 'FuncDecl')
                        continue;
                    const w = writesOf(st);
                    if ([...w].some((d) => need.has(d))) {
                        take.add(i);
                        for (const d of w)
                            wrote.add(d);
                        for (const d of localReads(st))
                            need.add(d);
                        changed = true;
                    }
                }
            }
            for (let i = 0; i < idx; i++)
                if (take.has(i))
                    localBody.push(fb[i]);
            const capOf = (n) => walk(n, (x) => {
                if (x.k === 'Ident' &&
                    x.ref &&
                    (x.ref.kind === 'param' ||
                        (x.ref.kind === 'var' &&
                            isLocal(x.ref.decl) &&
                            !wrote.has(x.ref.decl))) &&
                    funcOfNode.has(x.ref.decl) &&
                    !caps.includes(x.name))
                    caps.push(x.name);
            });
            capOf(a.expression);
            localBody.forEach(capOf);
        }
        secs.push({ expr: a.expression, caps, node: c, func: f, localBody });
        const opt = ['gaps', 'lookahead', 'calc_bars_count']
            .filter((x) => a[x])
            .map((x) => `${x}: ${expr(a[x], cx)}`)
            .join(', ');
        if (ltf)
            return `R.secl(${k}, ${expr(a.symbol, cx)}, ${expr(a.timeframe, cx)}, [${caps.map((n) => '$' + n).join(', ')}], {${opt}${opt ? ', ' : ''}tuple: ${a.expression.k === 'Tuple' ? a.expression.items.length : 0}})`;
        return `R.sec(${k}, ${expr(a.symbol, cx)}, ${expr(a.timeframe, cx)}, [${caps.map((n) => '$' + n).join(', ')}], {${opt}})`;
    }
    /* ---- comandos ---- */
    function stmts(list, cx, ind) {
        return list.map((s) => stmt(s, cx, ind)).join('\n');
    }
    function assignTo(name, d, valueJs, cx) {
        const js = '$' + name;
        let out = `${js} = ${valueJs};`;
        if (d && d.k === 'VarDecl' && d.mode)
            out = `${js} = ${modeBox(d, cx)}[${vkey(d, name)}] = ${valueJs};`;
        if (d && d.hist)
            out += ` R.ser(S, ${boxOf(d, cx)}.s, ${vkey(d, name)}).set(${js});`;
        return out;
    }
    const modeBox = (d, cx) => `${boxOf(d, cx)}.${d.mode === 'varip' ? 'vp' : 'v'}`;
    function stmt(s, cx, ind = '') {
        switch (s.k) {
            case 'VarDecl': {
                const js = '$' + s.name;
                let out;
                if (s.mode) {
                    const b = modeBox(s, cx), key = vkey(s, s.name);
                    out = `let ${js} = (${key} in ${b}) ? ${b}[${key}] : (${b}[${key}] = ${expr(s.init, cx)});`;
                }
                else
                    out = `let ${js} = ${expr(s.init, cx)};`;
                if (s.hist)
                    out += ` R.ser(S, ${boxOf(s, cx)}.s, ${vkey(s, s.name)}).set(${js});`;
                return ind + out;
            }
            case 'TupleDecl': {
                const t = '_t' + s.id;
                /* variáveis da tupla com histórico (x[1]) também ganham série */
                return (ind +
                    `const ${t} = ${expr(s.init, cx)}; ` +
                    s.names
                        .map((n, i) => n === '_'
                        ? ''
                        : `let $${n} = ${t}[${i}];` +
                            (s.hist
                                ? ` R.ser(S, ${boxOf(s, cx)}.s, ${vkey(s, n)}).set($${n});`
                                : ''))
                        .join(' '));
            }
            case 'Assign': {
                const v = expr(s.value, cx);
                const tg = s.target;
                if (tg.k === 'Ident') {
                    const val = s.op === ':=' ? v : `$${tg.name} ${s.op[0]} (${v})`;
                    return ind + assignTo(tg.name, tg.ref && tg.ref.decl, val, cx);
                }
                if (tg.k === 'Member') {
                    if (BAD_PROP(tg.prop))
                        throw new CompileError(`campo inválido: ${tg.prop}`, tg);
                    const o = expr(tg.obj, cx);
                    return ind + `(${o}).${tg.prop} ${s.op === ':=' ? '=' : s.op} ${v};`;
                }
                if (tg.k === 'Tuple') {
                    const t = '_a' + s.line + '_' + s.col;
                    return (ind +
                        `{ const ${t} = ${v}; ` +
                        tg.items
                            .map((it, i) => it.name === '_'
                            ? ''
                            : assignTo(it.name, it.ref && it.ref.decl, `${t}[${i}]`, cx))
                            .join(' ') +
                        ' }');
                }
                throw new CompileError('reatribuição', s);
            }
            case 'ExprStmt':
                return ind + expr(s.expr, cx) + ';';
            case 'If':
                return ind + ifJs(s, cx, ind, null);
            case 'Switch':
                return ind + switchJs(s, cx, ind, null);
            case 'For':
                return ind + forJs(s, cx, ind, null);
            case 'ForIn':
                return ind + forInJs(s, cx, ind, null);
            case 'While':
                return (ind +
                    `while (${expr(s.cond, cx)}) { R.lp();\n${stmts(s.body.body, cx, ind + '  ')}\n${ind}}`);
            case 'Break':
                return ind + 'break;';
            case 'Continue':
                return ind + 'continue;';
            case 'FuncDecl':
            case 'TypeDecl':
            case 'EnumDecl':
            case 'Import':
                return '';
            case 'Block':
                return ind + '{\n' + stmts(s.body, cx, ind + '  ') + '\n' + ind + '}';
            default:
                return ind + expr(s, cx) + ';';
        }
    }
    /* bloco que produz valor: o último comando vira "<sink>valor" (sink = 'return ' ou '_v = ') */
    function blockValue(b, cx, ind, sink) {
        if (b.k !== 'Block')
            return valueStmt(b, cx, sink, ind);
        if (!b.body.length)
            return `${ind}${sink}NaN;`;
        const head = b.body.slice(0, -1), last = b.body[b.body.length - 1];
        return ((head.length ? stmts(head, cx, ind) + '\n' : '') +
            valueStmt(last, cx, sink, ind));
    }
    function valueStmt(s, cx, sink, ind = '') {
        switch (s.k) {
            case 'ExprStmt':
                return `${ind}${sink}${expr(s.expr, cx)};`;
            case 'VarDecl':
                return stmt(s, cx, ind) + `\n${ind}${sink}$${s.name};`;
            case 'TupleDecl':
                return (stmt(s, cx, ind) +
                    `\n${ind}${sink}[${s.names.map((n) => (n === '_' ? 'NaN' : '$' + n)).join(', ')}];`);
            case 'Assign':
                return (stmt(s, cx, ind) +
                    (s.target.k === 'Ident'
                        ? `\n${ind}${sink}$${s.target.name};`
                        : `\n${ind}${sink}NaN;`));
            case 'If':
                return ind + ifJs(s, cx, ind, sink);
            case 'Switch':
                return ind + switchJs(s, cx, ind, sink);
            case 'For':
                return ind + forJs(s, cx, ind, sink);
            case 'ForIn':
                return ind + forInJs(s, cx, ind, sink);
            case 'While':
                return `${ind}{ let _w = NaN; while (${expr(s.cond, cx)}) { R.lp();\n${blockValue(s.body, cx, ind + '  ', '_w = ')}\n${ind}} ${sink}_w; }`;
            case 'FuncDecl':
            case 'TypeDecl':
            case 'EnumDecl':
            case 'Break':
            case 'Continue':
                return (stmt(s, cx, ind) + (sink === 'return ' ? `\n${ind}return NaN;` : ''));
            default:
                return `${ind}${sink}${expr(s, cx)};`;
        }
    }
    function ifJs(s, cx, ind, sink) {
        const branch = (b) => sink
            ? blockValue(b, cx, ind + '  ', sink)
            : stmts(b.body, cx, ind + '  ');
        let out = `if (${expr(s.cond, cx)}) {\n${branch(s.then)}\n${ind}}`;
        if (s.else)
            out +=
                s.else.k === 'If'
                    ? ` else ${ifJs(s.else, cx, ind, sink)}`
                    : ` else {\n${branch(s.else)}\n${ind}}`;
        else if (sink)
            out += ` else { ${sink}NaN; }`;
        return out;
    }
    function switchJs(s, cx, ind, sink) {
        const t = '_s' + s.line + '_' + s.col;
        let out = s.subject
            ? `{ const ${t} = ${expr(s.subject, cx)};\n${ind}`
            : '{ ';
        let first = true, hasDefault = false;
        for (const c of s.cases) {
            const body = c.body.k === 'Block'
                ? c.body
                : {
                    k: 'Block',
                    body: [
                        c.body.k === 'Assign' || c.body.k === 'VarDecl'
                            ? c.body
                            : c.body.k === 'ExprStmt'
                                ? c.body
                                : { k: 'ExprStmt', expr: c.body },
                    ],
                };
            const code = sink
                ? blockValue(body, cx, ind + '  ', sink)
                : stmts(body.body, cx, ind + '  ');
            if (!c.cond) {
                out += (first ? '{\n' : ' else {\n') + code + `\n${ind}}`;
                hasDefault = true;
                break;
            }
            const cond = s.subject
                ? `R.eq(${t}, ${expr(c.cond, cx)})`
                : expr(c.cond, cx);
            out += `${first ? '' : ' else '}if (${cond}) {\n${code}\n${ind}}`;
            first = false;
        }
        if (!hasDefault && sink)
            out += ` else { ${sink}NaN; }`;
        return out + ' }';
    }
    function forJs(s, cx, ind, sink) {
        const i = '$' + s.var, f = '_f' + s.id, t = '_t' + s.id, st = '_st' + s.id, v = '_v' + s.id;
        const by = s.by ? `Math.abs(${expr(s.by, cx)})` : '1';
        const body = sink
            ? blockValue(s.body, cx, ind + '  ', `${v} = `)
            : stmts(s.body.body, cx, ind + '  ');
        /* v6: o limite é recalculado a cada volta (a direção não muda); até a v5 ele é fixo */
        const again = v6 && !constInt(s.to), n = '_n' + s.id, to = expr(s.to, cx);
        const step = again ? `(${n}++ ? (${t} = ${to}) : ${t})` : t;
        return `{ let ${t} = ${to}${again ? `, ${n} = 0` : ''}; const ${f} = ${expr(s.from, cx)}, ${st} = ${by} * (${f} <= ${t} ? 1 : -1); let ${v} = NaN;\n${ind}for (let ${i} = ${f}; ${st} > 0 ? ${i} <= ${step} : ${i} >= ${step}; ${i} += ${st}) { R.lp();\n${body}\n${ind}}${sink ? ` ${sink}${v};` : ''} }`;
    }
    function forInJs(s, cx, ind, sink) {
        const v = '_v' + s.id, it = '_it' + s.id;
        const body = sink
            ? blockValue(s.body, cx, ind + '  ', `${v} = `)
            : stmts(s.body.body, cx, ind + '  ');
        const head = s.vars.length === 2
            ? `const [$${s.vars[0]}, $${s.vars[1]}] of R.entries(${it})`
            : `const $${s.vars[0]} of R.values(${it})`;
        return `{ const ${it} = ${expr(s.iter, cx)}; let ${v} = NaN;\n${ind}for (${head}) { R.lp();\n${body}\n${ind}}${sink ? ` ${sink}${v};` : ''} }`;
    }
    /* ---- funções do usuário ---- */
    function funcJs(f) {
        const cx = { box: '$$st', inFunc: f };
        const ps = f.params.map((p) => '$' + p.name);
        let pre = f.params
            .filter((p) => p.default)
            .map((p) => `if ($${p.name} === undefined) $${p.name} = ${expr(p.default, cx)};`)
            .join(' ');
        pre += f.params
            .filter((p) => p.hist)
            .map((p) => ` R.ser(S, $$st.s, ${vkey(p, p.name)}).set($${p.name});`)
            .join('');
        return `function ${f.jsName}($$st, ${ps.join(', ')}) { ${pre}\n${blockValue(f.body.k === 'Block' ? f.body : { k: 'Block', body: [f.body.k === 'ExprStmt' || f.body.k === 'Assign' || f.body.k === 'VarDecl' ? f.body : { k: 'ExprStmt', expr: f.body }] }, cx, '  ', 'return ')}\n}`;
    }
    /* params também precisam de id para a chave da série */
    for (const s of prog.body)
        if (s.k === 'FuncDecl')
            s.params.forEach((p) => {
                p.id = nextId++;
                funcOfNode.set(p, s);
            });
    const gcx = { box: 'S' };
    const defs = prog.body
        .filter((s) => s.k === 'FuncDecl')
        .map(funcJs)
        .join('\n');
    const mainBody = stmts(prog.body, gcx, '  ');
    /* gravação do histórico das variáveis embutidas usadas com [] nestes nós e nas funções que eles chamam */
    const histJs = (nodes) => {
        const names = new Set(), exprs = new Map(), seen = new Set();
        const visit = (x) => walk(x, (n) => {
            if (n.k === 'Index' && n.histVar)
                names.add(n.histVar);
            if (n.k === 'Index' && n.histExpr)
                exprs.set(n.id, n.histExpr);
            if (n.k !== 'Call')
                return;
            const f = n.callee.k === 'Ident'
                ? asFunc(n.callee.name)
                : n.callee.k === 'Member'
                    ? methods.get(n.callee.prop)
                    : null;
            for (const d of f || [])
                if (!seen.has(d)) {
                    seen.add(d);
                    visit(d);
                }
        });
        visit(nodes);
        return ([...names].map((n) => `  R.vs(S, ${J(n)});\n`).join('') +
            [...exprs]
                .map(([id, x]) => `  R.xs(S, ${J('x:' + id)}, () => ${x});\n`)
                .join(''));
    };
    /* fatias para request.security: comandos globais de que a expressão depende (ponto fixo para trás) */
    const reads = (n) => {
        const out = new Set();
        walk(n, (x) => {
            if (x.k === 'Ident' &&
                x.ref &&
                x.ref.kind === 'var' &&
                !funcOfNode.has(x.ref.decl))
                out.add(x.ref.decl);
            if (x.k === 'Call' && x.callee.k === 'Ident' && asFunc(x.callee.name))
                for (const f of asFunc(x.callee.name))
                    for (const d of funcReads(f))
                        out.add(d);
        });
        return out;
    };
    const frCache = new Map();
    function funcReads(f) {
        if (frCache.has(f))
            return frCache.get(f);
        frCache.set(f, new Set());
        const r = reads(f.body);
        frCache.set(f, r);
        return r;
    }
    const writes = (s) => {
        const out = new Set();
        walk(s, (x) => {
            if (x.k === 'VarDecl' || x.k === 'TupleDecl')
                out.add(x);
            if (x.k === 'Assign')
                walk(x.target, (y) => {
                    if (y.k === 'Ident' && y.ref && y.ref.decl)
                        out.add(y.ref.decl);
                });
        });
        return out;
    };
    /* a expressão de um request.security pode ter outro dentro: a lista cresce enquanto é percorrida */
    const secJs = [];
    for (let k = 0; k < secs.length; k++)
        secJs.push(secFn(secs[k]));
    function secFn(sc) {
        const need = reads(sc.expr), take = new Set();
        for (const st of sc.localBody)
            for (const d of reads(st))
                need.add(d);
        let changed = true;
        while (changed) {
            changed = false;
            prog.body.forEach((s, i) => {
                if (take.has(i) ||
                    s.k === 'FuncDecl' ||
                    s.k === 'TypeDecl' ||
                    s.k === 'EnumDecl')
                    return;
                const w = writes(s);
                if ([...w].some((d) => need.has(d))) {
                    take.add(i);
                    for (const d of reads(s))
                        need.add(d);
                    changed = true;
                }
            });
        }
        const body = prog.body.filter((s, i) => take.has(i));
        const cx = { box: 'S', sec: true };
        /* comandos locais da função: o estado da função ($$st) é o próprio estado da fatia (ids são únicos no script) */
        const fcx = sc.func ? { box: '$$st', inFunc: sc.func, sec: true } : cx;
        const loc = sc.localBody.length
            ? `  const $$st = S;\n${stmts(sc.localBody, fcx, '  ')}\n`
            : '';
        const ret = expr(sc.expr, sc.localBody.length ? fcx : cx);
        return `function (S, R, cap) {\n${defs}\n${sc.caps.map((n, i) => `  let $${n} = cap[${i}];`).join('\n')}\n${stmts(body, cx, '  ')}\n${loc}  const $$r = ${ret};\n${histJs([body, sc.localBody, sc.expr])}  return $$r;\n}`;
    }
    const typeJs = [...types.values()]
        .map((t) => `${J(t.name)}: { name: ${J(t.name)}, fields: [${t.fields.map((f) => J(f.name)).join(', ')}], varip: [${t.fields
        .filter((f) => f.varip)
        .map((f) => J(f.name))
        .join(', ')}], defaults: () => [${t.fields.map((f) => (f.default ? expr(f.default, gcx) : v6 && tyName(f.type) === 'bool' ? 'false' : 'NaN')).join(', ')}] }`)
        .join(',\n');
    const js = `'use strict';\nconst TYPES = {\n${typeJs}\n};\nfunction main(S, R) {\n${defs}\n${mainBody}\n${histJs(prog.body)}}\nconst SEC = [\n${secJs.join(',\n')}\n];\nreturn { main, SEC };`;
    const enumMeta = {};
    for (const st of prog.body)
        if (st.k === 'EnumDecl')
            enumMeta[st.name] = st.members.map((m) => ({
                name: m.name,
                title: m.title,
            }));
    return {
        js,
        version: prog.version,
        plots,
        inputs,
        enums: enumMeta,
        secCount: secs.length,
        ast: opts.keepAst ? prog : undefined,
        title: titleOfScript(prog),
    };
}
function titleOf(c, kind) {
    const pos = c.args.filter((a) => !a.name), named = c.args.find((a) => a.name === 'title');
    const at = {
        plot: 1,
        plotshape: 1,
        plotchar: 1,
        plotarrow: 1,
        plotcandle: 4,
        plotbar: 4,
        hline: 1,
        fill: 3,
        bgcolor: 4,
        barcolor: 4,
    }[kind];
    const a = named || pos[at];
    return a && a.value.k === 'Str' ? a.value.value : null;
}
function titleOfScript(prog) {
    for (const s of prog.body)
        if (s.k === 'ExprStmt' &&
            s.expr.k === 'Call' &&
            s.expr.callee.k === 'Ident' &&
            ['indicator', 'strategy', 'library'].includes(s.expr.callee.name)) {
            const a = s.expr.args.find((x) => !x.name || x.name === 'title');
            return a && a.value.k === 'Str' ? a.value.value : null;
        }
    return null;
}
module.exports = { compile, CompileError };
