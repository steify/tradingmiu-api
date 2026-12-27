/* gerado de tradingmiu/compiler/src (TypeScript) em 7bd79a8 — não editar aqui (node scripts/sync-pineapple.js ../tradingmiu) */
/* Pineapple Compiler — desenhos (label, line, box, table, linefill, polyline) no formato que a tela do TradingMiu já desenha
 * (os mesmos campos que o PineTS entrega: x/y/xloc/yloc/text/style… em "__labels__", "__lines__"…).
 * Os objetos ficam no estado S (S.dr): voltam atrás a cada tick como as variáveis var, e saem no limite (max_*_count). */
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const { NA, isNa, args } = require('./core');
/* constantes do Pine → valores do formato da tela */
const cst = (v, pre) => typeof v === 'string' && v.startsWith(pre) ? v.slice(pre.length) : v;
const XLOC = (v) => v === 'xloc.bar_time'
    ? 'bt'
    : v === 'xloc.bar_index' || v === undefined
        ? 'bi'
        : v;
const YLOC = (v) => ({ 'yloc.price': 'pr', 'yloc.abovebar': 'ab', 'yloc.belowbar': 'bl' })[v] ||
    (v === undefined ? 'pr' : v);
const EXT = (v) => ({
    'extend.right': 'r',
    'extend.left': 'l',
    'extend.both': 'b',
    'extend.none': 'none',
})[v] || (v === undefined ? 'none' : v);
const STY = (v, kind) => typeof v === 'string'
    ? v.replace(/^(label|line)\./, '')
    : v === undefined
        ? kind === 'label'
            ? 'style_label_down'
            : 'style_solid'
        : v;
