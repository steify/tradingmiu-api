import {
  Controller, Delete, Get, Header, HttpCode, Inject, Optional, Post, Req, Res, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'crypto';
import { Request, Response } from 'express';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { cleanParams } from '../alerts/alerts.controller';
import { AlertEngine } from '../alerts/engine.service';
import { JwtAuthGuard } from '../auth/guards';
import { REDIS } from '../common/redis.provider';
import { AlertEvent, AlertRule, User, UserState } from '../entities';
import { effectivePlan, overLimit } from '../plans/plans';
import { feedOf, normTf } from '../alerts/market';
import { Bar } from '../alerts/indicators';
import { technicals } from './ta';

/* ======================================================================
   MCP na nuvem (0.55.0) — agentes de IA (Claude, etc.) leem e criam alertas da conta.
   Transporte "Streamable HTTP" do MCP, só respostas JSON (sem SSE).
   Sem ordens e sem acesso às chaves das corretoras.
   Autenticação: token pessoal "tmm_…", criado no app; o banco guarda só o SHA-256.
   ====================================================================== */
const PROTO = '2025-06-18';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };
/** "15", "15m", "1h", "4H", "1d", "D", "1w" → código do app ("15", "60", "240", "D", "W") */
export function tfOf(x: unknown, def = '60'): string {
  const t = String(x ?? def).trim();
  const m = /^(\d+)\s*(m|min|h|d|w)?$/i.exec(t);
  if (m) {
    const n = +m[1], u = (m[2] || 'm').toLowerCase();
    const code = u === 'h' ? String(n * 60) : u === 'd' ? (n === 1 ? 'D' : n + 'D') : u === 'w' ? (n === 1 ? 'W' : n + 'W') : String(n);
    const ok = normTf(code); if (ok) return ok;
  }
  const ok = normTf(t); if (ok) return ok;
  throw new Error(`Tempo gráfico inválido: ${t} (use 15, 60, 240, D, W ou 15m, 1h, 4h, 1d, 1w)`);
}
const SYM_RE = /^[A-Z0-9_]+:[A-Z0-9._\-/!]+$/;
const COND: Record<string, string> = { cross: 'Cruzando', up: 'Cruzando para cima', down: 'Cruzando para baixo' };

