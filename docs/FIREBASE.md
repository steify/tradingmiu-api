# Push do Android (Firebase Cloud Messaging) — passo a passo

<p><a href="en/FIREBASE.md">English</a> · <b>Português</b></p>

## No console do Firebase (uma vez, no navegador)
1. https://console.firebase.google.com → **Adicionar projeto** → nome `TradingMiu` (o Google Analytics pode ficar desligado).
2. No projeto: **Adicionar app › Android** → nome do pacote **`com.miu.tradingmiu`** (apelido: TradingMiu). O SHA-1 não é necessário para push.
3. Baixar o **`google-services.json`** e pular os passos de SDK (o app já está pronto).
   - Esse arquivo identifica o app (não é segredo de servidor). Vai como segredo do GitHub para não ficar no repositório:
     repositório do app › Settings › Secrets and variables › Actions › **New repository secret**
     `GOOGLE_SERVICES_JSON` = conteúdo do arquivo. A partir daí, todo APK gerado já sai com o push ligado.
4. **Configurações do projeto › Contas de serviço › Gerar nova chave privada** → baixa um JSON.
   - **Esse sim é segredo**: fica só no servidor (nunca no GitHub nem em mensagens). No `.env`:
     `FIREBASE_SERVICE_ACCOUNT=$(base64 -w0 arquivo.json)`.
5. (Já vem ligado em projetos novos) **Cloud Messaging API (V1)** ativa em Configurações do projeto › Cloud Messaging.

## Como funciona
- O app (Android, logado) pede o token do Firebase e registra em `POST /api/push/devices`.
- Quando um alerta da nuvem dispara, o servidor manda pelo Telegram (se ligado) **e** por push para os aparelhos da conta.
- Token inválido (app desinstalado) é removido sozinho. Até 10 aparelhos por conta.
- No app: Notificações de alerta › "Notificação no celular (push)". Android 13+ pede permissão de notificação.