const SIZE = (v) => cst(v, 'size.') ?? 'normal';
const ALIGN = (v) => cst(v, 'text.align_');
const POS = (v) => cst(v, 'position.');
const isPt = (x) => x && typeof x === 'object' && 'price' in x && ('index' in x || 'time' in x);
function store(R, kind) {
    const S = R.curS;
    const dr = S.dr || (S.dr = { n: 0 });
    return dr[kind] || (dr[kind] = []);
}
function add(R, kind, o) {
    const a = store(R, kind), S = R.curS;
    o.id = S.dr.n++;
    o._deleted = false;
    o.__kind = kind;
    a.push(o);
    /* limite: os mais antigos saem (max_labels_count etc., padrão 50) */
    const lim = R.run.limits[kind];
    if (lim) {
        const live = a.filter((x) => !x._deleted);
        if (live.length > lim) {
            const old = live[0];
            old._deleted = true;
            if (kind === 'line')
                for (const f of store(R, 'linefill'))
                    if (f.line1 === old || f.line2 === old)
                        f._deleted = true;
        }
        if (a.length > lim * 4)
            S.dr[kind] = a.filter((x) => !x._deleted);
    }
    /* linefill cujas linhas já foram apagadas não aparece */
    if (kind === 'linefill' &&
        ((o.line1 && o.line1._deleted) || (o.line2 && o.line2._deleted)))
        o._deleted = true;
    return o;
}
const D = Object.create(null);
D['label.new'] = (R, st, pos, named) => {
    if (isPt(pos[0]) || (named && isPt(named.point))) {
        const [pt, text, xloc, yloc, color, style, textcolor, size, textalign, tooltip,] = args(pos, named, [
            'point',
            'text',
            'xloc',
            'yloc',
            'color',
            'style',
            'textcolor',
            'size',
            'textalign',
            'tooltip',
        ]);
        const xl = XLOC(xloc);
        return add(R, 'label', {
            x: xl === 'bt' ? pt.time : pt.index,
            y: pt.price,
            text: text ?? '',
            xloc: xl,
            yloc: YLOC(yloc),
            color: color ?? '#2962FF',
            style: STY(style, 'label'),
            textcolor: textcolor ?? '#FFFFFF',
            size: SIZE(size),
            textalign: ALIGN(textalign) ?? 'center',
            tooltip: tooltip ?? '',
        });
    }
    const [x, y, text, xloc, yloc, color, style, textcolor, size, textalign, tooltip,] = args(pos, named, [
        'x',
        'y',
        'text',
        'xloc',
        'yloc',
        'color',
        'style',
        'textcolor',
        'size',
        'textalign',
        'tooltip',
    ]);
    return add(R, 'label', {
        x,
        y,
        text: text ?? '',
        xloc: XLOC(xloc),
        yloc: YLOC(yloc),
        color: color ?? '#2962FF',
        style: STY(style, 'label'),
        textcolor: textcolor ?? '#FFFFFF',
        size: SIZE(size),
        textalign: ALIGN(textalign) ?? 'center',
        tooltip: tooltip ?? '',
    });
};
D['line.new'] = (R, st, pos, named) => {
    if (isPt(pos[0]) || (named && isPt(named.first_point))) {
        const [p1, p2, xloc, extend, color, style, width] = args(pos, named, [
            'first_point',
            'second_point',
            'xloc',
            'extend',
            'color',
            'style',
            'width',
        ]);
        const xl = XLOC(xloc);
        return add(R, 'line', {
            x1: xl === 'bt' ? p1.time : p1.index,
            y1: p1.price,
            x2: xl === 'bt' ? p2.time : p2.index,
            y2: p2.price,
            xloc: xl,
            extend: EXT(extend),
            color: color ?? '#2962FF',
            style: STY(style, 'line'),
            width: width ?? 1,
        });
    }
    const [x1, y1, x2, y2, xloc, extend, color, style, width] = args(pos, named, [
        'x1',
        'y1',
        'x2',
        'y2',
        'xloc',
        'extend',
        'color',
        'style',
        'width',
    ]);
    return add(R, 'line', {
        x1,
        y1,
        x2,
        y2,
        xloc: XLOC(xloc),
        extend: EXT(extend),
        color: color ?? '#2962FF',
        style: STY(style, 'line'),
        width: width ?? 1,
    });
};
D['box.new'] = (R, st, pos, named) => {
    let left, top, right, bottom, rest;
    if (isPt(pos[0]) || (named && isPt(named.top_left))) {
        const a = args(pos, named, [
            'top_left',
            'bottom_right',
            'border_color',
            'border_width',
            'border_style',
            'extend',
            'xloc',
            'bgcolor',
            'text',
            'text_size',
            'text_color',
            'text_halign',
            'text_valign',
            'text_wrap',
        ]);
        const xl = XLOC(a[6]);
        left = xl === 'bt' ? a[0].time : a[0].index;
        top = a[0].price;
        right = xl === 'bt' ? a[1].time : a[1].index;
        bottom = a[1].price;
        rest = a.slice(2);
    }
    else {
        const a = args(pos, named, [
            'left',
            'top',
            'right',
            'bottom',
            'border_color',
            'border_width',
            'border_style',
            'extend',
            'xloc',
            'bgcolor',
            'text',
            'text_size',
            'text_color',
            'text_halign',
            'text_valign',
            'text_wrap',
        ]);
        [left, top, right, bottom] = a;
        rest = a.slice(4);
    }
    const [border_color, border_width, border_style, extend, xloc, bgcolor, text, text_size, text_color, text_halign, text_valign, text_wrap,] = rest;
    return add(R, 'box', {
        left,
        top,
        right,
        bottom,
        xloc: XLOC(xloc),
        extend: EXT(extend),
        border_color: border_color ?? '#2962FF',
        border_style: STY(border_style, 'line'),
        border_width: border_width ?? 1,
        bgcolor: bgcolor ?? '#2962FF',
        text: text ?? '',
        text_color: text_color ?? '#000000',
        text_size: SIZE(text_size === undefined ? 'size.auto' : text_size),
        text_halign: ALIGN(text_halign) ?? 'center',
        text_valign: ALIGN(text_valign) ?? 'center',
        text_wrap: cst(text_wrap, 'text.') ?? 'wrap_none',
    });
};
D['table.new'] = (R, st, pos, named) => {
    const [position, columns, rows, bgcolor, frame_color, frame_width, border_color, border_width,] = args(pos, named, [
        'position',
        'columns',
        'rows',
        'bgcolor',
        'frame_color',
        'frame_width',
        'border_color',
        'border_width',
    ]);
    /* células por linha: cells[linha][coluna] (como o PineTS entrega e a tela lê) */
    const cells = Array.from({ length: rows }, () => Array.from({ length: columns }, () => null));
    return add(R, 'table', {
        position: POS(position),
        columns,
        rows,
        bgcolor: bgcolor ?? '',
        frame_color: frame_color ?? '',
        frame_width: frame_width ?? 0,
        border_color: border_color ?? '',
        border_width: border_width ?? 0,
        cells,
    });
};
D['table.cell'] = (R, st, pos, named) => {
    const [t, column, row, text, width, height, text_color, text_halign, text_valign, text_size, bgcolor, tooltip,] = args(pos, named, [
        'table_id',
        'column',
        'row',
        'text',
        'width',
        'height',
        'text_color',
        'text_halign',
        'text_valign',
        'text_size',
        'bgcolor',
        'tooltip',
    ]);
    if (!t || !t.cells || !t.cells[row] || column < 0 || column >= t.columns)
        return;
    t.cells[row][column] = {
        text: text ?? '',
        width: width ?? 0,
        height: height ?? 0,
        text_color: text_color ?? '#000000',
        text_halign: ALIGN(text_halign) ?? 'center',
        text_valign: ALIGN(text_valign) ?? 'center',
        text_size: SIZE(text_size),
        bgcolor: bgcolor ?? '',
        tooltip: tooltip ?? '',
    };
};
const cellSet = (field, conv = (x) => x) => (R, st, pos) => {
    const [t, c, r, v] = pos;
    const cell = t && t.cells && t.cells[r] && t.cells[r][c];
    if (cell)
        cell[field] = conv(v);
    else if (t && t.cells && t.cells[r] && c < t.columns)
        t.cells[r][c] = { text: '', [field]: conv(v) };
};
D['table.cell_set_text'] = cellSet('text');
D['table.cell_set_bgcolor'] = cellSet('bgcolor');
D['table.cell_set_text_color'] = cellSet('text_color');
D['table.cell_set_text_size'] = cellSet('text_size', SIZE);
D['table.cell_set_tooltip'] = cellSet('tooltip');
D['table.cell_set_width'] = cellSet('width');
D['table.cell_set_height'] = cellSet('height');
D['table.cell_set_text_halign'] = cellSet('text_halign', ALIGN);
D['table.cell_set_text_valign'] = cellSet('text_valign', ALIGN);
D['table.clear'] = (R, st, pos) => {
    const [t, c0, r0, c1 = c0, r1 = r0] = pos;
    if (!t)
        return;
    for (let c = c0; c <= c1; c++)
        for (let r = r0; r <= r1; r++)
            if (t.cells[r])
                t.cells[r][c] = null;
};
D['table.merge_cells'] = () => undefined;
D['table.set_position'] = (R, st, pos) => {
    if (pos[0])
        pos[0].position = POS(pos[1]);
};
D['table.set_bgcolor'] = (R, st, pos) => {
    if (pos[0])
        pos[0].bgcolor = pos[1];
};
D['table.set_frame_color'] = (R, st, pos) => {
    if (pos[0])
        pos[0].frame_color = pos[1];
};
D['table.set_frame_width'] = (R, st, pos) => {
    if (pos[0])
        pos[0].frame_width = pos[1];
};
D['table.set_border_color'] = (R, st, pos) => {
    if (pos[0])
        pos[0].border_color = pos[1];
};
D['table.set_border_width'] = (R, st, pos) => {
    if (pos[0])
        pos[0].border_width = pos[1];
};
D['linefill.new'] = (R, st, pos, named) => {
    const [line1, line2, color] = args(pos, named, ['line1', 'line2', 'color']);
    if (!line1 ||
        !line2 ||
        typeof line1 !== 'object' ||
        typeof line2 !== 'object')
        return NA; /* sem as duas linhas, não há preenchimento */
    /* entre as mesmas duas linhas só existe um preenchimento: o novo substitui o anterior (manual do Pine) */
    const old = store(R, 'linefill').find((f) => !f._deleted &&
        ((f.line1 === line1 && f.line2 === line2) ||
            (f.line1 === line2 && f.line2 === line1)));
    if (old) {
        old.color = color;
        return old;
    }
    return add(R, 'linefill', { line1, line2, color });
};
D['linefill.set_color'] = (R, st, pos) => {
    if (pos[0])
        pos[0].color = pos[1];
};
D['linefill.get_line1'] = (R, st, pos) => (pos[0] ? pos[0].line1 : NA);
D['linefill.get_line2'] = (R, st, pos) => (pos[0] ? pos[0].line2 : NA);
D['polyline.new'] = (R, st, pos, named) => {
    const [points, curved, closed, xloc, line_color, fill_color, line_style, line_width,] = args(pos, named, [
        'points',
        'curved',
        'closed',
        'xloc',
        'line_color',
        'fill_color',
        'line_style',
        'line_width',
    ]);
    return add(R, 'polyline', {
        points: (points || []).map((p) => ({
            index: p.index,
            time: p.time,
            price: p.price,
        })),
        curved: !!curved,
        closed: !!closed,
        xloc: XLOC(xloc),
        line_color: line_color ?? '#2962FF',
        fill_color: fill_color ?? null,
        line_style: STY(line_style, 'line'),
        line_width: line_width ?? 1,
    });
};
for (const k of ['label', 'line', 'box', 'table', 'linefill', 'polyline']) {
    D[k + '.delete'] = (R, st, pos) => {
        const o = pos[0];
        if (!o || typeof o !== 'object')
            return;
        o._deleted = true;
        /* linha apagada leva junto os preenchimentos (linefill) que dependem dela */
        if (k === 'line')
            for (const f of store(R, 'linefill'))
                if (f.line1 === o || f.line2 === o)
                    f._deleted = true;
    };
    D[k + '.copy'] = (R, st, pos) => pos[0] && typeof pos[0] === 'object'
        ? add(R, k, JSON.parse(JSON.stringify({ ...pos[0], id: undefined })))
        : NA;
}
/* label.set_*, line.set_*, box.set_*: campo ← valor (com a conversão de constantes) */
const setters = {
    label: {
        x: 'x',
        y: 'y',
        text: 'text',
        textcolor: 'textcolor',
        color: 'color',
        style: ['style', (v) => STY(v, 'label')],
        size: ['size', SIZE],
        tooltip: 'tooltip',
        yloc: ['yloc', YLOC],
        textalign: ['textalign', ALIGN],
        text_font_family: 'text_font_family',
        text_formatting: 'text_formatting',
    },
    line: {
        x1: 'x1',
        y1: 'y1',
        x2: 'x2',
        y2: 'y2',
        color: 'color',
        width: 'width',
        style: ['style', (v) => STY(v, 'line')],
        extend: ['extend', EXT],
    },
    box: {
        left: 'left',
        top: 'top',
        right: 'right',
        bottom: 'bottom',
        bgcolor: 'bgcolor',
        border_color: 'border_color',
        border_width: 'border_width',
        border_style: ['border_style', (v) => STY(v, 'line')],
        extend: ['extend', EXT],
        text: 'text',
        text_color: 'text_color',
        text_size: ['text_size', SIZE],
        text_halign: ['text_halign', ALIGN],
        text_valign: ['text_valign', ALIGN],
        text_wrap: ['text_wrap', (v) => cst(v, 'text.')],
        text_font_family: 'text_font_family',
        text_formatting: 'text_formatting',
    },
};
for (const [k, m] of Object.entries(setters))
    for (const [name, f] of Object.entries(m)) {
        const field = Array.isArray(f) ? f[0] : f;
        const conv = Array.isArray(f) ? f[1] : (x) => x;
        D[`${k}.set_${name}`] = (R, st, pos) => {
            if (pos[0] && typeof pos[0] === 'object')
                pos[0][field] = conv(pos[1]);
        };
        D[`${k}.get_${name}`] = (R, st, pos) => pos[0] && typeof pos[0] === 'object' ? pos[0][field] : NA;
    }
