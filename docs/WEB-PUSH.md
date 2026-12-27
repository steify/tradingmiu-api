# Web Push (site e PWA) — notificações dos alertas na nuvem no navegador

<p><a href="en/WEB-PUSH.md">English</a> · <b>Português</b></p>

## Onde funciona
| Onde | Como chega o alerta com o app fechado |
|---|---|
| Site tradingmiu.steify.com no Chrome/Edge/Firefox (Windows, Mac, Linux, Android) e o site instalado como app (PWA) | **Web Push** (este documento) |
| iPhone/iPad | Web Push só com o site adicionado à Tela de Início (iOS 16.4+) |
| APK do Android | Firebase (docs/FIREBASE.md) |
| App do Windows (Electron) | O Electron não tem serviço de push; o app fica na bandeja (opção do app) e mostra os alertas da conta como notificação do Windows |
| Todos | Telegram (@TradingMiuBot) |

## No servidor (uma vez)
1. Gerar o par de chaves: `npx web-push generate-vapid-keys`.
2. No `.env` da API: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT=mailto:<e-mail do projeto>`; reiniciar.
   Não trocar as chaves depois: todas as inscrições ficam inválidas e cada navegador precisa ativar de novo.
3. O site precisa servir `/sw.js` e `/manifest.webmanifest` na raiz (já vêm no build web do app; ver Dockerfile do tradingmiu).
4. Rede: o VPS precisa de saída HTTPS para `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com` e `*.push.apple.com`.

## API
- `GET /api/push` → `{ enabled, devices, web: { enabled, key, subs } }` (`key` = chave pública VAPID).
- `POST /api/push/web` `{ endpoint, keys: { p256dh, auth }, label? }` → registra o navegador (até 10 por conta).
  Só aceita endpoints dos serviços de push dos navegadores (Google, Mozilla, Microsoft, Apple).
- `DELETE /api/push/web` `{ endpoint }`.
- Disparo: cada alerta na nuvem vai para o Telegram, para o Android (Firebase) e para os navegadores inscritos.
  Inscrição vencida (404/410) é removida sozinha.
