# servidor da frente, em Rust (Axum): ver api-rs/
FROM rust:1-alpine AS front
RUN apk add --no-cache musl-dev gcc make
WORKDIR /src
COPY api-rs/Cargo.toml api-rs/Cargo.lock ./
COPY api-rs/src ./src
RUN cargo build --release --locked

FROM node:26.13.1-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26.13.1-alpine
WORKDIR /app
ENV NODE_ENV=production
# regras Pine ao vivo clonam o estado a cada tick: young generation maior = bem menos coletas menores
ENV NODE_OPTIONS=--max-semi-space-size=64
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
COPY package.json ./
COPY --from=front /src/target/release/tm-api ./tm-api
RUN mkdir -p /app/data/app-downloads && chown -R node:node /app/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
# o servidor em Rust atende a porta e inicia o Node por dentro. API_FRONT=node no .env volta ao modo antigo (só emergência)
CMD ["sh", "-c", "if [ \"$API_FRONT\" = node ]; then exec node dist/main.js; else exec ./tm-api; fi"]
