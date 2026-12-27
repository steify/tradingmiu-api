import { langOf, tr } from '../common/i18n';
import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { REDIS } from '../common/redis.provider';
import { TelegramLink } from '../entities';
import { publicUrl } from '../oauth/providers';

const env = (k: string) => (process.env[k] ?? '').trim();
const LINK_TTL = 900; // 15 min para tocar em "Iniciar" no Telegram

/**
 * @TradingMiuBot: liga a conversa do Telegram à conta e envia os alertas.
 * Ligar: o app pede POST /telegram/link → abre t.me/<bot>?start=<código>; o usuário toca em "Iniciar";
 * o Telegram chama o webhook com "/start <código>" e a conversa fica ligada à conta.
 * O token do bot fica só no .env do servidor.
 */
@Injectable()
export class TelegramService implements OnApplicationBootstrap {
  private log = new Logger('Telegram');
  /** trocável nos testes */
  fetcher: typeof fetch = (...a) => fetch(...a);
  private queue: Array<() => Promise<void>> = [];
  private running = false;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @InjectRepository(TelegramLink)
    private readonly links: Repository<TelegramLink>,
  ) {}

  /** endereço do webhook que este servidor atende */
  webhookUrl() {
    return publicUrl() + '/api/telegram/webhook';
  }
  private hook: { at: number; v: any } | null = null;
  private async call(method: string, body?: unknown): Promise<any> {
    const token = env('TELEGRAM_BOT_TOKEN');
    const r = await this.fetcher(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!j?.ok) throw new Error(`${method}: ${j?.description ?? r.status}`);
    return j.result;
  }
  /**
   * Situação do webhook no Telegram (sem o token: só se está apontado para cá e o último erro).
   * Sem webhook, o "/start" do link não chega ao servidor e a conta não liga.
   */
  async webhookStatus(fresh = false) {
    if (!this.enabled()) return { ok: false, problem: 'bot não configurado' };
    if (!fresh && this.hook && Date.now() - this.hook.at < 60000) return this.hook.v;
    let v: any;
    try {
      const i = await this.call('getWebhookInfo');
      const url = String(i?.url ?? '');
      const lastErr = i?.last_error_message ? String(i.last_error_message).slice(0, 200) : null;
      const recent = lastErr && i?.last_error_date && Date.now() / 1000 - Number(i.last_error_date) < 3600;
      v = {
        ok: url === this.webhookUrl() && !!env('TELEGRAM_WEBHOOK_SECRET') && !recent,
        pointsHere: url === this.webhookUrl(),
        secret: !!env('TELEGRAM_WEBHOOK_SECRET'),
        pending: Number(i?.pending_update_count) || 0,
        lastError: lastErr,
        lastErrorAt: i?.last_error_date ? new Date(Number(i.last_error_date) * 1000).toISOString() : null,
      };
      v.problem = !url ? 'webhook não registrado no Telegram'
        : !v.pointsHere ? 'webhook aponta para outro endereço'
        : !v.secret ? 'TELEGRAM_WEBHOOK_SECRET vazio no servidor'
        : recent ? 'o Telegram não consegue entregar: ' + lastErr
        : null;
    } catch (e: any) {
      v = { ok: false, problem: String(e.message).replace(/bot\d+:[\w-]+/g, 'bot***') };
    }
    this.hook = { at: Date.now(), v };
    return v;
  }
  /** registra (ou corrige) o webhook com o segredo do .env: dispensa o setWebhook manual */
  async ensureWebhook() {
    const secret = env('TELEGRAM_WEBHOOK_SECRET');
    if (!this.enabled() || !secret) return this.webhookStatus(true);
    const st = await this.webhookStatus(true);
    if (st.ok) return st;
    if (st.problem && /não registrado|outro endereço|não consegue entregar/.test(st.problem)) {
      try {
        await this.call('setWebhook', {
          url: this.webhookUrl(),
          secret_token: secret,
          allowed_updates: ['message'],
          drop_pending_updates: false,
        });
        this.log.log(`webhook do Telegram registrado em ${this.webhookUrl()}`);
      } catch (e: any) {
        this.log.warn(`setWebhook falhou: ${String(e.message).replace(/bot\d+:[\w-]+/g, 'bot***')}`);
      }
    }
    return this.webhookStatus(true);
  }
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => {
      this.ensureWebhook()
        .then((s) => { if (s?.problem) this.log.warn(`Telegram: ${s.problem}`); })
        .catch(() => undefined);
    }, 3000);
  }

  enabled() {
    return !!(env('TELEGRAM_BOT_TOKEN') && env('TELEGRAM_BOT_USERNAME'));
  }
  bot() {
    return env('TELEGRAM_BOT_USERNAME').replace(/^@/, '');
  }

  async createLink(userId: string) {
    const code = randomBytes(18).toString('base64url'); // 24 caracteres [A-Za-z0-9_-] (limite do Telegram: 64)
    await this.redis.set(`tg:link:${code}`, userId, 'EX', LINK_TTL);
    return {
      url: `https://t.me/${this.bot()}?start=${code}`,
      bot: this.bot(),
      expiresIn: LINK_TTL,
    };
  }
  async status(userId: string) {
    const l = await this.links.findOne({ where: { userId } });
    return {
      enabled: this.enabled(),
      bot: this.bot() || null,
      linked: !!l,
      username: l?.username ?? null,
      firstName: l?.firstName ?? null,
      linkedAt: l?.linkedAt ?? null,
      /* sem conta ligada: diz se o Telegram consegue entregar o "Iniciar" ao servidor */
      webhook: l ? undefined : await this.webhookStatus().then((w) => ({ ok: !!w.ok, problem: w.problem ?? null })).catch(() => undefined),
    };
  }
  async unlink(userId: string) {
    const l = await this.links.findOne({ where: { userId } });
    if (!l) return { ok: true };
    await this.links.delete({ userId });
    await this.send(
      l.chatId,
      tr(await langOf(userId), 'tgUnlinked'),
    ).catch(() => undefined);
    return { ok: true };
  }
  async chatOf(userId: string) {
    return (await this.links.findOne({ where: { userId } }))?.chatId ?? null;
  }

  /** webhook do bot (POST /telegram/webhook) */
  async handleUpdate(u: any) {
    const msg = u?.message;
    const chat = msg?.chat;
    const text: string = String(msg?.text ?? '').trim();
    if (!chat || chat.type !== 'private' || !text) return;
    const chatId = String(chat.id),
      from = msg.from ?? {};
    const [cmd, arg] = text.split(/\s+/, 2);
    /* idioma: o da conta ligada (o do app); sem conta, o do Telegram da pessoa */
    const tl = from.language_code ? String(from.language_code) : null;
    if (cmd === '/start' && arg) {
      const userId = await this.redis.getdel(`tg:link:${arg}`);
      if (!userId) {
        await this.send(
          chatId,
          tr(tl, 'tgExpired'),
        );
        return;
      }
      await this.links.delete({ chatId }); // esta conversa estava ligada a outra conta: troca
      await this.links.upsert(
        {
          userId,
          chatId,
          username: from.username ? String(from.username).slice(0, 64) : null,
          firstName: from.first_name
            ? String(from.first_name).slice(0, 128)
            : null,
        },
        ['userId'],
      );
      await this.send(
        chatId,
        tr((await langOf(userId)) ?? tl, 'tgLinked'),
      );
      return;
    }
    if (cmd === '/stop') {
      const ln = await this.links.findOne({ where: { chatId } });
      const sl = (ln ? await langOf(ln.userId) : null) ?? tl;
      const r = await this.links.delete({ chatId });
      await this.send(
        chatId,
        r.affected
          ? tr(sl, 'tgStopped')
          : tr(sl, 'tgNotLinked'),
      );
      return;
    }
    if (cmd === '/status') {
      const l = await this.links.findOne({ where: { chatId } });
      await this.send(
        chatId,
        l
          ? tr((await langOf(l.userId)) ?? tl, 'tgStatus', l.linkedAt.toISOString().slice(0, 10))
          : tr(tl, 'tgNotLinkedHow'),
      );
      return;
    }
    await this.send(
      chatId,
      tr(tl, 'tgHello'),
    );
  }

  /** envia uma mensagem (fila única, ~20 por segundo, respeitando o "retry_after" do Telegram) */
  /** html = true: o texto já vem em HTML do Telegram (<b>…</b>), com o resto escapado por quem chama (escHtml) */
  send(chatId: string, text: string, html = false): Promise<boolean> {
    return new Promise((done) => {
      this.queue.push(async () => {
        done(await this.sendNow(chatId, text, 0, html));
      });
      if (!this.running) void this.pump();
    });
  }
  private async pump() {
    this.running = true;
    while (this.queue.length) {
      const job = this.queue.shift()!;
      await job();
      await new Promise((r) => setTimeout(r, 50));
    }
    this.running = false;
  }
  private async sendNow(
    chatId: string,
    text: string,
    tries = 0,
    html = false,
  ): Promise<boolean> {
    const token = env('TELEGRAM_BOT_TOKEN');
    if (!token) return false;
    try {
      const r = await this.fetcher(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text: text.slice(0, 4000),
            ...(html ? { parse_mode: 'HTML' } : {}),
            disable_web_page_preview: true,
          }),
        },
      );
      if (r.ok) return true;
      const j: any = await r.json().catch(() => ({}));
      if (r.status === 429 && tries < 3) {
        await new Promise((ok) =>
          setTimeout(ok, (Number(j?.parameters?.retry_after) || 1) * 1000),
        );
        return this.sendNow(chatId, text, tries + 1, html);
      }
      if (r.status === 403) {
        await this.links.delete({ chatId });
        this.log.warn(`chat ${chatId} bloqueou o bot: vínculo removido`);
      } else this.log.warn(`sendMessage ${r.status} ${j?.description ?? ''}`);
      return false;
    } catch (e: any) {
      this.log.warn(`sendMessage falhou: ${e.message}`);
      return false;
    }
  }
}

/** escapa texto para o modo HTML do Telegram */
export function escHtml(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
