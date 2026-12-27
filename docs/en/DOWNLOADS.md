# Downloads and in-app updates (Android, Windows)

## Admin (inside the app)
**Settings → Administration → Downloads**: choose the platform — **Android** (`.apk`), **Windows** (`.exe`),
**Windows (ZIP)**, **macOS** (`.dmg`/`.zip`) — and upload the file with version and notes.

## Public API
| Route | Use |
|---|---|
| `GET /api/app/downloads` | everything that is published |
| `GET /api/app/downloads/:platform` | one platform (`android`, `windows`, `macos`) |
| `GET /api/app/downloads/:platform/file` | download the file |
| `GET /api/app/android/latest` | in-app update of the Android APK |
| `GET /api/app/updates/win/latest.yml` and `/api/app/updates/win/:file` | Windows auto-update feed (electron-updater) |

Data in `app_download_release`; files in `data/app-downloads/` (Docker volume `apkdata`).

## Automatic from GitHub Releases
In the app repository (Settings › Secrets and variables › Actions):

| Secret | Value |
|---|---|
| `TRADINGMIU_ADMIN_EMAIL` | an account with `role=admin` on the API |
| `TRADINGMIU_ADMIN_PASSWORD` | that account's password |

Optional variable: `TRADINGMIU_API_URL` (your `https://<domain>/api`).
- Workflow **android** (tag `v*` or manual): after attaching the APK and installers to the release, sends them to the API.
- Workflow **sync-server-downloads** (manual): give a version — it downloads the release assets and publishes them on the server.

Binaries are served only from `/api/app/downloads/.../file`. Variable: `APP_DOWNLOAD_DIR=/app/data/app-downloads`.
