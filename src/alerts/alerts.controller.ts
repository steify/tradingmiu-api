import { trPt } from '../common/i18n';
import { effectivePlan, overLimit } from '../plans/plans';
import { egressIp, fillHook, sendHook } from './webhook';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Optional,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  ValidateNested,
} from 'class-validator';
import { Request, Response } from 'express';
import { In, Not, Repository, MoreThan } from 'typeorm';
import Redis from 'ioredis';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { REDIS } from '../common/redis.provider';
import { AlertReadService } from './read.service';
import { alertRuleKey } from '../common/owner';
import { AlertEvent, AlertRule, User } from '../entities';
import { AlertEngine } from './engine.service';
import { AlertStream } from './stream.service';
import { multiRsiFromApp } from './indicators';
import { feedOf, normTf } from './market';

class RuleDto {
  @IsString() @Matches(/^[A-Za-z0-9_.:-]{1,64}$/) cid!: string;
  @IsIn(['price', 'multirsi', 'pine']) kind!: 'price' | 'multirsi' | 'pine';
  @IsOptional() @IsBoolean() active?: boolean;
  @IsObject() params!: Record<string, unknown>;
  /** quando o alerta foi ligado/editado no app (ms): um alerta "uma vez" que já disparou depois disso continua desligado */
  @IsOptional() @IsNumber() armedAt?: number;
}
class SyncDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RuleDto)
  rules!: RuleDto[];
  /**
   * merge: cada aparelho manda só os seus alertas; o servidor atualiza esses e apaga só os de "removed"
   * (excluídos naquele aparelho). Sem merge (apps antigos), a lista enviada substitui tudo.
   */
  @IsOptional() @IsBoolean() merge?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) @Matches(/^[A-Za-z0-9_.:-]{1,64}$/, { each: true }) removed?: string[];
}

const MAX_MULTIRSI = 3,
  MAX_PINE = 200,   /* teto de segurança; o limite real é o do plano (Free 5, Pro 20, Trader 100) */
  MAX_PARAMS = 4000,
  MAX_PINE_SRC = 100000;

/** JSON com as chaves em ordem: o jsonb do banco devolve em outra ordem, e a comparação direta via todo alerta como alterado */
export const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

const HINT = /^[A-Za-z0-9:._=^@/-]{1,100}$/;
/** dica da fonte que o app usa para o símbolo ({src, s}); o servidor confere em feedOf */
const hint = (h: unknown) => {
  const x = h as { src?: unknown; s?: unknown } | null;
  return x && typeof x.src === 'string' && typeof x.s === 'string' && /^[a-z]{2,3}$/.test(x.src) && HINT.test(x.s) ? { src: x.src, s: x.s } : undefined;
};
/** canais e validade escolhidos no alerta do app (valem para todos os tipos) */
function channels(p: Record<string, unknown>) {
  const o: Record<string, unknown> = {};
  if (p.tg === false) o.tg = false;
  if (p.push === false) o.push = false;
  /* tirar do aviso do app o ativo do gráfico do alerta — só o app usa */
  if (p.noSym === true) o.noSym = true;
  if (typeof p.expiresAt === 'number' && isFinite(p.expiresAt) && p.expiresAt > 0) o.expiresAt = p.expiresAt;
  if (typeof p.name === 'string' && p.name) o.name = p.name.slice(0, 80);
  /* webhook do alerta: endereço http(s) e mensagem (marcadores do TradingView); a rede interna é barrada no envio */
  const h = p.hook as { url?: unknown; msg?: unknown } | undefined;
  if (h && typeof h.url === 'string' && /^https?:\/\/[^\s]{3,}$/i.test(h.url.trim()) && h.url.length <= 500)
    o.hook = { url: h.url.trim(), msg: typeof h.msg === 'string' ? h.msg.slice(0, 4000) : '' };
  /* fuso do aparelho (IANA) para o horário no aviso do Telegram/push */
  if (typeof p.tz === 'string' && /^[A-Za-z_]+(\/[A-Za-z_+\-0-9]+){0,2}$/.test(p.tz) && p.tz.length <= 40) o.tz = p.tz;
  /* som do alerta no app (igual em todos os aparelhos da conta; "at" = quando foi escolhido, o mais novo vale) */
  const sd = p.snd as { s?: unknown; on?: unknown; r?: unknown; at?: unknown } | undefined;
  if (sd && typeof sd.s === 'string' && /^[a-z0-9_-]{1,30}$/i.test(sd.s))
    o.snd = { s: sd.s, on: sd.on !== false, r: Math.max(1, Math.min(10, Math.round(Number(sd.r) || 1))), at: Number.isFinite(Number(sd.at)) ? Number(sd.at) : 0 };
  return o;
}

