import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Stripe from 'stripe';
import { Repository } from 'typeorm';
import { User } from '../entities';
import { PRICES } from './plans';

/* ======================================================================
   Cobrança pela Stripe — pronto para quando a chave entrar no .env do VPS.
   - STRIPE_SECRET_KEY (sk_live_… ou sk_test_…) liga tudo; sem ela o app não mostra os botões de assinar.
   - STRIPE_WEBHOOK_SECRET (whsec_…): assinatura do webhook POST /api/plan/stripe/webhook.
   - Produtos e preços são criados sozinhos na Stripe na primeira vez (chaves "lookup_key" tm_*),
     nos valores de plans.ts: Pro e Trader, mensal e anual (10 meses), em USD e BRL, e o lote de 10 robôs.
   - Assinatura e cancelamento ficam na página da Stripe (Checkout e Portal do cliente); o servidor só
     recebe os eventos e atualiza plano, validade e lotes de robôs da conta.
   ====================================================================== */
export type Cur = 'usd' | 'brl';
export type Interval = 'month' | 'year';
export type PaidPlan = 'pro' | 'trader';
type Item = 'pro' | 'trader' | 'botLot';
/** valor em centavos de cada item × intervalo × moeda (o anual vale PRICES.annualMonths meses) */
export function unitAmount(item: Item, interval: Interval, cur: Cur): number {
  const m = PRICES[item][cur] * (interval === 'year' ? PRICES.annualMonths : 1);
  return Math.round(m * 100);
}
export const lookupKey = (item: Item, interval: Interval, cur: Cur) => `tm_${item}_${interval}_${cur}`;
const NAMES: Record<Item, string> = { pro: 'TradingMiu Pro', trader: 'TradingMiu Trader', botLot: 'TradingMiu — lote de 10 robôs' };
/** dias de tolerância depois do fim do período pago (renovação atrasada no cartão) */
export const GRACE_DAYS = 3;
const ITEMS: Item[] = ['pro', 'trader', 'botLot'];
const MAX_LOOKUP_KEYS = 10;

function tradingMiuItem(price: Stripe.Price): Item | undefined {
  const key = price?.lookup_key ?? '';
  const item = /^tm_(pro|trader|botLot)_(?:month|year)_(?:brl|usd)$/.exec(key)?.[1] ?? price?.metadata?.tm_item;
  return ITEMS.find((value) => value === item);
}

export interface SubInfo { plan: PaidPlan | null; until: Date | null; botLots: number; status: string }
/** Lê a assinatura da Stripe → plano, validade (fim do período + tolerância) e lotes de robôs. */
export function subInfo(sub: Stripe.Subscription, now = Date.now()): SubInfo {
  const status = sub.status;
  let plan: PaidPlan | null = null, botLots = 0, end = 0;
  for (const it of sub.items?.data ?? []) {
    const item = tradingMiuItem(it.price);
    if (!item) continue;
    if (item === 'pro' || item === 'trader') plan = plan === 'trader' ? 'trader' : item;
    if (item === 'botLot') botLots += it.quantity ?? 0;
    const e = (it as any).current_period_end ?? (sub as any).current_period_end;
    if (e) end = Math.max(end, e * 1000);
  }
  const live = ['active', 'trialing', 'past_due'].includes(status);
  if (!live || !plan) return { plan: null, until: status === 'canceled' || status === 'incomplete_expired' ? new Date(now) : null, botLots: 0, status };
  return { plan, until: end ? new Date(end + GRACE_DAYS * 864e5) : null, botLots: plan === 'trader' ? botLots : 0, status };
}

@Injectable()
export class Billing {
  private log = new Logger('Billing');
  private client: Stripe | null = null;
  private prices: Promise<Map<string, string>> | null = null;
  constructor(@InjectRepository(User) private readonly users: Repository<User>) {}

  get enabled() { return !!process.env.STRIPE_SECRET_KEY?.trim(); }
  private stripe(): Stripe {
    const k = process.env.STRIPE_SECRET_KEY?.trim();
    if (!k) throw new Error('Pagamentos ainda não configurados');
    if (!this.client) this.client = new Stripe(k, { appInfo: { name: 'TradingMiu', url: 'https://tradingmiu.steify.com' } });
    return this.client;
  }
  /** usado nos testes */
  useClient(c: any) { this.client = c; this.prices = null; }
  private base() { return (process.env.PUBLIC_URL || 'https://tradingmiu.steify.com').trim().replace(/\/+$/, ''); }

