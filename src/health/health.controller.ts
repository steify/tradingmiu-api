import { Controller, Get, Header, Inject, Optional, ServiceUnavailableException } from '@nestjs/common';
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import { REDIS } from '../common/redis.provider';
import { AlertEngine } from '../alerts/engine.service';

@Controller('health')
export class HealthController {
  constructor(private readonly ds: DataSource, @Inject(REDIS) private readonly redis: Redis, @Optional() private readonly engine?: AlertEngine) {}
  @Get()
  async health() {
    const db = await this.ds.query('SELECT 1').then(() => 'ok', () => 'down');
    const redis = await this.redis.ping().then(() => 'ok', () => 'down');
    const body = { status: db === 'ok' && redis === 'ok' ? 'ok' : 'degraded', db, redis, time: new Date().toISOString() };
    if (body.status !== 'ok') throw new ServiceUnavailableException(body);
    return body;
  }

  /** avaliador dos alertas na nuvem (sem dados de usuário): se avalia, quantas regras, fontes conectadas e último disparo */
  @Get('alerts')
  @Header('Cache-Control', 'no-store')
  alerts() {
    return this.engine ? { now: new Date().toISOString(), ...this.engine.diag() } : { worker: false, error: 'avaliador indisponível nesta instância' };
  }
}