/** Confere e limpa os parâmetros de cada tipo de alerta; devolve os parâmetros guardados ou um erro. */
export function cleanParams(
  kind: string,
  p: Record<string, unknown>,
): Record<string, unknown> {
  if (kind === 'pine') {
    const src = String(p.src ?? ''),
      symbol = String(p.symbol ?? '').trim().slice(0, 60),
      tf = normTf(String(p.tf ?? ''));
    if (!src.trim() || src.length > MAX_PINE_SRC) throw new BadRequestException('Script Pine vazio ou grande demais');
    if (!symbol || !tf) throw new BadRequestException('Alerta Pine sem ativo ou tempo gráfico');
    const inputs = p.inputs && typeof p.inputs === 'object' ? p.inputs : {};
    if (JSON.stringify(inputs).length > MAX_PARAMS) throw new BadRequestException('Inputs grandes demais');
    const feeds: Record<string, unknown> = {};
    Object.entries((p.feeds as Record<string, unknown>) ?? {}).slice(0, 20).forEach(([k, v]) => { const h = hint(v); if (h && HINT.test(k)) feeds[k] = h; });
    /* bibliotecas (import Usuario/Nome/versão): o app manda o código das que estão em "Meus scripts" */
    const libs: Record<string, string> = {};
    Object.entries((p.libs as Record<string, unknown>) ?? {}).slice(0, 10).forEach(([k, v]) => {
      if (/^[\w.-]{1,40}\/[\w.-]{1,60}\/\d{1,4}$/.test(k) && typeof v === 'string' && v.length <= MAX_PINE_SRC) libs[k] = v;
    });
    return { src, libs, symbol, tf, inputs, title: String(p.title ?? '').slice(0, 80), feed: hint(p.feed), feeds, ...channels(p) };
  }
  if (JSON.stringify(p).length > MAX_PARAMS)
    throw new BadRequestException('Parâmetros grandes demais');
  if (kind === 'price') {
    const symbol = String(p.symbol ?? '')
        .trim()
        .slice(0, 40),
      price = Number(p.price),
      cond = String(p.cond ?? 'cross');
    if (!symbol || !isFinite(price) || !['cross', 'up', 'down'].includes(cond))
      throw new BadRequestException('Alerta de preço inválido');
    return {
      symbol,
      price,
      cond,
      once: !!p.once,
      note: p.note ? String(p.note).slice(0, 200) : '',
      /* mensagem do alerta como o app mostra (ex.: "BTCUSDT.P Cruzando 70.352,5" ou a mensagem escrita) */
      ...(typeof p.msg === 'string' && p.msg.trim() ? { msg: p.msg.slice(0, 300) } : {}),
      feed: hint(p.feed),
      ...channels(p),
    };
  }
  const m = multiRsiFromApp(p);
  if (!m.symbols.length || !m.tfs.length)
    throw new BadRequestException(
      'Multi Alerts RSI sem ativos ou sem tempos gráficos',
    );
  if (m.symbols.length > 10 || m.tfs.length > 4)
    throw new BadRequestException(
      'Multi Alerts RSI: até 10 ativos e 4 tempos gráficos',
    );
  const out: Record<string, unknown> = {
    src: m.src,
    rsiLen: m.rsiLen,
    rsitop: m.rsitop,
    rsibot: m.rsibot,
    rsitopbool: m.rsitopbool,
    rsibotbool: m.rsibotbool,
    resetLevel: m.resetLevel,
    resetbool: m.resetbool,
    alertbool: m.alertbool,
    chartTf: normTf(m.chartTf) ?? '15',
  };
  m.symbols.forEach((s, i) => {
    out['s' + (i + 1)] = s.sym.slice(0, 40);
    out['m' + (i + 1)] = s.on;
  });
  m.tfs.forEach((t, j) => {
    out['tf' + (j + 1)] = t.tf.slice(0, 8);
    out['tp' + (j + 1)] = t.on;
  });
  const feeds: Record<string, unknown> = {};
  Object.entries((p.feeds as Record<string, unknown>) ?? {}).slice(0, 12).forEach(([k, v]) => { const h = hint(v); if (h && HINT.test(k)) feeds[k] = h; });
  return { ...out, feeds, ...channels(p) };
}

