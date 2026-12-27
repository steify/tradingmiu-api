import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS } from '../common/redis.provider';

/** Limita tentativas de login falhas por IP e por email, usando Redis. */
@Injectable()
export class LoginThrottleService {
  readonly maxPerEmail = Number(process.env.LOGIN_MAX_PER_EMAIL ?? 5);
  readonly maxPerIp = Number(process.env.LOGIN_MAX_PER_IP ?? 20);
  readonly windowSec = Number(process.env.LOGIN_WINDOW_SEC ?? 900);
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  private keys(ip: string, email: string) {
    return [`tm:login:ip:${ip}`, `tm:login:email:${email.toLowerCase()}`];
  }

  async assertAllowed(ip: string, email: string) {
    const [ipKey, emKey] = this.keys(ip, email);
    const [a, b] = await this.redis.mget(ipKey, emKey);
    if (Number(a ?? 0) >= this.maxPerIp || Number(b ?? 0) >= this.maxPerEmail) {
      const ttl = Math.max(await this.redis.ttl(emKey), await this.redis.ttl(ipKey), 1);
      throw new HttpException({ statusCode: 429, message: 'Muitas tentativas. Tente mais tarde.', retryAfter: ttl }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async registerFailure(ip: string, email: string) {
    const m = this.redis.multi();
    for (const k of this.keys(ip, email)) m.set(k, 0, 'EX', this.windowSec, 'NX').incr(k); // compatível com Redis 6/7
    await m.exec();
  }

  /** Limite simples por IP para rotas públicas (cadastro, renovação de sessão): conta toda chamada, não só as falhas. */
  async hit(bucket: string, ip: string, max: number, windowSec: number) {
    const k = `tm:rl:${bucket}:${ip}`;
    const r = (await this.redis.multi().set(k, 0, 'EX', windowSec, 'NX').incr(k).exec()) ?? [];
    const n = r[1]?.[1];
    if (Number(n) > max) {
      const ttl = Math.max(await this.redis.ttl(k), 1);
      throw new HttpException({ statusCode: 429, message: 'Muitas tentativas. Tente mais tarde.', retryAfter: ttl }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async reset(email: string) {
    await this.redis.del(`tm:login:email:${email.toLowerCase()}`);
  }
}
