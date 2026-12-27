import 'reflect-metadata';
import { DataSource, DataSourceOptions } from 'typeorm';
import { ENTITIES } from './entities';
import { Init1730550000000 } from './migrations/1730550000000-Init';
import { Identities1730640000000 } from './migrations/1730640000000-Identities';
import { CloudAlerts1731000000000 } from './migrations/1731000000000-CloudAlerts';
import { WebPush1731200000000 } from './migrations/1731200000000-WebPush';
import { AndroidRelease1731300000000 } from './migrations/1731300000000-AndroidRelease';
import { AppDownloads1731400000000 } from './migrations/1731400000000-AppDownloads';
import { UserAvatar1731500000000 } from './migrations/1731500000000-UserAvatar';
import { UserAvatarData1731600000000 } from './migrations/1731600000000-UserAvatarData';
import { Community1731700000000 } from './migrations/1731700000000-Community';
import { CommunityV21731800000000 } from './migrations/1731800000000-CommunityV2';
import { Plans1731900000000 } from './migrations/1731900000000-Plans';
import { McpToken1732000000000 } from './migrations/1732000000000-McpToken';
import { UserLang1732100000000 } from './migrations/1732100000000-UserLang';
import { Stripe1732200000000 } from './migrations/1732200000000-Stripe';
import { SpeedIndexes1732300000000 } from './migrations/1732300000000-SpeedIndexes';
import { AlertEventInfo1732400000000 } from './migrations/1732400000000-AlertEventInfo';

export function dataSourceOptions(
  url = process.env.DATABASE_URL,
): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    entities: ENTITIES,
    migrations: [
      Init1730550000000,
      Identities1730640000000,
      CloudAlerts1731000000000,
      WebPush1731200000000,
      AndroidRelease1731300000000,
      AppDownloads1731400000000,
      UserAvatar1731500000000,
      UserAvatarData1731600000000,
      Community1731700000000,
      CommunityV21731800000000,
      Plans1731900000000,
      McpToken1732000000000,
      UserLang1732100000000,
      Stripe1732200000000,
      SpeedIndexes1732300000000,
      AlertEventInfo1732400000000,
    ],
    migrationsRun: false,
    synchronize: false,
  };
}

// usado pelo CLI do TypeORM: npm run migration:run
export default new DataSource(dataSourceOptions());
