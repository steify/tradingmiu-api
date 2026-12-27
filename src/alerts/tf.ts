/* tempos gráficos: usado pelo Market e pelo processo isolado do Pineapple (que não carrega o Market) */
export const IV_SEC: Record<string, number> = {
  '1': 60,
  '3': 180,
  '5': 300,
  '15': 900,
  '30': 1800,
  '60': 3600,
  '120': 7200,
  '240': 14400,
  '360': 21600,
  '480': 28800,
  '720': 43200,
  D: 86400,
  W: 604800,
};
export function normTf(tf: string): string | null {
  const t = String(tf ?? '')
    .trim()
    .toUpperCase()
    .replace(/^1([DW])$/, '$1');
  return IV_SEC[t] ? t : null;
}
export const ivMs = (tf: string) => IV_SEC[tf] * 1000;
