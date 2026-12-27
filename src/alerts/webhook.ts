/* Webhook dos alertas: no disparo, o servidor faz um POST no endereço escolhido no alerta,
   com a mensagem do alerta e os marcadores do TradingView já preenchidos ({{ticker}}, {{close}}, {{timenow}}…). Assim os
   modelos de mensagem que as corretoras dão para os "signal bots" (OKX, Bitget…) funcionam colados direto no TradingMiu.

   Segurança: só http/https nas portas padrão, o endereço não pode apontar para a rede interna (checado depois de resolver o
   DNS, a cada envio), sem seguir redirecionamentos, tempo máximo de 8 s, resposta descartada. */
import { lookup as dnsLookup } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as uFetch } from 'undici';

export interface HookCtx {
  ticker: string; // ex.: BTCUSDT.P (como o TradingView mostra)
  exchange: string; // ex.: BINANCE
  close: number;
  interval: string; // ex.: 15, 60, 1D (formato do TradingView)
  message: string; // texto do alerta
  name?: string;
  now?: number;
}

const tvTf = (tf: string) => {
  if (!tf) return '';
  const m = /^(\d+)([mhdwM]?)$/.exec(tf);
  if (!m) return tf;
  const n = +m[1], u = m[2] || 'm';
  if (u === 'm') return String(n);
  if (u === 'h') return String(n * 60);
  if (u === 'd') return n === 1 ? '1D' : n + 'D';
  if (u === 'w') return n === 1 ? '1W' : n + 'W';
  return n === 1 ? '1M' : n + 'M';
};
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Preenche os marcadores do TradingView; os desconhecidos ficam como estão (igual ao TradingView). */
export function fillHook(tpl: string, c: HookCtx): string {
  const now = c.now ?? Date.now();
  const base = c.ticker.replace(/\.P$/, '').replace(/(USDT|USDC|USD|BUSD|FDUSD|BTC|ETH|BRL|EUR)$/, '');
  const quote = (/(USDT|USDC|USD|BUSD|FDUSD|BTC|ETH|BRL|EUR)(\.P)?$/.exec(c.ticker) ?? [])[1] ?? '';
  const num = (x: number) => (Number.isFinite(x) ? String(x) : '');
  const map: Record<string, string> = {
    ticker: c.ticker,
    exchange: c.exchange,
    close: num(c.close),
    interval: tvTf(c.interval),
    timenow: iso(now),
    time: iso(now),
    'syminfo.basecurrency': base,
    'syminfo.currency': quote,
    'syminfo.ticker': c.ticker,
    'syminfo.tickerid': c.exchange ? c.exchange + ':' + c.ticker : c.ticker,
    message: c.message,
    alert_message: c.message,
    'strategy.order.alert_message': c.message,
    name: c.name ?? '',
  };
  return tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k: string) => (k in map ? map[k] : m));
}

/* Faixas que nunca recebem webhook: rede interna, loopback, link-local, CGNAT, reservadas, multicast e as formas IPv6 que
   embutem um IPv4 (mapeado, NAT64, 6to4) — revisão de segurança de 21/12/2026. */
const BLOCK = new BlockList();
for (const [n, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) BLOCK.addSubnet(n, p, 'ipv4');
for (const [n, p] of [['::', 127], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32],
  ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]] as const) BLOCK.addSubnet(n, p, 'ipv6');

export function privateIp(ip: string): boolean {
  const v = isIP(ip);
  if (!v) return true;
  if (v === 6) {
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip), h = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
    if (m) return privateIp(m[1]);
    if (h) { const a = parseInt(h[1], 16), b = parseInt(h[2], 16); return privateIp([a >> 8, a & 255, b >> 8, b & 255].join('.')); }
    if (/^::ffff:/i.test(ip)) return true;
  }
  return BLOCK.check(ip, v === 4 ? 'ipv4' : 'ipv6');
}

/* A conexão usa só os IPs conferidos na hora de conectar (sem segunda consulta de DNS que pudesse apontar para dentro). */
const pinned = new Agent({
  connect: {
    lookup(host: string, opts: any, cb: (e: Error | null, a: any, f?: number) => void) {
      dnsLookup(host, { all: true }, (e, list) => {
        if (e) return cb(e, null);
        const ok = list.filter((x) => !privateIp(x.address));
        if (!ok.length || ok.length !== list.length) return cb(new Error('endereço interno não é aceito'), null);
        if (opts && opts.all) return cb(null, ok);
        cb(null, ok[0].address, ok[0].family);
      });
    },
  },
});

/** Valida o endereço (para salvar o alerta e antes de cada envio). Devolve o motivo do erro ou null. */
export async function checkHookUrl(raw: string): Promise<string | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return 'endereço inválido'; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'use http:// ou https://';
  if (u.port && u.port !== '443' && u.port !== '80') return 'só as portas 80 e 443';
  if (u.username || u.password) return 'endereço com usuário/senha não é aceito';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) return 'endereço interno não é aceito';
  let ips: string[];
  try { ips = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address); } catch { return 'domínio não encontrado'; }
  if (!ips.length || ips.some(privateIp)) return 'endereço interno não é aceito';
  return null;
}

export async function sendHook(url: string, body: string, fetcher?: typeof fetch): Promise<{ ok: boolean; status: number; err?: string }> {
  const bad = await checkHookUrl(url);
  if (bad) return { ok: false, status: 0, err: bad };
  let json = false;
  try { JSON.parse(body); json = true; } catch { /* texto */ }
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), 8000);
  try {
    const go: any = fetcher ?? ((u: string, o: any) => uFetch(u, { ...o, dispatcher: pinned }));
    const r = await go(url, {
      method: 'POST',
      body,
      redirect: 'manual',
      signal: ac.signal,
      /* como o TradingView: JSON válido vai como application/json, o resto como texto */
      headers: { 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'User-Agent': 'TradingMiu-Webhook/1.0' },
    });
    try { await r.arrayBuffer(); } catch { /* descarta */ }
    return { ok: r.status >= 200 && r.status < 300, status: r.status };
  } catch (e) {
    return { ok: false, status: 0, err: (e as Error).name === 'AbortError' ? 'sem resposta em 8 s' : (e as Error).message.slice(0, 80) };
  } finally { clearTimeout(to); }
}

/* IP público de saída do servidor (para o usuário liberar na corretora/serviço que recebe o webhook). WEBHOOK_EGRESS_IP no
   .env tem prioridade; sem ele, descobre uma vez no boot. */
let egress: string | null = process.env.WEBHOOK_EGRESS_IP || null;
export async function egressIp(fetcher: typeof fetch = fetch): Promise<string | null> {
  if (egress) return egress;
  for (const u of ['https://api.ipify.org', 'https://ifconfig.me/ip', 'https://checkip.amazonaws.com']) {
    try {
      const r = await fetcher(u, { signal: AbortSignal.timeout(4000) });
      const t = (await r.text()).trim();
      if (isIP(t)) { egress = t; return t; }
    } catch { /* tenta o próximo */ }
  }
  return null;
}