D['label.set_xy'] = (R, st, pos) => {
    if (pos[0]) {
        pos[0].x = pos[1];
        pos[0].y = pos[2];
    }
};
D['label.set_xloc'] = (R, st, pos) => {
    if (pos[0]) {
        pos[0].x = pos[1];
        pos[0].xloc = XLOC(pos[2]);
    }
};
D['label.set_point'] = (R, st, pos) => {
    const [l, p] = pos;
    if (l && p) {
        l.x = l.xloc === 'bt' ? p.time : p.index;
        l.y = p.price;
    }
};
D['line.set_xy1'] = (R, st, pos) => {
    if (pos[0]) {
        pos[0].x1 = pos[1];
        pos[0].y1 = pos[2];
    }
};
D['line.set_xy2'] = (R, st, pos) => {
    if (pos[0]) {
        pos[0].x2 = pos[1];
        pos[0].y2 = pos[2];
    }
};
D['line.set_xloc'] = (R, st, pos) => {
    if (pos[0]) {
        pos[0].x1 = pos[1];
        pos[0].x2 = pos[2];
        pos[0].xloc = XLOC(pos[3]);
    }
};
D['line.set_first_point'] = (R, st, pos) => {
    const [l, p] = pos;
    if (l && p) {
        l.x1 = l.xloc === 'bt' ? p.time : p.index;
        l.y1 = p.price;
    }
};
D['line.set_second_point'] = (R, st, pos) => {
    const [l, p] = pos;
    if (l && p) {
        l.x2 = l.xloc === 'bt' ? p.time : p.index;
        l.y2 = p.price;
    }
};
D['line.get_price'] = (R, st, pos) => {
    const [l, x] = pos;
    if (!l || l.x2 === l.x1)
        return NA;
    return l.y1 + ((l.y2 - l.y1) * (x - l.x1)) / (l.x2 - l.x1);
};
D['box.set_lefttop'] = (R, st, pos) => {
    if (pos[0]) {
        pos[0].left = pos[1];
        pos[0].top = pos[2];
    }
};
D['box.set_rightbottom'] = (R, st, pos) => {
    if (pos[0]) {
        pos[0].right = pos[1];
        pos[0].bottom = pos[2];
    }
};
D['box.set_top_left_point'] = (R, st, pos) => {
    const [b, p] = pos;
    if (b && p) {
        b.left = b.xloc === 'bt' ? p.time : p.index;
        b.top = p.price;
    }
};
D['box.set_bottom_right_point'] = (R, st, pos) => {
    const [b, p] = pos;
    if (b && p) {
        b.right = b.xloc === 'bt' ? p.time : p.index;
        b.bottom = p.price;
    }
};
D['box.set_xloc'] = (R, st, pos) => {
    if (pos[0]) {
        pos[0].left = pos[1];
        pos[0].right = pos[2];
        pos[0].xloc = XLOC(pos[3]);
    }
};
D['polyline.delete'] = (R, st, pos) => {
    if (pos[0])
        pos[0]._deleted = true;
};
/* label.all, line.all…: os que ainda existem */
const allOf = (R, kind) => R.curS && R.curS.dr && R.curS.dr[kind]
    ? R.curS.dr[kind].filter((x) => !x._deleted)
    : [];
/* saída no formato da tela */
function drawingsOut(S, time) {
    const dr = (S && S.dr) || {};
    const strip = (o) => {
        const c = {};
        for (const k of Object.keys(o))
            if (k !== '__kind')
                c[k] =
                    o[k] && typeof o[k] === 'object' && o[k].__kind ? strip(o[k]) : o[k];
        return c;
    };
    const one = (kind, style) => ({
        options: { style },
        data: [{ time, value: (dr[kind] || []).map(strip), options: { style } }],
    });
    return {
        __labels__: one('label', 'label'),
        __lines__: one('line', 'drawing_line'),
        __boxes__: one('box', 'drawing_box'),
        __linefills__: one('linefill', 'linefill'),
        __polylines__: one('polyline', 'drawing_polyline'),
        __tables__: one('table', 'table'),
    };
}
module.exports = { D, allOf, drawingsOut, XLOC, isNa };
