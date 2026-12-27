# Rust server (Axum)

**English** · [Português](#servidor-em-rust-axum)

Listens on the API port, applies rate limits, answers most routes and forwards the rest to the Node server, which it starts, watches and restarts. If Node goes down, the routes in Rust keep working.

- **In Rust:** sign-up, sign-in and sessions, account, sync, alerts and live stream, community, messages, plans, downloads, administration, and the engine for price and Multi Alerts RSI alerts.
- **In Node:** social login, Stripe, MCP, message delivery (Telegram, push, webhooks), CCXT exchanges and Pine Script® alerts.

## Alert engine
`src/engine.rs` (rules), `src/feed.rs` (connections), `src/sources.rs` (39 price sources) and `src/calc.rs` (math). Rust decides and Node delivers. Node also keeps calculating as a backup: if Rust stops reporting for 6 seconds, Node takes over. The same crossing seen by both is delivered once.

`API_ENGINE=primary` is the default. `shadow` only compares, and Node decides. `off` turns it off. Status: `GET /api/health` (`engine`).

| How it arrives | Sources |
|---|---|
| Ready candles by WebSocket | Binance, Binance.US, Bybit, OKX, Bitget, BingX, Hyperliquid, Upbit, Gate, KuCoin, MEXC, HTX, Crypto.com, Bitfinex, Kraken, Gemini, Deepcoin, Poloniex, XT, Deribit, Aster |
| Quotes by WebSocket, candles built here | Coinbase, Yahoo Finance, Polymarket, Foxbit, Mercado Bitcoin, Upbit (daily and weekly) |
| Polled every 2 s | PancakeSwap, Uniswap and Meteora (DexScreener), PrimeXBT: no public WebSocket |
| Polled every 5 s | Kalshi: the WebSocket needs a key |
| Polled every 10 min | Central Bank of Brazil, Fear & Greed: daily data |

If the live channel drops, the source is polled until it comes back. After changing texts: `npm run build && node scripts/i18n-rust.js`.

## Performance (2 cores, 3,000 accounts)
| Route | Node | Axum |
|---|---|---|
| `GET /alerts` | 1,243/s | 12,396/s |
| `PUT /alerts` | 842/s | 1,588/s |
| `GET /alerts/read` | 2,312/s | 25,349/s |
| `GET /alerts/log` | 2,033/s | 10,896/s |
| `GET /state/sync` | 1,208/s | 2,908/s |
| `GET /state` | 983/s | 1,959/s |
| `PUT /state` | 299/s | 407/s |
| `GET /community/feed` | 796/s | 3,686/s |
| `GET /community/scripts` | 349/s | 548/s |
| `GET /community/dm-unread` | 2,062/s | 8,684/s |
| `GET /me` | 1,345/s | 12,604/s |
| `POST /auth/login` (Argon2id, expensive on purpose) | 137/s | 110/s |
| `GET /plan` | 2,096/s | 17,710/s |
| `GET /app/downloads` | 4,152/s | 22,992/s |

Optional variables: `API_FRONT=node` (Node only), `API_NODE_PORT`, `API_DB_POOL`.

---

# Servidor em Rust (Axum)

Atende a porta da API, aplica os limites de uso, responde a maior parte das rotas e repassa as outras ao servidor em Node, que ele inicia, vigia e reinicia. Se o Node cair, as rotas em Rust continuam funcionando.

- **Em Rust:** cadastro, login e sessões, conta, sincronização, alertas e transmissão ao vivo, comunidade, mensagens, planos, downloads, administração e o motor dos alertas de preço e Multi Alerts RSI.
- **Em Node:** login social, Stripe, MCP, envio das mensagens (Telegram, push, webhooks), corretoras do CCXT e alertas Pine Script®.

## Motor de alertas
`src/engine.rs` (regras), `src/feed.rs` (conexões), `src/sources.rs` (39 fontes de preço) e `src/calc.rs` (contas). O Rust decide e o Node envia. O Node também continua calculando, de reserva: se o Rust ficar 6 segundos sem dar sinal, o Node assume. O mesmo cruzamento visto pelos dois sai uma vez só.

`API_ENGINE=primary` é o padrão. `shadow` só compara, e o Node decide. `off` desliga. Situação: `GET /api/health` (`engine`).

| Como chega | Fontes |
|---|---|
| Vela pronta por WebSocket | Binance, Binance.US, Bybit, OKX, Bitget, BingX, Hyperliquid, Upbit, Gate, KuCoin, MEXC, HTX, Crypto.com, Bitfinex, Kraken, Gemini, Deepcoin, Poloniex, XT, Deribit, Aster |
| Cotação por WebSocket, vela montada aqui | Coinbase, Yahoo Finance, Polymarket, Foxbit, Mercado Bitcoin, Upbit (diário e semanal) |
| Consulta a cada 2 s | PancakeSwap, Uniswap e Meteora (DexScreener), PrimeXBT: sem WebSocket público |
| Consulta a cada 5 s | Kalshi: o WebSocket exige chave |
| Consulta a cada 10 min | Banco Central, Medo e Ganância: o dado é diário |

## Desempenho (2 núcleos, 3.000 contas)
| Rota | Node | Axum |
|---|---|---|
| `GET /alerts` | 1.243/s | 12.396/s |
| `PUT /alerts` | 842/s | 1.588/s |
| `GET /alerts/read` | 2.312/s | 25.349/s |
| `GET /alerts/log` | 2.033/s | 10.896/s |
| `GET /state/sync` | 1.208/s | 2.908/s |
| `GET /state` | 983/s | 1.959/s |
| `PUT /state` | 299/s | 407/s |
| `GET /community/feed` | 796/s | 3.686/s |
| `GET /community/scripts` | 349/s | 548/s |
| `GET /community/dm-unread` | 2.062/s | 8.684/s |
| `GET /me` | 1.345/s | 12.604/s |
| `POST /auth/login` (Argon2id, de propósito caro) | 137/s | 110/s |
| `GET /plan` | 2.096/s | 17.710/s |
| `GET /app/downloads` | 4.152/s | 22.992/s |
