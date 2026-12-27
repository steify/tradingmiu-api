import { BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Logger, Post, Query, Req, Res, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Request, Response } from 'express';
import { Repository } from 'typeorm';
import { JwtAuthGuard } from '../auth/guards';
import { User } from '../entities';
import { effectivePlan, PLANS, PRICES, TRIAL_DAYS } from './plans';
import { Billing, Cur, Interval, PaidPlan } from './billing';
import { tr } from '../common/i18n';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

@Controller('plan')
export class PlansController {
  private log = new Logger('Plans');
  constructor(@InjectRepository(User) private readonly users: Repository<User>, private readonly billing: Billing) {}

  /** catálogo público (preços e limites) */
  @Get('catalog')
  @Header('Cache-Control', 'public, max-age=600')
  catalog() { return { plans: PLANS, prices: PRICES, trialDays: TRIAL_DAYS }; }

  /* ---------- Stripe ---------- */
  /** o app só mostra os botões de assinar quando a Stripe está configurada no servidor */
  @Get('billing')
  @Header('Cache-Control', 'no-store')
  billingInfo() { return { enabled: this.billing.enabled, currencies: ['usd', 'brl'], intervals: ['month', 'year'] }; }

  /** abre a página de pagamento (ou o Portal, para quem já assina) */
  @Post('checkout')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  async checkout(@Req() req: Request & { user: User }, @Body() b: Record<string, unknown>) {
    if (!this.billing.enabled) throw new ServiceUnavailableException(tr(req.user.lang || req.headers['accept-language'], 'bOff'));
    const plan = b?.plan === 'pro' || b?.plan === 'trader' ? (b.plan as PaidPlan) : null;
    const interval = b?.interval === 'year' ? 'year' : 'month' as Interval;
    const cur = b?.currency === 'brl' ? 'brl' : 'usd' as Cur;
    if (!plan) throw new BadRequestException('plan: pro | trader');
    const u = await this.users.findOne({ where: { id: req.user.id } });
    return this.billing.checkout(u!, plan, interval, cur, Number(b?.botLots) || 0, req.user.lang || String(req.headers['accept-language'] || ''));
  }

  /** Portal do cliente da Stripe: trocar de plano, cartão, faturas, cancelar */
  @Post('portal')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  async portal(@Req() req: Request & { user: User }) {
    if (!this.billing.enabled) throw new ServiceUnavailableException(tr(req.user.lang || req.headers['accept-language'], 'bOff'));
    const u = await this.users.findOne({ where: { id: req.user.id } });
    if (!u?.stripeCustomerId) throw new BadRequestException('Sem assinatura nesta conta');
    return this.billing.portal(u, req.user.lang || String(req.headers['accept-language'] || ''));
  }

  /** eventos da Stripe (corpo cru, assinatura conferida) */
  @Post('stripe/webhook')
  @HttpCode(200)
  async webhook(@Req() req: Request & { rawBody?: Buffer }, @Headers('stripe-signature') sig?: string) {
    try { return await this.billing.webhook(req.rawBody, sig); }
    catch (e: any) { this.log.warn(`webhook Stripe: ${e?.message ?? e}`); throw new BadRequestException('Webhook inválido'); }
  }

  /** página de volta do pagamento (o navegador mostra; o app atualiza o plano sozinho) */
  @Get('stripe/done')
  done(@Query('ok') ok: string, @Headers('accept-language') al: string | undefined, @Res() res: Response) {
    const msg = tr(al, ok === '1' ? 'bOk' : 'bCancel');
    res.set('Cache-Control', 'no-store').type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TradingMiu</title>
<body style="margin:0;font:16px system-ui,sans-serif;background:#0f1115;color:#e6e8ee;display:grid;place-items:center;min-height:100vh;text-align:center;padding:24px">
<div><div style="font-size:42px">${ok === '1' ? '✅' : '↩️'}</div><p style="max-width:420px;line-height:1.5">${esc(msg)}</p>
</div></body>`);
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'no-store')
  async mine(@Req() req: Request & { user: User }) {
    const u = await this.users.findOne({ where: { id: req.user.id } });
    return effectivePlan(u || req.user);
  }

  /** teste grátis: 60 dias com tudo do Trader, sem cartão, uma vez por conta */
  @Post('trial')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  async trial(@Req() req: Request & { user: User }) {
    const now = new Date(), ends = new Date(now.getTime() + TRIAL_DAYS * 864e5);
    const r = await this.users.createQueryBuilder().update(User)
      .set({ trialStartedAt: now, trialEndsAt: ends })
      .where('id = :id AND trial_started_at IS NULL', { id: req.user.id }).execute();
    if (!r.affected) throw new BadRequestException('O teste grátis já foi usado nesta conta');
    const u = await this.users.findOne({ where: { id: req.user.id } });
    return effectivePlan(u!);
  }
}
