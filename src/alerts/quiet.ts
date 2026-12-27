/**
 * Pausa de alertas por horário. Fica no estado da conta
 * (user_state.data.app.quiet, sincronizado entre os aparelhos). No horário, o disparo vai para o registro mas sem Telegram e
 * push (o webhook continua). A mesma regra roda no app (v5/17.js quietNow).
 */
export type Quiet = { on?: boolean; from?: string; to?: string; days?: number[]; tz?: string };
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const mm = (s?: string) => { const m = /^(\d{1,2}):(\d{2})$/.exec(s ?? ''); return m ? +m[1] * 60 + +m[2] : null; };

export function quietNow(q: Quiet | null | undefined, now = Date.now()): boolean {
  if (!q || !q.on) return false;
  const a = mm(q.from), b = mm(q.to);
  if (a == null || b == null || a === b) return false;
  let hm: number, wd: number;
  try {
    const P = new Intl.DateTimeFormat('en-US', { timeZone: q.tz || 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' })
      .formatToParts(new Date(now));
    const g = (k: string) => P.find((x) => x.type === k)?.value ?? '';
    hm = +g('hour') * 60 + +g('minute'); wd = WD.indexOf(g('weekday'));
  } catch { return false; }
  const days = Array.isArray(q.days) && q.days.length ? q.days : [0, 1, 2, 3, 4, 5, 6];
  if (a < b) return hm >= a && hm < b && days.includes(wd);
  if (hm >= a) return days.includes(wd);
  if (hm < b) return days.includes((wd + 6) % 7);
  return false;
}
