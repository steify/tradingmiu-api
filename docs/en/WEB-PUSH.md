# Web Push (site and PWA)

## Where it works
| Where | How the alert arrives with the app closed |
|---|---|
| The web app in Chrome/Edge/Firefox (Windows, Mac, Linux, Android) and the installed web app (PWA) | **Web Push** (this document) |
| iPhone/iPad | Web Push only with the site added to the Home Screen (iOS 16.4+) |
| Android APK | Firebase ([FIREBASE.md](FIREBASE.md)) |
| Windows app (Electron) | No push service; alerts arrive while a window is open |
| All | Telegram |

## On the server (once)
1. Generate the key pair: `npx web-push generate-vapid-keys`.
2. In `.env`: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT=mailto:<project e-mail>`; restart.
   Do not change the keys later: every subscription becomes invalid and each browser must turn push on again.
3. The site must serve `/sw.js` and `/manifest.webmanifest` at the root (they come with the app's web build).
4. Outgoing HTTPS to `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com` and `*.push.apple.com`.

## API
- `GET /api/push` → `{ enabled, devices, web: { enabled, key, subs } }` (`key` = VAPID public key).
- `POST /api/push/web` `{ endpoint, keys: { p256dh, auth }, label? }` → registers the browser (up to 10 per account).
  Only browser push services are accepted (Google, Mozilla, Microsoft, Apple).
- `DELETE /api/push/web` `{ endpoint }`.
- Expired subscriptions (404/410) are removed automatically.
