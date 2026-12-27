import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Response } from 'express';
import Redis from 'ioredis';
import { REDIS } from '../common/redis.provider';

/**
 * Disparos em tempo real para os apps abertos (Windows e site): GET /api/alerts/stream (Server-Sent Events).
 * O motor publica cada disparo no canal Redis "alerts:ev" (vale com várias réplicas da API);
 * cada réplica repassa só para as conexões do próprio usuário.
 */
@Injectable()
export class AlertStream implements OnModuleDestroy {
  private log = new Logger('AlertStream');
  private sub: Redis | null = null;
  private conns = new Map<string, Set<Response>>();
  private ping: ReturnType<typeof setInterval> | null = null;
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  private start() {
    if (this.sub) return;
    this.sub = this.redis.duplicate();
    this.sub.on('error', (e) => this.log.warn(`Redis: ${e.message}`));
    void this.sub.subscribe('alerts:ev').catch((e) => this.log.warn(`assinatura: ${e.message}`));
    this.sub.on('message', (_ch, raw) => {
      let ev: { u?: string; k?: string; t?: string; text?: string; cid?: string; tk?: string; seen?: number; key?: string; keys?: string[] } = {};
      try { ev = JSON.parse(raw); } catch { return; }
      const set = ev.u ? this.conns.get(ev.u) : undefined;
      if (!set) return;
      const line = ev.k === 'sync' || ev.k === 'dm' || ev.k === 'cn'
        ? `event: ${ev.k}\ndata: ${JSON.stringify((ev as { d?: unknown }).d ?? {})}\n\n`
        : ev.k === 'read'
        ? `event: read\ndata: ${JSON.stringify({ seen: ev.seen ?? null, key: ev.key ?? null, read: Array.isArray(ev.keys) ? ev.keys : undefined })}\n\n`
        : `event: alert\ndata: ${JSON.stringify({ t: ev.t, text: ev.text, cid: ev.cid ?? null, tk: ev.tk ?? undefined })}\n\n`;
      set.forEach((res) => { try { res.write(line); } catch { /* conexão caiu */ } });
    });
    /* comentário a cada 25 s mantém a conexão viva em proxies (nginx, Cloudflare) */
    this.ping = setInterval(() => this.conns.forEach((set) => set.forEach((res) => { try { res.write(': ping\n\n'); } catch { /* ok */ } })), 25000);
  }
  open(uid: string, res: Response, onClose: (fn: () => void) => void) {
    this.start();
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write('retry: 5000\n: ok\n\n');
    let set = this.conns.get(uid);
    if (!set) this.conns.set(uid, (set = new Set()));
    if (set.size >= 10) { const old = set.values().next().value; set.delete(old!); try { old!.end(); } catch { /* ok */ } }
    set.add(res);
    onClose(() => { set!.delete(res); if (!set!.size) this.conns.delete(uid); });
  }
  /** "lido" marcado num aparelho: repassa para os outros aparelhos abertos da conta (via Redis, vale com várias réplicas) */
  read(uid: string, d: { seen?: number; key?: string; keys?: string[] }) {
    this.start();
    void this.redis.publish('alerts:ev', JSON.stringify({ u: uid, k: 'read', ...d })).catch(() => undefined);
  }
  /** aviso genérico para os aparelhos abertos da conta (ex.: "sync" = a lista de ativos mudou em outro aparelho) */
  emit(uid: string, k: 'sync' | 'dm' | 'cn', d: Record<string, unknown>) {
    this.start();
    void this.redis.publish('alerts:ev', JSON.stringify({ u: uid, k, d })).catch(() => undefined);
  }
  get size() { let n = 0; this.conns.forEach((s) => (n += s.size)); return n; }
  onModuleDestroy() {
    if (this.ping) clearInterval(this.ping);
    this.conns.forEach((set) => set.forEach((res) => { try { res.end(); } catch { /* ok */ } }));
    this.conns.clear();
    this.sub?.disconnect();
  }
}