/** disparos por página em GET /alerts/log/all */
const LOG_PAGE = 5000;

/**
 * Alertas na nuvem. O app manda a lista completa (PUT /alerts) — o que não vier na lista é apagado.
 * O estado de cada alerta (travas do RSI etc.) é mantido enquanto os parâmetros não mudam.
 */
@Controller('alerts')
@UseGuards(JwtAuthGuard)
export class AlertsController {
  constructor(
    @InjectRepository(AlertRule) private readonly rules: Repository<AlertRule>,
    @InjectRepository(AlertEvent)
    private readonly events: Repository<AlertEvent>,
    private readonly engine: AlertEngine,
    private readonly stream: AlertStream,
    private readonly reads: AlertReadService,
    @Optional() @Inject(REDIS) private readonly redis?: Redis,
    @Optional() @InjectRepository(User) private readonly users?: Repository<User>,
  ) {}
  /* alertas excluídos num aparelho (merge): os outros aparelhos da conta também tiram da lista (30 dias) */
  private goneKey = (uid: string) => `alerts:gone:${uid}`;
  private async gone(uid: string): Promise<string[]> {
    if (!this.redis) return [];
    try {
      const h = await this.redis.hgetall(this.goneKey(uid));
      const lim = Date.now() - 30 * 864e5;
      return Object.entries(h).filter(([, t]) => Number(t) > lim).map(([c]) => c);
    } catch { return []; }
  }

  /** disparos em tempo real (Server-Sent Events) para o app aberto: sem consultas periódicas */
  @Get('stream')
  live(@Req() req: Request & { user: User }, @Res() res: Response) {
    this.stream.open(req.user.id, res, (fn) => req.on('close', fn));
  }

  /* "lido" das notificações da conta: ver AlertReadService */
  @Get('read')
  async readState(@Req() req: Request & { user: User }) { return this.reads.get(req.user.id); }
  @Post('read')
  @HttpCode(200)
  async markRead(@Req() req: Request & { user: User }, @Body() body: { seen?: number; key?: string; keys?: string[] }) {
    return this.reads.mark(req.user.id, body);
  }

  @Get()
  async list(@Req() req: Request & { user: User }) {
    const rs = await this.rules.find({
      where: { userId: req.user.id },
      order: { createdAt: 'ASC' },
    });
    return {
      gone: await this.gone(req.user.id),
      rules: rs.map((r) => ({
        cid: r.cid,
        kind: r.kind,
        active: r.active,
        params: r.params,
        problem: r.problem ? trPt(req.user.lang, r.problem) : r.problem,
        lastFiredAt: r.lastFiredAt,
      })),
    };
  }

