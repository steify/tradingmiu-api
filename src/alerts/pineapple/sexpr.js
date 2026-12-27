/* gerado de tradingmiu/compiler/src (TypeScript) em 7bd79a8 — não editar aqui (node scripts/sync-pineapple.js ../tradingmiu) */
/* Pineapple Compiler — forma compacta de uma AST (para testes): (Binary + (Ident a) (Num 1)) etc. Ignora linha/coluna. */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
function sx(n) {
    if (n === null || n === undefined)
        return '_';
    if (Array.isArray(n))
        return '[' + n.map(sx).join(' ') + ']';
    switch (n.k) {
        case 'Program':
            return n.body.map(sx).join('\n');
        case 'Num':
            return n.text;
        case 'Str':
            return JSON.stringify(n.value);
        case 'Color':
            return n.value;
        case 'Bool':
            return String(n.value);
        case 'Ident':
            return n.name;
        case 'Member':
            return `${sx(n.obj)}.${n.prop}`;
        case 'Paren':
            return sx(n.expr);
        case 'Call':
            return `(call ${sx(n.callee)}${n.typeArgs ? '<' + n.typeArgs.map(ty).join(',') + '>' : ''}${n.args.map((a) => ' ' + (a.name ? a.name + '=' : '') + sx(a.value)).join('')})`;
        case 'Index':
            return `(${sx(n.obj)}[${sx(n.index)}])`;
        case 'Unary':
            return `(${n.op} ${sx(n.arg)})`;
        case 'Binary':
            return `(${n.op} ${sx(n.l)} ${sx(n.r)})`;
        case 'Ternary':
            return `(? ${sx(n.test)} ${sx(n.cons)} ${sx(n.alt)})`;
        case 'Tuple':
            return `(tuple ${n.items.map(sx).join(' ')})`;
        case 'Block':
            return `{${n.body.map(sx).join('; ')}}`;
        case 'If':
            return `(if ${sx(n.cond)} ${sx(n.then)}${n.else ? ' else ' + sx(n.else) : ''})`;
        case 'Switch':
            return `(switch ${sx(n.subject)} ${n.cases.map((c) => `[${sx(c.cond)} => ${sx(c.body)}]`).join(' ')})`;
        case 'For':
            return `(for ${n.var} ${sx(n.from)} ${sx(n.to)}${n.by ? ' by ' + sx(n.by) : ''} ${sx(n.body)})`;
        case 'ForIn':
            return `(forin ${n.vars.join(',')} ${sx(n.iter)} ${sx(n.body)})`;
        case 'While':
            return `(while ${sx(n.cond)} ${sx(n.body)})`;
        case 'VarDecl':
            return `(decl${n.export ? ' export' : ''}${n.mode ? ' ' + n.mode : ''}${n.qual ? ' ' + n.qual : ''}${n.type ? ' ' + ty(n.type) : ''} ${n.name} ${sx(n.init)})`;
        case 'TupleDecl':
            return `(decl [${n.names.join(',')}] ${sx(n.init)})`;
        case 'Assign':
            return `(${n.op} ${sx(n.target)} ${sx(n.value)})`;
        case 'ExprStmt':
            return sx(n.expr);
        case 'FuncDecl':
            return `(${n.method ? 'method' : 'func'}${n.export ? ' export' : ''} ${n.name} (${n.params.map((p) => [p.qual, p.type && ty(p.type), p.name + (p.default ? '=' + sx(p.default) : '')].filter(Boolean).join(' ')).join(', ')}) ${sx(n.body)})`;
        case 'TypeDecl':
            return `(type ${n.name} ${n.fields.map((f) => `[${f.varip ? 'varip ' : ''}${ty(f.type)} ${f.name}${f.default ? '=' + sx(f.default) : ''}]`).join(' ')})`;
        case 'EnumDecl':
            return `(enum ${n.name} ${n.members.map((m) => m.name + (m.title ? '=' + JSON.stringify(m.title) : '')).join(' ')})`;
        case 'Import':
            return `(import ${n.path}${n.alias ? ' as ' + n.alias : ''})`;
        case 'Break':
            return '(break)';
        case 'Continue':
            return '(continue)';
        default:
            return `(?${n.k})`;
    }
}
const ty = (t) => t.name +
    (t.args.length ? '<' + t.args.map(ty).join(',') + '>' : '') +
    (t.array ? '[]' : '');
module.exports = { sx };
