import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS } from '../common/redis.provider';
import { PushService } from './push.service';

/** avisos que o servidor em Rust pede para entregar (comunidade e mensagens). Lista no Redis "push:q": {u, t, b, at}.
    Se este processo reiniciar, os avisos esperam na fila; os com mais de 10 minutos são descartados. */
@Injectable()
export class PushQueue implements OnApplicationBootstrap, OnModuleDestroy {
  private log = new Logger('PushQueue'); private c: Redis | null = null; private stop = false;
  constructor(@Inject(REDIS) private readonly redis: Redis, private readonly push: PushService) {}
  onApplicationBootstrap() { if (process.env.API_FRONT === 'axum') void this.run(); }
  async run() {
    this.c = this.redis.duplicate({ maxRetriesPerRequest: null }); this.c.on('error', (e) => this.log.warn(`Redis: ${e.message}`));
    while (!this.stop) {
      try { const r = await this.c.blpop('push:q', 0); if (r) await this.deliver(r[1]); }
      catch (e) { if (!this.stop) { this.log.warn(String((e as Error)?.message ?? e)); await new Promise((ok) => setTimeout(ok, 1000)); } }
    }
  }
  async deliver(raw: string, now = Date.now()): Promise<boolean> {
    let m: { u?: string; t?: string; b?: string; at?: number }; try { m = JSON.parse(raw); } catch { return false; }
    if (!m?.u || !m.t || !m.b || !(now - Number(m.at) <= 600e3)) return false;
    void this.push.sendToUser(m.u, m.t, m.b).catch(() => 0); return true;
  }
  onModuleDestroy() { this.stop = true; this.c?.disconnect(); }
}
