import { createHash, createHmac, createPrivateKey, sign, timingSafeEqual } from 'crypto';
import { Provider } from '../entities/user-identity.entity';

/** Perfil normalizado devolvido por qualquer provedor. */
export interface Profile {
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  username: string | null;
  /** URL https da foto de perfil do provedor, se houver. */
  avatarUrl?: string | null;
}

/** Aceita só URLs https curtas (evita data:, javascript: etc.). */
export function safeAvatar(u: unknown): string | null {
  if (typeof u !== 'string' || u.length > 1000) return null;
  try { const x = new URL(u); return x.protocol === 'https:' ? x.toString() : null; } catch { return null; }
}

export type Fetch = typeof fetch;
const env = (k: string) => (process.env[k] ?? '').trim();
export const publicUrl = () => (env('PUBLIC_URL') || 'https://tradingmiu.steify.com').replace(/\/+$/, '');
export const callbackUrl = (p: Provider) => `${publicUrl()}/api/auth/oauth/${p}/callback`;
export const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
export const sha256b64url = (s: string) => createHash('sha256').update(s).digest('base64url');

/** Provedores com credenciais configuradas no ambiente (os outros não aparecem no app). */
export function enabledProviders(): Provider[] {
  const out: Provider[] = [];
  if (env('GOOGLE_CLIENT_ID') && env('GOOGLE_CLIENT_SECRET')) out.push('google');
  if (env('MICROSOFT_CLIENT_ID') && env('MICROSOFT_CLIENT_SECRET')) out.push('microsoft');
  if (env('FACEBOOK_APP_ID') && env('FACEBOOK_APP_SECRET')) out.push('facebook');
  if (env('APPLE_CLIENT_ID') && env('APPLE_TEAM_ID') && env('APPLE_KEY_ID') && env('APPLE_PRIVATE_KEY')) out.push('apple');
  if (env('GITHUB_CLIENT_ID') && env('GITHUB_CLIENT_SECRET')) out.push('github');
  if (env('TELEGRAM_BOT_TOKEN') && env('TELEGRAM_BOT_USERNAME')) out.push('telegram');
  if (env('X_CLIENT_ID') && env('X_CLIENT_SECRET')) out.push('x');
  return out;
}

/** Payload de um JWT recebido direto do endpoint de token do provedor (canal TLS do servidor). */
export function jwtPayload(jwt: string): Record<string, unknown> {
  const part = (jwt || '').split('.')[1];
  if (!part) throw new Error('id_token ausente');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

async function form(f: Fetch, url: string, body: Record<string, string>, headers: Record<string, string> = {}) {
  const r = await f(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', ...headers }, body: new URLSearchParams(body).toString() });
  const j = (await r.json().catch(() => ({}))) as Record<string, any>;
  if (!r.ok || j.error) throw new Error(`token ${r.status} ${j.error_description || j.error || ''}`.trim());
  return j;
}
async function getJson(f: Fetch, url: string, token: string) {
  const r = await f(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'tradingmiu' } });
  if (!r.ok) throw new Error(`perfil ${r.status}`);
  return (await r.json()) as any;
}

