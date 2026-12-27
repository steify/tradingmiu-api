/* gerado de tradingmiu/compiler/src (TypeScript) em 7bd79a8 — não editar aqui (node scripts/sync-pineapple.js ../tradingmiu) */
/* Pineapple Compiler — análise de nomes: escopos (global, função, bloco), declarações e usos. Cada Ident recebe .ref = {kind, decl}.
 * Erros no padrão da TradingView ("Undeclared identifier", "already defined"…), com linha e coluna. */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
/* nomes de primeiro nível que existem sem declarar (variáveis, funções e espaços de nomes da linguagem) */
const BUILTIN_TOP = new Set(('open high low close volume hl2 hlc3 ohlc4 hlcc4 bar_index last_bar_index last_bar_time time time_close timenow ' +
    'time_tradingday dayofmonth dayofweek hour minute month second weekofyear year na ' +
    'ta math str array map matrix request input color line label box table polyline linefill chart ticker timeframe syminfo barstate ' +
    'strategy runtime log session alert alertcondition barcolor bgcolor fill fixnan hline indicator library max_bars_back nz plot ' +
    'plotarrow plotbar plotcandle plotchar plotshape timestamp bool float int string const simple series display extend format ' +
    'hline location plot position scale shape size text xloc yloc order currency earnings dividends splits adjustment backadjustment ' +
    'settlement_as_close font barmerge dividends earnings splits ask bid').split(/\s+/));
