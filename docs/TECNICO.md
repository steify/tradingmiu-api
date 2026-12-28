# TradingMiu API: guia técnico

[English](en/TECHNICAL.md) · [Voltar ao README](../README.pt-BR.md)

Um servidor em **Rust (Axum)** atende a porta da API, com NestJS 12 por trás, PostgreSQL 16 e Redis 7. O Rust responde 117 das 136 rotas e decide os alertas de preço e Multi Alerts RSI. Também inicia e vigia o Node, que cuida do login social, Stripe, MCP, envio das mensagens, corretoras do CCXT e alertas Pine Script® (com o **Pineapple Compiler**, copiado em `src/alerts/pineapple/` pela Action **pineapple.yml**, que abre um pull request a cada mudança em `steify/Pineapple`). Detalhes em [api-rs/README.md](../api-rs/README.md).

## Rodar (Docker)
```bash
cp .env.example .env   # edite senhas e JWT_SECRET (openssl rand -base64 48)
docker compose up -d --build
curl http://127.0.0.1:3050/api/health
```
Postgres e Redis não expõem porta no host; a API escuta só em `127.0.0.1:3050`.
Migrations rodam no boot (`MIGRATIONS_RUN=false` desliga; manual: `npm run migration:run`).
O admin inicial é criado a partir de `ADMIN_EMAIL`/`ADMIN_PASSWORD` se ainda não existir.

## Documentação interativa

`GET /api/docs` abre a documentação das rotas públicas nos 26 idiomas do app, com teste de chamadas e exemplos de código ([Scalar](https://github.com/scalar/scalar), licença MIT).
O idioma segue o navegador e pode ser trocado na página ou no endereço (`/api/docs?lang=pt`). O OpenAPI fica em `/api/docs/openapi.<idioma>.json`.
O Scalar é servido daqui, sem CDN nem telemetria.

## Endpoints (prefixo `/api`)
| Método | Rota | Auth |
|---|---|---|
| POST | `/auth/signup` `{email,password}` | — |
| POST | `/auth/login` `{email,password}` (throttle Redis) | — |
| POST | `/auth/refresh` `{refreshToken}` (rotativo; reuso revoga a família) | — |
| POST | `/auth/logout` `{refreshToken}` | — |
| GET | `/me` | Bearer |
| GET | `/account` | Bearer. Perfil, senha configurada, identidades e contagens. Ver [docs/CONTA.md](CONTA.md) |
| GET | `/auth/identities` | Bearer. Google/GitHub/Telegram ligados e quantos outros logins existem |
| POST | `/auth/oauth/:p/link` | Bearer. `p` = google\|github\|telegram. Devolve a URL do provedor/widget para vincular à sessão atual |
| DELETE | `/auth/identities/:provider` | Bearer. Desvincula se sobrar outro jeito de entrar |
| GET/PUT | `/state` `{data, baseVersion?}` (jsonb por usuário; chaves de token do Telegram são descartadas) | Bearer |
| GET | `/admin/users?q=&page=&limit=`, `/admin/stats` | admin |
| PATCH | `/admin/users/:id/role` `{role}`, `/admin/users/:id/disabled` `{disabled}` | admin |
| POST | `/admin/users/:id/reset-password` `{password}` | admin |
| GET | `/auth/providers` → `{providers:[...]}` (só os configurados) | — |
| GET | `/auth/oauth/:p/start?app=web\|android\|desktop&cc=<PKCE>[&port=][&page=m]` (p = google, apple, github, telegram, x) | — |
| GET/POST | `/auth/oauth/:p/callback` (retorno do provedor) | — |
| POST | `/auth/oauth/exchange` `{code, verifier}` → tokens | — |
| GET | `/health` | — |
| GET | `/app/downloads`, `/app/downloads/:platform`, `…/file` | —. Instaladores (ver [docs/ANDROID-UPDATE.md](ANDROID-UPDATE.md)) |
| GET | `/app/android/latest`, `/app/android/download` | —. Update in-app no celular |
| GET | `/admin/downloads` | admin. Todas as plataformas |
| POST | `/admin/downloads/:platform` | admin. `multipart`: `version`, `notes`, `file` |
| PUT | `/admin/downloads/:platform/notes` | admin. `{notes}` |
| — | Painel admin | No app: Configurações → Administração (`role=admin`) |

Login/signup devolvem `{accessToken, refreshToken, expiresIn, user}`. Access token JWT dura 15 min.

## Login social
Fluxo: o app gera um segredo (`verifier`) e abre no navegador `/auth/oauth/:p/start` com `cc = base64url(sha256(verifier))`.
Depois do provedor, a API cria a conta (ou vincula pelo email verificado) e devolve um código de uso único (2 min):
web → `https://…/#tmcode=…` · Android → `tradingmiu://auth?code=…` · Windows/Mac → `http://127.0.0.1:<port>/cb?code=…`.
O app troca `{code, verifier}` em `/auth/oauth/exchange` pelos tokens (mesmo formato do login com senha).
X e Telegram não informam email: a conta fica sem email (nome/usuário em `displayName`). Credenciais: veja `.env.example`.

Conta já logada liga ou desliga Google, GitHub ou Telegram por outra rota (`POST /auth/oauth/:p/link`), sem callback novo e sem usar o email como chave. Contrato, erros e o que `GET /account` conta: [docs/CONTA.md](CONTA.md).
`POST /auth/logout` revoga a família do refresh token enviado. Não invalida o access token; se o app só apagar o token localmente, o servidor não revoga nada.

## Alertas na nuvem
Avaliação dos alertas no servidor (Binance/Bybit) com envio pelo @TradingMiuBot no Telegram.
Endpoints, variáveis e passo a passo do deploy: [docs/ALERTAS-NA-NUVEM.md](ALERTAS-NA-NUVEM.md).
Push do Android: [docs/FIREBASE.md](FIREBASE.md).

## Limites de uso
Por IP: 1.200 pedidos/min, 60 pedidos de login/min e 150 conexões abertas. Por conta: 600 pedidos/min e 200 gravações/min.
Acima do limite, a API responde `429` com `Retry-After`. Mude pelas variáveis `RATE_*` do `.env`.
