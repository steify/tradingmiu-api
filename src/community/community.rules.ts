/** Regras e validações da comunidade (sem banco — testáveis à parte). */
export const RESERVED = new Set(['admin', 'administrador', 'adm', 'root', 'suporte', 'support', 'tradingmiu', 'steify', 'moderador', 'moderator', 'mod', 'sistema', 'system', 'oficial', 'official', 'null', 'undefined', 'me', 'eu']);
export const HANDLE_RE = /^[a-zA-Z0-9_]{3,20}$/;
export function handleError(h: unknown): string | null {
  const s = String(h ?? '');
  if (!HANDLE_RE.test(s)) return 'o apelido deve ter de 3 a 20 letras, números ou _';
  if (RESERVED.has(s.toLowerCase())) return 'apelido reservado';
  return null;
}
export const KINDS = ['idea', 'mind'] as const;
export const BIASES = ['long', 'short', 'neutral', 'edu'] as const;
export const TFS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1D', '3D', '1W', '1M'] as const;
export const DM_MODES = ['all', 'following', 'none'] as const;
export const LINK_KEYS = ['x', 'youtube', 'instagram', 'telegram', 'tradingview', 'site'] as const;
/** texto puro: tira caracteres de controle (menos quebra de linha/tab), corta no tamanho */
export function cleanText(v: unknown, max: number): string {
  return String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g, '').trim().slice(0, max);
}
/** links do perfil: só https (ou @usuário para redes) */
export function cleanLinks(v: unknown): Record<string, string> {
  const out: Record<string, string> = {}; if (!v || typeof v !== 'object') return out;
  for (const k of LINK_KEYS) {
    const raw = cleanText((v as Record<string, unknown>)[k], 200); if (!raw) continue;
    if (/^https:\/\/[^\s<>"']+$/i.test(raw)) out[k] = raw;
    else if (k !== 'site' && /^@?[A-Za-z0-9_.]{1,60}$/.test(raw)) out[k] = raw.replace(/^@/, '');
  }
  return out;
}
export function cleanSymbol(v: unknown): string | null {
  const s = String(v ?? '').trim().toUpperCase(); return /^[A-Z0-9_.:\-!/]{1,40}$/.test(s) ? s : null;
}
/** imagem do gráfico (data URL JPEG/PNG) até 600 KB, conferindo a assinatura do arquivo */
export const IMG_MAX = 600 * 1024;
export function parseImage(v: unknown): Buffer | null {
  if (typeof v !== 'string' || v.length > Math.ceil((IMG_MAX * 4) / 3) + 40) return null;
  const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(v); if (!m) return null;
  const d = Buffer.from(m[2], 'base64'); if (d.length < 64 || d.length > IMG_MAX) return null;
  const jpg = d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff, png = d.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return (m[1] === 'image/jpeg' && jpg) || (m[1] === 'image/png' && png) ? d : null;
}
/** o script publicado precisa parecer Pine (o app é que roda; o servidor não executa nada daqui) */
export function scriptError(src: string): string | null {
  if (src.length < 20) return 'código vazio';
  if (src.length > 200_000) return 'código grande demais (máx. 200 KB)';
  if (!/\b(indicator|strategy|study)\s*\(/.test(src)) return 'o código precisa declarar indicator() ou strategy()';
  return null;
}
/** limite por janela de tempo, em memória (por conta) */
export class Limiter {
  private m = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly winMs: number) {}
  hit(key: string, now = Date.now()): boolean {
    const L = (this.m.get(key) ?? []).filter((t) => now - t < this.winMs);
    if (L.length >= this.max) { this.m.set(key, L); return false; }
    L.push(now); this.m.set(key, L); return true;
  }
}
