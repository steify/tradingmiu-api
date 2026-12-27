import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Logger, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Request } from 'express';
import { Repository } from 'typeorm';
import { buildAccount } from './summary';
import { toPublic } from '../auth/auth.service';
import { JwtAuthGuard } from '../auth/guards';
import { AlertEvent, AlertRule, User, UserState } from '../entities';
import { AlertEngine } from '../alerts/engine.service';
import { isPasswordConfigured } from '../oauth/policy';
import { OAuthService } from '../oauth/oauth.service';
import { Billing } from '../plans/billing';

@Controller('account')
@UseGuards(JwtAuthGuard)
export class AccountController {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(UserState) private readonly states: Repository<UserState>,
    @InjectRepository(AlertRule) private readonly rules: Repository<AlertRule>,
    private readonly oauth: OAuthService,
    @InjectRepository(AlertEvent) private readonly events: Repository<AlertEvent>,
    private readonly engine: AlertEngine,
    private readonly billing: Billing,
  ) {}

  /** excluir a conta (Configurações › Perfil): apaga o usuário e, em cascata, layouts, alertas, aparelhos, Telegram e
   *  sessões; o registro de disparos sai junto. Confirmação: digitar o e-mail da conta (ou EXCLUIR, se a conta não tem e-mail). */
  @Delete()
  @HttpCode(204)
  async remove(@Req() req: Request & { user: User }, @Body() body: { confirm?: string }) {
    const u = req.user, want = (u.email ?? 'EXCLUIR').trim().toLowerCase();
    if (String(body?.confirm ?? '').trim().toLowerCase() !== want) throw new BadRequestException('confirmação não confere');
    /* primeiro a cobrança: sem a conta, a pessoa não teria como cancelar pelo app */
    try { await this.billing.cancelAll(u); }
    catch (e) {
      new Logger('Account').error(`excluir conta ${u.id}: ${(e as Error)?.message}`);
      throw new ServiceUnavailableException('Não foi possível cancelar a assinatura agora. A conta não foi excluída: tente de novo em alguns minutos.');
    }
    await this.events.delete({ userId: u.id });
    await this.users.delete({ id: u.id });
    await this.engine.reloadUser(u.id).catch(() => undefined);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async show(@Req() req: Request & { user: User }) {
    const userId = req.user.id;
    const full = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.id = :id', { id: userId })
      .getOne();
    const state = await this.states.findOne({ where: { userId } });
    const alerts = await this.rules.count({ where: { userId } });
    const links = await this.oauth.listIdentities(userId);
    return buildAccount({
      user: toPublic(req.user),
      hasPassword: isPasswordConfigured(full?.passwordHash),
      state: state ? { data: state.data, version: state.version, updatedAt: state.updatedAt } : null,
      alerts,
      identities: links.identities,
      extraLogins: links.extraLogins,
    });
  }
}