  /** lookup_key → price id; cria produto/preço que faltar (uma vez) */
  priceIds(): Promise<Map<string, string>> {
    if (!this.prices) this.prices = this.loadPrices().catch((e) => { this.prices = null; throw e; });
    return this.prices;
  }
  private async loadPrices(): Promise<Map<string, string>> {
    const s = this.stripe(), want: string[] = [];
    for (const it of ITEMS) for (const iv of ['month', 'year'] as Interval[]) for (const c of ['usd', 'brl'] as Cur[]) want.push(lookupKey(it, iv, c));
    const map = new Map<string, string>();
    for (let i = 0; i < want.length; i += MAX_LOOKUP_KEYS) {
      const keys = want.slice(i, i + MAX_LOOKUP_KEYS);
      const found = await s.prices.list({ lookup_keys: keys, active: true, limit: 100 });
      for (const p of found.data) if (p.lookup_key) map.set(p.lookup_key, p.id);
    }
    if (map.size === want.length) return map;
    const prods = await s.products.search({ query: "metadata['tm_item']:'pro' OR metadata['tm_item']:'trader' OR metadata['tm_item']:'botLot'" }).catch(() => ({ data: [] as Stripe.Product[] }));
    for (const it of ITEMS) {
      let prod = prods.data.find((p) => p.metadata?.tm_item === it && p.active);
      for (const iv of ['month', 'year'] as Interval[]) for (const c of ['usd', 'brl'] as Cur[]) {
        const lk = lookupKey(it, iv, c);
        if (map.has(lk)) continue;
        if (!prod) prod = await s.products.create({ name: NAMES[it], metadata: { tm_item: it } });
        const p = await s.prices.create({ product: prod.id, currency: c, unit_amount: unitAmount(it, iv, c), recurring: { interval: iv },
          lookup_key: lk, transfer_lookup_key: true, metadata: { tm_item: it } });
        map.set(lk, p.id);
        this.log.log(`preço criado na Stripe: ${lk}`);
      }
    }
    return map;
  }

  private async customer(u: User): Promise<string> {
    if (u.stripeCustomerId) return u.stripeCustomerId;
    const c = await this.stripe().customers.create({ email: u.email || undefined, name: u.displayName || undefined, metadata: { userId: u.id, tm_app: 'tradingmiu' } });
    await this.users.update({ id: u.id }, { stripeCustomerId: c.id });
    return c.id;
  }

  /** página de pagamento da Stripe (assinatura nova). Quem já assina vai para o Portal, para trocar de plano lá. */
  async checkout(u: User, plan: PaidPlan, interval: Interval, cur: Cur, botLots = 0, lang?: string): Promise<{ url: string; portal?: boolean }> {
    if (u.stripeSubscriptionId && ['active', 'trialing', 'past_due'].includes(u.stripeStatus || '')) return { ...(await this.portal(u, lang)), portal: true };
    const ids = await this.priceIds();
    const items: Stripe.Checkout.SessionCreateParams.LineItem[] = [{ price: ids.get(lookupKey(plan, interval, cur))!, quantity: 1 }];
    const lots = plan === 'trader' ? Math.max(0, Math.min(50, Math.floor(botLots) || 0)) : 0;
    if (lots) items.push({ price: ids.get(lookupKey('botLot', interval, cur))!, quantity: lots });
    const ses = await this.stripe().checkout.sessions.create({
      mode: 'subscription', customer: await this.customer(u), client_reference_id: u.id, line_items: items,
      allow_promotion_codes: true, locale: stripeLocale(lang),
      subscription_data: { metadata: { userId: u.id, tm_app: 'tradingmiu' } }, metadata: { userId: u.id, tm_app: 'tradingmiu' },
      success_url: `${this.base()}/api/plan/stripe/done?ok=1`, cancel_url: `${this.base()}/api/plan/stripe/done?ok=0`,
    });
    return { url: ses.url! };
  }

  /** Portal do cliente: trocar plano, cartão, baixar faturas, cancelar */
  async portal(u: User, lang?: string): Promise<{ url: string }> {
    const stripe = this.stripe();
    const customer = await this.customer(u);
    const brl = process.env.STRIPE_PORTAL_BRL?.trim();
    const usd = process.env.STRIPE_PORTAL_USD?.trim();
    let configuration: string | undefined;
    if (brl || usd) {
      // O idioma do navegador pode ser diferente da moeda da assinatura.
      let currency = 'brl';
      if (u.stripeSubscriptionId) {
        const sub = await stripe.subscriptions.retrieve(u.stripeSubscriptionId);
        if ((typeof sub.customer === 'string' ? sub.customer : sub.customer.id) !== customer) {
          throw new Error('Cliente da assinatura divergente');
        }
        currency = sub.currency;
      }
      configuration = currency === 'usd' ? usd : currency === 'brl' ? brl : undefined;
      if (!configuration) throw new Error('Portal Stripe indisponível para esta moeda');
    }
    const ses = await stripe.billingPortal.sessions.create({
      customer, configuration, locale: stripeLocale(lang),
      return_url: `${this.base()}/api/plan/stripe/done?ok=1`,
    });
    return { url: ses.url };
  }