export const TOOLS = [
  { name: 'get_plan', description: 'Plano da conta TradingMiu (free/pro/trader), limites de alertas e se o teste grátis de 60 dias ainda está disponível.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'list_watchlists', description: 'Listas de ativos (watchlists) da conta, como sincronizadas pelo app. Símbolos no formato CORRETORA:ATIVO (ex.: BINANCE:BTCUSDT, BYBIT:ETHUSDT.P).',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'list_alerts', description: 'Alertas da conta que rodam na nuvem (preço, Pine e Multi RSI), com estado e último disparo.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['price', 'pine', 'multirsi'], description: 'Filtrar por tipo' } } },
    annotations: { readOnlyHint: true } },
  { name: 'alert_history', description: 'Últimos disparos de alertas da conta (mais recentes primeiro).',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 } } }, annotations: { readOnlyHint: true } },
  { name: 'create_price_alert', description: 'Cria um alerta de preço na nuvem (avisa por push/Telegram mesmo com o app fechado). Aparece também no app.',
    inputSchema: { type: 'object', required: ['symbol', 'price'], properties: {
      symbol: { type: 'string', description: 'Ex.: BINANCE:BTCUSDT ou BYBIT:SOLUSDT.P' },
      price: { type: 'number' },
      condition: { type: 'string', enum: ['cross', 'up', 'down'], default: 'cross', description: 'cross = cruzando; up = cruzando para cima; down = cruzando para baixo' },
      note: { type: 'string', description: 'Mensagem do aviso (opcional)' },
      once: { type: 'boolean', default: true, description: 'Desligar depois do primeiro disparo' } } } },
  { name: 'set_alert_active', description: 'Liga ou desliga um alerta da nuvem pelo id (cid) dado em list_alerts.',
    inputSchema: { type: 'object', required: ['id', 'active'], properties: { id: { type: 'string' }, active: { type: 'boolean' } } } },
  { name: 'delete_alert', description: 'Exclui um alerta da nuvem pelo id (cid) dado em list_alerts. Também sai do app.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }, annotations: { destructiveHint: true } },
  { name: 'get_quotes', description: 'Cotação atual de vários ativos: último preço, variação do dia (contra o fechamento do dia anterior, como no TradingView), máxima/mínima e volume do dia. Passe symbols ou o nome de uma lista (list) da conta.',
    inputSchema: { type: 'object', properties: {
      symbols: { type: 'array', items: { type: 'string' }, maxItems: 100, description: 'Ex.: ["BINANCE:BTCUSDT", "BYBIT:ETHUSDT.P"]' },
      list: { type: 'string', description: 'Nome de uma lista da conta (list_watchlists); vazio = lista ativa, se symbols também estiver vazio' } } },
    annotations: { readOnlyHint: true } },
  { name: 'get_candles', description: 'Velas (OHLCV) de um ativo, das fontes do app (Binance, Bybit, OKX, Bitget, Yahoo…), mais recentes no fim.',
    inputSchema: { type: 'object', required: ['symbol'], properties: {
      symbol: { type: 'string' }, timeframe: { type: 'string', default: '60', description: '1, 5, 15, 60, 240, D, W (ou 15m, 1h, 4h, 1d, 1w)' },
      limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 } } },
    annotations: { readOnlyHint: true } },
  { name: 'get_technicals', description: 'Indicadores de um ativo por tempo gráfico: RSI 14, MACD (12,26,9), EMA 20/50/100/200, SMA 50/200, Estocástico, CCI, ADX, ATR, Williams %R e a nota técnica (Strong Buy…Strong Sell, médias móveis + osciladores, no método do "Technical Ratings" do TradingView — aproximação).',
    inputSchema: { type: 'object', required: ['symbol'], properties: {
      symbol: { type: 'string' },
      timeframes: { type: 'array', items: { type: 'string' }, maxItems: 6, default: ['60', '240', 'D'] } } },
    annotations: { readOnlyHint: true } },
  { name: 'scan_watchlist', description: 'Resumo técnico de uma lista inteira num tempo gráfico: preço, variação do dia, RSI, histograma do MACD, EMA 50/200, se está acima da EMA 200 e a nota técnica de cada ativo. Ideal para relatórios diários.',
    inputSchema: { type: 'object', properties: {
      list: { type: 'string', description: 'Nome da lista (vazio = lista ativa)' },
      symbols: { type: 'array', items: { type: 'string' }, maxItems: 100 },
      timeframe: { type: 'string', default: 'D' } } },
    annotations: { readOnlyHint: true } },
];

