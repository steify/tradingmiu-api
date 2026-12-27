/* gerado de tradingmiu/compiler/src (TypeScript) em 7bd79a8 — não editar aqui (node scripts/sync-pineapple.js ../tradingmiu) */
/* Pineapple Compiler — bibliotecas (import Dono/Nome/versão as apelido): o código da biblioteca entra no próprio script, com os nomes
 * globais dela renomeados (__L<apelido>__nome) para não colidir; `apelido.f(…)`, `apelido.Tipo.new(…)` e `apelido.CONST`
 * passam a apontar para esses nomes. Métodos mantêm o nome (são chamados por obj.metodo()). */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const fs = require('fs'), path = require('path');
const { parse } = require('./parser');
const { resolve } = require('./resolve');
const defaultLibDir = path.join(__dirname, '..', '..', 'pine', 'lib');
function defaultResolver(p) {
    if (!fs.existsSync(defaultLibDir))
        return null;
    const [own, name] = p.split('/');
    const f = path.join(defaultLibDir, `${own}-${name}.pine`);
    if (fs.existsSync(f))
        return fs.readFileSync(f, 'utf8');
    /* sem diferenciar maiúsculas */
    const g = fs
        .readdirSync(defaultLibDir)
        .find((x) => x.toLowerCase() === `${own}-${name}.pine`.toLowerCase());
    return g ? fs.readFileSync(path.join(defaultLibDir, g), 'utf8') : null;
}
const walk = (n, f, parent = undefined) => {
    if (!n || typeof n !== 'object')
        return;
    if (Array.isArray(n)) {
        n.forEach((x) => walk(x, f, parent));
        return;
    }
    if (n.k)
        f(n, parent);
    for (const k in n)
        if (k !== 'ref' && k !== 'line' && k !== 'col' && k !== 'decls')
            walk(n[k], f, n);
};
const strip = (n) => walk(n, (x) => {
    delete x.ref;
});
/* aplica os imports de prog (já lido) e devolve um programa só */
function inlineImports(prog, resolver = defaultResolver, depth = 0) {
    const imps = prog.body.filter((s) => s.k === 'Import');
    if (!imps.length)
        return prog;
    if (depth > 8)
        throw new Error('imports demais em cadeia');
    const pre = [];
    for (const im of imps) {
        const alias = im.alias || im.path.split('/')[1];
        const src = resolver(im.path);
        if (!src)
            throw Object.assign(new Error(`biblioteca não encontrada: ${im.path}`), {
                line: im.line,
                col: im.col,
            });
        const lib = inlineImports(parse(src), resolver, depth + 1);
        resolve(lib);
        /* do corpo da biblioteca só entram as declarações (funções, tipos, enums) e as variáveis globais que elas usam —
           o código de exemplo dela (plots, cálculos no global) não roda no script que a importa, como no TradingView */
        {
            const decls = lib.body.filter((s) => s.k === 'FuncDecl' || s.k === 'TypeDecl' || s.k === 'EnumDecl');
            const keep = new Set(decls);
            let grow = true;
            while (grow) {
                grow = false;
                walk([...keep], (x) => {
                    const d = x.k === 'Ident' && x.ref && x.ref.decl;
                    if (!d)
                        return;
                    const top = lib.body.find((s) => s === d || (s.k === 'TupleDecl' && s === d));
                    if (top &&
                        !keep.has(top) &&
                        (top.k === 'VarDecl' || top.k === 'TupleDecl')) {
                        keep.add(top);
                        grow = true;
                    }
                });
            }
            lib.body = lib.body.filter((s) => keep.has(s) ||
                s.k === 'Import' ||
                (s.k === 'ExprStmt' &&
                    s.expr.k === 'Call' &&
                    s.expr.callee.k === 'Ident' &&
                    s.expr.callee.name === 'library'));
        }
        const P = `__L${alias}__`;
        /* nomes globais da biblioteca */
        const globals = new Set();
        for (const s of lib.body) {
            if (s.k === 'VarDecl')
                globals.add(s.name);
            if (s.k === 'TupleDecl')
                s.names.forEach((n) => n !== '_' && globals.add(n));
            if ((s.k === 'FuncDecl' && !s.method) ||
                s.k === 'TypeDecl' ||
                s.k === 'EnumDecl')
                globals.add(s.name);
        }
        const ren = (n) => P + n;
        walk(lib.body, (x) => {
            if (x.k === 'Ident' &&
                x.ref &&
                (x.ref.kind === 'func' ||
                    x.ref.kind === 'type' ||
                    x.ref.kind === 'enum' ||
                    (x.ref.kind === 'var' && lib.body.includes(x.ref.decl))) &&
                globals.has(x.name))
                x.name = ren(x.name);
            if (x.k === 'Type' && globals.has(x.name))
                x.name = ren(x.name);
        });
        for (const s of lib.body) {
            if (s.k === 'VarDecl' && globals.has(s.name))
                s.name = ren(s.name);
            if (s.k === 'TupleDecl')
                s.names = s.names.map((n) => (globals.has(n) ? ren(n) : n));
            if ((s.k === 'FuncDecl' && !s.method) ||
                s.k === 'TypeDecl' ||
                s.k === 'EnumDecl')
                s.name = ren(s.name);
        }
        const body = lib.body.filter((s) => !(s.k === 'ExprStmt' &&
            s.expr.k === 'Call' &&
            s.expr.callee.k === 'Ident' &&
            s.expr.callee.name === 'library'));
        strip(body);
        pre.push(...body);
        /* no script: apelido.x → __L<apelido>__x */
        const fix = (n) => {
            walk(n, (x) => {
                for (const key of [
                    'callee',
                    'obj',
                    'value',
                    'expr',
                    'l',
                    'r',
                    'arg',
                    'test',
                    'cons',
                    'alt',
                    'init',
                    'cond',
                    'index',
                    'iter',
                    'from',
                    'to',
                    'by',
                    'subject',
                ]) {
                    const m = x[key];
                    if (m &&
                        m.k === 'Member' &&
                        m.obj.k === 'Ident' &&
                        m.obj.name === alias &&
                        globals.has(m.prop))
                        x[key] = {
                            k: 'Ident',
                            name: ren(m.prop),
                            line: m.line,
                            col: m.col,
                        };
                }
                if (x.k === 'Call')
                    x.args.forEach((a) => {
                        const m = a.value;
                        if (m &&
                            m.k === 'Member' &&
                            m.obj.k === 'Ident' &&
                            m.obj.name === alias &&
                            globals.has(m.prop))
                            a.value = {
                                k: 'Ident',
                                name: ren(m.prop),
                                line: m.line,
                                col: m.col,
                            };
                    });
                if (x.k === 'Tuple' || x.k === 'Block')
                    (x.items || x.body).forEach((m, i, arr) => {
                        if (m &&
                            m.k === 'Member' &&
                            m.obj.k === 'Ident' &&
                            m.obj.name === alias &&
                            globals.has(m.prop))
                            arr[i] = {
                                k: 'Ident',
                                name: ren(m.prop),
                                line: m.line,
                                col: m.col,
                            };
                    });
                if (x.k === 'Type' &&
                    x.name.startsWith(alias + '.') &&
                    globals.has(x.name.slice(alias.length + 1)))
                    x.name = ren(x.name.slice(alias.length + 1));
            });
        };
        fix(prog.body.filter((s) => s.k !== 'Import'));
    }
    prog.body = pre.concat(prog.body.filter((s) => s.k !== 'Import'));
    strip(prog.body);
    return prog;
}
module.exports = { inlineImports, defaultResolver };
