/* Copia o compilador Pine próprio (Pineapple Compiler) de steify/Pineapple para src/alerts/pineapple.
   O código-fonte é TypeScript: este script compila (build.js do Pineapple → dist/) e copia o JavaScript gerado.
   A Action pineapple.yml roda este script e abre o pull request sozinha.
   À mão: node scripts/sync-pineapple.js ../pineapple   (rode antes "npm ci" na pasta do Pineapple) */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const src = path.resolve(process.argv[2] || path.join(__dirname, '../../pineapple'));
if (!fs.existsSync(path.join(src, 'src/run.ts'))) { console.error('não achei o Pineapple em ' + src); process.exit(1); }
execFileSync(process.execPath, [path.join(src, 'build.js')], { stdio: 'inherit', cwd: src });
const from = path.join(src, 'dist/src'), to = path.join(__dirname, '../src/alerts/pineapple');
let rev = ''; try { rev = execFileSync('git', ['-C', src, 'rev-parse', '--short=7', 'HEAD']).toString().trim(); } catch { /* sem git */ }
fs.rmSync(to, { recursive: true, force: true });
const copy = (a, b) => { fs.mkdirSync(b, { recursive: true }); for (const f of fs.readdirSync(a)) { const s = path.join(a, f), d = path.join(b, f);
  if (fs.statSync(s).isDirectory()) copy(s, d);
  else if (f.endsWith('.js')) fs.writeFileSync(d, '/* gerado de steify/Pineapple (TypeScript) — não editar aqui, ver ORIGEM.md */\n' + fs.readFileSync(s, 'utf8')); } };
copy(from, to);
/* a versão fica só neste arquivo: assim o diff mostra apenas o que mudou de verdade */
fs.writeFileSync(path.join(to, 'ORIGEM.md'), '# Cópia do Pineapple Compiler\n\nFonte: https://github.com/steify/Pineapple' + (rev ? ' (commit ' + rev + ')' : '') +
  '\n\nJavaScript gerado. Não edite aqui: mude no Pineapple. A Action `pineapple.yml` traz a mudança em um pull request.\n');
console.log('Pineapple' + (rev ? ' ' + rev : '') + ' (TypeScript → JS) copiado para src/alerts/pineapple');