/* ---------- Apple: client_secret é um JWT ES256 assinado com a chave .p8 ---------- */
export function appleClientSecret(now = Math.floor(Date.now() / 1000)): string {
  const key = createPrivateKey(env('APPLE_PRIVATE_KEY').replace(/\\n/g, '\n'));
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: env('APPLE_KEY_ID') }));
  const body = b64url(JSON.stringify({ iss: env('APPLE_TEAM_ID'), iat: now, exp: now + 300, aud: 'https://appleid.apple.com', sub: env('APPLE_CLIENT_ID') }));
  const sig = sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${b64url(sig)}`;
}

/* ---------- Telegram Login Widget: hash = HMAC-SHA256(data_check_string, SHA256(bot_token)) ---------- */
export function telegramCheck(q: Record<string, string>, now = Math.floor(Date.now() / 1000), maxAgeSec = 600): Profile {
  const rest: Record<string, string> = { ...q };
  const hash = rest.hash;
  delete rest.hash;
  delete rest.state;
  if (!hash || !rest.id || !rest.auth_date) throw new Error('dados do Telegram incompletos');
  const dcs = Object.keys(rest).sort().map((k) => `${k}=${rest[k]}`).join('\n');
  const secret = createHash('sha256').update(env('TELEGRAM_BOT_TOKEN')).digest();
  const calc = createHmac('sha256', secret).update(dcs).digest();
  const got = Buffer.from(String(hash), 'hex');
  if (got.length !== calc.length || !timingSafeEqual(got, calc)) throw new Error('assinatura do Telegram inválida');
  if (now - Number(rest.auth_date) > maxAgeSec) throw new Error('login do Telegram expirado');
  const name = [rest.first_name, rest.last_name].filter(Boolean).join(' ') || null;
  return { subject: String(rest.id), email: null, emailVerified: false, name, username: rest.username || null, avatarUrl: safeAvatar(rest.photo_url) };
}

/** URL de autorização de cada provedor (Telegram não usa: tem página própria com o widget). */
export function authorizeUrl(p: Provider, state: string, challenge: string): string {
  const u = (base: string, q: Record<string, string>) => `${base}?${new URLSearchParams(q).toString()}`;
  const redirect_uri = callbackUrl(p);
  switch (p) {
    case 'google':
      return u('https://accounts.google.com/o/oauth2/v2/auth', { client_id: env('GOOGLE_CLIENT_ID'), redirect_uri, response_type: 'code', scope: 'openid email profile', state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' });
    case 'github':
      return u('https://github.com/login/oauth/authorize', { client_id: env('GITHUB_CLIENT_ID'), redirect_uri, scope: 'read:user user:email', state, code_challenge: challenge, code_challenge_method: 'S256', allow_signup: 'true' });
    case 'microsoft': // contas pessoais (Outlook/Hotmail/Xbox) e de trabalho/escola: locatário "common"
      return u(`https://login.microsoftonline.com/${env('MICROSOFT_TENANT') || 'common'}/oauth2/v2.0/authorize`, { client_id: env('MICROSOFT_CLIENT_ID'), redirect_uri, response_type: 'code', response_mode: 'query', scope: 'openid email profile', state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' });
    case 'facebook':
      return u('https://www.facebook.com/v21.0/dialog/oauth', { client_id: env('FACEBOOK_APP_ID'), redirect_uri, response_type: 'code', scope: 'email,public_profile', state });
    case 'x':
      return u('https://x.com/i/oauth2/authorize', { client_id: env('X_CLIENT_ID'), redirect_uri, response_type: 'code', scope: 'users.read tweet.read', state, code_challenge: challenge, code_challenge_method: 'S256' });
    case 'apple':
      return u('https://appleid.apple.com/auth/authorize', { client_id: env('APPLE_CLIENT_ID'), redirect_uri, response_type: 'code', response_mode: 'form_post', scope: 'name email', state });
    default:
      throw new Error('provedor sem autorização por redirecionamento');
  }
}

