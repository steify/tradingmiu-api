import { BadRequestException, Body, Controller, HttpCode, HttpException, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Request } from 'express';
import { Repository } from 'typeorm';
import { JwtAuthGuard } from '../auth/guards';
import { TelegramLink, User } from '../entities';
import { TelegramService, escHtml } from '../telegram/telegram.service';

const KINDS: Record<string, string> = { bug: '🐞 Problema', ideia: '💡 Ideia / melhoria', msg: '✉️ Mensagem' };

/**
 * "Sobre › Feedback" do app: a mensagem chega no Telegram dos administradores da Steify (contas admin com o
 * @TradingMiuBot ligado). Só com login, até 5 por hora por conta. O e-mail de quem mandou vai junto, para a resposta.
 */
@Controller('feedback')
@UseGuards(JwtAuthGuard)
export class FeedbackController {
  private sent = new Map<string, number[]>();
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(TelegramLink) private readonly links: Repository<TelegramLink>,
    private readonly tg: TelegramService,
  ) {}

  @Post()
  @HttpCode(200)
  async send(@Req() req: Request & { user: User }, @Body() b: { kind?: string; text?: string; ver?: string; plat?: string }) {
    const text = String(b?.text ?? '').trim().slice(0, 3000);
    if (text.length < 3) throw new BadRequestException('mensagem vazia');
    const kind = KINDS[String(b?.kind)] ? String(b.kind) : 'msg';
    const now = Date.now(), L = (this.sent.get(req.user.id) ?? []).filter((t) => now - t < 3600e3);
    if (L.length >= 5) throw new HttpException('muitas mensagens; tente mais tarde', HttpStatus.TOO_MANY_REQUESTS);
    const admins = await this.users.find({ where: { role: 'admin' } as never, select: { id: true } });
    const chats = admins.length ? await this.links.find({ where: admins.map((a) => ({ userId: a.id })) }) : [];
    if (!chats.length) return { ok: false, reason: 'sem destino' };
    L.push(now); this.sent.set(req.user.id, L);
    const who = req.user.email || req.user.displayName || req.user.id;
    const msg = `<b>TradingMiu — ${escHtml(KINDS[kind])}</b>\n` +
      `De: ${escHtml(String(who))}\n` +
      `App: ${escHtml(String(b?.ver ?? '').slice(0, 20))} ${escHtml(String(b?.plat ?? '').slice(0, 20))}\n\n` + escHtml(text);
    const ok = await Promise.all(chats.map((c) => this.tg.send(c.chatId, msg, true)));
    return { ok: ok.some(Boolean) };
  }
}
