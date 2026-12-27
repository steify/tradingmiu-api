import { nativeFor } from './sources';
import { FireQueue, RustEngine } from './rust-engine';
import { langOf, tr } from '../common/i18n';
import { freemem, totalmem } from 'os';
import { escHtml } from '../telegram/telegram.service';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { REDIS } from '../common/redis.provider';
import { AlertEvent, AlertRule } from '../entities';
import { AlertReadService } from './read.service';
import { Quiet, quietNow } from './quiet';
import { PushService } from '../push/push.service';
import { TelegramService } from '../telegram/telegram.service';
import { fillHook, sendHook } from './webhook';
import {
  KeyState,
  MultiRsiParams,
  PriceCond,
  formatTf,
  multiRsiFromApp,
  multiRsiStep,
  newKeyState,
  priceCross,
  lastRsi,
  srcVal,
  symbolTxt,
} from './indicators';
import { Bar } from './indicators';
import { Market, bucket, feedOf, normTf } from './market';
import { PineRunner } from './pine-runner';
import { NativeMultiRsi, NrKey, RsiSeries, nrFormatTf, parseMultiRsi } from './native-rsi';
import { PmcRule, pmcCompile } from './pineapple-engine';
import type { PmcHooks } from './pineapple-rule';
import { PmcHost } from './pineapple-host';
import { WorkerHost } from './worker-host';

/** casas decimais para exibir um preço (como o decFor do app) */
const decFor = (v: number) => {
  const a = Math.abs(v);
  return a >= 1000
    ? 2
    : a >= 10
      ? 3
      : a >= 1
        ? 4
        : a >= 0.01
          ? 5
          : a >= 0.0001
            ? 7
            : 8;
};
const fmtP = (v: number) => v.toFixed(decFor(v));
/** casas decimais que a corretora usa no ativo: as mais longas entre os preços das últimas velas (máx. 8) */
export const decOfBars = (bars: Bar[]): number | null => {
  let d = -1;
  for (const b of bars.slice(-60))
    for (const v of [b.o, b.h, b.l, b.c]) {
      if (!isFinite(v)) continue;
      const s = String(v), e = s.indexOf('e-');
      const n = e > 0 ? Number(s.slice(e + 2)) + (s.split('.')[1]?.split('e')[0].length ?? 0) : (s.split('.')[1]?.length ?? 0);
      d = Math.max(d, Math.min(8, n));
    }
  return d < 0 ? null : d;
};

/** nome, ativo e tempo gráfico guardados com o disparo */
export const eventInfo = (p0: unknown) => {
  const p = (p0 ?? {}) as Record<string, unknown>, s = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  return { name: s(p.name, 120) ?? s(p.title, 120), symbol: s(p.symbol, 64), tf: s(p.tf, 16) };
};

/** conta fictícia dos alertas-teste que o motor em Rust cria para comparar os disparos: não avisam ninguém e não vão ao banco */
const CANARY = '_canary';

interface Runtime {
  rule: AlertRule;
  sig: string;
  offs: Array<() => void>;
  dirty: boolean;
  /** estado mudou, mas pode esperar a gravação de 1 em 1 minuto (último preço visto) */
  idle?: boolean;
  tick?: () => void;
  dispose?: () => void;
  /** situação do alerta de Pine (GET /health/alerts, sem dados de usuário) */
  diag?: () => Record<string, unknown>;
}
const MAX_FIRES_PER_MIN = 30;
const HEAVY_BARS = 300;
/* Scripts Pine "vivos" (modo ao vivo do PineTS): o histórico roda uma vez e depois só a última vela é refeita a cada
   atualização (~1 s), como no gráfico do TradingView. Liga por padrão; PINE_STREAM=false volta ao modo antigo. */
const PINE_STREAM = process.env.PINE_STREAM !== 'false';
/* Motor nativo do Multi Alerts RSI em paralelo (só comparação, não avisa ninguém): PINE_NATIVE=false desliga */
const PINE_NATIVE = process.env.PINE_NATIVE === 'true';   /* comparação encerrada com a saída do PineTS */
/* Compilador Pine próprio — Pineapple Compiler: 'shadow' (padrão) roda em paralelo e só registra na comparação; 'primary' avisa e desliga o
   PineTS nos scripts que ele cobre (os outros seguem no PineTS); 'off' desliga. */
/* motor dos alertas de script: o compilador próprio é o principal desde 15/11/2026; o PineTS continua rodando em sombra
   (PINE_PINETS_SHADOW=false desliga) só para a comparação de resultado, CPU e memória, até ser retirado */
const PINE_PINEAPPLE = (process.env.PINE_PINEAPPLE || 'primary') as 'shadow' | 'primary' | 'off';
/* PineTS retirado em o compilador próprio é o único motor dos alertas de script. Não roda nem em sombra,
   nem como reserva para scripts que o compilador ainda não cobre (esses ficam com o aviso no alerta, para corrigir o compilador).
   PINE_PINETS=true religa o PineTS (volta de emergência); PINE_PINETS_SHADOW=true o mantém em sombra para comparação. */
const PINE_PINETS = process.env.PINE_PINETS === 'true';
const PINE_PINETS_SHADOW = PINE_PINETS && process.env.PINE_PINETS_SHADOW === 'true';
/** "13:42:05" no fuso informado (IANA, ex.: America/Sao_Paulo); fuso inválido ou ausente → Brasília */
export function clockOf(t: number, tz?: string): string {
  const f = (z: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: z, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(t));
  try { return f(tz && /^[A-Za-z_]+(\/[A-Za-z_+\-0-9]+)*$/.test(tz) ? tz : 'America/Sao_Paulo'); } catch { return f('America/Sao_Paulo'); }
}
/* Comparação: até o fim de domingo 15/11 (horário de Brasília), o modo antigo continua
   calculando em paralelo, mas NÃO avisa ninguém — os disparos dele (e os do modo vivo) vão para a lista de comparação
   (GET /alerts/compare). Depois disso o modo antigo para de rodar. PINE_SHADOW_UNTIL muda a data. */
const PINE_SHADOW_UNTIL = process.env.PINE_SHADOW_UNTIL ? Date.parse(process.env.PINE_SHADOW_UNTIL) : 0;   /* comparação encerrada em o modo vivo ficou melhor */
/** a regra muda de verdade só quando os parâmetros ou o "ativo" mudam (estado e último disparo não contam) */
const sigOf = (r: AlertRule) =>
  r.kind + '|' + r.active + '|' + JSON.stringify({ ...(r.params as Record<string, unknown>), snd: undefined, noSym: undefined });   /* trocar o som (ou o aviso do ativo) não reinicia o cálculo */

/**
 * Avalia os alertas de todos os usuários no servidor e envia pelo Telegram.
 * Só uma instância avalia (trava "alerts:leader" no Redis), mesmo com várias réplicas da API.
 * ALERTS_WORKER=false desliga a avaliação nesta instância (a API continua recebendo/sincronizando os alertas).
 */