/* nomes que viram tipos (declaração "float x", "array<line> a", "chart.point p") */
const BUILTIN_TYPES = new Set('int float bool string color line label box table linefill polyline array map matrix chart.point series simple const'.split(' '));
class PineSemanticError extends Error {
    constructor(msg, n) {
        super(`${n.line}:${n.col}: ${msg}`);
        this.name = 'PineSemanticError';
        this.line = n.line;
        this.col = n.col;
        this.short = msg;
    }
}
function resolve(prog, opts = {}) {
    const errors = [], warnings = [];
    const fail = (m, n) => {
        const e = new PineSemanticError(m, n);
        if (opts.collect)
            errors.push(e);
        else
            throw e;
    };
    const scopes = [];
    const push = (kind) => scopes.push({ kind, names: new Map() });
    const pop = () => scopes.pop();
    const declare = (name, kind, decl) => {
        const s = scopes[scopes.length - 1];
        if (s.names.has(name) && kind !== 'func')
            fail(`Identifier '${name}' is already defined`, decl);
        s.names.set(name, { kind, decl });
    };
    const lookup = (name) => {
        for (let i = scopes.length - 1; i >= 0; i--) {
            const r = scopes[i].names.get(name);
            if (r)
                return r;
        }
        return null;
    };
    const types = new Map(), funcs = new Map(), enums = new Map(), imports = new Map();
    /* 1ª passada: funções, tipos, enums e imports globais (podem ser usados antes da linha onde aparecem? não em Pine —
       mas funções chamam umas às outras só se declaradas antes; aqui só registramos para mensagens melhores) */
    push('global');
    /* funções e métodos ficam num espaço de nomes próprio (em Pine, "ma" pode ser variável e função ao mesmo tempo) */
    for (const s of prog.body) {
        if (s.k === 'FuncDecl') {
            if (!funcs.has(s.name))
                funcs.set(s.name, []);
            funcs.get(s.name).push(s);
        }
        if (s.k === 'TypeDecl')
            types.set(s.name, s);
        if (s.k === 'EnumDecl')
            enums.set(s.name, s);
        if (s.k === 'Import')
            imports.set(s.alias || s.path.split('/')[1], s);
    }
    for (const [n, s] of imports)
        scopes[0].names.set(n, { kind: 'import', decl: s });
    for (const [n, s] of types)
        scopes[0].names.set(n, { kind: 'type', decl: s });
    for (const [n, s] of enums)
        scopes[0].names.set(n, { kind: 'enum', decl: s });
    const expr = (e) => {
        if (!e)
            return;
        switch (e.k) {
            case 'Num':
            case 'Str':
            case 'Color':
            case 'Bool':
                return;
            case 'Ident': {
                const r = lookup(e.name);
                if (r) {
                    e.ref = r;
                    return;
                }
                if (BUILTIN_TOP.has(e.name)) {
                    e.ref = { kind: 'builtin' };
                    return;
                }
                fail(`Undeclared identifier '${e.name}'`, e);
                return;
            }
            case 'Member':
                expr(e.obj);
                return;
            case 'Call':
                if (e.callee.k === 'Ident') {
                    const n = e.callee.name;
                    if (funcs.has(n))
                        e.callee.ref = { kind: 'func', decls: funcs.get(n) };
                    else if (BUILTIN_TOP.has(n) || types.has(n))
                        e.callee.ref = { kind: 'builtin' };
                    else
                        fail(`Could not find function or function reference '${n}'`, e.callee);
                }
                else
                    expr(e.callee);
                e.args.forEach((a) => expr(a.value));
                return;
            case 'Index':
                expr(e.obj);
                expr(e.index);
                return;
            case 'Unary':
                expr(e.arg);
                return;
            case 'Binary':
                expr(e.l);
                expr(e.r);
                return;
            case 'Ternary':
                expr(e.test);
                expr(e.cons);
                expr(e.alt);
                return;
            case 'Paren':
                expr(e.expr);
                return;
            case 'Tuple':
                e.items.forEach(expr);
                return;
            case 'If':
                expr(e.cond);
                blk(e.then);
                if (e.else) {
                    if (e.else.k === 'If')
                        expr(e.else);
                    else
                        blk(e.else);
                }
                return;
            case 'Switch':
                expr(e.subject);
                e.cases.forEach((c) => {
                    expr(c.cond);
                    body(c.body);
                });
                return;
            case 'For':
                expr(e.from);
                expr(e.to);
                expr(e.by);
                push('block');
                declare(e.var, 'var', e);
                blkIn(e.body);
                pop();
                return;
            case 'ForIn':
                expr(e.iter);
                push('block');
                e.vars.forEach((v) => declare(v, 'var', e));
                blkIn(e.body);
                pop();
                return;
            case 'While':
                expr(e.cond);
                blk(e.body);
                return;
            default:
                throw new Error('nó desconhecido ' + e.k);
        }
    };
    const body = (b) => (b.k === 'Block' ? blk(b) : stmt(b));
    const blk = (b) => {
        push('block');
        blkIn(b);
        pop();
    };
    const blkIn = (b) => b.body.forEach(stmt);
    function stmt(s) {
        switch (s.k) {
            case 'VarDecl':
                expr(s.init);
                declare(s.name, 'var', s);
                return;
            case 'TupleDecl':
                expr(s.init);
                s.names.forEach((n) => n !== '_' && declare(n, 'var', s));
                return;
            case 'Assign': {
                expr(s.value);
                const tg = s.target;
                if (tg.k === 'Ident') {
                    const r = lookup(tg.name);
                    if (!r)
                        fail(`Undeclared identifier '${tg.name}'`, tg);
                    else
                        tg.ref = r;
                }
                else if (tg.k === 'Tuple')
                    tg.items.forEach((i) => {
                        const r = lookup(i.name);
                        if (!r)
                            fail(`Undeclared identifier '${i.name}'`, i);
                        else
                            i.ref = r;
                    });
                else
                    expr(tg);
                return;
            }
            case 'FuncDecl': {
                if (scopes.length > 1)
                    fail('Functions can only be declared in the global scope', s);
                push('func');
                s.params.forEach((p) => {
                    expr(p.default);
                    declare(p.name, 'param', p);
                });
                if (s.body.k === 'Block')
                    blkIn(s.body);
                else
                    stmt(s.body);
                pop();
                return;
            }
            case 'TypeDecl':
                s.fields.forEach((f) => expr(f.default));
                return;
            case 'EnumDecl':
            case 'Import':
            case 'Break':
            case 'Continue':
                return;
            case 'ExprStmt':
                expr(s.expr);
                return;
            case 'Block':
                blk(s);
                return;
            default:
                expr(s);
        }
    }
    prog.body.forEach(stmt);
    pop();
    return { errors, warnings, types, funcs, enums, imports };
}
module.exports = { resolve, PineSemanticError, BUILTIN_TOP, BUILTIN_TYPES };
