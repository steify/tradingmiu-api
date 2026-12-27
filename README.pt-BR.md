<p align="center"><img src="docs/img/logo.png" width="200" alt="TradingMiu"></p>

# TradingMiu API

<p align="center"><a href="README.md">English</a> · <b>Português</b></p>

**Este é o servidor do [TradingMiu](https://github.com/steify/tradingmiu), o aplicativo de gráficos para traders.** É ele que cuida do que precisa continuar funcionando mesmo com o app fechado.

O app já funciona sozinho no seu aparelho, sem conta. Quando você cria uma conta, este servidor entra em cena.

![Criação de um alerta no TradingMiu](docs/img/alerts-pt.png)

<p align="center"><sub>Com uma conta, os alertas criados no app continuam valendo com ele fechado.</sub></p>

## O que ele faz

- **Conta:** entrada com e-mail e senha ou com serviços como Google, GitHub e Telegram.
- **Sincronização:** listas, layouts, desenhos, indicadores e alertas iguais em todos os seus aparelhos.
- **Alertas na nuvem:** acompanha os preços e avisa pelo Telegram, por notificação no celular ou por webhook, mesmo com o app fechado.
- **Comunidade:** perfis, ideias, scripts publicados, comentários e mensagens.
- **Planos:** assinaturas e cobrança, com o pagamento processado pela Stripe.
- **Agentes de IA:** permite que assistentes como o Claude consultem cotações, listas e alertas da sua conta, com a sua autorização.

## O que ele não faz

- **Não recebe as chaves das suas corretoras.** Elas ficam cifradas só no seu aparelho.
- **Não envia ordens.** A negociação sai direto do app para a corretora.

## Preciso instalar isto?

**Para usar o TradingMiu, não.** Baixe o [app](https://github.com/steify/tradingmiu/releases/latest) ou abra [tradingmiu.steify.com](https://tradingmiu.steify.com): o servidor já está no ar.

Este repositório é para quem quer:

- ver como os dados da conta são tratados;
- ter o próprio servidor;
- integrar outro sistema ao TradingMiu;
- ajudar a melhorar o projeto.

## Para desenvolvedores

- [Guia técnico: instalar, configurar e rotas](docs/TECNICO.md)
- **Documentação interativa:** abra `/api/docs` no seu servidor para ver e testar as rotas públicas, em 26 idiomas.
- Guias: [alertas na nuvem](docs/ALERTAS-NA-NUVEM.md) · [conta e logins](docs/CONTA.md) · [notificações no Android](docs/FIREBASE.md) · [notificações no navegador](docs/WEB-PUSH.md) · [downloads](docs/ANDROID-UPDATE.md)
- [O que há em cada versão](CHANGELOG.md)

Encontrou uma falha de segurança? Não abra uma issue pública: veja [como avisar em particular](SECURITY.md).

## Licença

**Código aberto e gratuito**, sob a [GNU AGPL-3.0](LICENSE). Você pode usar, estudar e modificar. Se oferecer este servidor como serviço com alterações suas, precisa publicar o código delas.

O servidor usa o [Pineapple Compiler](https://github.com/steify/Pineapple) para rodar scripts. Ele é gratuito para código aberto e também tem planos comerciais: fale com a equipe em [contato@steify.com](mailto:contato@steify.com).

---

<sub>TradingView® e Pine Script® são marcas registradas da TradingView, Inc. O TradingMiu não é afiliado à TradingView, Inc.</sub>

<p align="center">Feito por <a href="https://github.com/fabianomiu">Miu</a> e <a href="https://steify.com">Steify</a>.</p>
