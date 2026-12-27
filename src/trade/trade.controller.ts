import { tr } from '../common/i18n';
import { BadRequestException, Body, Controller, HttpCode, HttpException, HttpStatus, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Request } from 'express';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { JwtAuthGuard } from '../auth/guards';
import { REDIS } from '../common/redis.provider';
import { AlertEvent, User } from '../entities';
import { PushService } from '../push/push.service';
import { TelegramService, escHtml } from '../telegram/telegram.service';
import { TRADE_ICON, TradeEventIn, parseTradeEvent } from './trade-event';

function clock(ms: number, tz?: string): string {
  try { return new Date(ms).toLocaleTimeString('pt-BR', { timeZone: tz || 'America/Sao_Paulo', hour12: false }); }
  catch { return new Date(ms).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour12: false }); }
}

/**
 * POST /api/trade/event — o app que acompanha a corretora (com as chaves só no aparelho) avisa uma operação: o servidor manda
 * o Telegram (padrão), o push para os aparelhos da conta, grava no registro de alertas e repassa aos apps abertos.
 * O mesmo aviso vindo de dois aparelhos (mesma key) só sai uma vez. Até 60 avisos por minuto por conta.
 */
@Controller('trade')
@UseGuards(JwtAuthGuard)
export class TradeController {
  private rate = new Map<string, number[]>();
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @InjectRepository(AlertEvent) private readonly events: Repository<AlertEvent>,
    private readonly tg: TelegramService,
    private readonly push: PushService,
  ) {}

  @Post('event')
  @HttpCode(200)
  async event(@Req() req: Request & { user: User }, @Body() b: TradeEventIn & { tg?: boolean; push?: boolean }) {
    const ev = parseTradeEvent(b);
    if (!ev) throw new BadRequestException('aviso inválido');
    const uid = req.user.id, now = Date.now();
    const L = (this.rate.get(uid) ?? []).filter((t) => now - t < 60e3);
    if (L.length >= 60) throw new HttpException('muitos avisos', HttpStatus.TOO_MANY_REQUESTS);
    L.push(now); this.rate.set(uid, L);
    const fresh = await this.redis.set(`trade:ev:${uid}:${ev.key}`, '1', 'EX', 86400, 'NX').catch(() => 'OK');
    if (fresh !== 'OK') return { ok: true, dup: true };
    const icon = TRADE_ICON[ev.kind], hora = clock(now, b?.tz);
    const title = ev.title || tr((req as { user?: { lang?: string | null } }).user?.lang, 'tradeDefault');
    const chat = b?.tg === false ? null : await this.tg.chatOf(uid).catch(() => null);
    const tgOk = chat ? await this.tg.send(chat, `${icon} <b>${escHtml(title)}</b> (${hora})\n${escHtml(ev.text)}`, true).catch(() => false) : false;
    const snd = b?.snd && typeof b.snd === 'object' ? (b.snd as { s: string; on: boolean; r: number }) : undefined;
    const nPush = b?.push === false ? 0 : await this.push.sendToUser(uid, `${icon} ${title} (${hora})`, ev.text, undefined, snd).catch(() => 0);
    const text = `${title}: ${ev.text}`.slice(0, 500);
    const sent = [tgOk ? 'telegram' : '', nPush ? 'push' : '', 'trade:' + ev.kind].filter(Boolean).join(',');
    await this.events.insert({ userId: uid, ruleId: null, text, sent, createdAt: new Date(now) }).catch(() => undefined);
    await this.redis.publish('alerts:ev', JSON.stringify({ u: uid, t: new Date(now).toISOString(), text, cid: null, tk: ev.kind })).catch(() => undefined);
    return { ok: true, telegram: tgOk, push: nPush };
  }
}
