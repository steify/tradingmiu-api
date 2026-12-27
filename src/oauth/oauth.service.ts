import { tr, trPt } from '../common/i18n';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { REDIS } from '../common/redis.provider';
import { User, UserIdentity } from '../entities';
import { Provider } from '../entities/user-identity.entity';
import { AuthService, Tokens } from '../auth/auth.service';
import {
  type AppKind,
  type LinkProvider,
  type PublicIdentity,
  classifyState,
  clientStartFields,
  isAppKind,
  isRecord,
  isLinkProvider,
  isPasswordConfigured,
  isUniqueViolation,
  linkCodePayload,
  parseJson,
  parseUserId,
  planLink,
  planUnlink,
  readExchange,
  splitIdentities,
} from './policy';
import { Fetch, Profile, authorizeUrl, safeAvatar, enabledProviders, fetchProfile, publicUrl, sha256b64url, telegramCheck } from './providers';

export type { AppKind };
export interface StartOpts { app: AppKind; cc: string; port?: number; page?: string }
interface PendingState extends StartOpts { p: Provider; pv: string; purpose?: 'login' | 'link'; userId?: string }

const STATE_TTL = 600, CODE_TTL = 120;
const rnd = () => randomBytes(32).toString('base64url');
export const PROVIDERS: Provider[] = ['google', 'microsoft', 'facebook', 'apple', 'github', 'telegram', 'x'];

