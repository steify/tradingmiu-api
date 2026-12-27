// Atualiza a página de documentação (public/docs/scalar.js.gz) para uma versão exata do pacote @scalar/api-reference.
// Uso: node tools/update-scalar.mjs 1.89.0   Baixa do npm, confere o hash publicado e guarda só o arquivo usado, sem instalar as dependências.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ver = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(ver ?? '')) { console.error('Informe a versão exata, ex.: node tools/update-scalar.mjs 1.89.0'); process.exit(1); }
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'docs'), tmp = mkdtempSync(join(tmpdir(), 'scalar-')), win = process.platform === 'win32';
try {
  const [pack] = JSON.parse(execFileSync(win ? 'npm.cmd' : 'npm', ['pack', `@scalar/api-reference@${ver}`, '--json', '--ignore-scripts', '--pack-destination', tmp], { encoding: 'utf8', shell: win }));
  const tgz = join(tmp, pack.filename);
  if ('sha512-' + createHash('sha512').update(readFileSync(tgz)).digest('base64') !== pack.integrity) throw new Error('hash do pacote não confere');
  execFileSync('tar', ['-xzf', pack.filename], { cwd: tmp });
  const js = readFileSync(join(tmp, 'package/dist/browser/standalone.js'));
  writeFileSync(join(dir, 'scalar.js.gz'), gzipSync(js, { level: 9 }));
  writeFileSync(join(dir, 'scalar.LICENSE.txt'), readFileSync(join(tmp, 'package/LICENSE')));
  writeFileSync(join(dir, 'scalar.json'), JSON.stringify({ package: '@scalar/api-reference', version: ver, integrity: pack.integrity, sha256: createHash('sha256').update(js).digest('hex') }, null, 2) + '\n');
  console.log(`Scalar ${ver} gravado em public/docs`);
} finally { rmSync(tmp, { recursive: true, force: true }); }
