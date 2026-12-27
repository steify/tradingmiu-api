import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Subscription } from 'rxjs';
import { AppDownloadService } from './app-download.service';
import { PushService } from '../push/push.service';
import { apkVersionCode } from './apk-version';
import Redis from 'ioredis';
import { REDIS } from '../common/redis.provider';

/** 0.53.3: versão NOVA do Android publicada → notificação push para todos os aparelhos Android. */
@Injectable()
export class UpdatePushNotifier implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('UpdatePush');
  private sub?: Subscription;
  private c?: Redis;
  private stop = false;
  constructor(private readonly downloads: AppDownloadService, private readonly push: PushService, @Inject(REDIS) private readonly redis: Redis) {}
  onModuleInit() {
    this.sub = this.downloads.published.subscribe((e) => {
      void this.redis.publish('app:ev', JSON.stringify(e)).catch(() => undefined);   /* /app/events é atendido pelo servidor em Rust */
      if (e.platform !== 'android' || e.isNew === false) return;
      let vc = 0;
      try { vc = apkVersionCode(e.version); } catch { return; }
      this.push.sendUpdateAll(e.version, vc).catch((err) => this.log.warn(String(err?.message ?? err)));
    });
    if (process.env.API_FRONT === 'axum') void this.fromRust();
  }
  /** versão publicada pelo servidor em Rust: espera na lista "app:pub" se este processo estiver reiniciando (até 1 h) */
  private async fromRust() {
    this.c = this.redis.duplicate({ maxRetriesPerRequest: null }); this.c.on('error', (e) => this.log.warn(`Redis: ${e.message}`));
    while (!this.stop) {
      try {
        const r = await this.c.brpop('app:pub', 0); if (!r) continue;
        const e = JSON.parse(r[1]) as { platform: string; version: string; isNew?: boolean; at: number };
        if (Date.now() - e.at < 3600e3) this.downloads.published.next({ platform: e.platform, version: e.version, isNew: e.isNew });
      } catch (e) { if (!this.stop) { this.log.warn(String((e as Error)?.message ?? e)); await new Promise((ok) => setTimeout(ok, 1000)); } }
    }
  }
  onModuleDestroy() { this.stop = true; this.c?.disconnect(); this.sub?.unsubscribe(); }
}
