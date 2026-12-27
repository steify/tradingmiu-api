<p align="center"><img src="docs/img/logo.png" width="200" alt="TradingMiu"></p>

# TradingMiu API

<p align="center"><b>English</b> · <a href="README.pt-BR.md">Português</a></p>

**This is the server behind [TradingMiu](https://github.com/steify/tradingmiu), the charting app for traders.** It takes care of everything that must keep working while the app is closed.

The app already works on your device by itself, with no account. When you create an account, this server steps in.

![Creating an alert in TradingMiu](docs/img/alerts-en.png)

<p align="center"><sub>With an account, alerts created in the app stay active while it is closed.</sub></p>

## What it does

- **Account:** sign in with email and password, or with services such as Google, GitHub and Telegram.
- **Sync:** the same watchlists, layouts, drawings, indicators and alerts on all your devices.
- **Cloud alerts:** watches prices and notifies you on Telegram, on your phone or by webhook, even with the app closed.
- **Community:** profiles, ideas, published scripts, comments and messages.
- **Plans:** subscriptions and billing, with payments processed by Stripe.
- **AI agents:** lets assistants like Claude read quotes, watchlists and alerts from your account, with your permission.

## What it does not do

- **It never receives your exchange keys.** They stay encrypted on your device only.
- **It does not send orders.** Trades go straight from the app to the exchange.

## Do I need to install this?

**Not to use TradingMiu.** Download the [app](https://github.com/steify/tradingmiu/releases/latest) or open [tradingmiu.steify.com](https://tradingmiu.steify.com): the server is already running.

This repository is for people who want to:

- see how account data is handled;
- run their own server;
- connect another system to TradingMiu;
- help improve the project.

## For developers

- [Technical guide: install, configure and routes](docs/en/TECHNICAL.md)
- **Interactive docs:** open `/api/docs` on your server to browse and try the public routes, in 26 languages.
- Guides: [cloud alerts](docs/en/CLOUD-ALERTS.md) · [accounts and logins](docs/en/ACCOUNTS.md) · [Android notifications](docs/en/FIREBASE.md) · [browser notifications](docs/en/WEB-PUSH.md) · [downloads](docs/en/DOWNLOADS.md)
- [What is in each version](CHANGELOG.md)

Found a security problem? Do not open a public issue: see [how to report it privately](SECURITY.md).

## License

**Free and open source**, under the [GNU AGPL-3.0](LICENSE). You can use, study and change it. If you offer this server as a service with your own changes, you must publish their source code.

The server uses the [Pineapple Compiler](https://github.com/steify/Pineapple) to run scripts. It is free for open source and also has commercial plans: contact the team at [contato@steify.com](mailto:contato@steify.com).

---

<sub>TradingView® and Pine Script® are registered trademarks of TradingView, Inc. TradingMiu is not affiliated with TradingView, Inc.</sub>

<p align="center">Made by <a href="https://github.com/fabianomiu">Miu</a> and <a href="https://steify.com">Steify</a>.</p>
