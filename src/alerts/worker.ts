/* Processo do motor de alertas (ver worker-host.ts). Também pode rodar sozinho, num contêiner separado: node dist/alerts/worker.js */
import { Injectable, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { forgetLangs, setLangLookup } from '../common/i18n';
import { RedisModule } from '../common/redis.provider';
import { dataSourceOptions } from '../data-source';
import { ENTITIES } from '../entities';
import { PushService } from '../push/push.service';
import { TelegramService } from '../telegram/telegram.service';
import { AlertEngine } from './engine.service';
import { AlertReadService } from './read.service';
import { AlertStream } from './stream.service';

/** aqui o Telegram só envia; quem registra o webhook do bot é a API */
@Injectable()
class SendOnlyTelegram extends TelegramService { onApplicationBootstrap() { /* nada */ } }

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    /* as migrações são da API */
    TypeOrmModule.forRootAsync({ useFactory: () => ({ ...dataSourceOptions(process.env.DATABASE_URL), migrationsRun: false }) }),
    TypeOrmModule.forFeature(ENTITIES),
    RedisModule,
  ],
  providers: [{ provide: TelegramService, useClass: SendOnlyTelegram }, PushService, AlertStream, AlertReadService, AlertEngine],
})
class WorkerModule {}

async function main() {
  AlertEngine.role = 'worker';
  const app = await NestFactory.createApplicationContext(WorkerModule);
  const ds = app.get(DataSource);
  setLangLookup(async (uid) => (await ds.query('SELECT lang FROM users WHERE id = $1', [uid]))[0]?.lang ?? null);
  setInterval(forgetLangs, 60000).unref();   /* o idioma muda na API: consulta de novo a cada minuto */
  let ending = false;
  const end = () => { if (ending) return; ending = true; void app.close().catch(() => undefined).then(() => process.exit(0)); };
  process.on('SIGTERM', end); process.on('SIGINT', end);
  if (process.send) {
    process.on('disconnect', end);   /* a API morreu: não fica um motor solto */
    const beat = () => { if (process.connected) process.send!('beat', () => undefined); };
    beat(); setInterval(beat, 5000);
  }
}
main().catch((e) => { console.error('motor de alertas:', e); process.exit(1); });
