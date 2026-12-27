import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './setup';
import { AlertEngine } from './alerts/engine.service';

async function bootstrap() {
  /* alertas em processo separado; ALERTS_INPROC=true volta a avaliar dentro da API (só emergência) */
  if (process.env.ALERTS_INPROC !== 'true') AlertEngine.role = 'api';
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  configureApp(app);
  /* conexões lentas de propósito (slowloris): 20 s para os cabeçalhos, 3 min para o pedido inteiro */
  const srv = app.getHttpServer(); srv.headersTimeout = 20000; srv.requestTimeout = 180000;
  srv.keepAliveTimeout = 65000;   /* maior que o do servidor da frente (30 s), que reaproveita as conexões */
  await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST || '0.0.0.0');
}
bootstrap();
