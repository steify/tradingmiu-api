import { tr } from '../common/i18n';
import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards';
import { User } from '../entities';
import { TelegramService } from './telegram.service';

const same = (a: string, b: string) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

@Controller('telegram')
export class TelegramController {
  private log = new Logger('TelegramWebhook');
  constructor(private readonly tg: TelegramService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  status(@Req() req: Request & { user: User }) {
    return this.tg.status(req.user.id);
  }

  /** devolve o link t.me/<bot>?start=<código> (vale 15 min, uso único) */
  @Post('link')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  async link(@Req() req: Request & { user: User }) {
    if (!this.tg.enabled())
      throw new ServiceUnavailableException(
        'Telegram não configurado no servidor',
      );
    await Promise.resolve().then(() => this.tg.ensureWebhook()).catch(() => undefined);   /* sem webhook o "Iniciar" não chega aqui: corrige antes */
    return this.tg.createLink(req.user.id);
  }

  @Delete()
  @UseGuards(JwtAuthGuard)
  unlink(@Req() req: Request & { user: User }) {
    return this.tg.unlink(req.user.id);
  }

  @Post('test')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  async test(@Req() req: Request & { user: User }) {
    const chat = await this.tg.chatOf(req.user.id);
    if (!chat) return { ok: false, error: 'Telegram não conectado' };
    return {
      ok: await this.tg.send(
        chat,
        tr(req.user.lang, 'tgTest'),
      ),
    };
  }

  /**
   * Chamado pelo Telegram (setWebhook com secret_token). Sem o segredo certo no cabeçalho, recusa.
   * Responde 200 sempre que o segredo confere, para o Telegram não repetir a mesma mensagem.
   */
  @Post('webhook')
  @HttpCode(200)
  async webhook(
    @Headers('x-telegram-bot-api-secret-token') secret: string | undefined,
    @Body() body: unknown,
  ) {
    const want = (process.env.TELEGRAM_WEBHOOK_SECRET ?? '').trim();
    if (!want || !secret || !same(secret, want)) throw new ForbiddenException();
    try {
      await this.tg.handleUpdate(body);
    } catch (e: any) {
      this.log.warn(`update: ${e.message}`);
    }
    return { ok: true };
  }
}
