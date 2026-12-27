import { BadRequestException, Body, ConflictException, Controller, Get, Header, Optional, Put, Req, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Request } from 'express';
import { Repository } from 'typeorm';
import { JwtAuthGuard } from '../auth/guards';
import { User, UserState } from '../entities';
import { AlertStream } from '../alerts/stream.service';

/** PUT /state: { data: objeto, baseVersion?: versão que o cliente leu (se diferente, 400 para não sobrescrever) } */
export function checkPut(b: unknown): { data: Record<string, unknown>; baseVersion?: number } {
  const o = b as Record<string, unknown>, obj = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x), bad: string[] = [];
  if (!obj(o)) throw new BadRequestException(['data must be an object']);
  for (const k of Object.keys(o)) if (k !== 'data' && k !== 'baseVersion') bad.push(`property ${k} should not exist`);
  if (!obj(o.data)) bad.push('data must be an object');
  else if ((o.data as AppBlob).app !== undefined && !obj((o.data as AppBlob).app)) bad.push('data.app must be an object');
  const v = o.baseVersion;
  if (v !== undefined && !(Number.isInteger(v) && (v as number) >= 0)) bad.push('baseVersion must be an integer number', 'baseVersion must not be less than 0');
  if (bad.length) throw new BadRequestException(bad);
  return { data: o.data as Record<string, unknown>, baseVersion: v as number | undefined };
}

const MAX_BYTES = Number(process.env.STATE_MAX_BYTES ?? 6_000_000);
const FORBIDDEN_KEY = /telegram|bot_?token|tg_?token/i;

/** Remove recursivamente qualquer chave ligada a token do Telegram: isso nunca vai pro servidor. */
export function stripSecrets(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripSecrets);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) if (!FORBIDDEN_KEY.test(k)) out[k] = stripSecrets(val);
    return out;
  }
  return v;
}

/**
 * Partes do estado que mudam em qualquer aparelho e precisam valer em todos. O estado vai inteiro em cada PUT; sem isto, o aparelho que salvasse por último apagava a lista que o
 * outro tinha acabado de mudar. Cada grupo leva o horário da última mudança em app.syncAt[grupo]; no PUT fica o mais novo.
 */
export const SYNC_GROUPS: Record<string, string[]> = { lists: ['lists', 'flags'], quiet: ['quiet'] };
type AppBlob = Record<string, unknown> & { syncAt?: Record<string, number> };
const atOf = (a: AppBlob | undefined, g: string) => Number(a?.syncAt?.[g]) || 0;

/** junta no estado que chegou os grupos que estão mais novos no servidor; devolve o que foi mantido do servidor */
export function mergeGroups(incoming: AppBlob | undefined, current: AppBlob | undefined) {
  const kept: Record<string, Record<string, unknown> & { at: number }> = {};
  if (!incoming || !current) return kept;
  for (const [g, keys] of Object.entries(SYNC_GROUPS)) {
    const ci = atOf(current, g);
    if (ci <= atOf(incoming, g)) continue;
    const part: Record<string, unknown> & { at: number } = { at: ci };
    for (const k of keys) { if (k in current) incoming[k] = current[k]; else delete incoming[k]; part[k] = current[k]; }
    incoming.syncAt = { ...(incoming.syncAt ?? {}), [g]: ci };
    kept[g] = part;
  }
  return kept;
}

/** só as chaves sincronizadas de data.app, separadas pelo próprio banco: o estado inteiro (scripts, desenhos…) não vem para o Node */
const KEYS = ['syncAt', ...Object.values(SYNC_GROUPS).flat()];
const SQL_PART = `SELECT version, (SELECT jsonb_object_agg(key, value) FROM jsonb_each(CASE WHEN jsonb_typeof(data->'app') = 'object' THEN data->'app' ELSE '{}'::jsonb END)
  WHERE key = ANY($2::text[])) AS app FROM user_state WHERE user_id = $1`;
const SQL_GET = 'SELECT version, updated_at, data::text AS data FROM user_state WHERE user_id = $1';
/* grava só se a versão ainda for a que foi lida ($3): se outro aparelho salvou no meio, volta vazio e junta de novo */
const SQL_PUT = `INSERT INTO user_state (user_id, data, version) VALUES ($1, $2::jsonb, 1)
  ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, version = user_state.version + 1, updated_at = now()
  WHERE user_state.version = $3 RETURNING version, updated_at`;
type Part = { version: number; app: AppBlob | null };

@Controller('state')
@UseGuards(JwtAuthGuard)
export class StateController {
  constructor(
    @InjectRepository(UserState) private readonly states: Repository<UserState>,
    @Optional() private readonly stream?: AlertStream,
  ) {}
  private async part(uid: string): Promise<Part | undefined> { return ((await this.states.query(SQL_PART, [uid, KEYS])) as Part[])[0]; }

  /** só os grupos sincronizados (lista de ativos), leve para consultar a cada minuto e quando o stream avisa */
  @Get('sync')
  async sync(@Req() req: Request & { user: User }) {
    const s = await this.part(req.user.id);
    const app = s?.app ?? {}, out: Record<string, unknown> = { version: s?.version ?? 0 };
    for (const [g, keys] of Object.entries(SYNC_GROUPS)) out[g] = { at: atOf(app, g), ...Object.fromEntries(keys.map((k) => [k, app[k]])) };
    return out;
  }

  /** o JSON do estado vai do banco para a resposta como texto, sem ser desmontado e remontado aqui */
  @Get()
  @Header('Content-Type', 'application/json; charset=utf-8')
  async get(@Req() req: Request & { user: User }) {
    const s = ((await this.states.query(SQL_GET, [req.user.id])) as { version: number; updated_at: Date | null; data: string }[])[0];
    return s ? `{"data":${s.data},"version":${s.version},"updatedAt":${JSON.stringify(s.updated_at)}}` : '{"data":{},"version":0,"updatedAt":null}';
  }

  /* corpo sem DTO de propósito: a validação por classe reconstruía o estado inteiro (até 6 MB) a cada gravação; checkPut faz as mesmas checagens */
  @Put()
  async put(@Req() req: Request & { user: User }, @Body() body: Record<string, unknown>) {
    const dto = checkPut(body), uid = req.user.id;
    const data = stripSecrets(dto.data) as Record<string, unknown>;
    const inApp = data.app as AppBlob | undefined;
    for (let i = 0; i < 5; i++) {
      const cur = await this.part(uid), curApp = cur?.app ?? undefined;
      if (dto.baseVersion !== undefined && dto.baseVersion !== (cur?.version ?? 0)) throw new BadRequestException({ message: 'Versão desatualizada', version: cur?.version ?? 0 });
      const changed = Object.keys(SYNC_GROUPS).filter((g) => atOf(inApp, g) > atOf(curApp, g));
      const kept = mergeGroups(inApp, curApp);
      const txt = JSON.stringify(data);
      if (Buffer.byteLength(txt) > MAX_BYTES) throw new BadRequestException('Estado grande demais');
      const saved = ((await this.states.query(SQL_PUT, [uid, txt, cur?.version ?? 0])) as { version: number; updated_at: Date }[])[0];
      if (!saved) continue;
      /* os outros aparelhos abertos buscam a lista nova na hora */
      if (changed.length) this.stream?.emit(uid, 'sync', { groups: changed, version: saved.version });
      return { version: saved.version, updatedAt: saved.updated_at, ...(Object.keys(kept).length ? { kept } : {}) };
    }
    throw new ConflictException('Muitas gravações ao mesmo tempo. Tente de novo.');
  }
}
