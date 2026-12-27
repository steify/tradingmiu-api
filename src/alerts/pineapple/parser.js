/* gerado de tradingmiu/compiler/src (TypeScript) em 7bd79a8 — não editar aqui (node scripts/sync-pineapple.js ../tradingmiu) */
/* Pineapple Compiler — parser do Pine Script (v5/v6) → árvore sintática (AST). Código próprio do TradingMiu.
 * Nós: ver compiler/AST.md. Todo nó tem {k: tipo, line, col}. */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const { lex, PineSyntaxError } = require('./lexer');
const QUALS = new Set(['const', 'simple', 'series', 'input']);
const ASSIGN_OPS = new Set([':=', '+=', '-=', '*=', '/=', '%=']);
/* precedência dos binários (maior = mais forte) */
const PREC = {
    or: 1,
    and: 2,
    '==': 3,
    '!=': 3,
    '<': 4,
    '>': 4,
    '<=': 4,
    '>=': 4,
    '+': 5,
    '-': 5,
    '*': 6,
    '/': 6,
    '%': 6,
};
function parse(src, opts = {}) {
    const raw = lex(src), toks = [], annotations = [];
    /* anotações (//@version, //@function, //@param…) saem do fluxo: ficam numa lista à parte com a linha */
    for (let i = 0; i < raw.length; i++) {
        if (raw[i].t === 'ann') {
            annotations.push({ text: raw[i].v, line: raw[i].line });
            if (raw[i + 1] &&
                raw[i + 1].t === 'NEWLINE' &&
                (!toks.length ||
                    ['NEWLINE', 'INDENT', 'DEDENT'].includes(toks[toks.length - 1].t)))
                i++;
            continue;
        }
        toks.push(raw[i]);
    }
    let p = 0;
    const peek = (o = 0) => toks[p + o];
    const node = (k, tok = peek(), props = {}) => ({
        k,
        line: tok.line,
        col: tok.col,
        ...props,
    });
    const err = (m, tok = peek()) => {
        throw new PineSyntaxError(m, tok.line, tok.col);
    };
    const is = (t, v = undefined, o = 0) => {
        const x = toks[p + o];
        return x && x.t === t && (v === undefined || x.v === v);
    };
    const isOp = (v, o = 0) => is('op', v, o), isKw = (v, o = 0) => is('kw', v, o);
    /* "type" e "enum" só são palavras-chave no começo de uma declaração; fora disso são nomes comuns */
    for (let i = 0; i < toks.length; i++) {
        const x = toks[i];
        if (x.t === 'kw' && (x.v === 'type' || x.v === 'enum')) {
            const n = toks[i + 1], prev = toks[i - 1];
            const startOfStmt = !prev ||
                ['NEWLINE', 'INDENT', 'DEDENT'].includes(prev.t) ||
                (prev.t === 'kw' && prev.v === 'export');
            if (!(startOfStmt && n && n.t === 'id'))
                x.t = 'id';
        }
    }
    const eat = (t, v = undefined) => {
        if (!is(t, v))
            err(v ? `esperado "${v}"` + found() : `esperado ${t}` + found());
        return toks[p++];
    };
    const found = () => {
        const x = peek();
        return x.t === 'EOF'
            ? ', fim do script'
            : x.t === 'NEWLINE'
                ? ', fim da linha'
                : x.t === 'INDENT' || x.t === 'DEDENT'
                    ? ', recuo'
                    : `, encontrado "${typeof x.v === 'object' ? x.v.text : x.v}"`;
    };
    const skipNl = () => {
        while (is('NEWLINE'))
            p++;
    };
    /* fim de comando: quebra de linha, ou o comando terminou num bloco (último token consumido foi DEDENT) */
    const endStmt = () => {
        if (isOp(','))
            return 'more';
        if (is('NEWLINE') ||
            is('EOF') ||
            is('DEDENT') ||
            (toks[p - 1] && toks[p - 1].t === 'DEDENT'))
            return true;
        return false;
    };
    /* vários comandos numa linha, separados por vírgula: a = 1, b = 2 */
    function statements(out) {
        for (;;) {
            const s = statement();
            if (s)
                out.push(s);
            const e = endStmt();
            if (e === 'more') {
                p++;
                continue;
            }
            if (!e)
                err('fim da linha esperado' + found());
            return;
        }
    }
    /* ---------- tipos: float, series float, array<float>, map<string, int>, float[], chart.point, MeuTipo ---------- */
    function tryType() {
        const s = p;
        if (!is('id'))
            return null;
        const t0 = peek();
        let name = eat('id').v;
        while (isOp('.') && is('id', undefined, 1)) {
            p++;
            name += '.' + eat('id').v;
        }
        const ty = node('Type', t0, { name, args: [], array: false });
        if (isOp('<')) {
            const s2 = p;
            p++;
            const args = [];
            let ok = true;
            for (;;) {
                const a = tryType();
                if (!a) {
                    ok = false;
                    break;
                }
                args.push(a);
                if (isOp(',')) {
                    p++;
                    continue;
                }
                break;
            }
            if (ok && isOp('>')) {
                p++;
                ty.args = args;
            }
            else {
                p = s2;
                return ((p = s), null);
            }
        }
        if (isOp('[') && isOp(']', 1)) {
            p += 2;
            ty.array = true;
        }
        return ty;
    }
    /* ---------- expressões ---------- */
    function expr() {
        return ternary();
    }
    function ternary() {
        const t = peek();
        const test = binary(1);
        if (isOp('?')) {
            p++;
            const cons = ternary();
            eat('op', ':');
            const alt = ternary();
            return node('Ternary', t, { test, cons, alt });
        }
        return test;
    }
    function binary(minP) {
        let left = unary();
        for (;;) {
            const x = peek();
            const op = x.t === 'op' || (x.t === 'kw' && (x.v === 'and' || x.v === 'or'))
                ? x.v
                : null;
            const pr = op && PREC[op];
            if (!pr || pr < minP)
                return left;
            p++;
            const right = binary(pr + 1);
            left = node('Binary', x, { op, l: left, r: right });
        }
    }
    function unary() {
        const t = peek();
        if (isOp('-') || isOp('+')) {
            p++;
            return node('Unary', t, { op: t.v, arg: unary() });
        }
        if (isKw('not')) {
            p++;
            return node('Unary', t, { op: 'not', arg: unary() });
        }
        return postfix(primary());
    }
    function args() {
        eat('op', '(');
        const out = [];
        while (!isOp(')')) {
            const t = peek();
            if (is('id') && isOp('=', 1)) {
                p += 2;
                out.push({ name: t.v, value: expr(), line: t.line, col: t.col });
            }
            else
                out.push({ name: null, value: expr(), line: t.line, col: t.col });
            if (!isOp(','))
                break;
            p++;
        }
        eat('op', ')');
        return out;
    }
    function postfix(e) {
        for (;;) {
            if (toks[p - 1] && toks[p - 1].t === 'DEDENT')
                return e; /* if/switch/for como valor terminam no bloco */
            const t = peek();
            if (isOp('.')) {
                p++;
                const id = peek();
                if (!is('id') && !is('kw'))
                    err('esperado nome depois de "."');
                p++;
                e = node('Member', id, { obj: e, prop: id.v });
                continue;
            }
            if (isOp('(')) {
                e = node('Call', t, { callee: e, typeArgs: null, args: args() });
                continue;
            }
            if (isOp('<') && (e.k === 'Member' || e.k === 'Ident')) {
                /* chamada genérica: array.new<float>(…) — só se fechar com > seguido de ( */
                const s = p;
                p++;
                const ta = [];
                let ok = true;
                for (;;) {
                    const a = tryType();
                    if (!a) {
                        ok = false;
                        break;
                    }
                    ta.push(a);
                    if (isOp(',')) {
                        p++;
                        continue;
                    }
                    break;
                }
                if (ok && isOp('>') && isOp('(', 1)) {
                    p++;
                    e = node('Call', t, { callee: e, typeArgs: ta, args: args() });
                    continue;
                }
                p = s;
                return e;
            }
            if (isOp('[')) {
                p++;
                const index = expr();
                eat('op', ']');
                e = node('Index', t, { obj: e, index });
                continue;
            }
            return e;
        }
    }
    function primary() {
        const t = peek();
        if (is('num')) {
            p++;
            return node('Num', t, { value: t.v.value, int: t.v.int, text: t.v.text });
        }
        if (is('str')) {
            p++;
            return node('Str', t, { value: t.v });
        }
        if (is('color')) {
            p++;
            return node('Color', t, { value: t.v });
        }
        if (isKw('true') || isKw('false')) {
            p++;
            return node('Bool', t, { value: t.v === 'true' });
        }
        if (is('id')) {
            p++;
            return node('Ident', t, { name: t.v });
        }
        if (isOp('(')) {
            p++;
            const e = expr();
            eat('op', ')');
            return node('Paren', t, { expr: e });
        }
        if (isOp('[')) {
            p++;
            const items = [];
            while (!isOp(']')) {
                items.push(expr());
                if (!isOp(','))
                    break;
                p++;
            }
            eat('op', ']');
            return node('Tuple', t, { items });
        }
        if (isKw('if'))
            return ifStmt();
        if (isKw('switch'))
            return switchStmt();
        if (isKw('for'))
            return forStmt();
        if (isKw('while'))
            return whileStmt();
        err('expressão esperada' + found());
    }
    /* ---------- blocos e estruturas ---------- */
    function block() {
        const t = peek();
        eat('NEWLINE');
        eat('INDENT');
        const body = [];
        while (!is('DEDENT') && !is('EOF')) {
            statements(body);
            skipNl();
        }
        eat('DEDENT');
        return node('Block', t, { body });
    }
    /* corpo depois de "=>": expressão na mesma linha ou bloco */
    function arrowBody() {
        if (is('NEWLINE'))
            return block();
        const t = peek(), first = exprOrAssign();
        if (!isOp(','))
            return first;
        const body = [first];
        while (isOp(',')) {
            p++;
            body.push(statement());
        }
        return node('Block', t, { body });
    }
    function ifStmt() {
        const t = eat('kw', 'if');
        const cond = expr();
        const then = block();
        let alt = null;
        if (isKw('else')) {
            p++;
            alt = isKw('if') ? ifStmt() : block();
        }
        return node('If', t, { cond, then, else: alt });
    }
    function switchStmt() {
        const t = eat('kw', 'switch');
        const subject = is('NEWLINE') ? null : expr();
        eat('NEWLINE');
        eat('INDENT');
        const cases = [];
        while (!is('DEDENT')) {
            const ct = peek();
            let cond = null;
            if (!isOp('=>'))
                cond = expr();
            eat('op', '=>');
            const body = arrowBody();
            cases.push({ cond, body, line: ct.line, col: ct.col });
            skipNl();
        }
        eat('DEDENT');
        return node('Switch', t, { subject, cases });
    }
    function forStmt() {
        const t = eat('kw', 'for');
        if (isOp('[')) {
            p++;
            const a = eat('id').v;
            eat('op', ',');
            const b = eat('id').v;
            eat('op', ']');
            eat('kw', 'in');
            return node('ForIn', t, { vars: [a, b], iter: expr(), body: block() });
        }
        const v = eat('id').v;
        if (isKw('in')) {
            p++;
            return node('ForIn', t, { vars: [v], iter: expr(), body: block() });
        }
        eat('op', '=');
        const from = expr();
        eat('kw', 'to');
        const to = expr();
        let by = null;
        if (isKw('by')) {
            p++;
            by = expr();
        }
        return node('For', t, { var: v, from, to, by, body: block() });
    }
    function whileStmt() {
        const t = eat('kw', 'while');
        const cond = expr();
        return node('While', t, { cond, body: block() });
    }
    /* expressão, ou reatribuição (x := …, x += …, obj.campo := …) */
    function exprOrAssign() {
        const t = peek();
        const e = expr();
        if (is('op') && ASSIGN_OPS.has(peek().v)) {
            const op = eat('op').v;
            if (e.k !== 'Ident' && e.k !== 'Member' && e.k !== 'Tuple')
                err('só se reatribui uma variável ou um campo', t);
            return node('Assign', t, { target: e, op, value: expr() });
        }
        return e.k === 'If' ||
            e.k === 'Switch' ||
            e.k === 'For' ||
            e.k === 'ForIn' ||
            e.k === 'While'
            ? e
            : node('ExprStmt', t, { expr: e });
    }
    /* ---------- declarações ---------- */
    function params() {
        eat('op', '(');
        const out = [];
        while (!isOp(')')) {
            const t = peek();
            let qual = null;
            if (is('id') && QUALS.has(peek().v) && is('id', undefined, 1))
                qual = eat('id').v;
            /* "tipo nome" ou só "nome" */
            let type = null;
            const s = p;
            const ty = tryType();
            if (ty && is('id'))
                type = ty;
            else
                p = s;
            const name = eat('id').v;
            let def = null;
            if (isOp('=')) {
                p++;
                def = expr();
            }
            out.push({ name, type, qual, default: def, line: t.line, col: t.col });
            if (!isOp(','))
                break;
            p++;
        }
        eat('op', ')');
        return out;
    }
    /* olhando adiante: nome(…) => ? */
    function looksFunc() {
        if (!is('id') || !isOp('(', 1))
            return false;
        let d = 0, k = p + 1;
        for (; k < toks.length; k++) {
            const x = toks[k];
            if (x.t === 'op' && (x.v === '(' || x.v === '['))
                d++;
            else if (x.t === 'op' && (x.v === ')' || x.v === ']')) {
                d--;
                if (d === 0)
                    break;
            }
            else if (x.t === 'NEWLINE' || x.t === 'EOF')
                return false;
        }
        const n = toks[k + 1];
        return n && n.t === 'op' && n.v === '=>';
    }
    function looksTupleDecl() {
        if (!isOp('['))
            return false;
        let d = 0, k = p;
        for (; k < toks.length; k++) {
            const x = toks[k];
            if (x.t === 'op' && x.v === '[')
                d++;
            else if (x.t === 'op' && x.v === ']') {
                d--;
                if (d === 0)
                    break;
            }
            else if (x.t === 'NEWLINE' || x.t === 'EOF')
                return false;
        }
        const n = toks[k + 1];
        return n && n.t === 'op' && (n.v === '=' || n.v === ':=');
    }
    /* [var|varip] [qualificador] [tipo] nome = valor */
    function tryVarDecl(exported) {
        const s = p, t = peek();
        let mode = null, qual = null, type = null;
        if (isKw('var') || isKw('varip'))
            mode = eat('kw').v;
        if (is('id') && QUALS.has(peek().v) && is('id', undefined, 1))
            qual = eat('id').v;
        if (is('id') && isOp('=', 1)) {
            const name = eat('id').v;
            p++;
            return node('VarDecl', t, {
                mode,
                qual,
                type,
                name,
                init: expr(),
                export: exported,
            });
        }
        const ty = tryType();
        if (ty && is('id') && isOp('=', 1)) {
            type = ty;
            const name = eat('id').v;
            p++;
            return node('VarDecl', t, {
                mode,
                qual,
                type,
                name,
                init: expr(),
                export: exported,
            });
        }
        if (mode || qual)
            err('declaração inválida', t);
        p = s;
        return null;
    }
    function typeDecl(exported) {
        const t = eat('kw', 'type');
        const name = eat('id').v;
        eat('NEWLINE');
        eat('INDENT');
        const fields = [];
        while (!is('DEDENT')) {
            const ft = peek();
            const varip = isKw('varip') ? (p++, true) : false;
            const type = tryType();
            if (!type)
                err('tipo do campo esperado');
            const fname = eat('id').v;
            let def = null;
            if (isOp('=')) {
                p++;
                def = expr();
            }
            fields.push({
                name: fname,
                type,
                default: def,
                varip,
                line: ft.line,
                col: ft.col,
            });
            skipNl();
        }
        eat('DEDENT');
        return node('TypeDecl', t, { name, fields, export: exported });
    }
    function enumDecl(exported) {
        const t = eat('kw', 'enum');
        const name = eat('id').v;
        eat('NEWLINE');
        eat('INDENT');
        const members = [];
        while (!is('DEDENT')) {
            const mt = peek();
            const m = eat('id').v;
            let title = null;
            if (isOp('=')) {
                p++;
                title = eat('str').v;
            }
            members.push({ name: m, title, line: mt.line, col: mt.col });
            skipNl();
        }
        eat('DEDENT');
        return node('EnumDecl', t, { name, members, export: exported });
    }
    function funcDecl(exported, method) {
        const t = peek();
        const name = eat('id').v;
        const ps = params();
        eat('op', '=>');
        return node('FuncDecl', t, {
            name,
            params: ps,
            body: arrowBody(),
            method,
            export: exported,
        });
    }
    function statement() {
        const t = peek();
        if (isKw('import')) {
            p++;
            let path = eat('id').v;
            while (isOp('/')) {
                p++;
                const x = peek();
                if (is('num')) {
                    p++;
                    path += '/' + x.v.text;
                }
                else
                    path += '/' + eat('id').v;
            }
            let alias = null;
            if (isKw('as')) {
                p++;
                alias = eat('id').v;
            }
            return node('Import', t, { path, alias });
        }
        let exported = false;
        if (isKw('export')) {
            p++;
            exported = true;
        }
        if (isKw('type'))
            return typeDecl(exported);
        if (isKw('enum'))
            return enumDecl(exported);
        if (isKw('method')) {
            p++;
            return funcDecl(exported, true);
        }
        if (looksFunc())
            return funcDecl(exported, false);
        if (isKw('break')) {
            p++;
            return node('Break', t, {});
        }
        if (isKw('continue')) {
            p++;
            return node('Continue', t, {});
        }
        if (looksTupleDecl()) {
            p++;
            const names = [];
            while (!isOp(']')) {
                names.push(eat('id').v);
                if (!isOp(','))
                    break;
                p++;
            }
            eat('op', ']');
            const op = eat('op').v;
            if (op === ':=')
                return node('Assign', t, {
                    target: node('Tuple', t, {
                        items: names.map((n) => node('Ident', t, { name: n })),
                    }),
                    op,
                    value: expr(),
                });
            return node('TupleDecl', t, { names, init: expr() });
        }
        const d = tryVarDecl(exported);
        if (d)
            return d;
        if (exported)
            err('depois de "export" vem função, tipo, enum ou variável');
        return exprOrAssign();
    }
    const body = [];
    skipNl();
    while (!is('EOF')) {
        if (is('INDENT'))
            err('recuo inesperado');
        statements(body);
        skipNl();
    }
    const ver = annotations
        .map((a) => /^version\s*=\s*(\d+)/.exec(a.text))
        .find(Boolean);
    return {
        k: 'Program',
        version: ver ? +ver[1] : null,
        annotations,
        body,
        tokens: opts.keepTokens ? toks : undefined,
    };
}
module.exports = { parse, PineSyntaxError };
