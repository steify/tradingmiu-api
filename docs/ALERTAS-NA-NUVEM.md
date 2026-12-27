# Alertas na nuvem — o que o servidor faz e o que precisa no servidor

<p><a href="en/CLOUD-ALERTS.md">English</a> · <b>Português</b></p>

## O que é
O app manda os alertas da conta para a API (`PUT /api/alerts`). O servidor acompanha os preços o tempo todo,
nas mesmas fontes do app (`src/alerts/sources.ts`): Binance e Bybit pelo WebSocket próprio; OKX, Bitget, BingX, Coinbase,
Hyperliquid e as demais corretoras com canal público pelo WebSocket do módulo compartilhado; as outras corretoras do CCXT
pelo CCXT Pro; Binance.US e corretoras sem canal público a cada 2–3 s; Yahoo Finance (ações, índices, forex, juros) a cada
15 s; Polymarket/Kalshi a cada 30 s; Banco Central e Medo e Ganância a cada 10 min — tudo pela API pública, sem chave.
Quando um alerta dispara: Telegram (**@TradingMiuBot**), push (Android/site), webhooks do alerta e, para o app aberto (Windows/site),
na hora pelo `GET /api/alerts/stream` (Server-Sent Events, via Redis — funciona com várias réplicas).
No nginx, a rota do stream precisa de `proxy_buffering off` (a API já manda `X-Accel-Buffering: no`) e
`proxy_read_timeout` acima de 30 s (há um ping a cada 25 s).

Tipos nesta etapa:
- **Preço** — cruzar / cruzar para cima / cruzar para baixo um nível, com opção "uma vez".
- **Pine Script®** — o script roda no servidor com o **Pineapple Compiler**, a cada vela nova e a cada atualização de preço
  durante a vela; dispara os `alert()` e `alertcondition()` como no app. Laços param em 500 mil voltas ou 2 s por execução;
  até 64 `request.security` únicos por script. (`PINE_PINEAPPLE=primary|shadow|off` escolhe o motor; o antigo PineTS volta
  com `PINE_PINETS=true`, num processo separado sem variáveis de ambiente, sem gravar em disco, sem processos e sem rede.)
  Os scripts rodam em processos isolados, sem segredos, rede nem disco (`PINEAPPLE_WORKERS`, `PINEAPPLE_HEAP_MB`). Um script
  que passa do limite de memória ou de tempo é desligado sem afetar os outros.
- **Multi Alerts RSI** — 10 ativos × 4 tempos gráficos, a mesma lógica do indicador do app.

## Endpoints
| Método | Caminho | Uso |
|---|---|---|
| GET | `/api/telegram` | situação (bot configurado? conversa ligada?) |
| POST | `/api/telegram/link` | link `t.me/TradingMiuBot?start=<código>` (uso único, 15 min) |
| DELETE | `/api/telegram` | desliga a conversa |
| POST | `/api/telegram/test` | mensagem de teste |
| POST | `/api/telegram/webhook` | **chamado pelo Telegram** (exige o cabeçalho com o segredo) |
| GET / PUT | `/api/alerts` | lista / sincroniza os alertas (o app manda a lista completa) |
| GET | `/api/alerts/log` | últimos disparos |
| GET | `/api/alerts/engine` | situação do avaliador (só admin) |
| GET | `/api/push` | push configurado? quantos aparelhos |
| POST / DELETE | `/api/push/devices` | registra / remove o aparelho (token do Firebase) |
| POST | `/api/push/test` | push de teste |

Limites por plano (`src/plans/plans.ts`): Free 50 de preço + 5 de script, Pro 100 + 20, Trader com limite de uso justo
(até 100 de script). Webhooks: só `http(s)` nas portas 80/443, nunca endereços internos.

## Configuração no servidor
1. **Bot do Telegram** (@BotFather):
   - se ainda não existir, criar o **@TradingMiuBot** e guardar o token **só no `.env`** (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME=TradingMiuBot`);
   - `/setdomain` → o seu domínio (login com Telegram);
   - `/setcommands` → `start - Ligar esta conversa à conta` · `status - Ver a ligação` · `stop - Parar de receber`;
   - gerar o segredo: `openssl rand -hex 32` → `TELEGRAM_WEBHOOK_SECRET`;
   - registrar o webhook (uma vez, depois do deploy):
     ```
     curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
       -d url=https://<seu-domínio>/api/telegram/webhook \
       -d secret_token=$TELEGRAM_WEBHOOK_SECRET \
       -d 'allowed_updates=["message"]' -d drop_pending_updates=true
     curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo"
     ```
2. **Nginx/Caddy**: `POST /api/telegram/webhook` precisa ser alcançável pelo Telegram (HTTPS válido, sem senha/basic auth nem
   bloqueio por IP nesse caminho).
3. **Saída de rede do VPS** (o servidor abre as conexões): `fapi.binance.com`, `api.binance.com`, `fstream.binance.com:443`,
   `stream.binance.com:9443`, `api.bybit.com`, `stream.bybit.com`, `api.telegram.org`.
   **Importante:** a Binance recusa IPs de alguns países (EUA e outros) com HTTP 451. Testar no VPS:
   ```
   curl -s -o /dev/null -w '%{http_code}\n' https://fapi.binance.com/fapi/v1/ping   # precisa dar 200
   curl -s -o /dev/null -w '%{http_code}\n' https://api.binance.com/api/v3/ping      # precisa dar 200
   curl -s -o /dev/null -w '%{http_code}\n' https://api.bybit.com/v5/market/time     # precisa dar 200
   ```
   Se der 451/403, o VPS precisa estar em outra região (ou os alertas da Binance não vão funcionar na nuvem).
4. **Relógio do VPS sincronizado (NTP)** — o fechamento das velas é calculado pelo horário do servidor.
5. **Uma instância avalia**: com uma réplica não precisa fazer nada. Com várias, a trava no Redis garante que só uma
   avalia; para desligar numa réplica: `ALERTS_WORKER=false`.
   O motor roda num processo próprio, iniciado e vigiado pela API. Para tê-lo em outro contêiner: `ALERTS_WORKER=false` na API e
   `node dist/alerts/worker.js` no outro, com o mesmo `.env`. A situação aparece em `GET /api/health/alerts` (`engineProcess`).
6. **Acompanhamento**: logs com o prefixo `[Alertas]`, `[Market]` e `[Telegram]`; `GET /api/alerts/engine` com um usuário admin.
7. **Backup do Postgres** passa a incluir os alertas dos usuários.

Push do Android (Firebase): ver [FIREBASE.md](FIREBASE.md) — no servidor só falta `FIREBASE_SERVICE_ACCOUNT`.

