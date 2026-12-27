import { Body, Controller, ForbiddenException, HttpCode, Post } from '@nestjs/common';
import { AlertReadService, READ_KEY } from './read.service';

/**
 * Ação "Marcar como lido" da notificação do Android: o aparelho não tem o login à mão quando o app está
 * fechado, então a notificação leva a conta (u), a chave do disparo (k) e uma assinatura (s) que só vale para esse disparo.
 * Só marca como lido — não lê nem muda mais nada.
 */
@Controller('alerts/read-push')
export class AlertReadPushController {
  constructor(private readonly reads: AlertReadService) {}

  @Post()
  @HttpCode(200)
  async mark(@Body() b: { u?: string; k?: string; s?: string }) {
    const u = typeof b?.u === 'string' && /^[0-9a-f-]{36}$/i.test(b.u) ? b.u : '';
    const k = typeof b?.k === 'string' && READ_KEY.test(b.k) ? b.k.slice(0, 520) : '';
    if (!u || !k || !this.reads.verify(u, k, String(b?.s ?? ''))) throw new ForbiddenException();
    await this.reads.mark(u, { key: k });
    return { ok: true };
  }
}