@Injectable()
export class OAuthService {
  /** trocável nos testes */
  fetcher: Fetch = (...a) => fetch(...a);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(UserIdentity) private readonly ids: Repository<UserIdentity>,
    private readonly auth: AuthService,
  ) {}

  providers() { return enabledProviders(); }

  assertProvider(p: string): Provider {
    if (!PROVIDERS.includes(p as Provider) || !enabledProviders().includes(p as Provider)) throw new BadRequestException('Provedor indisponível');
    return p as Provider;
  }

  /** Valida os parâmetros de início vindos do app. `cc` = desafio PKCE do app (sha256 base64url do segredo que ele guarda). */
  parseStart(q: Record<string, string>): StartOpts {
    const c = clientStartFields(q);
    if (!isAppKind(c.app)) throw new BadRequestException('app inválido');
    if (!/^[A-Za-z0-9_-]{43}$/.test(c.cc)) throw new BadRequestException('cc inválido');
    const o: StartOpts = { app: c.app, cc: c.cc, page: c.page === 'm' ? 'm' : undefined };
    if (c.app === 'desktop') {
      const port = Number(c.port);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new BadRequestException('porta inválida');
      o.port = port;
    }
    return o;
  }

  /** Provedor com credenciais configuradas. Sem credencial, o vínculo nem começa. */
  assertLinkProvider(p: string): LinkProvider {
    if (!isLinkProvider(p) || !enabledProviders().includes(p)) throw new BadRequestException('Provedor indisponível');
    return p;
  }

  /** Desvincular continua valendo se a credencial do provedor saiu do ambiente. */
  assertUnlinkProvider(p: string): LinkProvider {
    if (!isLinkProvider(p)) throw new BadRequestException('Provedor indisponível');
    return p;
  }

  /** Guarda o estado e devolve [state, url do provedor]. `initiator` só vem do JWT, no vínculo. */
  async start(p: Provider, o: StartOpts, initiator?: string): Promise<{ state: string; url: string | null }> {
    const state = rnd(), pv = rnd();
    let st: PendingState;
    if (initiator !== undefined) {
      const userId = parseUserId(initiator);
      if (!userId) throw new BadRequestException('Login expirado, tente de novo');
      st = { ...o, p, pv, purpose: 'link', userId };
    } else st = { ...o, p, pv, purpose: 'login' };
    await this.redis.set(`oauth:st:${state}`, JSON.stringify(st), 'EX', STATE_TTL);
    return { state, url: p === 'telegram' ? null : authorizeUrl(p, state, sha256b64url(pv)) };
  }

  async assertTelegramLinkState(state: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(state)) throw new BadRequestException('state inválido');
    const pending = parseJson(await this.redis.get(`oauth:st:${state}`));
    if (!isRecord(pending) || pending.p !== 'telegram' || pending.purpose !== 'link' || !parseUserId(pending.userId)) {
      throw new BadRequestException('Login expirado, tente de novo');
    }
  }

  async takeState(state: string | undefined, p: Provider): Promise<PendingState> {
    if (!state || !/^[A-Za-z0-9_-]{20,100}$/.test(state)) throw new BadRequestException('state inválido');
    const raw = await this.redis.getdel(`oauth:st:${state}`);
    const st = raw ? (JSON.parse(raw) as PendingState) : null;
    if (!st || st.p !== p) throw new BadRequestException('Login expirado, tente de novo');
    return st;
  }

  /** Conclui o callback: perfil → usuário (login) ou identidade da sessão (vínculo) → código de uso único. */
  async finish(p: Provider, st: PendingState, q: Record<string, string>): Promise<string> {
    const mode = classifyState(st);
    if (mode.kind === 'reject') throw new BadRequestException('Login expirado, tente de novo');
    const prof: Profile = p === 'telegram' ? telegramCheck(q) : await fetchProfile(p, q.code, st.pv, q, this.fetcher);
    if (!prof.subject || prof.subject === 'undefined') throw new Error('perfil sem id');
    if (mode.kind === 'link') {
      if (!isLinkProvider(p)) throw new BadRequestException('Provedor indisponível');
      await this.attachIdentity(mode.userId, p, prof);
      await this.saveAvatar(mode.userId, p, prof);
      const code = rnd();
      await this.redis.set(`oauth:code:${code}`, JSON.stringify(linkCodePayload(mode.userId, st.cc, p)), 'EX', CODE_TTL);
      return code;
    }
    const user = await this.resolveUser(p, prof);
    await this.saveAvatar(user.id, p, prof);
    const code = rnd();
    await this.redis.set(`oauth:code:${code}`, JSON.stringify({ uid: user.id, cc: st.cc }), 'EX', CODE_TTL);
    return code;
  }

  /** Liga o subject desta prova OAuth à conta que iniciou. Não procura usuário por email e não muda user_id. */
  async attachIdentity(userId: string, p: LinkProvider, prof: Profile): Promise<void> {
    const email = prof.email ? prof.email.trim().toLowerCase().slice(0, 254) : null;
    const username = prof.username ? prof.username.slice(0, 255) : null;
    try {
      await this.ids.manager.transaction(async (tx) => {
        const user = await tx.getRepository(User).createQueryBuilder('u').setLock('pessimistic_write').where('u.id = :id', { id: userId }).getOne();
        if (!user || user.disabled) throw new ForbiddenException('Conta desativada');
        const existing = await tx.getRepository(UserIdentity).createQueryBuilder('i').setLock('pessimistic_write')
          .where('i.provider = :p AND i.subject = :subject', { p, subject: prof.subject }).getOne();
        const plan = planLink({ initiatorId: userId, existing: existing ? { id: existing.id, userId: existing.userId } : null });
        if (plan.kind === 'conflict') throw new ConflictException('Esta conta já está ligada a outro usuário');
        const repo = tx.getRepository(UserIdentity);
        if (plan.kind === 'refresh') {
          await repo.update({ id: plan.id, userId }, { email, username, lastLoginAt: new Date() });
          return;
        }
        await repo.insert({ userId, provider: p, subject: prof.subject, email, username, lastLoginAt: new Date() });
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('Esta conta já está ligada a outro usuário');
      throw e;
    }
  }

  /** Guarda a foto do provedor se a conta não tem foto ou se ela veio do mesmo provedor (atualiza). */
  async saveAvatar(userId: string, p: Provider, prof: Profile): Promise<void> {
    const url = safeAvatar(prof.avatarUrl);
    if (!url) return;
    try {
      await this.users.createQueryBuilder().update(User).set({ avatarUrl: url, avatarProvider: p })
        .where('id = :id AND (avatar_provider IS NULL OR avatar_provider = :p)', { id: userId, p }).execute();
    } catch { /* foto é opcional */ }
  }

  async listIdentities(userId: string): Promise<{ identities: PublicIdentity[]; extraLogins: number }> {
    const rows = await this.ids.find({ where: { userId }, order: { provider: 'ASC', createdAt: 'ASC' } });
    return splitIdentities(rows);
  }

  /** Tira Google, GitHub ou Telegram desta conta se sobrar outra forma de entrar. */
  async unlinkIdentity(userId: string, provider: LinkProvider): Promise<void> {
    await this.ids.manager.transaction(async (tx) => {
      const user = await tx.getRepository(User).createQueryBuilder('u').addSelect('u.passwordHash').setLock('pessimistic_write').where('u.id = :id', { id: userId }).getOne();
      if (!user || user.disabled) throw new UnauthorizedException();
      const idents = await tx.getRepository(UserIdentity).createQueryBuilder('i').setLock('pessimistic_write').where('i.userId = :userId', { userId }).getMany();
      const plan = planUnlink({ hasPassword: isPasswordConfigured(user.passwordHash), providers: idents.map((i) => i.provider), remove: provider });
      if (plan.kind === 'missing') throw new NotFoundException('Conta não ligada');
      if (plan.kind === 'last_method') throw new ConflictException('Mantenha pelo menos um jeito de entrar (senha ou outra conta ligada)');
      await tx.getRepository(UserIdentity).delete({ userId, provider });
    });
  }

  async resolveUser(p: Provider, prof: Profile): Promise<User> {
    const email = prof.email ? prof.email.trim().toLowerCase() : null;
    let ident = await this.ids.findOne({ where: { provider: p, subject: prof.subject } });
    let user: User | null = null;
    if (ident) user = await this.users.findOne({ where: { id: ident.userId } });
    if (!user) {
      // email verificado pelo provedor: vincula à conta que já usa esse email
      // só vincula a contas sem senha: o cadastro por senha não confirma o email, então vincular a uma conta
      // com senha deixaria quem criou essa conta (talvez um atacante) dentro da conta da vítima (pre-hijack)
      if (email && prof.emailVerified) {
        const existing = await this.users.createQueryBuilder('u').addSelect('u.passwordHash').where('u.email = :email', { email }).getOne();
        if (existing && !existing.passwordHash) user = existing;
      }
      if (!user) {
        const free = email && prof.emailVerified && !(await this.users.exists({ where: { email } }));
        user = await this.users.save(this.users.create({ email: free ? email : null, passwordHash: null, role: 'user', displayName: (prof.name || prof.username || '').slice(0, 120) || null }));
      }
      if (ident) await this.ids.update(ident.id, { userId: user.id });
      else ident = await this.ids.save(this.ids.create({ userId: user.id, provider: p, subject: prof.subject, email, username: prof.username, lastLoginAt: null }));
    }
    if (user.disabled) throw new ForbiddenException('Conta desativada');
    await this.ids.update(ident!.id, { lastLoginAt: new Date(), email, username: prof.username });
    if (!user.displayName && (prof.name || prof.username)) {
      user.displayName = (prof.name || prof.username)!.slice(0, 120);
      await this.users.update(user.id, { displayName: user.displayName });
    }
    return user;
  }

  /** App troca o código + segredo PKCE pelos tokens da mesma conta. `linked` só no vínculo. */
  async exchange(code: string, verifier: string): Promise<Tokens & { linked?: LinkProvider }> {
    const raw = await this.redis.getdel(`oauth:code:${code}`);
    const c = readExchange(parseJson(raw));
    if (!c || sha256b64url(verifier) !== c.cc) throw new UnauthorizedException('Código inválido ou expirado');
    const user = await this.users.findOne({ where: { id: c.uid } });
    if (!user || user.disabled || user.id !== c.uid) throw new UnauthorizedException();
    const tokens = await this.auth.login(user);
    return c.link ? { ...tokens, linked: c.link } : tokens;
  }

  /** Para onde o navegador volta depois do login (com código ou erro). */
  returnTarget(o: StartOpts, r: { code?: string; error?: string }, lang?: string | null): { redirect?: string; html?: string } {
    const qs = r.code ? `code=${encodeURIComponent(r.code)}` : `error=${encodeURIComponent(r.error || 'erro')}`;
    if (o.app === 'web') return { redirect: `${publicUrl()}/${o.page === 'm' ? 'm.html' : ''}#tm${r.code ? 'code' : 'err'}=${encodeURIComponent(r.code || r.error || 'erro')}` };
    if (o.app === 'desktop') return { redirect: `http://127.0.0.1:${o.port}/cb?${qs}` };
    const link = `tradingmiu://auth?${qs}`;
    return { html: page(r.code ? tr(lang, 'oDone') : tr(lang, 'oFail'), r.code ? tr(lang, 'oBack') : esc(trPt(lang, r.error || '')), `<a class="b" href="${esc(link)}">${esc(tr(lang, 'oOpen'))}</a><script>location.href=${JSON.stringify(link)}</script>`) };
  }

  telegramPage(state: string, linking = false, lang?: string | null): string {
    const bot = (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '').trim();
    const cb = `${publicUrl()}/api/auth/oauth/telegram/callback?state=${encodeURIComponent(state)}`;
    return page(linking ? tr(lang, 'oTgLink') : tr(lang, 'oTgLogin'), linking ? tr(lang, 'oTgConfirmLink') : tr(lang, 'oTgTap'),
      `<script async src="https://telegram.org/js/telegram-widget.js?22" data-telegram-login="${esc(bot)}" data-size="large" data-radius="8" data-auth-url="${esc(cb)}" data-request-access="write"></script>`);
  }
}

export const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export function page(title: string, sub: string, body: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · TradingMiu</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000;color:#d1d4dc;font:15px -apple-system,Segoe UI,Roboto,sans-serif}main{text-align:center;padding:24px;max-width:360px}h1{font-size:20px;margin:0 0 8px}p{color:#868c98;margin:0 0 20px}.b{display:inline-block;background:#2962ff;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px}</style></head>
<body><main><h1>${esc(title)}</h1><p>${sub}</p>${body}</main></body></html>`;
}
