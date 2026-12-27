/** Foto de perfil enviada pelo usuário: o app recorta e reduz (128 px, JPEG) antes de mandar. Aqui só aceita imagem pequena e real. */
export const AVATAR_MAX = 64 * 1024;

export function parseAvatarUpload(v: unknown): { type: 'image/jpeg' | 'image/png'; data: Buffer } | null {
  if (typeof v !== 'string' || v.length > Math.ceil((AVATAR_MAX * 4) / 3) + 40) return null;
  const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);
  if (!m) return null;
  const data = Buffer.from(m[2], 'base64');
  if (data.length < 64 || data.length > AVATAR_MAX) return null;
  const jpg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const png = data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (m[1] === 'image/jpeg' && jpg) return { type: 'image/jpeg', data };
  if (m[1] === 'image/png' && png) return { type: 'image/png', data };
  return null;
}

export const avatarType = (d: Buffer): string => (d[0] === 0x89 ? 'image/png' : 'image/jpeg');
