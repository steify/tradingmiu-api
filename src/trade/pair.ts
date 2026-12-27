/**
 * Passar as contas de corretora de um aparelho para outro, com os dois aparelhos abertos na mesma conta.
 * O servidor só guarda, por até 5 minutos, a chave pública do aparelho novo e depois o pacote cifrado (ECDH P-256 + AES-GCM,
 * feito nos aparelhos). Ele não tem como ler as chaves de API.
 */
export const PAIR_TTL = 300;

export function validPub(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9+/=_-]{80,200}$/.test(v);
}
export function validBox(v: unknown): v is { pub: string; iv: string; ct: string } {
  if (!v || typeof v !== 'object') return false;
  const b = v as Record<string, unknown>;
  return validPub(b.pub) && typeof b.iv === 'string' && /^[A-Za-z0-9+/=_-]{12,40}$/.test(b.iv)
    && typeof b.ct === 'string' && /^[A-Za-z0-9+/=_-]{20,60000}$/.test(b.ct);
}
/** código de 6 dígitos que o aparelho novo mostra e o antigo digita */
export function newCode(rnd: () => number = Math.random): string {
  return String(Math.floor(rnd() * 1e6)).padStart(6, '0');
}