  /** conta sendo excluída: cancela na hora toda assinatura do TradingMiu deste cliente. Pergunta à Stripe em vez de confiar no
   *  que está gravado (um evento pode ter se perdido). Se a Stripe falhar, lança erro e a conta não é apagada. */
  async cancelAll(u: Pick<User, 'id' | 'stripeCustomerId'>): Promise<number> {
    if (!u.stripeCustomerId) return 0;
    const s = this.stripe();
    let n = 0, after: string | undefined;
    for (;;) {
      const page = await s.subscriptions.list({ customer: u.stripeCustomerId, limit: 100, ...(after ? { starting_after: after } : {}) });   // sem "status": todas menos as canceladas
      for (const sub of page.data) {
        if (['canceled', 'incomplete_expired'].includes(sub.status) || !sub.items.data.some(({ price }) => tradingMiuItem(price))) continue;
        await s.subscriptions.cancel(sub.id); n++;
      }
      if (!page.has_more || !page.data.length) break;
      after = page.data[page.data.length - 1].id;
    }
    if (n) this.log.log(`conta ${u.id} excluída: ${n} assinatura(s) cancelada(s)`);
    return n;
  }

  /** webhook: confere a assinatura do evento e atualiza a conta */
  async webhook(raw: Buffer | undefined, sig: string | undefined): Promise<{ received: true; type?: string }> {
    const sec = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!sec || !raw || !sig) throw new Error('Webhook da Stripe sem assinatura ou sem STRIPE_WEBHOOK_SECRET');
    const ev = this.stripe().webhooks.constructEvent(raw, sig, sec);
    switch (ev.type) {
      case 'checkout.session.completed': {
        const ses = ev.data.object as Stripe.Checkout.Session;
        if (ses.subscription) await this.syncSub(String(typeof ses.subscription === 'string' ? ses.subscription : ses.subscription.id), ses.client_reference_id || undefined);
        break;
      }
      case 'customer.subscription.created': case 'customer.subscription.updated': case 'customer.subscription.deleted':
      case 'customer.subscription.paused': case 'customer.subscription.resumed':
        await this.applySub(ev.data.object as Stripe.Subscription);
        break;
      case 'invoice.paid': case 'invoice.payment_failed': {
        const inv = ev.data.object as any;
        const sid = inv.subscription ?? inv.parent?.subscription_details?.subscription;
        if (sid) await this.syncSub(String(typeof sid === 'string' ? sid : sid.id));
        break;
      }
    }
    return { received: true, type: ev.type };
  }

  private async syncSub(id: string, userId?: string) {
    const sub = await this.stripe().subscriptions.retrieve(id);
    await this.applySub(sub, userId);
  }
  /** grava plano/validade/lotes na conta dona da assinatura (pelo cliente ou pelo userId dos metadados) */
  async applySub(sub: Stripe.Subscription, userId?: string) {
    // Um webhook de conta também recebe assinaturas de outros produtos.
    if (!sub.items.data.some(({ price }) => {
      const item = tradingMiuItem(price);
      return item === 'pro' || item === 'trader';
    })) return;
    const cust = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
    const uid = userId || sub.metadata?.userId;
    let u = cust ? await this.users.findOne({ where: { stripeCustomerId: cust } }) : null;
    if (!u && uid) u = await this.users.findOne({ where: { id: uid } });
    if (!u || (u.stripeCustomerId && cust !== u.stripeCustomerId)) return;
    /* evento de uma assinatura antiga (já trocada) não mexe na atual */
    if (u.stripeSubscriptionId && u.stripeSubscriptionId !== sub.id && ['active', 'trialing', 'past_due'].includes(u.stripeStatus || '') && sub.status !== 'active') return;
    const info = subInfo(sub);
    const patch: Partial<User> = { stripeSubscriptionId: sub.id, stripeStatus: info.status, ...(cust && !u.stripeCustomerId ? { stripeCustomerId: cust } : {}) };
    if (info.plan) Object.assign(patch, { plan: info.plan, planUntil: info.until, botLots: info.botLots });
    else Object.assign(patch, { plan: 'free', planUntil: info.until, botLots: 0 });
    await this.users.update({ id: u.id }, patch);
    this.log.log(`conta ${u.id}: ${info.status} → ${info.plan ?? 'free'}`);
  }
}

/** idioma do app → locale da página da Stripe ("auto" quando a Stripe não tem o idioma) */
export function stripeLocale(lang?: string): Stripe.Checkout.SessionCreateParams.Locale {
  const l = String(lang || '').toLowerCase();
  const ok = ['pt-BR', 'es', 'de', 'fr', 'it', 'pl', 'tr', 'ru', 'id', 'ms', 'th', 'vi', 'ja', 'ko', 'zh', 'zh-TW', 'nl', 'sv', 'fil', 'en'];
  if (l.startsWith('pt')) return 'pt-BR';
  if (l === 'zh-tw' || l.startsWith('zh-hant')) return 'zh-TW';
  const b = l.split(/[-_]/)[0];
  const hit = ok.find((x) => x.toLowerCase() === b);
  return (hit as any) || 'auto';
}
