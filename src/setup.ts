import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { json, text, urlencoded } from 'express';
import { HttpAdapterHost } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { I18nFilter } from './common/i18n.filter';
import { forgetLangs, setLangLookup } from './common/i18n';
import { ipLimiter, UserLimitInterceptor } from './common/limits';

export function configureApp(app: INestApplication) {
  const ex = app as NestExpressApplication;
  ex.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 1));
  ex.disable('x-powered-by');
  /* cabeçalhos de segurança em toda resposta da API (revisão de 21/12/2026); rotas que servem imagem definem a própria CSP */
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  /* limites de uso: por IP (antes de ler o corpo) e por conta (depois do login) */
  app.use(ipLimiter());
  app.useGlobalInterceptors(new UserLimitInterceptor());
  /* webhook do TradingView (comparação de alertas): o TradingView manda a mensagem do alerta como texto puro */
  app.use('/api/alerts/tv', text({ type: () => true, limit: '8kb' }));
  /* webhook da Stripe: o corpo cru é necessário para conferir a assinatura do evento */
  const verify = (req: any, _res: unknown, buf: Buffer) => { if (String(req.originalUrl || req.url).startsWith('/api/plan/stripe/webhook')) req.rawBody = Buffer.from(buf); };
  /* corpo grande só para quem está logado e nas rotas que precisam (sincronização, alertas, comunidade) */
  const big = json({ limit: '8mb', verify }), small = json({ limit: '256kb', verify });
  app.use((req: any, res: any, next: any) => (/^\/api\/(auth|mcp|plan|telegram|news|app|health)(\/|\?|$)/i.test(String(req.originalUrl || req.url)) || !/^Bearer /.test(req.headers.authorization ?? '') ? small : big)(req, res, next));
  // Sign in with Apple devolve por POST de formulário (response_mode=form_post)
  app.use('/api/auth/oauth/apple/callback', urlencoded({ extended: false, limit: '32kb' }));
  app.setGlobalPrefix('api', { exclude: [] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  // credentials desligado: auth é Bearer, então liberar Origin "null" (opt-in) não expõe cookies
  app.enableCors({ origin: corsOrigins(process.env.CORS_ORIGINS), credentials: false, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['Content-Type', 'Authorization'], maxAge: 600 });
  /* erros no idioma do app; idioma de cada conta para os avisos (Telegram, push, comunidade) */
  try { app.useGlobalFilters(new I18nFilter(app.get(HttpAdapterHost).httpAdapter)); } catch { /* testes sem adaptador */ }
  try { const ds = app.get(DataSource); setLangLookup(async (uid) => (await ds.query('SELECT lang FROM users WHERE id = $1', [uid]))[0]?.lang ?? null); } catch { /* sem banco */ }
  setInterval(forgetLangs, 60000).unref();   /* o idioma da conta também muda pelo servidor em Rust */
  app.enableShutdownHooks();
  return app;
}

/** Origens liberadas. "null" (apps file:// Electron/Android) só se estiver explícito em CORS_ORIGINS. */
/** Origem do app de desktop em Rust (Tauri): Windows = http://tauri.localhost; macOS/Linux = tauri://localhost.
    Só o próprio app usa essas origens, e a API não usa cookies (credentials desligado, auth por Bearer). */
export const DESKTOP_ORIGINS = ['http://tauri.localhost', 'tauri://localhost'];
export function corsOrigins(env?: string): string[] {
  const list = (env ?? 'https://tradingmiu.steify.com').split(',').map((s) => s.trim()).filter(Boolean);
  return [...new Set([...list, ...DESKTOP_ORIGINS])];
}
