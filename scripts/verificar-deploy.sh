#!/usr/bin/env bash
# Confere se a versão nova da API está no ar. Só lê páginas públicas, não usa senha.
# Uso: scripts/verificar-deploy.sh [https://tradingmiu.steify.com/api]
set -uo pipefail
API="${1:-https://tradingmiu.steify.com/api}"; API="${API%/}"; bad=0
ok() { echo "OK     $1"; }; no() { echo "FALTA  $1"; bad=1; }
H=$(curl -sS -m 15 "$API/health") || H=
A=$(curl -sS -m 15 "$API/health/alerts") || A=
B=$(curl -sS -m 15 "$API/plan/billing") || B=
has() { printf '%s' "$1" | grep -Eq "$2"; }
num() { printf '%s' "$A" | grep -Eo "\"$1\":[0-9]+" | head -1 | cut -d: -f2; }
has "$H" '"status":"ok"' && ok "API, banco e Redis respondendo" || no "API com problema: ${H:-sem resposta}"
has "$H" '"server":"axum"' && ok "servidor em Rust (Axum) na frente" || no "servidor em Rust ausente (versão antiga ou API_FRONT=node)"
if has "$A" '"engineProcess":\{'; then ok "versão nova no ar (API ligada há $(num apiUpS) s)"; else no "a API ainda é a versão antiga (sem engineProcess): git pull && docker compose up -d --build"; fi
has "$A" '"leader":true' && ok "motor de alertas avaliando" || no "motor de alertas parado (normal nos primeiros 40 s; se continuar, ver: docker compose logs api)"
has "$A" '"rulesWithProblem":0[,}]' && ok "nenhum alerta com problema" || no "alertas com problema: $(num rulesWithProblem)"
has "$B" '"enabled":true' && ok "Stripe ligada" || no "Stripe desligada: conferir STRIPE_SECRET_KEY no .env e recriar o contêiner"
[ "$bad" = 0 ] && echo "Tudo certo." || echo "Há pendências acima."
exit "$bad"
