/* Copia o pinePatchSrc do app (tradingmiu/v5/23p.js) para src/alerts/pine-patch.js.
   Uso: node scripts/sync-pine-patch.js ../tradingmiu */
const fs = require('fs'), path = require('path');
const app = path.resolve(process.argv[2] || '../tradingmiu');
const lines = fs.readFileSync(path.join(app, 'v5/23p.js'), 'utf8').split('\n');
const i0 = lines.findIndex((l) => l.startsWith('function pineTupleFix'));
let i1 = lines.findIndex((l) => l.startsWith('function pinePatchSrc')); while (i1 < lines.length && lines[i1] !== '}') i1++;
if (i0 < 0 || i1 >= lines.length) throw new Error('pinePatchSrc não encontrado');
const out = ['/* Correções do motor PineTS 0.13.1 (pinets.min.browser.js), as MESMAS do app: cópia de pinePatchSrc em',
  '   tradingmiu/v5/23p.js — ao mudar lá, copiar para cá (node scripts/sync-pine-patch.js ../tradingmiu). */',
  "'use strict';", ...lines.slice(i0, i1 + 1), 'module.exports = { pinePatchSrc };', ''].join('\n');
fs.writeFileSync(path.join(__dirname, '../src/alerts/pine-patch.js'), out);
console.log('pine-patch.js atualizado');
