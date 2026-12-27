/** Contagens do JSON do próprio usuário. Não devolve o documento, nem segredo, nem PII. */

export interface AccountUser {
  id: string;
  email: string | null;
  displayName: string | null;
  role: 'user' | 'admin';
  disabled: boolean;
  createdAt: Date;
  lastLoginAt: Date | null;
}

export interface AccountIdentity {
  provider: 'google' | 'github' | 'telegram';
  username: string | null;
  email: string | null;
}

export interface AccountView {
  user: AccountUser;
  hasPassword: boolean;
  identities: AccountIdentity[];
  extraLogins: number;
  data: {
    state: { saved: boolean; version: number; updatedAt: Date | null };
    lists: number;
    items: number;
    labels: number;
    alerts: number;
  };
}

const LIST_KEYS = ['lists', 'listas', 'watchlists'] as const;
const ITEM_KEYS = ['items', 'itens', 'symbols'] as const;
const LABEL_KEYS = ['labels', 'etiquetas', 'tags'] as const;

function own(o: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined;
}

function asArray(v: unknown): unknown[] | null {
  return Array.isArray(v) ? v : null;
}

function firstArray(
  o: Record<string, unknown>,
  keys: readonly string[],
): unknown[] | null {
  for (const key of keys) {
    const found = asArray(own(o, key));
    if (found) return found;
  }
  return null;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * list/listas/watchlists na primeira chave que for array.
 * Itens: items/itens/symbols dentro de cada lista; se nenhuma lista tiver esses arrays,
 * cai para items/itens na raiz. Etiquetas: labels/etiquetas/tags.
 */
export function summarizeState(data: unknown): {
  lists: number;
  items: number;
  labels: number;
} {
  if (!isObj(data)) return { lists: 0, items: 0, labels: 0 };
  /* formato do app TradingMiu: { app: { lists: { "<nome>": ["SÍMBOLO", "###Seção", …] }, flags: { "<SÍMBOLO>": "cor" } } } */
  const app = (data as Record<string, unknown>).app;
  if (isObj(app) && isObj((app as Record<string, unknown>).lists)) {
    const lists = (app as Record<string, unknown>).lists as Record<
      string,
      unknown
    >;
    const flags = (app as Record<string, unknown>).flags;
    let items = 0;
    for (const v of Object.values(lists))
      if (Array.isArray(v))
        items += v.filter(
          (s) => typeof s === 'string' && !s.startsWith('###'),
        ).length;
    return {
      lists: Object.keys(lists).length,
      items,
      labels: isObj(flags) ? Object.keys(flags as object).length : 0,
    };
  }
  const lists = firstArray(data, LIST_KEYS);
  const labels = firstArray(data, LABEL_KEYS);
  let items = 0;
  let nested = false;
  if (lists) {
    for (const row of lists) {
      if (typeof row === 'string') {
        items += 1;
        continue;
      }
      if (!isObj(row)) continue;
      const inner = firstArray(row, ITEM_KEYS);
      if (inner) {
        nested = true;
        items += inner.length;
      }
    }
  }
  if (!nested) {
    const top = firstArray(data, ['items', 'itens']);
    if (top) items += top.length;
  }
  return { lists: lists?.length ?? 0, items, labels: labels?.length ?? 0 };
}

export function buildAccount(input: {
  user: AccountUser;
  hasPassword: boolean;
  state: { data: unknown; version: number; updatedAt: Date } | null;
  alerts: number;
  identities: ReadonlyArray<{
    provider: string;
    username: string | null;
    email: string | null;
  }>;
  extraLogins: number;
}): AccountView {
  const counts = summarizeState(input.state?.data ?? {});
  const identities: AccountIdentity[] = [];
  for (const row of input.identities) {
    if (row.provider !== 'google' && row.provider !== 'github' && row.provider !== 'telegram') continue;
    identities.push({
      provider: row.provider,
      username: row.username,
      email: row.email,
    });
  }
  const { id, email, displayName, role, disabled, createdAt, lastLoginAt } =
    input.user;
  return {
    user: { id, email, displayName, role, disabled, createdAt, lastLoginAt },
    hasPassword: input.hasPassword,
    identities,
    extraLogins: input.extraLogins,
    data: {
      state: {
        saved: !!input.state,
        version: input.state?.version ?? 0,
        updatedAt: input.state?.updatedAt ?? null,
      },
      lists: counts.lists,
      items: counts.items,
      labels: counts.labels,
      alerts: input.alerts,
    },
  };
}
