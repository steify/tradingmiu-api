/**
 * Planos do TradingMiu.
 * - Free: 50 alertas de preço, 5 de script, corretoras só com saldo/posições (sem enviar ordens), sem robôs.
 * - Pro (US$ 7,99 / R$ 39,90): 100 de preço, 20 de script, ordens, 1 robô.
 * - Trader (US$ 17,99 / R$ 89,90): alertas sem limite (uso justo), ordens, 10 robôs + lotes de 10 (US$ 10 / R$ 50).
 * - Anual = 10 meses. Teste grátis de 60 dias com tudo do Trader, sem cartão, uma vez por conta.
 * Ordem automática a partir dos alertas: fora por enquanto.
 */
export type PlanId = 'free' | 'pro' | 'trader';
export interface PlanLimits { priceAlerts: number; scriptAlerts: number; orders: boolean; bots: number }
export const TRIAL_DAYS = 60;
/* "sem limite" tem teto técnico de uso justo, para proteger o servidor */
export const FAIR_PRICE = 1000, FAIR_SCRIPT = 100;
export const BOTS_PER_LOT = 10;

export const PLANS: Record<PlanId, PlanLimits> = {
  free: { priceAlerts: 50, scriptAlerts: 5, orders: false, bots: 0 },
  pro: { priceAlerts: 100, scriptAlerts: 20, orders: true, bots: 1 },
  trader: { priceAlerts: FAIR_PRICE, scriptAlerts: FAIR_SCRIPT, orders: true, bots: 10 },
};
export const PRICES = {
  pro: { usd: 7.99, brl: 39.9 },
  trader: { usd: 17.99, brl: 89.9 },
  botLot: { usd: 10, brl: 50 },
  annualMonths: 10,
};

export interface PlanUser { role?: string | null; plan?: string | null; planUntil?: Date | null; trialStartedAt?: Date | null; trialEndsAt?: Date | null; botLots?: number | null }
export interface EffectivePlan {
  plan: PlanId; source: 'free' | 'paid' | 'trial' | 'admin'; limits: PlanLimits; unlimited: boolean;
  trialAvailable: boolean; trialEndsAt: string | null; paidUntil: string | null; botLots: number;
}

export function effectivePlan(u: PlanUser, now = Date.now()): EffectivePlan {
  const lots = Math.max(0, Number(u.botLots) || 0);
  const trialOn = !!(u.trialEndsAt && +new Date(u.trialEndsAt) > now);
  const paidPlan = (u.plan === 'pro' || u.plan === 'trader') && (!u.planUntil || +new Date(u.planUntil) > now) ? (u.plan as PlanId) : null;
  let plan: PlanId = 'free', source: EffectivePlan['source'] = 'free';
  if (u.role === 'admin') { plan = 'trader'; source = 'admin'; }
  else if (paidPlan === 'trader') { plan = 'trader'; source = 'paid'; }
  else if (trialOn) { plan = 'trader'; source = 'trial'; }
  else if (paidPlan === 'pro') { plan = 'pro'; source = 'paid'; }
  const base = PLANS[plan];
  const limits: PlanLimits = { ...base, bots: plan === 'trader' ? base.bots + lots * BOTS_PER_LOT : base.bots };
  if (source === 'admin') limits.bots = 999;
  return {
    plan, source, limits, unlimited: plan === 'trader',
    trialAvailable: !u.trialStartedAt && u.role !== 'admin',
    trialEndsAt: u.trialEndsAt ? new Date(u.trialEndsAt).toISOString() : null,
    paidUntil: paidPlan && u.planUntil ? new Date(u.planUntil).toISOString() : null,
    botLots: lots,
  };
}

/** Quais alertas ficam ligados: os primeiros na ordem enviada pelo app (o mais novo vem primeiro na lista). */
export function overLimit<T extends { cid: string; kind: string; active: boolean }>(rules: T[], lim: PlanLimits): Set<string> {
  const out = new Set<string>(); let price = 0, script = 0;
  for (const r of rules) {
    if (!r.active) continue;
    if (r.kind === 'price') { if (++price > lim.priceAlerts) out.add(r.cid); }
    else if (++script > lim.scriptAlerts) out.add(r.cid);
  }
  return out;
}
