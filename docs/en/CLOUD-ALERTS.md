# Cloud alerts

## What it does
The app sends the account's alerts to the API (`PUT /api/alerts`). The server watches prices all the time, on the same
data sources as the app (`src/alerts/sources.ts`), using only public APIs (no keys):

| Source | How |
|---|---|
| Binance (perpetual and spot), Bybit | WebSocket |
| OKX, Bitget, BingX, Coinbase, Hyperliquid and the other exchanges with a public stream | WebSocket (shared exchange module) |
| Binance.US and exchanges without a public stream | REST every 2–3 s |
| Other CCXT exchanges | CCXT Pro WebSocket, loaded only when an alert uses them |
| Yahoo Finance (stocks, indices, forex, rates) | every 15 s |
| Polymarket, Kalshi | every 30 s |
| Banco Central do Brasil (SGS), Fear & Greed index | every 10 min |

When an alert fires it goes to Telegram (**@TradingMiuBot**), push (Android app and browsers), webhooks set on the alert,
and — for open apps (Windows, web) — immediately through `GET /api/alerts/stream` (Server-Sent Events over Redis, so it
works with several replicas). In nginx, the stream route needs `proxy_buffering off` (the API already sends
`X-Accel-Buffering: no`) and `proxy_read_timeout` above 30 s (there is a ping every 25 s).

## Alert types
- **Price** — crossing / crossing up / crossing down a level, optionally only once.
- **Pine Script®** — the indicator or strategy script runs on the server with the **Pineapple Compiler**. It runs on
  every new bar and on every price update during the bar, and fires `alert()` and `alertcondition()` like the app.
  Loops stop after 500,000 iterations or 2 s per run; `request.security` is limited to 64 unique calls per script.
  (`PINE_PINEAPPLE=primary|shadow|off` selects the engine; the legacy PineTS runner can be turned back on with
  `PINE_PINETS=true` and runs in an isolated process without environment variables, disk writes, child processes or network.)
  Scripts run in isolated processes with no secrets, network or disk access (`PINEAPPLE_WORKERS`, `PINEAPPLE_HEAP_MB`). A script
  that exceeds the memory or time limit is switched off without affecting the others.
- **Multi Alerts RSI** — 10 symbols × 4 timeframes, with the same logic as the indicator in the app.

## Limits
Per account and plan (`src/plans/plans.ts`): Free 50 price + 5 script alerts, Pro 100 + 20, Trader with fair-use limits
(up to 100 script alerts). Webhooks: only `http(s)` on ports 80/443, never internal addresses.

## Endpoints
| Method | Path | Use |
|---|---|---|
| GET / PUT | `/api/alerts` | list / sync the alerts (the app sends the full list) |
| GET | `/api/alerts/stream` | live firings for open apps (SSE) |
| GET | `/api/alerts/log` | latest firings |
| GET / POST | `/api/alerts/read` | read marks shared between devices |
| POST | `/api/alerts/webhook-test` | send a test webhook (5 per minute) |
| GET | `/api/alerts/engine` | evaluator status (admin only) |
| GET | `/api/telegram` | status (bot configured? chat linked?) |
| POST | `/api/telegram/link` | `t.me/TradingMiuBot?start=<code>` link (single use, 15 min) |
| DELETE | `/api/telegram` | unlink the chat |
| POST | `/api/telegram/test` | test message |
| POST | `/api/telegram/webhook` | **called by Telegram** (requires the secret header) |
| GET | `/api/push` | push configured? how many devices |
| POST / DELETE | `/api/push/devices` | register / remove an Android device (Firebase token) |
| POST | `/api/push/test` | test push |

## Server setup
1. **Telegram bot** (@BotFather):
   - create the bot and keep the token **only in `.env`** (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`);
   - `/setdomain` → your domain (Telegram login);
   - `/setcommands` → `start - Link this chat to the account` · `status - Show the link` · `stop - Stop receiving`;
   - secret: `openssl rand -hex 32` → `TELEGRAM_WEBHOOK_SECRET`;
   - register the webhook once, after the deploy:
     ```
     curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
       -d url=https://<your-domain>/api/telegram/webhook \
       -d secret_token=$TELEGRAM_WEBHOOK_SECRET \
       -d 'allowed_updates=["message"]' -d drop_pending_updates=true
     curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo"
     ```
2. **nginx/Caddy**: `POST /api/telegram/webhook` must be reachable by Telegram (valid HTTPS, no basic auth or IP block on that path).
3. **Outgoing network**: the server opens the connections to the exchanges and to `api.telegram.org`.
   Binance refuses IPs from some countries with HTTP 451 — test from the server:
   ```
   curl -s -o /dev/null -w '%{http_code}\n' https://fapi.binance.com/fapi/v1/ping   # must be 200
   curl -s -o /dev/null -w '%{http_code}\n' https://api.binance.com/api/v3/ping      # must be 200
   curl -s -o /dev/null -w '%{http_code}\n' https://api.bybit.com/v5/market/time     # must be 200
   ```
4. **Clock in sync (NTP)** — bar closes are computed from the server time.
5. **One evaluator**: with several replicas, a Redis lock keeps a single evaluator; `ALERTS_WORKER=false` turns it off on a replica.
   The engine runs in its own process, started and watched by the API. To run it in another container, set `ALERTS_WORKER=false`
   on the API and run `node dist/alerts/worker.js` there with the same `.env`. Its status is in `GET /api/health/alerts` (`engineProcess`).
6. **Monitoring**: logs prefixed `[Alertas]`, `[Market]`, `[Telegram]`, `[Push]`; `GET /api/health/alerts`.
7. **Backups**: the PostgreSQL backup now holds the users' alerts.

Android push: [FIREBASE.md](FIREBASE.md). Browser push: [WEB-PUSH.md](WEB-PUSH.md).
