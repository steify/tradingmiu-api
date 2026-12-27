import { Global, Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export const REDIS = Symbol('REDIS');

@Injectable()
class RedisCloser implements OnModuleDestroy {
  constructor(@Inject(REDIS) private readonly r: Redis) {}
  async onModuleDestroy() { await this.r.quit().catch(() => undefined); }
}

@Global()
@Module({
  providers: [
    { provide: REDIS, inject: [ConfigService], useFactory: (c: ConfigService) => new Redis(c.getOrThrow<string>('REDIS_URL'), { maxRetriesPerRequest: 2 }) },
    RedisCloser,
  ],
  exports: [REDIS],
})
export class RedisModule {}