  @Put()
  @HttpCode(200)
  async sync(@Req() req: Request & { user: User }, @Body() dto: SyncDto) {
    const uid = req.user.id;
    if (new Set(dto.rules.map((r) => r.cid)).size !== dto.rules.length)
      throw new BadRequestException('cid repetido');
    const merge = dto.merge === true,
      removed = new Set(merge ? dto.removed ?? [] : []);
    /* merge: um alerta excluído em outro aparelho não volta só porque este ainda não soube (só se foi ligado/editado depois) */
    if (merge && this.redis) {
      const g = await this.redis.hgetall(this.goneKey(uid)).catch(() => ({}) as Record<string, string>);
      dto.rules = dto.rules.filter((r) => !(r.cid in g) || Number(r.armedAt) > Number(g[r.cid]));
    }
    const existing = await this.rules.find({ where: { userId: uid } });
    /* limites contam o que fica na conta depois da sincronização */
    const sent = new Set(dto.rules.map((r) => r.cid));
    const after = (kind: string) =>
      dto.rules.filter((r) => r.kind === kind).length +
      (merge ? existing.filter((o) => o.kind === kind && !sent.has(o.cid) && !removed.has(o.cid)).length : 0);
    /* alertas de Pine: o limite agora é o do plano (o excedente fica desligado, sem recusar a sincronização) */
    if (after('pine') > MAX_PINE)
      throw new BadRequestException(`Até ${MAX_PINE} alertas de Pine na nuvem por conta`);
    if (after('multirsi') > MAX_MULTIRSI)
      throw new BadRequestException(
        `Até ${MAX_MULTIRSI} Multi Alerts RSI por conta`,
      );
    const clean = dto.rules.map((r) => ({
      ...r,
      params: cleanParams(r.kind, r.params),
      active: r.active !== false,
    }));
    /* 0.54.1: limites do plano — o excedente fica guardado, mas desligado (o app avisa e oferece o teste grátis) */
    const me = (this.users && (await this.users.findOne({ where: { id: uid } }).catch(() => null))) || req.user;
    const lim = effectivePlan(me).limits;
    const limited = overLimit(clean, lim);
    for (const r of clean) if (limited.has(r.cid)) r.active = false;
    const old = new Map(existing.map((r) => [r.cid, r]));
    for (const r of clean) {
      const o = old.get(r.cid);
      if (!o) {
        await this.rules.insert({
          userId: uid,
          cid: r.cid,
          kind: r.kind,
          active: r.active,
          params: r.params as any,
          state: {} as any,
        });
        continue;
      }
      const changed =
        o.kind !== r.kind ||
        canon(o.params) !== canon(r.params);
      /* "uma vez" que já disparou aqui: o app ainda não soube; só religa se foi ligado de novo depois do disparo */
      const fired = o.lastFiredAt ? +new Date(o.lastFiredAt) : 0;
      if (!changed && !o.active && r.active && (r.params as { once?: boolean }).once === true && fired && !(Number(dto.rules.find((x) => x.cid === r.cid)?.armedAt) > fired))
        r.active = false;
      if (changed || o.active !== r.active)
        await this.rules.update(alertRuleKey(uid, o.id), {
          kind: r.kind,
          active: r.active,
          params: r.params as any,
          /* religado agora: começa do zero, para o preço de antes da pausa não contar como cruzamento */
          ...(changed || (r.active && !o.active) ? { state: {} as any, problem: null } : {}),
        });
    }
    if (merge) {
      const gone = [...removed].filter((c) => !sent.has(c));
      if (gone.length) await this.rules.delete({ userId: uid, cid: In(gone) });
      if (this.redis && removed.size) {
        const k = this.goneKey(uid), now = String(Date.now());
        await this.redis.hset(k, Object.fromEntries([...removed].map((c) => [c, now]))).catch(() => undefined);
        await this.redis.expire(k, 30 * 86400).catch(() => undefined);
      }
      /* um cid que voltou a ser enviado não está mais excluído */
      if (this.redis && sent.size) await this.redis.hdel(this.goneKey(uid), ...sent).catch(() => undefined);
    } else {
      const keep = clean.map((r) => r.cid);
      await this.rules.delete(
        keep.length ? { userId: uid, cid: Not(In(keep)) } : { userId: uid },
      );
    }
    await this.engine.reloadUser(uid);
    /* aviso imediato do que a nuvem não consegue avaliar (fonte sem dados no servidor) */
    const warn: string[] = [];
    clean.forEach((r) => {
      const hints = (r.params.feeds ?? {}) as Record<string, unknown>;
      const syms =
        r.kind === 'price' || r.kind === 'pine'
          ? [String(r.params.symbol)]
          : Object.keys(r.params)
              .filter((k) => /^s\d+$/.test(k))
              .map((k) => String(r.params[k]));
      syms
        .filter((s) => s && !feedOf(s, r.kind === 'multirsi' ? hints[s] : r.params.feed))
        .forEach((s) => warn.push(`${r.cid}: ${s}`));
    });
    return { ok: true, count: clean.length, unsupported: warn, limited: [...limited] };
  }

  @Get('log')
  async log(
    @Req() req: Request & { user: User },
    @Query('limit') limit?: string,
    @Query('since') since?: string,
  ) {
    /* até 1000 disparos; since = só os mais novos que esse horário (o app busca o resto aos poucos) */
    const n = Math.max(1, Math.min(1000, Number(limit) || 50));
    const sd = since ? new Date(since) : null;
    const ev = await this.events.find({
      where: sd && !isNaN(+sd) ? { userId: req.user.id, createdAt: MoreThan(sd) } : { userId: req.user.id },
      order: { createdAt: 'DESC' },
      take: n,
    });
    // cid = id do alerta no app (para filtrar o registro por alerta e abrir "Editar alerta")
    const ids = [...new Set(ev.map((e) => e.ruleId).filter((x): x is string => !!x))];
    const rs = ids.length ? await this.rules.find({ where: { userId: req.user.id, id: In(ids) }, select: { id: true, cid: true } }) : [];
    const cid = new Map(rs.map((r) => [r.id, r.cid]));
    return {
      events: ev.map((e) => ({ t: e.createdAt, text: e.text, sent: e.sent, cid: (e.ruleId && cid.get(e.ruleId)) || null })),
    };
  }

