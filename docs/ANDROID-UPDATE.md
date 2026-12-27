# Downloads (Android, Windows, macOS…)

## Admin (no app TradingMiu)

**Configurações → Administração → Downloads**

- Escolha a plataforma: **Android** (`.apk`), **Windows** (`.exe`), **macOS** (`.dmg`/`.zip`), **Windows (ZIP)**, **Linux** (`.AppImage` e `.deb`).
- Versão, notas e upload do arquivo — igual para todas.

## API pública

| Rota | Uso |
|------|-----|
| `GET /api/app/downloads` | Lista tudo que está publicado |
| `GET /api/app/downloads/:platform` | Uma plataforma (`android`, `windows`, `macos`, `windows_zip`, `linux`, `linux_deb`) |
| `GET /api/app/downloads/:platform/file` | Baixar o arquivo |
| `GET /api/app/android/latest` | Update in-app no celular (legado) |

Dados em `app_download_release`; arquivos em `data/app-downloads/` (volume Docker `apkdata`).

## Automático a partir do GitHub Releases

No repositório **tradingmiu** (GitHub › Settings › Secrets and variables › Actions):

| Secret | Valor |
|--------|--------|
| `TRADINGMIU_ADMIN_EMAIL` | conta com `role=admin` na API |
| `TRADINGMIU_ADMIN_PASSWORD` | senha dessa conta |

Variável opcional: `TRADINGMIU_API_URL` = `https://tradingmiu.steify.com/api`

- Workflow **android** (tag `v*`): depois de subir APK + ZIP na Release, envia para a API.
- Workflow **sync-server-downloads** (manual): informe a versão (ex. `0.43.4`) — baixa os anexos da Release e publica no servidor (útil para releases antigas).

**Não** configure `location /downloads/` no nginx do site para pastas de APK: o app usa a URL `https://tradingmiu.steify.com/downloads` (página com links). Os binários saem só em `/api/app/downloads/.../file`.

## Variáveis

```env
APP_DOWNLOAD_DIR=/app/data/app-downloads
```

Fallback legado só para Android: `ANDROID_APK_VERSION`, `ANDROID_APK_URL`, …