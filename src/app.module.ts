import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminController } from './admin/admin.controller';
import { AlertsController } from './alerts/alerts.controller';
import { TvHookController } from './alerts/tv-hook.controller';
import { AlertEngine } from './alerts/engine.service';
import { AlertStream } from './alerts/stream.service';
import { AlertReadService } from './alerts/read.service';
import { AlertReadPushController } from './alerts/read-push.controller';
import { FeedbackController } from './account/feedback.controller';
import { NewsController } from './news/news.controller';
import { TradeController } from './trade/trade.controller';
import { PairController } from './trade/pair.controller';
import { AccountController } from './account/account.controller';
import { PlansController } from './plans/plans.controller';
import { Billing } from './plans/billing';
import { McpController } from './mcp/mcp.controller';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { JwtAuthGuard, RolesGuard } from './auth/guards';
import { LoginThrottleService } from './auth/login-throttle.service';
import { RedisModule } from './common/redis.provider';
import { dataSourceOptions } from './data-source';
import { ENTITIES } from './entities';
import { HealthController } from './health/health.controller';
import { OAuthController } from './oauth/oauth.controller';
import { OAuthService } from './oauth/oauth.service';
import { SeedService } from './seed.service';
import { StateController } from './state/state.controller';
import { PushController } from './push/push.controller';
import { PushService } from './push/push.service';
import { PushQueue } from './push/push-queue';
import { TelegramController } from './telegram/telegram.controller';
import { TelegramService } from './telegram/telegram.service';
import { AppReleaseController } from './app/app-release.controller';
import { AppDownloadService } from './app/app-download.service';
import { UpdatePushNotifier } from './app/update-push.notifier';
import { AdminDownloadsController } from './admin/admin-downloads.controller';

import { DocsController } from './docs/docs.controller';
import { CommunityController } from './community/community.controller';
import { CommunityService } from './community/community.service';
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        ...dataSourceOptions(process.env.DATABASE_URL),
        migrationsRun: process.env.MIGRATIONS_RUN !== 'false',
      }),
    }),
    TypeOrmModule.forFeature(ENTITIES),
    JwtModule.registerAsync({
      useFactory: () => {
        const secret = process.env.JWT_SECRET;
        if (!secret || secret.length < 32)
          throw new Error('JWT_SECRET ausente ou curto (min 32 chars)');
        return {
          secret,
          signOptions: { issuer: 'tradingmiu' },
          verifyOptions: { issuer: 'tradingmiu' },
        };
      },
    }),
    RedisModule,
  ],
  controllers: [
    AuthController,
    AccountController,
    PlansController,
    McpController,
    OAuthController,
    AdminController,
    StateController,
    HealthController,
    TvHookController,
    AlertReadPushController,
    FeedbackController,
    NewsController,
    TradeController,
    PairController,
    AlertsController,
    TelegramController,
    PushController,
    AppReleaseController,
    AdminDownloadsController,
    CommunityController,
    DocsController,
  ],
  providers: [
    AuthService,
    Billing,
    OAuthService,
    LoginThrottleService,
    JwtAuthGuard,
    RolesGuard,
    SeedService,
    TelegramService,
    PushService,
    AlertEngine,
    AlertStream,
    AlertReadService,
    AppDownloadService,
    UpdatePushNotifier,
    PushQueue,
    CommunityService,
  ],
})
export class AppModule {}
