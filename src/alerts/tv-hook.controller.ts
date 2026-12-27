import { Body, Controller, HttpCode, NotFoundException, Optional, Param, Post } from '@nestjs/common';
import { AlertEngine } from './engine.service';

/**
 * Webhook dos alertas do TradingView: no TradingView, em Notificações › Webhook URL, cola-se
 * https://<servidor>/api/alerts/tv/<código secreto da conta>. Cada disparo de lá entra na lista de comparação
 * (GET /alerts/compare, "Exportar comparação" no app) ao lado dos disparos do TradingMiu. Não avisa ninguém.
 * Sem login: quem prova a conta é o código secreto do endereço (24 bytes aleatórios; dá para trocar pelo app).
 */
@Controller('alerts/tv')
export class TvHookController {
  constructor(@Optional() private readonly engine?: AlertEngine) {}

  @Post(':tok')
  @HttpCode(200)
  async hook(@Param('tok') tok: string, @Body() body: unknown) {
    if (!this.engine || !(await this.engine.tvHook(tok, body))) throw new NotFoundException();
    return { ok: true };
  }
}
