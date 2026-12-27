/** Regras puras do vínculo Google/GitHub/Telegram. Sem I/O: o serviço só aplica o que sair daqui. */

export type AppKind = 'web' | 'android' | 'desktop';
/** 0.44.4: todos os provedores de login podem ser ligados (cada um só aparece se tiver credencial no .env). */
export type LinkProvider = 'google' | 'github' | 'telegram' | 'microsoft' | 'facebook' | 'apple' | 'x';
const LINK_PROVIDERS: readonly string[] = ['google', 'github', 'telegram', 'microsoft', 'facebook', 'apple', 'x'];
export type UserId = string & { readonly __brand: 'UserId' };

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function isUserId(value: unknown): value is UserId {
  return typeof value === 'string' && USER_ID.test(value);
}

export function parseUserId(value: unknown): UserId | null {
  return isUserId(value) ? value : null;
}

export function isAppKind(value: string): value is AppKind {
  return value === 'web' || value === 'android' || value === 'desktop';
}

export function isLinkProvider(value: string): value is LinkProvider {
  return LINK_PROVIDERS.includes(value);
}

/** Só estes campos seguem para o início do OAuth. ownerId/userId/purpose do cliente ficam de fora. */
export function clientStartFields(q: Record<string, string | undefined>): {
  app: string;
  cc: string;
  port?: string;
  page?: string;
} {
  const out: { app: string; cc: string; port?: string; page?: string } = {
    app: q.app ?? '',
    cc: q.cc ?? '',
  };
  if (q.port) out.port = q.port;
  if (q.page) out.page = q.page;
  return out;
}

export type OAuthMode =
  | { kind: 'login' }
  | { kind: 'link'; userId: UserId }
  | { kind: 'reject' };

/** purpose ausente = login antigo. Vínculo só com purpose link e userId gravado pelo servidor. */
export function classifyState(state: unknown): OAuthMode {
  if (!isRecord(state)) return { kind: 'reject' };
  if (state.purpose !== 'link') return { kind: 'login' };
  const userId = parseUserId(state.userId);
  if (!userId) return { kind: 'reject' };
  return { kind: 'link', userId };
}

export function linkCodePayload(
  userId: UserId,
  cc: string,
  provider: LinkProvider,
): { uid: UserId; cc: string; link: LinkProvider } {
  return { uid: userId, cc, link: provider };
}

export function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const CC = /^[A-Za-z0-9_-]{43}$/;

/** O uid do código é o da sessão que iniciou. ownerId no JSON não entra no resultado. */
export function readExchange(
  value: unknown,
): { uid: UserId; cc: string; link?: LinkProvider } | null {
  if (!isRecord(value)) return null;
  const uid = parseUserId(value.uid);
  if (!uid || typeof value.cc !== 'string' || !CC.test(value.cc)) return null;
  if (value.link === undefined) return { uid, cc: value.cc };
  if (typeof value.link !== 'string' || !isLinkProvider(value.link)) return null;
  return { uid, cc: value.cc, link: value.link };
}

export type LinkPlan =
  | { kind: 'insert' }
  | { kind: 'refresh'; id: string }
  | { kind: 'conflict' };

/** Decide pelo subject já ligado. Email não é entrada: não vincula por email e não move a linha. */
export function planLink(input: {
  initiatorId: string;
  existing: { id: string; userId: string } | null;
}): LinkPlan {
  if (!input.existing) return { kind: 'insert' };
  if (input.existing.userId !== input.initiatorId) return { kind: 'conflict' };
  return { kind: 'refresh', id: input.existing.id };
}

export function isPasswordConfigured(hash: string | null | undefined): boolean {
  return typeof hash === 'string' && hash.trim().length > 0;
}

export type UnlinkPlan =
  | { kind: 'missing' }
  | { kind: 'last_method' }
  | { kind: 'ok'; remaining: number };

/** Senha só conta se houver hash. Qualquer identidade restante (não só google/github) conta. */
export function planUnlink(input: {
  hasPassword: boolean;
  providers: readonly string[];
  remove: string;
}): UnlinkPlan {
  const removing = input.providers.filter((p) => p === input.remove).length;
  if (removing === 0) return { kind: 'missing' };
  const remaining = (input.hasPassword ? 1 : 0) + input.providers.length - removing;
  if (remaining < 1) return { kind: 'last_method' };
  return { kind: 'ok', remaining };
}

export interface PublicIdentity {
  provider: LinkProvider;
  username: string | null;
  email: string | null;
}

export function toPublicIdentity(row: {
  provider: string;
  username: unknown;
  email: unknown;
}): PublicIdentity | null {
  if (!isLinkProvider(row.provider)) return null;
  return {
    provider: row.provider,
    username: typeof row.username === 'string' ? row.username : null,
    email: typeof row.email === 'string' ? row.email : null,
  };
}

export function splitIdentities(
  rows: ReadonlyArray<{ provider: string; username: unknown; email: unknown }>,
): { identities: PublicIdentity[]; extraLogins: number } {
  const identities: PublicIdentity[] = [];
  let extraLogins = 0;
  for (const row of rows) {
    const pub = toPublicIdentity(row);
    if (pub) identities.push(pub);
    else extraLogins += 1;
  }
  return { identities, extraLogins };
}

export function isUniqueViolation(e: unknown): boolean {
  if (!isRecord(e)) return false;
  if (e.code === '23505') return true;
  return isRecord(e.driverError) && e.driverError.code === '23505';
}

export function callbackError(e: unknown): string {
  if (isRecord(e) && e.status === 403) return 'Conta desativada';
  const msg = e instanceof Error ? e.message : isRecord(e) && typeof e.message === 'string' ? e.message : '';
  return (msg || 'Falha no login').slice(0, 120);
}