  /** histórico completo de disparos, do mais novo para o mais antigo, em páginas (o app monta o CSV). `cursor` = o `next` da página anterior */
  @Get('log/all')
  @Header('Cache-Control', 'no-store')
  async logAll(@Req() req: Request & { user: User }, @Query('cursor') cursor?: string) {
    const m = cursor ? /^(\d{4}-\d\d-\d\dT[\d:.]{8,15}Z)_([0-9a-f-]{36})$/.exec(cursor) : null;
    if (cursor && !m) throw new BadRequestException('cursor inválido');
    const rows = (await this.events.query(
      `SELECT e.id, to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t, e.text, e.sent, e.name, e.symbol, e.tf
       FROM alert_events e WHERE e.user_id = $1 ${m ? 'AND (e.created_at, e.id) < ($2::timestamptz, $3::uuid)' : ''} ORDER BY e.created_at DESC, e.id DESC LIMIT ${LOG_PAGE + 1}`,
      m ? [req.user.id, m[1], m[2]] : [req.user.id],
    )) as { id: string; t: string; text: string; sent: string; name: string | null; symbol: string | null; tf: string | null }[];
    const more = rows.length > LOG_PAGE, ev = more ? rows.slice(0, LOG_PAGE) : rows, last = ev[ev.length - 1];
    return { events: ev.map(({ id: _id, ...e }) => e), next: more ? `${last.t}_${last.id}` : null };
  }

  /** IP de saída do servidor: o usuário libera esse IP no serviço que recebe o webhook do alerta */
  @Get('webhook-info')
  async hookInfo() {
    return { ip: await egressIp().catch(() => null) };
  }

  /** envia uma mensagem de teste para o webhook (até 5 por minuto por conta) */
  @Post('webhook-test')
  @HttpCode(200)
  async hookTest(@Req() req: Request & { user: User }, @Body() b: { url?: unknown; msg?: unknown; symbol?: unknown; tf?: unknown }) {
    const now = Date.now(), k = req.user.id, l = (this.hookTests.get(k) ?? []).filter((t) => now - t < 60000);
    if (l.length >= 5) throw new BadRequestException('Muitos testes; aguarde um minuto');
    l.push(now); this.hookTests.set(k, l);
    if (typeof b.url !== 'string' || b.url.length > 500) throw new BadRequestException('Endereço inválido');
    const sym = String(b.symbol ?? 'BINANCE:BTCUSDT.P'), parts = sym.split(':');
    const body = fillHook(typeof b.msg === 'string' && b.msg ? b.msg.slice(0, 4000) : '{{message}}', {
      ticker: parts.pop() ?? '', exchange: parts.pop() ?? '', close: NaN, interval: String(b.tf ?? ''), message: 'Teste do TradingMiu', now,
    });
    const r = await sendHook(b.url, body);
    return { ok: r.ok, status: r.status, err: r.err ?? null, body };
  }
  private hookTests = new Map<string, number[]>();

  /** endereço do webhook para colar nos alertas do TradingView (os disparos de lá entram na comparação) */
  @Get('tv-hook')
  async tvHookGet(@Req() req: Request & { user: User }, @Query('renew') renew?: string) {
    const tok = await this.engine.tvHookToken(req.user.id, renew === '1');
    return { path: '/api/alerts/tv/' + tok };
  }

  /** comparação modo vivo × modo antigo dos alertas de Pine (só os do próprio usuário; 14 dias) */
  @Get('compare')
  async compare(@Req() req: Request & { user: User }) {
    const items = await this.engine.compareList(req.user.id);
    return { count: items.length, items, summary: await this.engine.compareSummary(req.user.id, items).catch(() => null) };
  }

  /** situação do avaliador (só admin) */
  @Get('engine')
  @UseGuards(RolesGuard)
  @Roles('admin')
  stats() {
    return this.engine.stats();
  }
}
