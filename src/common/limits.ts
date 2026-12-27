/* Limites de uso da API inteira: por IP antes de ler o corpo do pedido e por conta depois do login.
   Contagem em memória de propósito: uma enxurrada não vira carga no Redis. Com várias réplicas, cada uma conta a sua parte. */
import { CallHandler, ExecutionContext, HttpException, HttpStatus, Injectable, NestInterceptor } from '@nestjs/common';
import { BlockList, isIP } from 'net';

const list = (v4: string[], v6: string[]) => {
  const b = new BlockList();
  for (const [t, a] of [['ipv4', v4], ['ipv6', v6]] as const) for (const c of a) { const [ip, n] = c.split('/'); b.addSubnet(ip, Number(n), t); }
  return b;
};
/* https://www.cloudflare.com/ips/ */
const CF = list(['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'],
  ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32']);
const PRIV = list(['10.0.0.0/8', '127.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10'], ['::1/128', 'fc00::/7', 'fe80::/10']);
const norm = (ip: unknown) => String(ip ?? '').trim().replace(/^::ffff:(?=\d+\.)/i, '');
const has = (b: BlockList, ip: string) => { const v = isIP(ip); return !!v && b.check(ip, v === 4 ? 'ipv4' : 'ipv6'); };

/** IP de quem fez o pedido. Só confia no que os nossos proxies acrescentaram: anda no X-Forwarded-For da direita para a esquerda
    pulando a rede interna; se chegar num servidor da Cloudflare, usa o CF-Connecting-IP. Cabeçalho inventado pelo cliente não vale. */
export function clientIp(req: { socket?: { remoteAddress?: string }; headers: Record<string, unknown> }): string {
  let ip = norm(req.socket?.remoteAddress);
  if (has(PRIV, ip)) {
    const xs = String(req.headers['x-forwarded-for'] ?? '').split(',').map(norm).filter((x) => isIP(x));
    while (xs.length) { const x = xs.pop()!; if (!has(PRIV, x)) { ip = x; break; } }
  }
  if (has(CF, ip)) { const c = norm(req.headers['cf-connecting-ip']); if (isIP(c)) ip = c; }
  return ip || 'desconhecido';
}
/** chave do limite: no IPv6 cada pessoa tem um bloco /64 inteiro */
export const ipKey = (ip: string) => (isIP(ip) === 6 ? ip.split('::')[0].split(':').slice(0, 4).join(':') + '::/64' : ip);

/** janela fixa de 1 minuto por chave; devolve os segundos a esperar (0 = liberado) */
export class Windows {
  private m = new Map<string, { n: number; t: number }>();
  constructor(private max = 200000) {}
  hit(k: string, lim: number, now = Date.now()): number {
    let e = this.m.get(k);
    if (!e || now - e.t >= 60000) {
      if (this.m.size >= this.max) this.sweep(now);
      this.m.set(k, (e = { n: 0, t: now }));
    }
    return ++e.n > lim ? Math.max(1, Math.ceil((e.t + 60000 - now) / 1000)) : 0;
  }
  sweep(now = Date.now()) { for (const [k, e] of this.m) if (now - e.t >= 60000) this.m.delete(k); if (this.m.size >= this.max) this.m.clear(); }
  get size() { return this.m.size; }
}
const env = (k: string, d: number) => { const n = Number(process.env[k]); return n > 0 ? n : d; };
const MSG = 'Muitas tentativas. Tente mais tarde.';

export function ipLimiter() {
  const w = new Windows(), open = new Map<string, number>();
  setInterval(() => w.sweep(), 60000).unref();
  const all = env('RATE_IP_PER_MIN', 1200), auth = env('RATE_IP_AUTH_PER_MIN', 60), conc = env('RATE_IP_OPEN', 150);
  return (req: any, res: any, next: () => void) => {
    const ip = clientIp(req), k = ipKey(ip), url = String(req.originalUrl || req.url).split('?')[0].toLowerCase();
    Object.defineProperty(req, 'ip', { value: ip, configurable: true });   /* login, cadastro e renovação usam o mesmo IP */
    if (has(PRIV, ip) || ip === 'desconhecido') return next();   /* sem IP confiável (rede interna, healthcheck): não junta todo mundo num limite só */
    if (url === '/api/plan/stripe/webhook' || url === '/api/telegram/webhook') return next();   /* assinados; vêm sempre dos mesmos IPs */
    const deny = (s: number) => { res.setHeader('Retry-After', String(s)); res.status(429).json({ statusCode: 429, message: MSG, retryAfter: s }); };
    let s = w.hit('a:' + k, all);
    if (!s && url.startsWith('/api/auth/') && req.method === 'POST') s = w.hit('l:' + k, auth);
    if (s) return deny(s);
    const n = (open.get(k) ?? 0) + 1;
    if (n > conc) return deny(5);
    open.set(k, n);
    let done = false; const end = () => { if (done) return; done = true; const c = (open.get(k) ?? 1) - 1; if (c > 0) open.set(k, c); else open.delete(k); };
    res.on('close', end); res.on('finish', end);
    next();
  };
}

/** por conta: total, alterações e as rotas pesadas */
@Injectable()
export class UserLimitInterceptor implements NestInterceptor {
  private w = new Windows();
  private all = env('RATE_USER_PER_MIN', 600); private wr = env('RATE_USER_WRITE_PER_MIN', 200); private com = env('RATE_USER_COMMUNITY_PER_MIN', 40);
  constructor() { setInterval(() => this.w.sweep(), 60000).unref(); }
  intercept(ctx: ExecutionContext, next: CallHandler) {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest(), u = req.user?.id;
    if (u && req.user.role !== 'admin') {
      const write = !/^(GET|HEAD|OPTIONS)$/.test(req.method), url = String(req.originalUrl || req.url);
      const s = this.w.hit('u:' + u, this.all) || (write ? this.w.hit('w:' + u, this.wr) || (url.startsWith('/api/community') ? this.w.hit('c:' + u, this.com) : 0) : 0);
      if (s) { ctx.switchToHttp().getResponse().setHeader('Retry-After', String(s)); throw new HttpException({ statusCode: 429, message: MSG, retryAfter: s }, HttpStatus.TOO_MANY_REQUESTS); }
    }
    return next.handle();
  }
}
