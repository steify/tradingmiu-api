/* Copia o compilador Pine próprio (Pineapple Compiler) do app para src/alerts/pineapple.
   O código-fonte é TypeScript: este script compila
   (node compiler/build.js → compiler/dist) e copia o JavaScript gerado.
   Uso: node scripts/sync-pineapple.js ../tradingmiu */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const app = path.resolve(process.argv[2] || '../tradingmiu');
execFileSync(process.execPath, [path.join(app, 'compiler/build.js')], { stdio: 'inherit', cwd: app });
const from = path.join(app, 'compiler/dist/src'), to = path.join(__dirname, '../src/alerts/pineapple');
let rev = ''; try { rev = execFileSync('git', ['-C', app, 'rev-parse', '--short', 'HEAD']).toString().trim(); } catch { /* sem git */ }
fs.rmSync(to, { recursive: true, force: true });
const copy = (a, b) => { fs.mkdirSync(b, { recursive: true }); for (const f of fs.readdirSync(a)) { const s = path.join(a, f), d = path.join(b, f);
  if (fs.statSync(s).isDirectory()) copy(s, d);
  else if (f.endsWith('.js')) fs.writeFileSync(d, '/* gerado de tradingmiu/compiler/src (TypeScript)' + (rev ? ' em ' + rev : '') + ' — não editar aqui (node scripts/sync-pineapple.js ../tradingmiu) */\n' + fs.readFileSync(s, 'utf8')); } };
copy(from, to);
console.log('pineapple (TypeScript → JS) copiado para src/alerts/pineapple');
