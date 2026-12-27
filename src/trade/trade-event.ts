/** Avisos de operações (ordens executadas, TP/SL, liquidação) que os apps mandam ao servidor — só o aviso, nunca chave. */
export const TRADE_KINDS = ['buy', 'sell', 'tp', 'sl', 'liq', 'cancel', 'close', 'fill'] as const;
export type TradeKind = typeof TRADE_KINDS[number];

export const TRADE_ICON: Record<TradeKind, string> = {
  buy: '🟢', sell: '🔴', tp: '🎯', sl: '🛑', liq: '⚠️', cancel: '✖️', close: '⏹️', fill: '✅',
};

export interface TradeEventIn { kind?: string; title?: string; text?: string; key?: string; tz?: string; snd?: unknown }

/** Valida e limpa o aviso; null se inválido. key = id único (corretora + ordem + estado) para não avisar duas vezes. */
export function parseTradeEvent(b: TradeEventIn): { kind: TradeKind; title: string; text: string; key: string } | null {
  const kind = String(b?.kind ?? '') as TradeKind;
  if (!TRADE_KINDS.includes(kind)) return null;
  const title = String(b?.title ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
  const text = String(b?.text ?? '').trim().slice(0, 400);
  const key = String(b?.key ?? '').trim();
  if (!text || !/^[\w:.\-/|]{4,160}$/.test(key)) return null;
  return { kind, title, text, key };
}