@Controller('mcp')
export class McpController {
  private hits = new Map<string, { n: number; t: number }>();
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(AlertRule) private readonly rules: Repository<AlertRule>,
    @InjectRepository(AlertEvent) private readonly events: Repository<AlertEvent>,
    @InjectRepository(UserState) private readonly states: Repository<UserState>,
    private readonly engine: AlertEngine,
    @Optional() @Inject(REDIS) private readonly redis?: Redis,
  ) {}

  /* ---------- token pessoal (o app chama com o login normal) ---------- */
  @Get('token')
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'no-store')
  async tokenInfo(@Req() req: Request & { user: User }) {
    const u = await this.users.findOne({ where: { id: req.user.id } });
    return { active: !!u?.mcpTokenAt, createdAt: u?.mcpTokenAt ?? null, url: 'https://tradingmiu.steify.com/api/mcp' };
  }

  /** cria (ou troca) o token — o anterior deixa de valer; o token só aparece nesta resposta */
  @Post('token')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'no-store')
  async tokenNew(@Req() req: Request & { user: User }) {
    const token = 'tmm_' + randomBytes(24).toString('base64url'), at = new Date();
    await this.users.update({ id: req.user.id }, { mcpTokenHash: sha(token), mcpTokenAt: at });
    return { token, createdAt: at, url: 'https://tradingmiu.steify.com/api/mcp' };
  }

  @Delete('token')
  @UseGuards(JwtAuthGuard)
  async tokenDel(@Req() req: Request & { user: User }) {
    await this.users.update({ id: req.user.id }, { mcpTokenHash: null, mcpTokenAt: null });
    return { ok: true };
  }

  /* ---------- endpoint MCP ---------- */
  @Get()
  get(@Res() res: Response) { res.status(405).set('Allow', 'POST').json({ error: 'Use POST (MCP Streamable HTTP, sem SSE)' }); }

  @Delete()
  @HttpCode(204)
  end() { return; }   /* fim de sessão: não guardamos sessão */

  @Post()
  @HttpCode(200)
  async rpc(@Req() req: Request, @Res() res: Response) {
    const user = await this.auth(req);
    const body = req.body as Rpc | Rpc[];
    const list = Array.isArray(body) ? body : [body];
    /* lote JSON-RPC: no máximo 20 chamadas, e cada uma conta no limite por minuto */
    if (list.length > 20) return res.status(413).json({ error: 'Lote grande demais (máx. 20 chamadas)' });
    if (!this.rate(user.id, list.length)) return res.status(429).json({ error: 'Muitas chamadas; tente em um minuto' });
    const out = (await Promise.all(list.map((m) => this.one(user, m)))).filter((x) => x !== null);
    res.set('Cache-Control', 'no-store');
    if (!out.length) return res.status(202).end();
    return res.json(Array.isArray(body) ? out : out[0]);
  }

  private async auth(req: Request): Promise<User> {
    const h = String(req.headers.authorization ?? '');
    const tok = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!/^tmm_[A-Za-z0-9_-]{20,64}$/.test(tok)) throw new UnauthorizedException('Token MCP ausente ou inválido (crie em Configurações › Agentes de IA)');
    const u = await this.users.createQueryBuilder('u').where('u.mcp_token_hash = :h', { h: sha(tok) }).getOne();
    if (!u || u.disabled) throw new UnauthorizedException('Token MCP inválido');
    return u;
  }

  private rate(uid: string, n = 1): boolean {
    const now = Date.now(), h = this.hits.get(uid);
    if (!h || now - h.t > 60000) { this.hits.set(uid, { n, t: now }); return n <= 120; }
    return (h.n += n) <= 120;
  }

  private async one(user: User, m: Rpc): Promise<object | null> {
    if (!m || typeof m !== 'object') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    const id = m.id ?? null, notif = m.id === undefined;
    const ok = (result: unknown) => (notif ? null : { jsonrpc: '2.0', id, result });
    const fail = (code: number, message: string) => (notif ? null : { jsonrpc: '2.0', id, error: { code, message } });
    try {
      switch (m.method) {
        case 'initialize':
          return ok({ protocolVersion: typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : PROTO,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'tradingmiu-cloud', title: 'TradingMiu (nuvem)', version: '0.56.0' },
            instructions: 'Listas, alertas, cotações, velas e indicadores (com nota técnica) da conta TradingMiu. Símbolos no formato CORRETORA:ATIVO. Não envia ordens e não tem acesso a chaves de corretora.' });
        case 'ping': return ok({});
        case 'tools/list': return ok({ tools: TOOLS });
        case 'tools/call': {
          const name = String(m.params?.name ?? ''), args = (m.params?.arguments ?? {}) as Record<string, any>;
          if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Ferramenta desconhecida: ${name}`);
          try {
            const r = await this.call(user, name, args);
            return ok({ content: [{ type: 'text', text: JSON.stringify(r) }], structuredContent: r });
          } catch (e: any) {
            return ok({ content: [{ type: 'text', text: String(e?.message ?? e) }], isError: true });
          }
        }
        default:
          if (notif) return null;
          return fail(-32601, `Método não suportado: ${m.method}`);
      }
    } catch (e: any) { return fail(-32603, String(e?.message ?? e)); }
  }

  /* ---------- dados de mercado ---------- */
  private barCache = new Map<string, { t: number; p: Promise<Bar[]> }>();
  private bars(symbol: string, tf: string): Promise<Bar[]> {
    const S = String(symbol ?? '').trim().toUpperCase();
    if (!SYM_RE.test(S)) return Promise.reject(new Error(`Símbolo inválido: ${symbol} (use CORRETORA:ATIVO, ex.: BINANCE:BTCUSDT)`));
    const f = feedOf(S);
    if (!f) return Promise.reject(new Error(`Fonte não suportada para ${S}`));
    const k = f.src + '|' + f.s + '|' + tf, hit = this.barCache.get(k), now = Date.now();
    if (hit && now - hit.t < 45000) return hit.p;
    const p = this.engine.market.history(f, tf);
    this.barCache.set(k, { t: now, p });
    p.catch(() => this.barCache.delete(k));
    if (this.barCache.size > 2000) for (const [kk, v] of this.barCache) if (now - v.t > 45000) this.barCache.delete(kk);
    return p;
  }
  private async symbolsOf(uid: string, a: Record<string, any>): Promise<{ symbols: string[]; list?: string }> {
    if (Array.isArray(a.symbols) && a.symbols.length) return { symbols: a.symbols.slice(0, 100).map((x: any) => String(x)) };
    const st = await this.states.findOne({ where: { userId: uid } });
    const app = ((st?.data as any)?.app ?? {}) as { lists?: Record<string, string[]>; activeList?: string };
    const lists = app.lists ?? {}, want = String(a.list ?? '').trim() || app.activeList || '';
    const name = Object.keys(lists).find((n) => n === want) ?? Object.keys(lists).find((n) => n.toLowerCase() === want.toLowerCase());
    if (!name) throw new Error(want ? `Lista não encontrada: ${want} (veja list_watchlists)` : 'Informe symbols ou list');
    return { list: name, symbols: (lists[name] || []).filter((x) => !String(x).startsWith('###')).slice(0, 100) };
  }
  private async pool<T, R>(xs: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(xs.length); let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) { const k = i++; out[k] = await fn(xs[k]); } }));
    return out;
  }
  private async quote(sym: string) {
    try {
      const d = await this.bars(sym, 'D'), b = d[d.length - 1], pv = d[d.length - 2];
      if (!b) throw new Error('sem dados');
      const ch = pv ? b.c - pv.c : null;
      const rd = (x: number | null) => (x == null || !isFinite(x) ? null : Number(x.toPrecision(7)));
      return { symbol: sym, price: rd(b.c), change: rd(ch), changePct: pv && pv.c ? Number(((100 * (b.c - pv.c)) / pv.c).toFixed(2)) : null,
        dayHigh: rd(b.h), dayLow: rd(b.l), dayVolume: rd(b.v), dayOpenTime: new Date(b.t).toISOString() };
    } catch (e: any) { return { symbol: sym, error: String(e?.message ?? e) }; }
  }

  private async call(user: User, name: string, a: Record<string, any>): Promise<Record<string, unknown>> {
    const uid = user.id;
    switch (name) {
      case 'get_plan': return effectivePlan(user) as any;
      case 'get_quotes': {
        const { symbols, list } = await this.symbolsOf(uid, a);
        return { list, quotes: await this.pool(symbols, 6, (x) => this.quote(x)) };
      }
      case 'get_candles': {
        const tf = tfOf(a.timeframe, '60'), n = Math.min(500, Math.max(1, Number(a.limit) || 100));
        const b = (await this.bars(String(a.symbol), tf)).slice(-n);
        return { symbol: String(a.symbol).toUpperCase(), timeframe: tf, candles: b.map((x) => ({ t: new Date(x.t).toISOString(), o: x.o, h: x.h, l: x.l, c: x.c, v: x.v })) };
      }
      case 'get_technicals': {
        const tfs = (Array.isArray(a.timeframes) && a.timeframes.length ? a.timeframes : ['60', '240', 'D']).slice(0, 6).map((x: any) => tfOf(x));
        const sym = String(a.symbol).toUpperCase(), out: Record<string, unknown> = {};
        for (const tf of tfs) { try { out[tf] = technicals(await this.bars(sym, tf)); } catch (e: any) { out[tf] = { error: String(e?.message ?? e) }; } }
        return { symbol: sym, timeframes: out };
      }
      case 'scan_watchlist': {
        const tf = tfOf(a.timeframe, 'D');
        const { symbols, list } = await this.symbolsOf(uid, a);
        const rows = await this.pool(symbols, 5, async (sym) => {
          const q = await this.quote(sym);
          if ('error' in q) return q;
          try {
            const t = technicals(await this.bars(sym, tf));
            return { symbol: sym, price: q.price, changePct: q.changePct, rsi14: t.rsi14, macdHist: t.macd.hist, ema50: t.ema[50], ema200: t.ema[200],
              aboveEma200: t.aboveEma200, rating: t.rating.summary, ratingValue: t.rating.value };
          } catch (e: any) { return { ...q, error: String(e?.message ?? e) }; }
        });
        return { list, timeframe: tf, count: rows.length, assets: rows };
      }

      case 'list_watchlists': {
        const st = await this.states.findOne({ where: { userId: uid } });
        const app = ((st?.data as any)?.app ?? {}) as { lists?: Record<string, string[]>; activeList?: string };
        const lists = Object.entries(app.lists ?? {}).map(([n, l]) => ({ name: n, symbols: (l || []).filter((s) => !String(s).startsWith('###')) }));
        return { lists, active: app.activeList ?? null, note: lists.length ? undefined : 'Nenhuma lista sincronizada (entre na conta no app).' };
      }
      case 'list_alerts': {
        const rs = await this.rules.find({ where: { userId: uid, ...(a.kind ? { kind: a.kind } : {}) }, order: { createdAt: 'ASC' } });
        return { alerts: rs.map((r) => {
          const p = r.params as any;
          return { id: r.cid, kind: r.kind, active: r.active, symbol: p.symbol ?? null, condition: p.cond, price: p.price,
            name: p.name || p.title || null, note: p.note || undefined, lastFiredAt: r.lastFiredAt, problem: r.problem || undefined };
        }) };
      }
      case 'alert_history': {
        const n = Math.min(100, Math.max(1, Number(a.limit) || 30));
        const ev = await this.events.find({ where: { userId: uid }, order: { createdAt: 'DESC' }, take: n });
        return { events: ev.map((e) => ({ at: e.createdAt, text: e.text, alertId: e.ruleId })) };
      }
      case 'create_price_alert': {
        const cond = ['cross', 'up', 'down'].includes(a.condition) ? a.condition : 'cross';
        const symbol = String(a.symbol ?? '').trim().toUpperCase(), price = Number(a.price);
        if (!/^[A-Z0-9_]+:[A-Z0-9._\-/!]+$/.test(symbol)) throw new Error('Símbolo inválido: use CORRETORA:ATIVO, ex.: BINANCE:BTCUSDT');
        if (!isFinite(price) || price <= 0) throw new Error('Preço inválido');
        const lim = effectivePlan(user).limits;
        const existing = await this.rules.find({ where: { userId: uid } });
        const cid = 'mcp' + randomBytes(6).toString('hex');
        const nw = { cid, kind: 'price', active: true };
        if (overLimit([...existing.map((r) => ({ cid: r.cid, kind: r.kind, active: r.active })), nw], lim).has(cid))
          throw new Error(`Limite do plano: até ${lim.priceAlerts} alertas de preço ativos. O teste grátis de 60 dias (sem cartão) libera mais — em Configurações › Plano no app.`);
        const note = a.note ? String(a.note).slice(0, 200) : '';
        const params = cleanParams('price', { symbol, price, cond, once: a.once !== false, note,
          msg: note || `${symbol.split(':').pop()} ${COND[cond]} ${price}`, name: 'MCP' });
        await this.rules.insert({ userId: uid, cid, kind: 'price' as any, active: true, params: params as any, state: {} as any });
        await this.engine.reloadUser(uid);
        return { ok: true, id: cid, symbol, condition: cond, price };
      }
      case 'set_alert_active': {
        const r = await this.rules.findOne({ where: { userId: uid, cid: String(a.id) } });
        if (!r) throw new Error('Alerta não encontrado');
        if (a.active === true && !r.active) {
          const all = await this.rules.find({ where: { userId: uid } });
          if (overLimit(all.map((x) => ({ cid: x.cid, kind: x.kind, active: x.cid === r.cid ? true : x.active })), effectivePlan(user).limits).has(r.cid))
            throw new Error('Limite do plano atingido para alertas ativos');
        }
        await this.rules.update({ id: r.id, userId: uid }, { active: !!a.active, ...(a.active ? { problem: null } : {}) });
        await this.engine.reloadUser(uid);
        return { ok: true, id: r.cid, active: !!a.active };
      }
      case 'delete_alert': {
        const cid = String(a.id ?? '');
        const r = await this.rules.delete({ userId: uid, cid });
        if (!r.affected) throw new Error('Alerta não encontrado');
        /* os aparelhos também tiram da lista (mesma marca usada pelo app ao excluir) */
        if (this.redis) {
          const k = `alerts:gone:${uid}`;
          await this.redis.hset(k, cid, String(Date.now())).catch(() => undefined);
          await this.redis.expire(k, 30 * 86400).catch(() => undefined);
        }
        await this.engine.reloadUser(uid);
        return { ok: true, id: cid };
      }
    }
    throw new Error('Ferramenta desconhecida');
  }
}
