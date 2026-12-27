/** Mesma regra do android/app/build.gradle (versionName → versionCode). */
export function apkVersionCode(version: string): number {
  return version.split('.').reduce((acc, part) => {
    const n = Number.parseInt(part, 10);
    if (!Number.isFinite(n) || n < 0) throw new Error(`versão inválida: ${version}`);
    return acc * 100 + n;
  }, 0);
}