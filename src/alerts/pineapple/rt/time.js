/* gerado de steify/Pineapple (TypeScript) — não editar aqui, ver ORIGEM.md */
/* Pineapple Compiler — fuso horário, sessões e datas em texto (hour(t, fuso), timestamp, time(tf, sessão, fuso), str.format_time). */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const { isNa, PineRuntimeError } = require('./core');
const FIXED = /^(?:GMT|UTC|Etc\/UTC|Etc\/GMT|Z)?\s*(?:([+-])(\d{1,2})(?::?(\d{2}))?)?$/i;
const fmts = new Map();
const cache = new Map();
/* diferença (ms) do fuso para UTC no instante t: "GMT+6", "UTC-03:30", "America/New_York" (com horário de verão) */
function offsetOf(t, tz) {
    if (tz === undefined || isNa(tz) || tz === '' || isNa(t))
        return 0;
    const m = FIXED.exec(tz);
    if (m)
        return m[1]
            ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0)) * 60000
            : 0;
    const slot = Math.floor(t / 9e5), key = tz + '|' + slot;
    const hit = cache.get(key);
    if (hit !== undefined)
        return hit;
    let f = fmts.get(tz);
    if (!f) {
        try {
            f = new Intl.DateTimeFormat('en-US', {
                timeZone: tz,
                hourCycle: 'h23',
                year: 'numeric',
                month: 'numeric',
                day: 'numeric',
                hour: 'numeric',
                minute: 'numeric',
                second: 'numeric',
            });
        }
        catch {
            throw new PineRuntimeError(`Invalid timezone: '${tz}'.`);
        }
        fmts.set(tz, f);
    }
    const base = slot * 9e5, p = {};
    for (const x of f.formatToParts(new Date(base)))
        p[x.type] = +x.value;
    const off = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - base;
    if (cache.size > 50000)
        cache.clear();
    cache.set(key, off);
    return off;
}
/* Date cujos campos getUTC* são os do relógio local do fuso */
const local = (t, tz) => new Date(t + offsetOf(t, tz));
/* relógio local do fuso → instante UTC */
function toUtc(wall, tz) {
    let t = wall - offsetOf(wall, tz);
    t = wall - offsetOf(t, tz);
    return t;
}
/* data em texto: sem fuso escrito, vale UTC (nunca o fuso do aparelho) */
function parseDate(s) {
    const str = String(s).trim();
    if (/(?:Z|GMT|UTC|[+-]\d{2}:?\d{2})(?:\s*[+-]\d{1,2}(?::?\d{2})?)?$/i.test(str) &&
        /\d:\d/.test(str))
        return Date.parse(str);
    if (/^\d{4}-\d{2}-\d{2}$/.test(str))
        return Date.parse(str);
    const iso = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(str);
    return iso ? Date.parse(`${iso[1]}T${iso[2]}Z`) : Date.parse(str + ' UTC');
}
const MONTHS = 'January,February,March,April,May,June,July,August,September,October,November,December'.split(',');
const DAYS = 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday'.split(',');
function formatTime(t, f, tz) {
    if (isNa(t))
        return 'NaN';
    const d = local(t, tz), p = (n, w) => String(n).padStart(w, '0'), off = offsetOf(t, tz) / 60000;
    const h = d.getUTCHours();
    return f.replace(/''|'([^']*)'|y+|M+|d+|E+|a+|h+|H+|K+|k+|m+|s+|S+|Z+|z+/g, (x, lit) => {
        if (x === "''")
            return "'";
        if (lit !== undefined)
            return lit;
        const w = x.length;
        switch (x[0]) {
            case 'y':
                return w === 2
                    ? p(d.getUTCFullYear() % 100, 2)
                    : p(d.getUTCFullYear(), w);
            case 'M': {
                const m = d.getUTCMonth();
                return w > 3
                    ? MONTHS[m]
                    : w === 3
                        ? MONTHS[m].slice(0, 3)
                        : p(m + 1, w);
            }
            case 'd':
                return p(d.getUTCDate(), w);
            case 'E':
                return w > 3 ? DAYS[d.getUTCDay()] : DAYS[d.getUTCDay()].slice(0, 3);
            case 'a':
                return h < 12 ? 'AM' : 'PM';
            case 'h':
                return p(h % 12 || 12, w);
            case 'K':
                return p(h % 12, w);
            case 'H':
                return p(h, w);
            case 'k':
                return p(h || 24, w);
            case 'm':
                return p(d.getUTCMinutes(), w);
            case 's':
                return p(d.getUTCSeconds(), w);
            case 'S':
                return p(d.getUTCMilliseconds(), w);
            case 'z':
                return tz || 'UTC';
            default: {
                const a = Math.abs(off);
                return ((off < 0 ? '-' : '+') + p(Math.floor(a / 60), 2) + p(a % 60, 2));
            }
        }
    });
}
const sess = new Map();
function parseSession(s) {
    let r = sess.get(s);
    if (r)
        return r;
    const [per, days = '1234567'] = String(s).split(':');
    const list = [];
    for (const x of per.split(',')) {
        const m = /^\s*(\d{2})(\d{2})-(\d{2})(\d{2})\s*$/.exec(x);
        if (!m)
            throw new PineRuntimeError(`Invalid session: '${s}'.`);
        const a = +m[1] * 60 + +m[2];
        let b = +m[3] * 60 + +m[4];
        if (b === 0)
            b = 1440;
        list.push([a, b]);
    }
    r = { list, days };
    sess.set(s, r);
    return r;
}
/* a vela que abre em t está na sessão "HHmm-HHmm,…:dias" (1 = domingo)? Sessão que vira a noite pertence ao dia em que termina */
function inSession(t, s, tz) {
    if (s === undefined || isNa(s) || s === '' || s === '24x7')
        return true;
    if (/^(session\.)?(regular|extended)$/.test(s))
        return true;
    const { list, days } = parseSession(s), d = local(t, tz), m = d.getUTCHours() * 60 + d.getUTCMinutes(), today = d.getUTCDay() + 1, next = (today % 7) + 1;
    for (const [a, b] of list) {
        if (a < b) {
            if (m >= a && m < b && days.includes(String(today)))
                return true;
        }
        else if ((m >= a && days.includes(String(next))) ||
            (m < b && days.includes(String(today))))
            return true;
    }
    return false;
}
module.exports = { offsetOf, local, toUtc, parseDate, formatTime, inSession };
