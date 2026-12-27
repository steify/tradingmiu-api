/* gerado de tradingmiu/compiler/src (TypeScript) em 7bd79a8 — não editar aqui (node scripts/sync-pineapple.js ../tradingmiu) */
/* Pineapple Compiler — lexer do Pine Script (v5/v6). Código próprio do TradingMiu, escrito a partir da documentação pública da linguagem.
 *
 * Saída: lista de tokens {t, v, line, col} com os tipos
 *   num str color id kw op  NEWLINE INDENT DEDENT EOF  e  ann (anotação //@...)
 * Regras de linhas (manual do Pine, "Line wrapping"):
 *  - dentro de ( ) ou [ ] as quebras de linha não contam;
 *  - uma linha com recuo que não é múltiplo de 4 espaços continua a anterior;
 *  - uma linha com recuo maior (múltiplo de 4) só abre bloco se a anterior pede bloco (if/else/for/while/switch/=>/type/enum…);
 *    caso contrário também é continuação;
 *  - tabulação vale 4 espaços. */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const KEYWORDS = new Set([
    'if',
    'else',
    'for',
    'to',
    'by',
    'in',
    'while',
    'switch',
    'var',
    'varip',
    'import',
    'export',
    'as',
    'method',
    'type',
    'enum',
    'true',
    'false',
    'and',
    'or',
    'not',
    'break',
    'continue',
]);
/* operadores, do mais longo para o mais curto */
const OPS = [
    '=>',
    ':=',
    '+=',
    '-=',
    '*=',
    '/=',
    '%=',
    '==',
    '!=',
    '<=',
    '>=',
    '+',
    '-',
    '*',
    '/',
    '%',
    '<',
    '>',
    '=',
    '?',
    ':',
    ',',
    '.',
    '(',
    ')',
    '[',
    ']',
];
class PineSyntaxError extends Error {
    constructor(msg, line, col) {
        super(`${line}:${col}: ${msg}`);
        this.name = 'PineSyntaxError';
        this.line = line;
        this.col = col;
        this.short = msg;
    }
}
function lex(src) {
    src = String(src).replace(/\r\n?/g, '\n');
    const toks = [];
    let i = 0, line = 1, col = 1, depth = 0;
    const push = (t, v, l, c) => toks.push({ t, v, line: l, col: c });
    const indents = [0];
    let atLineStart = true;
    const err = (m) => {
        throw new PineSyntaxError(m, line, col);
    };
    const adv = (n) => {
        for (let k = 0; k < n; k++) {
            if (src[i] === '\n') {
                line++;
                col = 1;
            }
            else
                col++;
            i++;
        }
    };
    while (i < src.length) {
        /* ---- início de linha: recuo ---- */
        if (atLineStart && depth === 0) {
            let w = 0, j = i;
            while (src[j] === ' ' || src[j] === '\t') {
                w += src[j] === '\t' ? 4 : 1;
                j++;
            }
            /* linha vazia ou só comentário: ignora (mas guarda anotações //@) */
            if (src[j] === '\n' ||
                j >= src.length ||
                (src[j] === '/' && src[j + 1] === '/')) {
                adv(j - i);
                if (src[i] === '/' && src[i + 2] === '@') {
                    const l = line, c = col;
                    let k = i;
                    while (k < src.length && src[k] !== '\n')
                        k++;
                    push('ann', src.slice(i + 3, k).trim(), l, c);
                    push('NEWLINE', null, l, c);
                    adv(k - i);
                }
                else
                    while (i < src.length && src[i] !== '\n')
                        adv(1);
                if (i < src.length)
                    adv(1);
                continue;
            }
            adv(j - i);
            atLineStart = false;
            const last = toks[toks.length - 1];
            const top = indents[indents.length - 1];
            if (toks.length === 0 || (last && last.t === 'NEWLINE')) {
                /* continuação: recuo que não é múltiplo de 4, ou mais fundo sem pedido de bloco */
                if (w % 4 !== 0 || (w > top && !opensBlock(toks))) {
                    if (last && last.t === 'NEWLINE')
                        toks.pop();
                    continue;
                }
                if (w > top) {
                    indents.push(w);
                    push('INDENT', w, line, 1);
                }
                else
                    while (w < indents[indents.length - 1]) {
                        indents.pop();
                        push('DEDENT', w, line, 1);
                        if (w > indents[indents.length - 1])
                            err('recuo inconsistente');
                    }
            }
            continue;
        }
        const ch = src[i], l0 = line, c0 = col;
        /* ---- quebra de linha ---- */
        if (ch === '\n') {
            adv(1);
            if (depth === 0) {
                const last = toks[toks.length - 1];
                if (last &&
                    last.t !== 'NEWLINE' &&
                    last.t !== 'INDENT' &&
                    last.t !== 'DEDENT')
                    push('NEWLINE', null, l0, c0);
                atLineStart = true;
            }
            continue;
        }
        if (ch === ' ' || ch === '\t') {
            adv(1);
            continue;
        }
        /* ---- comentário ---- */
        if (ch === '/' && src[i + 1] === '/') {
            if (src[i + 2] === '@') {
                let k = i;
                while (k < src.length && src[k] !== '\n')
                    k++;
                push('ann', src.slice(i + 3, k).trim(), l0, c0);
                adv(k - i);
                continue;
            }
            while (i < src.length && src[i] !== '\n')
                adv(1);
            continue;
        }
        /* ---- número: 10, 1.5, .5, 1e-3, 1_000 não existe em Pine ---- */
        if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
            const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i, i + 64));
            const text = m[0];
            push('num', { text, value: Number(text), int: /^\d+$/.test(text) }, l0, c0);
            adv(text.length);
            continue;
        }
        /* ---- texto ---- */
        if (ch === '"' || ch === "'") {
            let k = i + 1, out = '';
            while (k < src.length && src[k] !== ch) {
                /* texto quebrado em várias linhas (só dentro de parênteses): a quebra e o recuo viram um espaço */
                if (src[k] === '\n') {
                    if (depth === 0)
                        err('texto sem fechar');
                    k++;
                    while (src[k] === ' ' || src[k] === '\t')
                        k++;
                    out += ' ';
                    continue;
                }
                if (src[k] === '\\') {
                    const e = src[k + 1];
                    out += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e;
                    k += 2;
                    continue;
                }
                out += src[k++];
            }
            if (k >= src.length)
                err('texto sem fechar');
            push('str', out, l0, c0);
            adv(k + 1 - i);
            continue;
        }
        /* ---- cor literal #RRGGBB ou #RRGGBBAA ---- */
        if (ch === '#') {
            const m = /^#([0-9a-fA-F]{8}|[0-9a-fA-F]{6})(?![0-9a-zA-Z_])/.exec(src.slice(i, i + 10));
            if (!m)
                err('cor inválida');
            push('color', m[0].toUpperCase(), l0, c0);
            adv(m[0].length);
            continue;
        }
        /* ---- identificador / palavra-chave ---- */
        if (/[A-Za-z_]/.test(ch)) {
            const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i, i + 256));
            push(KEYWORDS.has(m[0]) ? 'kw' : 'id', m[0], l0, c0);
            adv(m[0].length);
            continue;
        }
        /* ---- operador ---- */
        const op = OPS.find((o) => src.startsWith(o, i));
        if (op) {
            if (op === '(' || op === '[')
                depth++;
            if (op === ')' || op === ']') {
                depth--;
                if (depth < 0)
                    err(`"${op}" sem abertura`);
            }
            push('op', op, l0, c0);
            adv(op.length);
            continue;
        }
        err(`caractere inesperado "${ch}"`);
    }
    if (depth > 0)
        throw new PineSyntaxError('parêntese ou colchete sem fechar no fim do script', line, col);
    const last = toks[toks.length - 1];
    if (last && last.t !== 'NEWLINE')
        push('NEWLINE', null, line, col);
    while (indents.length > 1) {
        indents.pop();
        push('DEDENT', 0, line, col);
    }
    push('EOF', null, line, col);
    return toks;
}
/* a linha lógica anterior pede um bloco? (olha os tokens desde o NEWLINE/INDENT/DEDENT anterior) */
function opensBlock(toks) {
    let k = toks.length - 1;
    if (toks[k] && toks[k].t === 'NEWLINE')
        k--;
    const end = k;
    while (k >= 0 && !['NEWLINE', 'INDENT', 'DEDENT'].includes(toks[k].t))
        k--;
    const first = toks[k + 1], lastT = toks[end];
    if (!first)
        return false;
    if (lastT && lastT.t === 'op' && lastT.v === '=>')
        return true;
    if (first.t === 'kw' &&
        ['if', 'else', 'for', 'while', 'switch', 'type', 'enum'].includes(first.v))
        return true;
    if (first.t === 'kw' && (first.v === 'export' || first.v === 'method')) {
        const s = toks[k + 2];
        if (s && s.t === 'kw' && ['type', 'enum'].includes(s.v))
            return true;
    }
    /* x = if ..., x := switch ..., x = for ..., [a, b] = while ... (estruturas como valor) */
    for (let j = k + 1; j < end; j++) {
        const a = toks[j], b = toks[j + 1];
        if (a.t === 'op' &&
            (a.v === '=' ||
                a.v === ':=' ||
                a.v === '+=' ||
                a.v === '-=' ||
                a.v === '*=' ||
                a.v === '/=' ||
                a.v === '%=') &&
            b &&
            b.t === 'kw' &&
            ['if', 'switch', 'for', 'while'].includes(b.v))
            return true;
    }
    return false;
}
module.exports = { lex, PineSyntaxError, KEYWORDS };
