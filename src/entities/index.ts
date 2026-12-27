import { RefreshToken } from './refresh-token.entity';
import { User } from './user.entity';
import { UserState } from './user-state.entity';
import { UserIdentity } from './user-identity.entity';
import {
  AlertEvent,
  AlertRule,
  PushDevice,
  TelegramLink,
  WebPushSub,
} from './alert.entity';
import { AppDownloadRelease } from './app-download-release.entity';
export {
  RefreshToken,
  User,
  UserState,
  UserIdentity,
  AlertRule,
  AlertEvent,
  TelegramLink,
  PushDevice,
  WebPushSub,
  AppDownloadRelease,
};
export const ENTITIES = [
  User,
  RefreshToken,
  UserState,
  UserIdentity,
  AlertRule,
  AlertEvent,
  TelegramLink,
  PushDevice,
  WebPushSub,
  AppDownloadRelease,
];
