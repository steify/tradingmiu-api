# TradingMiu API: technical guide

[Português](../TECNICO.md) · [Back to the README](../../README.md)

A **Rust (Axum)** server on the API port, NestJS 12 behind it, PostgreSQL 16 and Redis 7. The Rust server answers 117 of the
136 routes and decides price and Multi Alerts RSI alerts; it also starts and watches the Node process, which handles social login, Stripe,
MCP, message delivery, CCXT exchanges and Pine Script® alerts (with the **Pineapple Compiler**, a copy lives in `src/alerts/pineapple/`, updated by the **pineapple.yml** Action, which opens a pull request for each change in `steify/Pineapple`).
Details: [api-rs/README.md](../../api-rs/README.md).

## Run (Docker)
```bash
cp .env.example .env   # set passwords and JWT_SECRET (openssl rand -base64 48)
docker compose up -d --build
curl http://127.0.0.1:3050/api/health
```
PostgreSQL and Redis do not publish ports on the host; the API listens only on `127.0.0.1:3050` (put nginx/Caddy with HTTPS
in front). Migrations run at boot. The first admin is created from `ADMIN_EMAIL` / `ADMIN_PASSWORD`.

Every optional feature turns on only when its variables are in `.env` (see `.env.example`): social login (Google, GitHub,
Microsoft, Facebook, X, Apple, Telegram), Telegram alerts, Android push (Firebase), web push (VAPID) and Stripe.

## Interactive docs

`GET /api/docs` opens the public routes documentation in the app's 26 languages, with live requests and code samples ([Scalar](https://github.com/scalar/scalar), MIT license).
The language follows the browser and can be changed on the page or in the address (`/api/docs?lang=pt`). The OpenAPI file is at `/api/docs/openapi.<language>.json`.
Scalar is served from this server, with no CDN or telemetry.

## Main endpoints (prefix `/api`)
| Method | Route | Auth |
|---|---|---|
| POST | `/auth/signup` `{email,password}` (limited per IP) | — |
| POST | `/auth/login` `{email,password}` (brute-force throttle) | — |
| POST | `/auth/refresh` `{refreshToken}` (rotating; reuse revokes the family) | — |
| POST | `/auth/logout` `{refreshToken}` | — |
| GET | `/auth/providers` → configured social logins | — |
| GET | `/auth/oauth/:p/start?app=web\|android\|desktop&cc=<PKCE>` · `/auth/oauth/:p/callback` · POST `/auth/oauth/exchange` | — |
| GET | `/me`, `/account` · DELETE `/account` | Bearer |
| GET/PUT | `/state` (per-user sync blob) | Bearer |
| GET/PUT | `/alerts` · `/alerts/stream` · `/alerts/log` | Bearer |
| GET/POST/DELETE | `/telegram`, `/push`, `/push/devices`, `/push/web` | Bearer |
| GET/POST | `/plan`, `/plan/catalog`, `/plan/billing`, `/plan/checkout`, `/plan/portal` · POST `/plan/stripe/webhook` (signed) | mixed |
| … | `/community/*` (profiles, posts, scripts, comments, messages, reports) | Bearer |
| GET | `/news` · `/health` · `/app/downloads` | — |
| POST | `/mcp` (Model Context Protocol, `Bearer tmm_…` token created in the app) | MCP token |
| … | `/admin/*` | admin |

Access token: JWT, 15 min. Login and exchange answer `{accessToken, refreshToken, expiresIn, user}`.

## Usage limits
Per IP: 1,200 requests/min, 60 sign-in requests/min and 150 open connections. Per account: 600 requests/min and 200 writes/min.
Over the limit the API answers `429` with `Retry-After`. Change them with the `RATE_*` variables in `.env`.
