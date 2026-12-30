/* gerado de steify/Pineapple (TypeScript) — não editar aqui, ver ORIGEM.md */
/* Pineapple Compiler — álgebra das matrizes: inversa, pseudoinversa, posto, potência, produto de Kronecker, autovalores e testes. */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const { PineRuntimeError } = require('./core');
const mk = (d, nc) => ({ __mat: 1, nc, d });
const all = (m, f) => m.d.every((r, i) => r.every((x, j) => f(x, i, j)));
const square = (m) => m.d.length === m.nc;
const need = (m, fn) => {
    if (!square(m))
        throw new PineRuntimeError(`${fn}: the matrix must be square.`);
};
const ident = (n) => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_x, j) => (i === j ? 1 : 0)));
const mul = (a, b) => a.map((r) => b[0].map((_, j) => r.reduce((s, x, k) => s + x * b[k][j], 0)));
const tr = (a) => a[0].map((_, j) => a.map((r) => r[j]));
/* Gauss-Jordan com pivô: devolve a inversa ou null (singular) */
function inverse(a) {
    const n = a.length, m = a.map((r, i) => [...r, ...ident(n)[i]]);
    for (let i = 0; i < n; i++) {
        let p = i;
        for (let k = i + 1; k < n; k++)
            if (Math.abs(m[k][i]) > Math.abs(m[p][i]))
                p = k;
        if (!(Math.abs(m[p][i]) > 1e-14))
            return null;
        [m[p], m[i]] = [m[i], m[p]];
        const d = m[i][i];
        for (let j = 0; j < 2 * n; j++)
            m[i][j] /= d;
        for (let k = 0; k < n; k++) {
            const f = m[k][i];
            if (k !== i && f)
                for (let j = 0; j < 2 * n; j++)
                    m[k][j] -= f * m[i][j];
        }
    }
    return m.map((r) => r.slice(n));
}
function rank(d) {
    const a = d.map((r) => r.slice()), nc = a.length ? a[0].length : 0, eps = 1e-10 * Math.max(1, ...a.map((r) => Math.max(...r.map(Math.abs))));
    let r = 0;
    for (let j = 0; j < nc && r < a.length; j++) {
        let p = r;
        for (let k = r + 1; k < a.length; k++)
            if (Math.abs(a[k][j]) > Math.abs(a[p][j]))
                p = k;
        if (Math.abs(a[p][j]) <= eps)
            continue;
        [a[p], a[r]] = [a[r], a[p]];
        for (let k = r + 1; k < a.length; k++) {
            const f = a[k][j] / a[r][j];
            for (let c = j; c < nc; c++)
                a[k][c] -= f * a[r][c];
        }
        r++;
    }
    return r;
}
/* simétrica: rotações de Jacobi → autovalores em ordem crescente e autovetores nas colunas */
function jacobi(d) {
    const n = d.length, a = d.map((r) => r.slice()), v = ident(n);
    for (let sweep = 0; sweep < 100; sweep++) {
        let off = 0;
        for (let i = 0; i < n; i++)
            for (let j = i + 1; j < n; j++)
                off += a[i][j] ** 2;
        if (off < 1e-24)
            break;
        for (let p = 0; p < n; p++)
            for (let q = p + 1; q < n; q++) {
                if (!a[p][q])
                    continue;
                const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = (th < 0 ? -1 : 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
                for (let k = 0; k < n; k++) {
                    const x = a[k][p], y = a[k][q];
                    a[k][p] = c * x - s * y;
                    a[k][q] = s * x + c * y;
                }
                for (let k = 0; k < n; k++) {
                    const x = a[p][k], y = a[q][k];
                    a[p][k] = c * x - s * y;
                    a[q][k] = s * x + c * y;
                }
                for (let k = 0; k < n; k++) {
                    const x = v[k][p], y = v[k][q];
                    v[k][p] = c * x - s * y;
                    v[k][q] = s * x + c * y;
                }
            }
    }
    const o = a.map((_, i) => i).sort((i, j) => a[i][i] - a[j][j]);
    return { w: o.map((i) => a[i][i]), v: v.map((r) => o.map((i) => r[i])) };
}
const symmetric = (m) => square(m) && all(m, (x, i, j) => Math.abs(x - m.d[j][i]) < 1e-12);
/* autovalores reais de uma matriz qualquer: iterações QR (Gram-Schmidt) */
function eigen(m) {
    if (symmetric(m))
        return jacobi(m.d);
    const n = m.nc;
    let a = m.d.map((r) => r.slice());
    for (let it = 0; it < 1000; it++) {
        const cols = tr(a), q = [];
        for (const c of cols) {
            const u = c.slice();
            for (const b of q) {
                const k = b.reduce((s, x, i) => s + x * c[i], 0);
                for (let i = 0; i < n; i++)
                    u[i] -= k * b[i];
            }
            const len = Math.hypot(...u);
            q.push(len > 1e-14 ? u.map((x) => x / len) : u.map(() => 0));
        }
        a = mul(mul(q, a), tr(q));
        let low = 0;
        for (let i = 1; i < n; i++)
            for (let j = 0; j < i; j++)
                low += Math.abs(a[i][j]);
        if (low < 1e-13)
            break;
    }
    const w = a.map((r, i) => r[i]);
    /* autovetor de cada autovalor: iteração inversa */
    const vecs = w.map((l) => {
        const inv = inverse(m.d.map((r, i) => r.map((x, j) => (i === j ? x - l - 1e-9 : x))));
        let x = new Array(n).fill(1);
        for (let k = 0; inv && k < 20; k++) {
            x = inv.map((r) => r.reduce((s, y, j) => s + y * x[j], 0));
            const len = Math.hypot(...x) || 1;
            x = x.map((y) => y / len);
        }
        return x;
    });
    return { w, v: tr(vecs) };
}
function pinv(m) {
    if (square(m)) {
        const i = inverse(m.d);
        if (i)
            return mk(i, m.nc);
    }
    /* A⁺ = V · diag(1/λ) · Vᵀ · Aᵀ, com λ e V de AᵀA */
    const at = tr(m.d), { w, v } = jacobi(mul(at, m.d)), eps = 1e-12 * Math.max(...w, 1);
    const vd = v.map((r) => r.map((x, j) => (w[j] > eps ? x / w[j] : 0)));
    return mk(mul(mul(vd, tr(v)), at), m.d.length);
}
function install(MX) {
    MX('inv', ['id'], (R, st, m) => {
        need(m, 'matrix.inv');
        const i = inverse(m.d);
        return mk(i || m.d.map((r) => r.map(() => NaN)), m.nc);
    });
    MX('pinv', ['id'], (R, st, m) => pinv(m));
    MX('rank', ['id'], (R, st, m) => rank(m.d));
    MX('pow', ['id', 'power'], (R, st, m, p) => {
        need(m, 'matrix.pow');
        let r = ident(m.nc);
        for (let i = 0; i < p; i++)
            r = mul(r, m.d);
        return mk(r, m.nc);
    });
    MX('kron', ['id1', 'id2'], (R, st, a, b) => mk(a.d.flatMap((ra) => b.d.map((rb) => ra.flatMap((x) => rb.map((y) => x * y)))), a.nc * b.nc));
    MX('eigenvalues', ['id'], (R, st, m) => {
        need(m, 'matrix.eigenvalues');
        return eigen(m).w;
    });
    MX('eigenvectors', ['id'], (R, st, m) => {
        need(m, 'matrix.eigenvectors');
        return mk(eigen(m).v, m.nc);
    });
    const is = (n, f) => MX('is_' + n, ['id'], (R, st, m) => f(m));
    is('binary', (m) => all(m, (x) => x === 0 || x === 1));
    is('diagonal', (m) => square(m) && all(m, (x, i, j) => i === j || x === 0));
    is('antidiagonal', (m) => square(m) && all(m, (x, i, j) => i + j === m.nc - 1 || x === 0));
    is('symmetric', symmetric);
    is('antisymmetric', (m) => square(m) && all(m, (x, i, j) => x === -m.d[j][i]));
    is('triangular', (m) => square(m) &&
        (all(m, (x, i, j) => i >= j || x === 0) ||
            all(m, (x, i, j) => i <= j || x === 0)));
    is('stochastic', (m) => all(m, (x) => x >= 0) &&
        m.d.every((r) => Math.abs(r.reduce((s, x) => s + x, 0) - 1) < 1e-9));
}
module.exports = { install };