/** Troca o código do provedor pelo perfil do usuário. `extra` = campos extras do callback (Apple manda "user" na 1ª vez). */
export async function fetchProfile(p: Provider, code: string, verifier: string, extra: Record<string, string> = {}, f: Fetch = fetch): Promise<Profile> {
  const redirect_uri = callbackUrl(p);
  switch (p) {
    case 'google': {
      const t = await form(f, 'https://oauth2.googleapis.com/token', { client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri });
      const c = jwtPayload(t.id_token);
      return { subject: String(c.sub), email: (c.email as string) || null, emailVerified: c.email_verified === true || c.email_verified === 'true', name: (c.name as string) || null, username: null, avatarUrl: safeAvatar(c.picture) };
    }
    case 'github': {
      const t = await form(f, 'https://github.com/login/oauth/access_token', { client_id: env('GITHUB_CLIENT_ID'), client_secret: env('GITHUB_CLIENT_SECRET'), code, code_verifier: verifier, redirect_uri });
      const me = await getJson(f, 'https://api.github.com/user', t.access_token);
      const emails = ((await getJson(f, 'https://api.github.com/user/emails', t.access_token).catch(() => [])) as any[]) || [];
      const best = emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
      return { subject: String(me.id), email: best?.email || null, emailVerified: !!best, name: me.name || null, username: me.login || null, avatarUrl: safeAvatar(me.avatar_url) };
    }
    case 'microsoft': {
      const t = await form(f, `https://login.microsoftonline.com/${env('MICROSOFT_TENANT') || 'common'}/oauth2/v2.0/token`, { client_id: env('MICROSOFT_CLIENT_ID'), client_secret: env('MICROSOFT_CLIENT_SECRET'), code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri, scope: 'openid email profile' });
      const c = jwtPayload(t.id_token);
      // a Microsoft não garante que o email foi verificado: não vincula por email (evita tomada de conta)
      return { subject: String(c.oid && c.tid ? `${c.tid}:${c.oid}` : c.sub), email: ((c.email || c.preferred_username) as string) || null, emailVerified: false, name: (c.name as string) || null, username: null };
    }
    case 'facebook': {
      const q = new URLSearchParams({ client_id: env('FACEBOOK_APP_ID'), client_secret: env('FACEBOOK_APP_SECRET'), redirect_uri, code });
      const r = await f(`https://graph.facebook.com/v21.0/oauth/access_token?${q}`, { headers: { Accept: 'application/json' } });
      const t = (await r.json().catch(() => ({}))) as Record<string, any>;
      if (!r.ok || !t.access_token) throw new Error(`token ${r.status} ${t?.error?.message ?? ''}`.trim());
      const proof = createHmac('sha256', env('FACEBOOK_APP_SECRET')).update(t.access_token).digest('hex');
      const me = await getJson(f, `https://graph.facebook.com/v21.0/me?fields=id,name,email,picture.width(200).height(200)&appsecret_proof=${proof}`, t.access_token);
      return { subject: String(me.id), email: me.email || null, emailVerified: false, name: me.name || null, username: null, avatarUrl: safeAvatar(me.picture?.data?.is_silhouette ? null : me.picture?.data?.url) };
    }
    case 'x': {
      const basic = Buffer.from(`${env('X_CLIENT_ID')}:${env('X_CLIENT_SECRET')}`).toString('base64');
      const t = await form(f, 'https://api.x.com/2/oauth2/token', { code, grant_type: 'authorization_code', redirect_uri, code_verifier: verifier, client_id: env('X_CLIENT_ID') }, { Authorization: `Basic ${basic}` });
      const me = (await getJson(f, 'https://api.x.com/2/users/me?user.fields=profile_image_url', t.access_token)).data || {};
      return { subject: String(me.id), email: null, emailVerified: false, name: me.name || null, username: me.username || null, avatarUrl: safeAvatar(typeof me.profile_image_url === 'string' ? me.profile_image_url.replace('_normal.', '_200x200.') : null) };
    }
    case 'apple': {
      const t = await form(f, 'https://appleid.apple.com/auth/token', { client_id: env('APPLE_CLIENT_ID'), client_secret: appleClientSecret(), code, grant_type: 'authorization_code', redirect_uri });
      const c = jwtPayload(t.id_token);
      let name: string | null = null;
      try { const u = JSON.parse(extra.user || 'null'); name = [u?.name?.firstName, u?.name?.lastName].filter(Boolean).join(' ') || null; } catch { /* sem nome */ }
      return { subject: String(c.sub), email: (c.email as string) || null, emailVerified: c.email_verified === true || c.email_verified === 'true', name, username: null };
    }
    default:
      throw new Error('provedor inválido');
  }
}