/** quanto falta para o próximo meio de segundo (…,500 ms) */
export const toHalfSecond = (now: number) => 1000 - ((((now - 500) % 1000) + 1000) % 1000);
@Injectable()
export class AlertEngine implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Alertas');
  market = new Market();
  private rt = new Map<string, Runtime>();
  /** 'api' = só repassa pedidos ao processo do motor; 'worker' = é o processo do motor; 'inproc' = tudo junto (testes e emergência) */
  static role: 'inproc' | 'api' | 'worker' = 'inproc';
  private role = AlertEngine.role;
  private id = (this.role === 'worker' && process.env.ALERTS_ENGINE_ID) || randomBytes(8).toString('hex');
  /** na API: o processo do motor e a última situação que ele publicou */
  private host: WorkerHost | null = null;
  private bus: Redis | null = null;
  private remote: { at: number; d: any } | null = null;
  private waits = new Map<string, (d: any) => void>();
  private leader = false;
  private holder: string | null = null;
  /** fila de carga dos scripts vivos (um por vez) */
  private streamGate: Promise<void> = Promise.resolve();
  private timers: ReturnType<typeof setInterval>[] = [];
  private rsiTimer: ReturnType<typeof setTimeout> | undefined;
  private fires = new Map<string, number[]>();
  pine = new PineRunner();
  /** processos isolados do Pineapple; PINEAPPLE_ISOLATED=false volta a rodar dentro da API (só emergência) */
  private pmcHost: PmcHost | null = null;
  private pmcRule(prog: unknown, p: any, tf: string, hooks: PmcHooks, owner: string) {
    if (process.env.PINEAPPLE_ISOLATED === 'false') return new PmcRule(this.market, prog, p, tf, hooks);
    return (this.pmcHost ??= new PmcHost(this.market)).rule(p, tf, hooks, owner);
  }
  /** séries de RSI do motor nativo, compartilhadas entre regras (ativo × tempo × fonte × período) */
  private nrSeries = new Map<string, { ser: RsiSeries; refs: number; off: () => void; rules: Set<() => void>; bars: () => Bar[] }>();
  private nrStat = { rules: 0, evals: 0, cpuUs: 0, cpuWin: [] as { at: number; us: number }[], replayMs: 0, fired: 0 };

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @InjectRepository(AlertRule) private readonly rules: Repository<AlertRule>,
    @InjectRepository(AlertEvent)
    private readonly events: Repository<AlertEvent>,
    private readonly tg: TelegramService,
    private readonly push: PushService,
    @Optional() private readonly reads?: AlertReadService,
  ) {}

  onModuleInit() {
    if (this.role !== 'inproc') this.listen();
    if (this.role === 'api') {
      if (process.env.ALERTS_WORKER === 'false') this.log.log('motor de alertas não iniciado por esta instância (ALERTS_WORKER=false)');
      else { this.host = new WorkerHost(); this.timers.push(setInterval(() => this.say('alerts:host', this.host!.diag()), 5000)); this.say('alerts:host', this.host.diag()); }
      return;
    }
    if (this.role !== 'worker' && process.env.ALERTS_WORKER === 'false') {
      this.log.log(
        'avaliação de alertas desligada nesta instância (ALERTS_WORKER=false)',
      );
      return;
    }
    this.timers.push(setInterval(() => void this.elect(), 10000));
    this.timers.push(setInterval(() => void this.flush(), 10000));
    this.timers.push(
      setInterval(() => {
        if (this.leader) void this.reloadAll();
      }, 60000),
    );
    /* RSI uma vez por segundo, sempre no meio do segundo do relógio, como no motor em Rust: os dois leem o mesmo instante */
    const rsi = () => {
      this.rsiTimer = setTimeout(() => { if (this.leader) this.rt.forEach((r) => r.tick?.()); rsi(); }, toHalfSecond(Date.now()));
    };
    rsi();
    void this.elect();
  }
  /* ---------- API ↔ processo do motor (canais do Redis; sem resposta, a carga geral de 1 em 1 minuto resolve) ---------- */
  private listen() {
    const b = (this.bus = this.redis.duplicate());
    b.on('error', (e) => this.log.warn(`Redis: ${e.message}`));
    b.on('message', (ch, raw) => { let m: any; try { m = JSON.parse(raw); } catch { return; } if (m && typeof m === 'object') this.onBus(ch, m); });
    const w = this.role === 'worker';
    void b.subscribe(...(w ? ['alerts:cmd', 'alerts:rust'] : ['alerts:diag', 'alerts:rsp'])).catch((e) => this.log.warn(`assinatura: ${e.message}`));
    if (w) { this.queue = new FireQueue(this.redis, () => this.leader, (m) => this.fromRust(m), (e) => this.log.warn(e)); this.timers.push(setInterval(() => { if (this.leader) this.rust.sweep(); }, 1000)); }
    if (w) { this.timers.push(setInterval(() => { if (this.leader) this.say('alerts:diag', this.localDiag()); }, 5000)); }
  }
  private say(ch: string, m: unknown) { void this.redis.publish(ch, JSON.stringify(m)).catch(() => undefined); }
  private onBus(ch: string, m: any) {
    if (ch === 'alerts:diag') { this.remote = { at: Date.now(), d: m }; return; }
    if (ch === 'alerts:rsp') { const f = this.waits.get(String(m.id)); if (f) { this.waits.delete(String(m.id)); f(m.d); } return; }
    if (ch === 'alerts:rust') { this.rust.beat(m); return; }
    if (!this.leader || typeof m.u !== 'string') return;
    if (m.op === 'reload') void this.reloadUser(m.u).catch((e) => this.log.warn(`recarga: ${e.message}`));
    else if (m.op === 'canary' && m.u === CANARY && Array.isArray(m.rules)) this.canary(Number(m.g), m.rules);
    else if (m.op === 'pine') this.say('alerts:rsp', { id: m.id, d: this.pineOf(m.u) });
  }
  /** alertas-teste (só o motor em Rust pede; API_ENGINE=off lá desliga) */
  private canaryGen = 0;
  private canaryAt = 0;
  private canary(g: number, rules: { id: string; kind: 'price' | 'multirsi'; params: Record<string, unknown> }[]) {
    this.canaryAt = Date.now();
    if (g === this.canaryGen) return;
    this.canaryGen = g;
    this.apply(rules.slice(0, 200).map((r) => ({ id: String(r.id), userId: CANARY, cid: String(r.id), kind: r.kind, active: true, params: r.params, state: {}, problem: null, lastFiredAt: null }) as unknown as AlertRule), (u) => u === CANARY);
  }
  /** motor em Rust no modo principal: ele decide preço e RSI, este processo envia e fica de reserva (rust-engine.ts) */
  private rust = new RustEngine<Runtime>((r, text, at) => { void this.fire(r, text, at); void this.endOnce(r); });
  private queue: FireQueue | null = null;
  /** cruzou aqui: avisa, a menos que o motor em Rust esteja cuidando desta regra */
  private hit(r: Runtime, text: string) {
    this.compare5(r, text);
    if (r.rule.userId === CANARY || !this.rust.mine(r.rule.id, text, r)) return;
    void this.fire(r, text);
    void this.endOnce(r);
  }
  /** "uma vez": encerra depois de disparar */
  private async endOnce(r: Runtime) {
    if (r.rule.kind !== 'price' || !(r.rule.params as { once?: boolean }).once) return;
    r.rule.active = false;
    if (this.rt.get(r.rule.id) === r) { this.stopRule(r); this.rt.delete(r.rule.id); }
    await this.rules.query('UPDATE alert_rules SET active = false, updated_at = now() WHERE id = $1', [r.rule.id]).catch((e) => this.log.warn(`uma vez: ${e.message}`));
  }
  /** disparo decidido pelo motor em Rust */
  private async fromRust(m: { r: string; x: string; at: number }) {
    if (!this.rust.take(m.r, m.x, m.at)) return;
    let r = this.rt.get(m.r);
    if (!r) {
      const rule = await this.rules.findOne({ where: { id: m.r, active: true } });
      if (!rule) return;   /* apagado, pausado ou "uma vez" que já saiu */
      r = { rule, sig: '', offs: [], dirty: false };
    }
    await this.fire(r, m.x, m.at);
    await this.endOnce(r);
  }
  /** o motor em Rust compara os disparos dele com estes */
  private compare5(r: Runtime, text: string) {
    if (process.env.API_FRONT === 'axum' && r.rule.kind !== 'pine') this.say('alerts:cmp', { r: r.rule.id, x: text, m: r.rule.kind === 'multirsi' ? 1 : 0, at: Date.now() });
  }
  private ask(op: string, u: string, ms = 2000): Promise<any> {
    const id = randomBytes(8).toString('hex');
    return new Promise((ok) => {
      const t = setTimeout(() => { this.waits.delete(id); ok(null); }, ms);
      this.waits.set(id, (d) => { clearTimeout(t); ok(d); });
      this.say('alerts:cmd', { op, u, id });
    });
  }

  async onModuleDestroy() {
    this.bus?.disconnect();
    await this.queue?.close();
    await this.host?.close();
    this.timers.forEach(clearInterval);
    clearTimeout(this.rsiTimer);
    await this.flush(true);
    this.rt.forEach((r) => this.stopRule(r));
    this.rt.clear();
    this.market.close();
    this.pine.close();
    await this.pmcHost?.close();
    if (this.leader)
      await this.redis.del('alerts:leader').catch(() => undefined);
  }

  /* ---------- liderança (uma instância só) ---------- */
  private async elect() {
    try {
      const ok = await this.redis.set(
        'alerts:leader',
        this.id,
        'PX',
        30000,
        'NX',
      );
      this.holder = ok === 'OK' ? this.id : await this.redis.get('alerts:leader');
      const mine = this.holder === this.id;
      if (mine) await this.redis.pexpire('alerts:leader', 30000);
      if (mine && !this.leader) {
        this.leader = true;
        this.log.log('esta instância avalia os alertas');
        await this.reloadAll();
      } else if (!mine && this.leader) {
        this.leader = false; this.canaryGen = 0;
        this.rt.forEach((r) => this.stopRule(r));
        this.rt.clear();
      }
    } catch (e: any) {
      this.log.warn(`Redis: ${e.message}`);
    }
  }

  /** troca a fonte de dados (testes) */
  useMarket(m: Market) {
    this.market.close();
    this.market = m;
  }

  /** estado da avaliação (painel admin e testes) */
  stats() {
    if (this.role === 'api') { const d = this.diag() as any; return { leader: !!d.leader, rules: Object.values((d.rules ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0), series: d.market?.series ?? 0 }; }
    return {
      leader: this.leader,
      rules: this.rt.size,
      series: this.market.size,
    };
  }
  private lastFireAt = 0;
  private lastFireVia = '';
  /** diagnóstico sem dados de usuário (GET /health/alerts): avaliador, regras por tipo, fontes e último disparo */
  diag(): Record<string, unknown> {
    if (this.role !== 'api') return this.localDiag();
    const r = this.remote, age = r ? Math.round((Date.now() - r.at) / 1000) : null, up = age !== null && age <= 20;
    return { ...(r?.d ?? { worker: false, leader: false, rules: {}, rulesWithProblem: 0, pine: [] }), ...(up ? {} : { worker: false, leader: false, error: 'motor de alertas sem resposta' }),
      apiUpS: Math.round(process.uptime()), engineProcess: { separate: true, reportAgoS: age, ...(r?.d?.proc ?? {}), ...(this.host?.diag() ?? {}) } };
  }
  private cpu0 = { at: Date.now(), us: process.cpuUsage() };
  private procDiag() {
    const now = Date.now(), c = process.cpuUsage(this.cpu0.us), dt = Math.max(1, now - this.cpu0.at);
    this.cpu0 = { at: now, us: process.cpuUsage() };
    return { rssMB: Math.round(process.memoryUsage().rss / 1048576), cpuPct: +((c.user + c.system) / 10 / dt).toFixed(1) };
  }
  private localDiag() {
    const kinds: Record<string, number> = {};
    this.rt.forEach((r) => { if (r.rule.userId !== CANARY) kinds[r.rule.kind] = (kinds[r.rule.kind] ?? 0) + 1; });
    const problems = [...this.rt.values()].filter((r) => r.rule.problem).length;
    return {
      ...(this.role === 'worker' ? { proc: this.procDiag() } : {}),
      worker: this.role === 'worker' || process.env.ALERTS_WORKER !== 'false',
      leader: this.leader,
      canary: this.canaryGen || undefined,
      rustEngine: this.rust.diag(),
      /* identificação curta da instância e desde quando roda: duas instâncias avaliando ao mesmo tempo disparam em dobro */
      instance: this.id.slice(0, 6),
      upS: Math.round(process.uptime()),
      leaderHolder: this.holder ? this.holder.slice(0, 6) : null,
      pineWorkers: this.pine.workers,
      pineappleHost: this.pmcHost?.diag() ?? null,
      pineQueue: this.pine.pending,
      pineStreams: this.pine.streams,
      pineProcs: this.pine.procs,
      native: PINE_NATIVE ? this.nrDiag() : null,
      pineappleMode: PINE_PINEAPPLE,
      memMB: { free: Math.round(freemem() / 1048576), total: Math.round(totalmem() / 1048576) },
      shadowUntil: new Date(PINE_SHADOW_UNTIL).toISOString(),
      rules: kinds,
      rulesWithProblem: problems,
      lastFireAgoS: this.lastFireAt ? Math.round((Date.now() - this.lastFireAt) / 1000) : null,
      lastFireVia: this.lastFireVia || null,
      telegram: this.tg.enabled(),
      ccxt: Object.keys(require.cache).some((k) => /[\\/]node_modules[\\/]ccxt[\\/]/.test(k)),
      pine: [...this.rt.values()].filter((r) => r.diag).map((r) => r.diag!()),
      market: this.market.diag(),
    };
  }

  /* ---------- carregar regras ---------- */
  /** contas recarregadas (número de ordem): uma carga geral que começou antes não desfaz o que a conta acabou de salvar */
  private userSeq = new Map<string, number>();
  private seq = 0;
  async reloadAll() {
    const from = ++this.seq;
    const all = await this.rules.find({ where: { active: true } });
    this.apply(all, (uid) => uid !== CANARY && (this.userSeq.get(uid) ?? 0) < from);
    if (this.canaryGen && Date.now() - this.canaryAt > 120000) { this.canaryGen = 0; this.apply([], (u) => u === CANARY); }   /* o Rust parou de pedir: tira os testes */
    for (const [u, n] of this.userSeq) if (n < from) this.userSeq.delete(u);
  }
  /** liga, troca e desliga as regras das contas do escopo para ficarem iguais às do banco */
  private apply(all: AlertRule[], scope: (uid: string) => boolean) {
    const ids = new Set(all.map((r) => r.id));
    for (const [id, r] of this.rt)
      if (!ids.has(id) && scope(r.rule.userId)) {
        this.stopRule(r);
        this.rt.delete(id);
      }
    for (const rule of all) {
      if (!scope(rule.userId)) continue;
      const cur = this.rt.get(rule.id);
      if (cur && cur.sig === sigOf(rule)) continue;
      if (cur) {
        this.stopRule(cur);
        this.rt.delete(rule.id);
      }
      this.startRule(rule);
    }
  }
  /** depois de um PUT /alerts do usuário */
  async reloadUser(userId: string) {
    if (!this.leader) { if (this.role !== 'worker') this.say('alerts:cmd', { op: 'reload', u: userId }); return; }   /* avisa o processo que avalia */
    const n = ++this.seq;
    this.userSeq.set(userId, n);
    /* só as regras desta conta: recarregar as de todos a cada alerta salvo crescia com o número de usuários */
    const mine = await this.rules.find({ where: { active: true, userId } });
    if (this.userSeq.get(userId) === n) this.apply(mine, (uid) => uid === userId);   // salvou de novo no meio: vale a última
  }

  private stopRule(r: Runtime) {
    r.offs.forEach((f) => f());
    r.offs = [];
    r.dispose?.();
  }
  /** pausa de alertas da conta (user_state.data.app.quiet), lida no máximo a cada 60 s */
  private quietCache = new Map<string, { at: number; q: Quiet | null }>();
  private async quietOf(uid: string): Promise<Quiet | null> {
    const c = this.quietCache.get(uid);
    if (c && Date.now() - c.at < 60000) return c.q;
    let q: Quiet | null = null;
    try {
      const v = ((await this.events.manager.query("SELECT data->'app'->'quiet' AS q FROM user_state WHERE user_id = $1", [uid])) as { q: unknown }[])[0]?.q;
      q = v && typeof v === 'object' ? (v as Quiet) : null;
    } catch { /* sem estado: sem pausa */ }
    this.quietCache.set(uid, { at: Date.now(), q });
    return q;
  }

  private async setProblem(rule: AlertRule, problem: string | null) {
    if (rule.userId === CANARY) return;
    if ((rule.problem ?? null) === problem) return;
    rule.problem = problem;
    await this.rules
      .query('UPDATE alert_rules SET problem = $1 WHERE id = $2', [
        problem,
        rule.id,
      ])
      .catch(() => undefined);
  }

  private startRule(rule: AlertRule) {
    const r: Runtime = { rule, sig: sigOf(rule), offs: [], dirty: false };
    this.rt.set(rule.id, r);
    if (rule.kind === 'price') this.startPrice(r);
    else if (rule.kind === 'multirsi') this.startMultiRsi(r);
    else if (rule.kind === 'pine') this.startPine(r);
  }

  /* ---------- alerta de preço ---------- */
  private startPrice(r: Runtime) {
    const p = r.rule.params as {
      symbol: string;
      cond: PriceCond;
      price: number;
      once?: boolean;
      note?: string;
      feed?: unknown;
    };
    const f = feedOf(p.symbol, p.feed);
    if (!f) {
      void this.setProblem(r.rule, `fonte não suportada na nuvem: ${p.symbol}`);
      return;
    }
    void this.setProblem(r.rule, null);
    let prev = Number((r.rule.state as any)?.last ?? NaN);
    const { s, off } = this.market.subscribe(f, nativeFor(f.src, '1') ? '1' : 'D', () => {   /* fontes diárias (BCB, Medo e Ganância) só têm a vela do dia */
      const b = s.bars[s.bars.length - 1];
      if (!b) return;
      const now = b.c,
        dir = priceCross(p.cond, +p.price, prev, now);
      prev = now;
      r.rule.state = { last: now };
      if (!dir) { r.idle = true; return; }   /* só o último preço: grava 1× por minuto; o disparo grava logo */
      r.dirty = true;
      const name = symbolTxt(p.symbol);
      /* mensagem curta como no TradingView ("BTCUSDT.P Cruzando 70.352,5"); o app manda pronta em msg */
      const msg = (p as { msg?: string }).msg;
      this.hit(r, msg ? msg : `${name} ${p.cond === 'up' ? 'Cruzando para cima' : p.cond === 'down' ? 'Cruzando para baixo' : 'Cruzando'} ${fmtP(+p.price)}${p.note ? ' — ' + p.note : ''}`);
    });
    r.offs.push(off);
    void s.ready.then(() => {
      const b = s.bars[s.bars.length - 1];
      if (b && !isFinite(prev)) prev = b.c;
    });
  }

  /* ---------- Multi Alerts RSI ---------- */
  private startMultiRsi(r: Runtime) {
    const p: MultiRsiParams = multiRsiFromApp(r.rule.params);
    const chartTf = normTf(p.chartTf) ?? '15';
    const saved = ((r.rule.state as any)?.keys ?? {}) as Record<
      string,
      KeyState
    >;
    const bad: string[] = [];
    type K = {
      key: string;
      sym: string;
      tf: string;
      lab: string;
      st: KeyState;
      get: () => number;
      price: () => number;
    };
    const keys: K[] = [];
    const hints = ((r.rule.params as any)?.feeds ?? {}) as Record<string, unknown>;
    for (const s of p.symbols) {
      if (!s.on) continue;
      const f = feedOf(s.sym, hints[s.sym]);
      if (!f) {
        bad.push(s.sym);
        continue;
      }
      for (const t of p.tfs) {
        if (!t.on) continue;
        const tf = normTf(t.tf);
        if (!tf) {
          bad.push(`${s.sym} ${t.tf}`);
          continue;
        }
        const { s: ser, off } = this.market.subscribe(f, tf, () => undefined);
        r.offs.push(off);
        const key = `${s.sym}|${tf}`,
          st = saved[key] ? { ...newKeyState(), ...saved[key] } : newKeyState();
        if (st.prev == null) st.prev = NaN;
        keys.push({
          key,
          sym: s.sym,
          tf,
          lab: formatTf(t.tf),
          st,
          get: () => {
            return ser.bars.length < p.rsiLen + 2 ? NaN : lastRsi(ser.bars, p.src, p.rsiLen);
          },
          price: () => {
            const b = ser.bars[ser.bars.length - 1];
            return b ? srcVal(b, p.src) : NaN;
          },
        });
      }
    }
    void this.setProblem(
      r.rule,
      bad.length
        ? `não suportado na nuvem: ${bad.slice(0, 4).join(', ')}${bad.length > 4 ? ' +' + (bad.length - 4) : ''}`
        : null,
    );
    let bar = bucket(chartTf, Date.now());
    const priceOf = (sym: string) => {
      const k =
        keys.find(
          (x) => x.sym === sym && x.tf === normTf(p.tfs[0]?.tf ?? ''),
        ) ?? keys.find((x) => x.sym === sym);
      return k ? k.price() : NaN;
    };
    const text = (k: K, lvl: number) =>
      `📈 ${symbolTxt(k.sym)} | RSI ${Math.round(lvl)} | ${k.lab} | ${fmtP(priceOf(k.sym))}`;
    r.tick = () => {
      const now = Date.now(),
        b = bucket(chartTf, now),
        closed = b !== bar;
      for (const k of keys) {
        const cur = k.get();
        if (!isFinite(cur)) continue;
        if (!isFinite(k.st.prev)) {
          k.st.prev = cur;
          r.dirty = true;
          continue;
        } // primeiro valor: só referência
        const lvl = multiRsiStep(p, k.st, cur, closed ? bar : b, closed);
        if (closed) r.dirty = true;
        if (lvl != null) {
          r.dirty = true;
          this.hit(r, text(k, lvl) + ' · Multi Alerts RSI');
        }
      }
      if (closed) bar = b;
      if (r.dirty)
        r.rule.state = {
          keys: Object.fromEntries(keys.map((k) => [k.key, k.st])),
        };
    };
  }

  /* ---------- indicador em Pine Script ----------
     O script roda no servidor (PineTS, processo isolado) a cada vela nova e, durante a vela, a cada 5 s.
     Dispara os alert() e alertcondition() da vela atual e da que acabou de fechar, uma vez cada. */
  private startPine(r: Runtime) {
    const p = r.rule.params as { src: string; libs?: Record<string, string>; inputs?: Record<string, unknown>; symbol: string; tf: string; feed?: unknown; feeds?: Record<string, unknown>; title?: string };
    const tf = normTf(p.tf) ?? '60',
      f = feedOf(p.symbol, p.feed);
    if (!f) {
      void this.setProblem(r.rule, `fonte não suportada na nuvem: ${p.symbol}`);
      return;
    }
    const { s, off } = this.market.subscribe(f, tf, () => undefined);
    r.offs.push(off);
    const st = (r.rule.state ?? {}) as { seen?: string[] };
    const seen = new Set<string>(st.seen ?? []);
    let primed = seen.size > 0,
      busy = false,
      lastRun = 0,
      lastT = 0,
      errs = 0;
    /* outros ativos/tempos do request.security: assinados ao vivo (WebSocket na Binance/Bybit), como o gráfico principal.
       Antes vinham por consulta guardada 1 min: um toque rápido no nível (RSI 30 por alguns segundos) passava despercebido. */
    const subs = new Map<string, { bars: () => Bar[]; ready: Promise<void> }>();
    let heavy = false;
    const barsOf = async (sym: string, iv: string): Promise<Bar[]> => {
      const same = sym === p.symbol || sym.split(':').pop() === p.symbol.split(':').pop();
      if (same && iv === tf) return heavy ? s.bars.slice(-HEAVY_BARS) : s.bars;
      const k = sym + '|' + iv;
      let sub = subs.get(k);
      if (!sub) {
        const ff = same ? f : feedOf(sym, p.feeds?.[sym]);
        if (!ff || !normTf(iv)) return [];
        const x = this.market.subscribe(ff, normTf(iv)!, () => undefined);
        r.offs.push(x.off);
        sub = { bars: () => x.s.bars, ready: x.s.ready };
        subs.set(k, sub);
      }
      await sub.ready;
      const all = sub.bars();
      return heavy ? all.slice(-HEAVY_BARS) : all;
    };
    const dg = { runs: 0, ms: 0, err: '', errAt: 0, at: 0, alerts: 0, fired: 0, dup: 0, gap: 0, log: [] as { at: number; bar: number }[] };
    const norm = (m: string) => String(m || '').replace(/-?\d+(?:[.,]\d+)*(?![A-Za-z\d])/g, '#');   /* números colados em letras ficam ("1h" × "4h", "1000PEPE"): antes 1h e 4h do mesmo ativo viravam o mesmo alerta e o 4h era descartado */
    /* ---------- modo vivo ---------- */
    const sg = { on: PINE_STREAM, ready: false, readyMs: 0, startedAt: 0, restarts: 0, beats: 0, alerts: 0, fired: 0, dup: 0, err: '', errAt: 0, log: [] as { at: number; bar: number }[] };
    let stopStream: (() => void) | null = null, restartT: ReturnType<typeof setTimeout> | null = null, disposed = false;
    /* ---------- compilador próprio (pineapple) ---------- */
    let pc: { start(): Promise<unknown>; stop(): void; diag(): object } | null = null, pcErr: string | null = null;
    const pSeen = new Set<string>();
    if (PINE_PINEAPPLE !== 'off') {
      const c = pmcCompile(p);
      if (c.prog) {
        const primary = PINE_PINEAPPLE === 'primary';
        pc = this.pmcRule(c.prog, p, tf, {
          alert: (a) => void (async () => {
            const k = `${a.time}|${norm(a.msg)}`;
            if (pSeen.has(k)) return;
            pSeen.add(k); if (pSeen.size > 2000) pSeen.delete(pSeen.values().next().value as string);
            /* principal: mesma trava do modo vivo (trocar de motor não repete alerta); sombra: trava própria */
            const once = await this.redis.set('alerts:once:' + (primary ? 's:' : 'p:') + r.rule.id + ':' + k, this.id, 'EX', 6 * 3600, 'NX').catch(() => 'OK');
            if (once !== 'OK') return;
            const text = a.msg || `${symbolTxt(p.symbol)} | ${p.title || 'Pine'} | ${formatTf(tf)} | alerta`;
            void this.compareLog(r, 'pineapple', a.time, text, primary);
            if (primary) void this.fire(r, text);
          })(),
          started: (i) => { if (primary && errs) void this.setProblem(r.rule, null); void this.compareLog(r, 'pineapple_inicio', 0, `compilador próprio (re)iniciado — carga ${i.loadMs} ms, ${i.feeds} séries, travas restauradas: ${i.restored}`); },
          error: (msg) => { if (primary && ++errs === 2) void this.setProblem(r.rule, `erro no script: ${msg.slice(0, 150)}`); },
          saveVarip: (snap) => void this.redis.set('alerts:pineapple:vp:' + r.rule.id, JSON.stringify(snap), 'EX', 7 * 86400).catch(() => undefined),
          loadVarip: async () => { const j = (await this.redis.get('alerts:pineapple:vp:' + r.rule.id).catch(() => null)) ?? (await this.redis.get('alerts:pinemiucomp:vp:' + r.rule.id).catch(() => null)) /* chave antiga (até 7 dias) */; return j ? JSON.parse(j) : null; },
        }, r.rule.userId);
        void s.ready.then(() => { if (!disposed && pc) void pc.start(); });
      } else pcErr = c.err;
    }
    const pcPrimary = PINE_PINEAPPLE === 'primary' && !!pc;
    /* com o compilador como principal, o PineTS vivo segue em sombra: registra na comparação e não avisa */
    const useStream = PINE_STREAM && PINE_PINETS && (!pcPrimary || PINE_PINETS_SHADOW);
    /* sem PineTS: script que o compilador próprio não cobre fica parado com o motivo no alerta */
    const noEngine = !pc && !PINE_PINETS ? `script ainda não suportado pelo compilador: ${String(pcErr ?? (PINE_PINEAPPLE === 'off' ? 'compilador desligado' : 'erro')).slice(0, 150)}` : null;
    const tsShadow = pcPrimary;
    const startStream = () => {
      if (disposed || !useStream) return;
      stopStream?.();
      sg.ready = false; sg.startedAt = Date.now();
      stopStream = this.pine.stream({
        src: p.src, libs: p.libs ?? {}, inputs: p.inputs ?? {}, sym: p.symbol, tf, n: Math.min(Math.max(s.bars.length, 2), 500), bars: barsOf,   /* 500 velas: metade da memória, e o RSI já converge */
        info: async (sym: string) => {
          const same = !sym || sym === p.symbol || sym.split(':').pop() === p.symbol.split(':').pop();
          const bars = same ? s.bars : await barsOf(sym, tf);
          const d = decOfBars(bars) ?? decFor(bars[bars.length - 1]?.c ?? s.bars[s.bars.length - 1]?.c ?? 1);
          return { mintick: 1 / 10 ** d };
        },
      }, {
        ready: (ms) => { sg.ready = true; sg.readyMs = ms; if (errs) void this.setProblem(r.rule, null); errs = 0;
          /* reinício do script vivo entra na comparação: depois de reiniciar, as travas são refeitas pelo histórico (como no TradingView ao editar o alerta) */
          void this.compareLog(r, 'start', 0, `script vivo (re)iniciado — carga ${Math.round(ms / 1000)} s`); },
        beat: (n) => { sg.beats = n; },
        alert: (a) => { sg.alerts++; void streamAlert(a); },
        error: (msg) => {
          stopStream = null; sg.ready = false; sg.err = msg.slice(0, 200); sg.errAt = Date.now(); sg.restarts++;
          if (++errs === 2) void this.setProblem(r.rule, `erro no script: ${msg.slice(0, 150)}`);
          /* religa com espera crescente e um sorteio de até 20 s: se o processo caiu, os scripts dele não religam todos juntos */
          if (!disposed && !restartT) restartT = setTimeout(() => { restartT = null; startStream(); }, Math.min(300000, 15000 * sg.restarts) + Math.floor(Math.random() * 20000));
        },
      });
    };
    const sSeen = new Set<string>();
    const streamAlert = async (a: { id: string; time: number; message: string; title: string }) => {
      const k = `${a.time}|${norm(a.message)}`;   /* sem o id: o PineTS numera alert_0, alert_1… pela ordem da execução, e a ordem muda de um tick para outro */
      /* guarda também em memória (antes do Redis): o mesmo alerta da mesma vela não sai duas vezes nem se o Redis falhar */
      if (sSeen.has(k)) { sg.dup++; return; }
      sSeen.add(k); if (sSeen.size > 2000) sSeen.delete(sSeen.values().next().value as string);
      /* mesma trava do modo antigo (Redis): o mesmo alerta da mesma vela sai uma vez só, mesmo após reinício */
      const once = await this.redis.set('alerts:once:' + (tsShadow ? 't:' : 's:') + r.rule.id + ':' + k, this.id, 'EX', 6 * 3600, 'NX').catch(() => 'OK');   /* Redis fora: a memória acima segura; em sombra, trava própria */
      if (once !== 'OK') { sg.dup++; return; }
      sg.fired++;
      sg.log.push({ at: Date.now(), bar: a.time }); if (sg.log.length > 20) sg.log.shift();
      const text = a.message || a.title || `${symbolTxt(p.symbol)} | ${p.title || 'Pine'} | ${formatTf(tf)} | alerta`;
      void this.compareLog(r, 'stream', a.time, text, !tsShadow);   /* registro para comparar com o TradingView (GET /alerts/compare) */
      if (!tsShadow) void this.fire(r, text);
    };
    const nrOff = PINE_NATIVE ? this.startNative(r, p, tf, s) : null;
    r.dispose = () => { disposed = true; if (restartT) clearTimeout(restartT); stopStream?.(); stopStream = null; nrOff?.(); pc?.stop(); pc = null; };
    /* um script vivo carregando por vez (a carga do histórico é o pico de memória e CPU); o próximo espera até 45 s */
    if (useStream) void s.ready.then(() => { this.streamGate = this.streamGate.then(() => new Promise<void>((done) => {
      if (disposed || !r.offs.length) return done();
      startStream(); const t0 = Date.now(); const iv = setInterval(() => { if (sg.ready || disposed || Date.now() - t0 > 45000) { clearInterval(iv); done(); } }, 500);
    })); });
    r.diag = () => ({ kind: 'pine', tf, mode: pcPrimary ? 'pineapple' + (useStream ? '+pinets-shadow' : '') : (useStream ? (Date.now() < PINE_SHADOW_UNTIL ? 'stream+legacy-shadow' : 'stream') : 'legacy') + (pc ? '+pineapple-shadow' : ''),
      pineapple: pc ? pc.diag() : { off: true, reason: pcErr ?? (PINE_PINEAPPLE === 'off' ? 'desligado' : null) },
      stream: useStream ? { ready: sg.ready, loadMs: sg.readyMs, upS: sg.startedAt ? Math.round((Date.now() - sg.startedAt) / 1000) : null, updatesLast30s: sg.beats, alerts: sg.alerts, fired: sg.fired, dupBlocked: sg.dup, restarts: sg.restarts,
        lastFires: sg.log.map((x) => ({ agoS: Math.round((Date.now() - x.at) / 1000), bar: new Date(x.bar).toISOString().slice(11, 16) })), lastError: sg.err || null, lastErrorAgoS: sg.errAt ? Math.round((Date.now() - sg.errAt) / 1000) : null } : null,
      runs: dg.runs, lastRunAgoS: dg.at ? Math.round((Date.now() - dg.at) / 1000) : null, lastRunMs: dg.ms,
      alertsLastRun: dg.alerts, fired: dg.fired, dupBlocked: dg.dup, maxGapS: Math.round(dg.gap / 1000), lastFires: dg.log.map((x) => ({ agoS: Math.round((Date.now() - x.at) / 1000), bar: new Date(x.bar).toISOString().slice(11, 16) })), lastError: dg.err || null, lastErrorAgoS: dg.errAt ? Math.round((Date.now() - dg.errAt) / 1000) : null, series: subs.size + 1 });
    /* mesmo disparo repetido a cada execução dentro da vela (o preço na mensagem muda): conta uma vez por vela */
    /* todos os números (preço inteiro também: "700861" escapava e o BTC disparava de novo a cada execução) */
    const run = async () => {
      busy = true;
      const t0 = Date.now();
      /* script pesado (passou de 3 s): roda com as últimas 300 velas de cada série, para recalcular mais vezes por minuto
         e pegar toques rápidos (o RSI de 14 já está estável com 300 velas) */
      heavy = dg.ms > 3000;
      try {
        const B = heavy ? s.bars.slice(-HEAVY_BARS) : s.bars;
        const res = await this.pine.run({
          src: p.src, libs: p.libs ?? {}, inputs: p.inputs ?? {}, sym: p.symbol, tf, n: B.length, bars: barsOf,
          /* syminfo.mintick de cada ativo pelas casas decimais das velas dele (LINK 13,456 → 0,001); antes usava o preço
             do ativo do gráfico para todos (BTC → 2 casas) */
          info: async (sym: string) => {
            const same = !sym || sym === p.symbol || sym.split(':').pop() === p.symbol.split(':').pop();
            const got = same ? null : [...subs.entries()].find(([k]) => k.split('|')[0] === sym)?.[1];
            const bars = same ? B : got ? (await got.ready, got.bars()) : await barsOf(sym, tf);
            const d = decOfBars(bars) ?? decFor(bars[bars.length - 1]?.c ?? B[B.length - 1]?.c ?? 1);
            return { mintick: 1 / 10 ** d };
          },
        });
        if (errs) void this.setProblem(r.rule, null);
        errs = 0;
        const cut = B.length > 1 ? B[B.length - 2].t : 0,
          title = p.title || res.title || 'Pine';
        const fresh = res.alerts.filter((a) => a.time >= cut);
        dg.alerts = fresh.length;
        for (const a of fresh) {
          const k = `${a.time}|${norm(a.message)}`;   /* sem o id: o PineTS numera alert_0, alert_1… pela ordem da execução, e a ordem muda de um tick para outro */
          if (seen.has(k)) continue;
          seen.add(k);
          if (!primed) continue;
          /* trava no Redis (vale entre reinícios e entre instâncias): o mesmo alerta da mesma vela sai uma vez só */
          const once = await this.redis.set('alerts:once:' + r.rule.id + ':' + k, this.id, 'EX', 6 * 3600, 'NX').catch(() => 'OK');
          if (once !== 'OK') { dg.dup++; continue; }
          dg.fired++;
          dg.log.push({ at: Date.now(), bar: a.time }); if (dg.log.length > 20) dg.log.shift();
          const text = a.message || a.title || `${symbolTxt(p.symbol)} | ${title} | ${formatTf(tf)} | alerta`;
          /* com o modo vivo ligado, o antigo só registra para comparação (não avisa) */
          if (useStream || pcPrimary) void this.compareLog(r, 'legacy', a.time, text);
          else void this.fire(r, text);
        }
        primed = true;
        r.rule.state = { seen: [...seen].slice(-300) };
        r.dirty = true;
      } catch (e: any) {
        dg.err = String(e.message).slice(0, 200); dg.errAt = Date.now();
        if (++errs === 2) void this.setProblem(r.rule, `erro no script: ${String(e.message).slice(0, 150)}`);
      } finally {
        busy = false;
        if (lastRun) dg.gap = Math.max(dg.gap * 0.98, Date.now() - lastRun);
        lastRun = Date.now();
        dg.runs++; dg.ms = lastRun - t0; dg.at = lastRun;
      }
    };
    void s.ready.then(() => { if (!r.offs.length) return; void this.setProblem(r.rule, !s.bars.length ? `sem dados na nuvem: ${p.symbol}` : noEngine); });
    r.tick = () => {
      if (busy || s.bars.length < 2 || !PINE_PINETS) return;
      /* modo vivo ligado: o antigo só roda durante a comparação */
      if ((useStream || pcPrimary) && Date.now() >= PINE_SHADOW_UNTIL) return;
      const t = s.bars[s.bars.length - 1].t;
      /* script pesado (ex.: 40 request.security): espera ao menos o tempo da última execução entre uma e outra (CPU ≤ ~50%) */
      if (Date.now() - lastRun < Math.min(30000, dg.ms)) return;
      if (t === lastT && Date.now() - lastRun < 5000) return;
      lastT = t;
      void run();
    };
  }

  /* ---------- motor nativo do Multi Alerts RSI (comparação de resultado e consumo com o PineTS) ---------- */
  private nrDiag() {
    const now = Date.now(),
      win = this.nrStat.cpuWin.filter((x) => now - x.at < 60000);
    this.nrStat.cpuWin = win;
    const us60 = win.reduce((a, x) => a + x.us, 0);
    return {
      rules: this.nrStat.rules,
      rsiSeries: this.nrSeries.size,
      evals: this.nrStat.evals,
      fired: this.nrStat.fired,
      cpuMsTotal: Math.round(this.nrStat.cpuUs / 1000),
      cpuMsLast60s: Math.round(us60 / 1000),
      cpuPctLast60s: +(us60 / 600000).toFixed(3),
      lastReplayMs: this.nrStat.replayMs,
    };
  }
  /** liga o motor nativo para uma regra de Pine que seja o Multi Alerts RSI; devolve a função de desligar (ou null).
   *  As séries de RSI ficam num mapa da instância: regras com os mesmos ativos/tempos (SC e SV) dividem cálculo e assinatura. */
  private startNative(r: Runtime, p: { src: string; inputs?: Record<string, unknown>; feeds?: Record<string, unknown>; symbol: string }, chartTf: string, chart: { bars: Bar[]; ready: Promise<void> }): (() => void) | null {
    const cfg = parseMultiRsi(p.src, p.inputs ?? {});
    if (!cfg) return null;
    const keys: NrKey[] = [],
      used: string[] = [],
      readies: Promise<void>[] = [chart.ready];
    let off = false,
      last = 0,
      timer: ReturnType<typeof setTimeout> | null = null,
      eng: NativeMultiRsi | null = null;
    const tick = () => {
      if (off || !eng || timer) return;
      timer = setTimeout(run, Math.max(0, 1000 - (Date.now() - last)));   /* no máximo 1 avaliação por segundo, como o PineTS */
    };
    const run = () => {
      timer = null;
      if (off || !eng) return;
      last = Date.now();
      const c0 = process.cpuUsage();
      const fires = eng.live(last);
      const us = process.cpuUsage(c0),
        t = us.user + us.system;
      this.nrStat.cpuUs += t;
      this.nrStat.evals++;
      this.nrStat.cpuWin.push({ at: last, us: t });
      if (this.nrStat.cpuWin.length > 5000) this.nrStat.cpuWin.splice(0, 2500);
      for (const f of fires) { this.nrStat.fired++; void this.compareLog(r, 'nativo', f.bar, f.msg); }
      saveLocks();
    };
    /* travas (como o varip do script) guardadas no Redis: num reinício voltam como estavam, em vez de serem refeitas pelo
       histórico — o histórico só vê o fechamento das velas e perde as voltas do RSI dentro da vela (15/11: 2 erros após reiniciar) */
    const lockKey = 'alerts:native:vp:' + r.rule.id;
    let lockSig = '';
    const lockSnap = () => keys.map((k) => [k.i, k.lockOB, k.lockOS, Number.isFinite(k.lastOB) ? k.lastOB : null, Number.isFinite(k.lastOS) ? k.lastOS : null]);
    const saveLocks = () => {
      const snap = JSON.stringify(lockSnap());
      if (snap === lockSig) return;
      lockSig = snap;
      void this.redis.set(lockKey, JSON.stringify({ at: Date.now(), k: JSON.parse(snap) }), 'EX', 7 * 86400).catch(() => undefined);
    };
    const get = (sym: string, tf: string) => {
      const ff = feedOf(sym, p.feeds?.[sym]),
        ntf = normTf(tf);
      if (!ff || !ntf) return null;
      const k = `${ff.src}|${ff.s}|${ntf}|${cfg.src}|${cfg.rsiLen}`;
      let e = this.nrSeries.get(k);
      if (!e) {
        const rules = new Set<() => void>();
        const x = this.market.subscribe(ff, ntf, () => rules.forEach((f) => f()));
        e = { ser: new RsiSeries(k, ntf, () => x.s.bars, cfg.src, cfg.rsiLen), refs: 0, off: x.off, rules, bars: () => x.s.bars };
        this.nrSeries.set(k, e);
        readies.push(x.s.ready);
      }
      e.refs++;
      e.rules.add(tick);
      used.push(k);
      return e;
    };
    cfg.syms.forEach((s, si) => {
      if (!s.on) return;
      const pr = cfg.tfs[0].tf ? get(s.sym, cfg.tfs[0].tf) : null;   /* o preço da mensagem vem do 1º tempo do ativo, como no script */
      cfg.tfs.forEach((t, ti) => {
        if (!t.on) return;
        const g = get(s.sym, t.tf);
        if (!g || !pr) return;
        keys.push({ i: si * 4 + ti, sym: s.sym, tfLab: nrFormatTf(t.tf), ser: g.ser, price: pr.ser,
          dec: () => { const b = pr.bars(); return decOfBars(b) ?? decFor(b[b.length - 1]?.c ?? 1); },
          lockOB: 0, lockOS: 0, lastOB: NaN, lastOS: NaN, prev: NaN, cur: NaN });
      });
    });
    this.nrStat.rules++;
    void Promise.all(readies).then(() => {
      if (off) return;
      const t0 = Date.now();
      eng = new NativeMultiRsi(cfg, chartTf, keys);
      eng.replay(chart.bars, 500);   /* travas refeitas pelas últimas 500 velas do gráfico (calc_bars_count do script) */
      this.nrStat.replayMs = Date.now() - t0;
      void (async () => {
        let restored = 0;
        try {
          const j = await this.redis.get(lockKey);
          const sv = j ? (JSON.parse(j) as { at: number; k: [number, number, number, number | null, number | null][] }) : null;
          if (sv && Date.now() - sv.at < 7 * 86400e3) for (const [i, ob, os, lob, los] of sv.k) {
            const k = keys.find((x) => x.i === i);
            if (!k) continue;
            k.lockOB = ob; k.lockOS = os; k.lastOB = lob ?? NaN; k.lastOS = los ?? NaN; restored++;
          }
        } catch { /* sem Redis: fica o que o histórico refez */ }
        lockSig = JSON.stringify(lockSnap());
        void this.compareLog(r, 'nativo_inicio', 0, `motor nativo (re)iniciado — ${keys.length} séries, histórico refeito em ${this.nrStat.replayMs} ms, travas restauradas: ${restored}`);
        tick();
      })();
    });
    return () => {
      if (off) return;
      off = true;
      if (timer) clearTimeout(timer);
      this.nrStat.rules--;
      for (const k of used) {
        const e = this.nrSeries.get(k);
        if (!e) continue;
        e.rules.delete(tick);
        if (--e.refs <= 0) { e.off(); this.nrSeries.delete(k); }
      }
    };
  }

  /** lista de comparação modo vivo × modo antigo (por usuário, 14 dias): GET /alerts/compare */
  private async compareLog(r: Runtime, src: 'stream' | 'legacy' | 'tradingview' | 'start' | 'nativo' | 'nativo_inicio' | 'pineapple' | 'pineapple_inicio', bar: number, text: string, sent?: boolean) {
    try {
      const k = 'alerts:compare:' + r.rule.userId;
      const p = r.rule.params as { name?: string; title?: string };
      await this.redis.lpush(k, JSON.stringify({ at: Date.now(), src, rule: r.rule.id, inst: this.id.slice(0, 6), name: p.name || p.title || '', bar, msg: text.slice(0, 300), ...(sent === undefined ? {} : { sent }) }));
      await this.redis.ltrim(k, 0, 19999);
      await this.redis.expire(k, 14 * 86400);
    } catch { /* comparação é só diagnóstico */ }
  }
  /* ---------- webhook do TradingView: os disparos de lá entram na mesma lista de comparação ---------- */
  /** endereço secreto do usuário (cria na 1ª vez) */
  async tvHookToken(userId: string, renew = false): Promise<string> {
    const cur = await this.redis.get('alerts:tvhook:user:' + userId);
    if (cur && !renew) return cur;
    const tok = randomBytes(24).toString('base64url');
    if (cur) await this.redis.del('alerts:tvhook:tok:' + cur);
    await this.redis.set('alerts:tvhook:user:' + userId, tok);
    await this.redis.set('alerts:tvhook:tok:' + tok, userId);
    return tok;
  }
  /** recebe um disparo do TradingView; false = endereço desconhecido ou limite de envios passado */
  async tvHook(tok: string, body: unknown): Promise<boolean> {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(tok)) return false;
    const uid = await this.redis.get('alerts:tvhook:tok:' + tok);
    if (!uid) return false;
    const rk = 'alerts:tvhook:rate:' + uid + ':' + Math.floor(Date.now() / 60000);
    const n = await this.redis.incr(rk); if (n === 1) await this.redis.expire(rk, 120);
    if (n > 120) return false;   /* no máximo 120 por minuto */
    const msg = (typeof body === 'string' ? body : JSON.stringify(body ?? '')).slice(0, 300);
    const k = 'alerts:compare:' + uid;
    await this.redis.lpush(k, JSON.stringify({ at: Date.now(), src: 'tradingview', rule: null, name: '', bar: 0, msg }));
    await this.redis.ltrim(k, 0, 19999);
    await this.redis.expire(k, 14 * 86400);
    return true;
  }
  /** resumo da comparação compilador próprio × PineTS (mesma vela e mesma mensagem, números à parte) e consumo dos dois motores */
  async compareSummary(userId: string, items?: any[]) {
    const it = items ?? (await this.compareList(userId));
    const norm = (m: string) => String(m || '').replace(/-?\d+(?:[.,]\d+)*(?![A-Za-z\d])/g, '#');
    const byRule = new Map<string, { name: string; p: Map<string, number>; s: Map<string, number> }>();
    for (const x of it) {
      if (x.src === 'pinemiucomp') x.src = 'pineapple'; /* registros antigos (até 14 dias) */
      if (x.src !== 'pineapple' && x.src !== 'stream') continue;
      if (!x.rule) continue;
      const g = byRule.get(x.rule) ?? { name: x.name, p: new Map(), s: new Map() };
      byRule.set(x.rule, g);
      const key = x.bar + '|' + norm(x.msg);
      (x.src === 'pineapple' ? g.p : g.s).set(key, x.at);
    }
    const rules = [...byRule.entries()].map(([id, g]) => {
      /* só a partir do momento em que os dois rodavam juntos: o 1º registro do motor que começou depois */
      const t0 = Math.max(Math.min(...g.p.values(), Infinity), Math.min(...g.s.values(), Infinity));
      let both = 0, onlyP = 0, onlyS = 0, dSum = 0;
      for (const [k, at] of g.p) { if (at < t0 - 60000) continue; const s = g.s.get(k); if (s !== undefined) { both++; dSum += at - s; } else onlyP++; }
      for (const [k, at] of g.s) { if (at < t0 - 60000) continue; if (!g.p.has(k)) onlyS++; }
      return { rule: id.slice(0, 8), name: g.name, both, onlyPineapple: onlyP, onlyPinets: onlyS, avgDelayMs: both ? Math.round(dSum / both) : null, since: isFinite(t0) ? new Date(t0).toISOString() : null };
    });
    const live: ReturnType<AlertEngine['pineOf']> | null = this.role === 'api' ? await this.ask('pine', userId) : this.pineOf(userId);
    const { per, procs, mu } = live ?? { per: [], procs: [], mu: process.memoryUsage() };
    return {
      at: new Date().toISOString(), mode: PINE_PINEAPPLE, pinetsShadow: PINE_PINETS_SHADOW, rules,
      resources: {
        rules: per,
        pineappleCpuPctLast60s: +per.reduce((a, x) => a + (x.pineapple?.cpuPctLast60s ?? 0), 0).toFixed(3),
        pinetsProcs: procs.map((p) => ({ streams: p.streams, heapMB: p.heapMB, rssMB: p.rssMB, cpuPct: p.cpuPct })),
        pinetsRssMB: procs.reduce((a, p) => a + (p.rssMB ?? 0), 0), pinetsCpuPct: +procs.reduce((a, p) => a + (p.cpuPct ?? 0), 0).toFixed(2),
        apiProcess: { heapMB: Math.round(mu.heapUsed / 1048576), rssMB: Math.round(mu.rss / 1048576), note: 'processo do motor de alertas (os scripts rodam em processos à parte)' },
      },
    };
  }
  /** scripts em execução desta conta e consumo do processo do motor */
  private pineOf(userId: string): { per: any[]; procs: any[]; mu: { heapUsed: number; rss: number } } {
    const mine = [...this.rt.values()].filter((r) => r.rule.userId === userId && r.rule.kind === 'pine');
    const per = mine.map((r) => { const d: any = r.diag?.() ?? {}; return { rule: r.rule.id.slice(0, 8), name: (r.rule.params as any)?.name || (r.rule.params as any)?.title || '', mode: d.mode,
      pineapple: d.pineapple && !d.pineapple.off ? { loadMs: d.pineapple.loadMs, cpuPctLast60s: d.pineapple.cpuPctLast60s, cpuMsTotal: d.pineapple.cpuMsTotal, upS: d.pineapple.upS } : null,
      pinets: d.stream ? { loadMs: d.stream.loadMs, upS: d.stream.upS, restarts: d.stream.restarts } : null }; });
    const procs = this.pine.procs;
    return { per, procs, mu: process.memoryUsage() };
  }
  async compareList(userId: string) {
    const raw = await this.redis.lrange('alerts:compare:' + userId, 0, -1).catch(() => [] as string[]);
    return raw.map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean).reverse();
  }

  /* ---------- disparo ---------- */
  private async fire(r: Runtime, text: string, at = Date.now()) {
    if (r.rule.userId === CANARY) return;
    const uid = r.rule.userId,
      now = at;
    const list = (this.fires.get(uid) ?? []).filter((t) => now - t < 60000);
    list.push(now);
    this.fires.set(uid, list);
    if (list.length > MAX_FIRES_PER_MIN) {
      if (list.length === MAX_FIRES_PER_MIN + 1)
        this.log.warn(
          `usuário ${uid}: mais de ${MAX_FIRES_PER_MIN} alertas/min, segurando`,
        );
      return;
    }
    /* canais e validade escolhidos no alerta do app: tg:false / push:false desligam o canal; expiresAt (ms) encerra o alerta */
    const prm = (r.rule.params ?? {}) as {
      tg?: boolean;
      push?: boolean;
      expiresAt?: number;
    };
    if (
      typeof prm.expiresAt === 'number' &&
      prm.expiresAt > 0 &&
      now > prm.expiresAt
    )
      return;
    r.rule.lastFiredAt = new Date(now);
    /* pausa de alertas por horário (configuração da conta): registra normalmente, mas sem Telegram/push; o webhook continua */
    const qz = await this.quietOf(uid), paused = quietNow(qz, now);
    const chat =
      prm.tg === false || paused ? null : await this.tg.chatOf(uid).catch(() => null);
    /* Telegram: nome do alerta (quando tem) e a mensagem embaixo, como o cartão do app */
    const pr = (r.rule.params ?? {}) as { name?: string; title?: string; tz?: string };
    const nm = pr.name || (r.rule.kind === 'pine' ? pr.title : undefined);
    /* ⏰ = o despertador dos cartões de alerta do app; título em negrito */
    const bell = '⏰ ';
    /* horário do disparo com segundos, no fuso do aparelho que criou o alerta (padrão: Brasília):
       "Nome do alerta (13:42:05)" na 1ª linha e a mensagem embaixo */
    const hora = clockOf(now, pr.tz);
    /* "⏰ <b>Nome</b> (13:42:05)": só o nome em negrito */
    const head = `${bell}<b>${escHtml(nm && nm !== text ? nm : tr(await langOf(uid), 'alertDefault'))}</b> (${hora})`;
    const ok = chat ? await this.tg.send(chat, `${head}\n${escHtml(text)}`, true) : false;
    /* chave do disparo no registro (a mesma do app e do stream): a notificação do Android leva a chave e uma assinatura
       para o botão "Marcar como lido" funcionar com o app fechado */
    const evText = text.slice(0, 500), rkey = 'c' + now + evText;
    const nPush =
      prm.push === false || paused
        ? 0
        : await this.push.sendToUser(uid, `${nm && nm !== text ? nm : 'TradingMiu'} (${hora})`, text, undefined,
            (r.rule.params as { snd?: { s: string; on: boolean; r: number } }).snd,
            this.reads ? { k: rkey, u: uid, s: this.reads.sign(uid, rkey) } : undefined).catch(() => 0);
    /* webhook escolhido no alerta: POST com a mensagem (marcadores do TradingView preenchidos) */
    let hookOk = false, hookErr = '';
    const hk = (r.rule.params as { hook?: { url?: string; msg?: string } }).hook;
    if (hk && typeof hk.url === 'string' && hk.url ) {
      const sp = r.rule.params as { symbol?: string; tf?: string; feed?: unknown };
      const full = String(sp.symbol ?? ''), parts = full.split(':');
      const f = full ? feedOf(full, sp.feed) : null;
      const body = fillHook(typeof hk.msg === 'string' && hk.msg ? hk.msg.slice(0, 4000) : '{{message}}', {
        ticker: parts.pop() ?? '', exchange: parts.pop() ?? '', close: f ? this.market.lastClose(f) : NaN,
        interval: String(sp.tf ?? ''), message: text, name: nm, now,
      });
      const res = await sendHook(hk.url, body).catch((e) => ({ ok: false, status: 0, err: String(e) }));
      hookOk = res.ok;
      if (!res.ok) hookErr = (res.err ?? 'HTTP ' + res.status).replace(/[,;]/g, ' ').slice(0, 50);
      if (!res.ok) void this.setProblem(r.rule, `webhook: ${res.err ?? 'resposta ' + res.status}`);
      else if (r.rule.problem && r.rule.problem.startsWith('webhook:')) void this.setProblem(r.rule, null);
    }
    /* "webhook!motivo" = webhook configurado que falhou (o registro do app mostra o motivo) */
    const via = [ok ? 'telegram' : '', nPush ? 'push' : '', hookOk ? 'webhook' : hookErr ? 'webhook!' + hookErr : '']
      .filter(Boolean)
      .join(',');
    this.lastFireAt = now;
    this.lastFireVia = via || 'nenhum canal';
    const sentCol = via.slice(0, 100);
    await this.events
      .insert({
        userId: uid,
        ruleId: r.rule.id,
        text: evText,
        sent: sentCol,
        ...eventInfo(r.rule.params),
        /* o mesmo horário do stream e do push: a chave do "lido" ("c" + ms + texto) bate em todos os aparelhos */
        createdAt: new Date(now),
      })
      .catch((e) => this.log.warn(`registro: ${e.message}`));
    /* tempo real para os apps abertos (Windows, site): GET /alerts/stream recebe pelo Redis */
    await this.redis
      .publish('alerts:ev', JSON.stringify({ u: uid, t: new Date(now).toISOString(), text: evText, cid: r.rule.cid }))
      .catch(() => undefined);
    await this.rules
      .query('UPDATE alert_rules SET last_fired_at = $1 WHERE id = $2', [
        r.rule.lastFiredAt,
        r.rule.id,
      ])
      .catch(() => undefined);
  }

  /** grava o estado das regras que mudaram (a cada 10 s e ao desligar) */
  private idleAt = Date.now();
  /** grava o estado das regras em lotes; `all` = também os que podem esperar (1× por minuto e ao desligar) */
  async flush(all = Date.now() - this.idleAt >= 60000) {
    if (all) this.idleAt = Date.now();
    const ids: string[] = [], sts: string[] = [];
    for (const r of this.rt.values()) {
      if (r.rule.userId === CANARY) continue;
      if (!r.dirty && !(all && r.idle)) continue;
      r.dirty = r.idle = false;
      ids.push(r.rule.id);
      sts.push(JSON.stringify(r.rule.state, (_k, v) => (typeof v === 'number' && !isFinite(v) ? null : v)) ?? 'null');
    }
    const put = (a: string[], b: string[]) => this.rules.query(
      'UPDATE alert_rules a SET state = v.s::jsonb FROM unnest($1::uuid[], $2::text[]) AS v(id, s) WHERE a.id = v.id', [a, b]);
    for (let i = 0; i < ids.length; i += 500) {
      const a = ids.slice(i, i + 500), b = sts.slice(i, i + 500);
      try { await put(a, b); } catch {
        /* um estado inválido não pode impedir os outros do lote */
        for (let k = 0; k < a.length; k++) await put([a[k]], [b[k]]).catch((e) => this.log.warn(`estado: ${e.message}`));
      }
    }
  }
}
