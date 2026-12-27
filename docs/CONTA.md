# Conta, dados salvos e vínculo Google/GitHub/Telegram

<p><a href="en/ACCOUNTS.md">English</a> · <b>Português</b></p>

Prefixo `/api`. Auth é `Authorization: Bearer <accessToken>`, exceto onde a tabela diz o contrário.
Datas saem em ISO-8601. Corpo de erro padrão do Nest:

```json
{ "statusCode": 409, "message": "texto", "error": "Conflict" }
```

Validação (campo a mais, tipo errado) responde 400 com `message` em array.
Não há cookie de sessão. O access token é JWT (padrão 15 min). O refresh é opaco (`<id>.<segredo>`).

## O que já existia

| Método | Caminho | Auth | Resposta |
|---|---|---|---|
| GET | `/me` | Bearer | perfil público, sem senha e sem identidades |
| POST | `/auth/logout` | o próprio refresh | 204 vazio |

`GET /me` devolve só:

```json
{
  "id": "uuid",
  "email": "ana@example.com",
  "displayName": "Ana",
  "role": "user",
  "disabled": false,
  "createdAt": "2026-01-01T00:00:00.000Z",
  "lastLoginAt": "2026-01-02T00:00:00.000Z"
}
```

`email`, `displayName` e `lastLoginAt` podem ser `null`. Não mudou.

### Sair

`POST /auth/logout` com `{ "refreshToken": "<id>.<segredo>" }`.

- 204 sempre, inclusive se o refresh for inválido.
- Se o segredo confere, revoga a família daquele refresh (o refresh deixa de renovar access token).
- Não lê o access token e não o invalida. Ele continua válido até `exp` (padrão 900 s).
- Não há lista de revogação do JWT. Se o app só apagar os tokens na memória e não chamar esta rota, o servidor não revoga nada.

## Perfil e o que está salvo

`GET /account` com Bearer. `Cache-Control: no-store`. 401 sem sessão.

```json
{
  "user": { "id": "uuid", "email": "ana@example.com", "displayName": null, "role": "user", "disabled": false, "createdAt": "…", "lastLoginAt": "…" },
  "hasPassword": true,
  "identities": [
    { "provider": "google", "username": null, "email": "ana@gmail.com" }
  ],
  "extraLogins": 0,
  "data": {
    "state": { "saved": true, "version": 3, "updatedAt": "…" },
    "lists": 2,
    "items": 5,
    "labels": 1,
    "alerts": 4
  }
}
```

Tudo é do usuário do JWT. A query usa `user_id` / `id` desse usuário. Um campo `owner` dentro do JSON não escolhe a linha.

- `hasPassword`: existe `password_hash` não vazio. Ter email não conta como senha.
- `identities`: só `google`, `github` e `telegram` desta conta. Campos: `provider`, `username`, `email` (o email que o provedor informou, ou `null`). Não vai `subject`, hash, token de refresh, token do provedor, chat do Telegram nem push.
- `extraLogins`: quantidade de identidades de outros provedores já suportados no login (microsoft, facebook, apple, x). Sem nome, email ou subject. Elas contam como jeito de entrar na hora de desvincular, mas esta API não lista, liga nem desliga esses provedores.
- `data.state`: existe linha em `user_state`? `version` 0 e `updatedAt` null se não existe. O JSON do estado não volta aqui.
- `data.alerts`: quantidade de linhas em `alert_rules` deste usuário (não é o histórico `alert_events`).
- `lists` / `items` / `labels` saem do JSON de `user_state.data`, contando arrays. A primeira chave que existir ganha:
  - listas: `lists`, senão `listas`, senão `watchlists`
  - etiquetas: `labels`, senão `etiquetas`, senão `tags`
  - itens: dentro de cada lista, `items`, senão `itens`, senão `symbols`. Se nenhuma lista tiver esses arrays, usa `items` ou `itens` na raiz. Lista cujo elemento é string conta 1 item.
- Se o app gravar outras chaves, a contagem correspondente fica 0. Se a mesma coleção estiver na lista e de novo na raiz, só a de dentro da lista entra.

## Listar identidades

`GET /auth/identities` com Bearer. `Cache-Control: no-store`.

```json
{ "identities": [ { "provider": "github", "username": "miu", "email": "miu@ex.com" } ], "extraLogins": 1 }
```

Mesma forma de `identities` e `extraLogins` de `GET /account`. 401 sem sessão.

## Vincular Google, GitHub ou Telegram

Só `google`, `github` e `telegram`, e só se esse provedor já estiver configurado no servidor (`GET /auth/providers`). Não há URI de callback novo: o retorno continua `/api/auth/oauth/<provedor>/callback`. No caso do Telegram, a rota devolve a URL de uma página com o widget de login; ela valida o state de vínculo antes de exibir o widget. Não é preciso alterar o app no console do provedor por causa desta rota.

O app já logado:

1. Gera `verifier` (32 bytes em base64url, 43–128 caracteres) e `cc = base64url(sha256(verifier))` com 43 caracteres. O mesmo PKCE do login.
2. `POST /auth/oauth/google/link` ou `.../github/link` com Bearer.

```json
{ "app": "web", "cc": "<43 chars>", "port": 51234, "page": "m" }
```

`port` só no `app: "desktop"` (1024–65535). `page: "m"` devolve o código em `/m.html`. Campo extra (`userId`, `ownerId`, `role`) é 400.

Resposta 200, `Cache-Control: no-store`:

```json
{ "url": "https://accounts.google.com/o/oauth2/v2/auth?..." }
```

3. O app abre `url` no navegador. Não acrescente `ownerId` nem `userId`. O `state` da URL é aleatório. O id da conta fica só no Redis, gravado na hora do POST a partir do JWT, com TTL de 10 min, uso único e o PKCE já usado no login (desafio do app + desafio do servidor).
4. O provedor volta no callback que já existe. A API troca o código no provedor (prova fresca) e lê o `subject` dessa resposta. Não usa email para achar conta. Não lê `ownerId`/`userId` da query nem do corpo.
5. Se o `(provedor, subject)` já pertence a outro usuário, não move a linha e não cria código. O navegador volta com erro (abaixo). A sessão Bearer de quem iniciou continua a mesma.
6. Se for desta conta, ou ainda não existir, grava a identidade nesta conta (email/username do perfil; não altera `users.email` nem a senha) e devolve um código de uso único (2 min), no mesmo lugar do login:
   - web: `https://<PUBLIC_URL>/#tmcode=<code>` ou `/m.html#tmcode=<code>`
   - android: página com `tradingmiu://auth?code=<code>`
   - desktop: `http://127.0.0.1:<port>/cb?code=<code>`
7. `POST /auth/oauth/exchange` com `{ "code", "verifier" }`, sem Bearer. Resposta igual à do login, mais `linked`:

```json
{
  "accessToken": "…",
  "refreshToken": "…",
  "expiresIn": 900,
  "user": { "id": "o mesmo uuid de quem chamou o POST link", "email": "…", "displayName": null, "role": "user", "disabled": false, "createdAt": "…", "lastLoginAt": "…" },
  "linked": "google"
}
```

`user.id` é a conta que iniciou o vínculo, não a conta de quem é o email no provedor. O exchange emite outra família de refresh e atualiza `lastLoginAt`. Não revoga os refresh antigos nem o access token que já estava no app. O app pode ficar com a sessão atual e só reler `GET /account`. Se for trocar os tokens, descarte a resposta quando `user.id` for diferente do id que iniciou o fluxo.

Login social (sem `linked`) não muda: `POST /auth/oauth/exchange` continua sem esse campo.

Erros do callback não são JSON. Web: `#tmerr=<mensagem>`. Android/desktop: `error=<mensagem>`. Não chame o exchange nesse caso.

| Situação | HTTP no POST link | No callback |
|---|---|---|
| sem Bearer, Bearer inválido ou conta desativada | 401 | — |
| provedor diferente de google/github/telegram, ou sem credencial no servidor | 400 `Provedor indisponível` | — |
| `app`/`cc`/`port` inválidos, ou campo extra | 400 | — |
| state reutilizado, expirado ou sem o userId do vínculo | — | `#tmerr=Login expirado, tente de novo` |
| usuário cancelou no provedor | — | `#tmerr=Login cancelado` |
| subject já ligado a outra conta | — | `#tmerr=Esta conta já está ligada a outro usuário` |
| conta desativada entre o POST e o callback | — | `#tmerr=Conta desativada` |

A mensagem não inclui email, id ou subject da outra conta. Vincular de novo o mesmo subject na mesma conta é sucesso (atualiza email, username e `last_login_at` dessa linha).

O login social que já existia ainda pode associar um email verificado a uma conta sem senha. Isso não é esta rota. Esta rota não faz essa associação e não tira uma identidade de outro usuário.

## Desvincular

`DELETE /auth/identities/google`, `.../github` ou `.../telegram` com Bearer. Sem corpo. Não chama a API do provedor: a linha local some; o consentimento no provedor continua até a pessoa revogar lá.

200:

```json
{ "ok": true, "provider": "google" }
```

A transação trava a linha do usuário (`FOR UPDATE`) e as identidades dele, conta de novo e só então apaga `WHERE user_id = <jwt> AND provider = <google|github|telegram>`. Dois DELETE ao mesmo tempo não zeram os logins: o segundo espera o primeiro.

Conta como jeito de entrar: hash de senha não vazio, e cada identidade que restar (google, github, apple, telegram, x). Email sozinho não conta. Apagar o provedor remove todas as linhas daquele provedor nesta conta; se isso deixasse zero jeitos de entrar, não apaga nenhuma.

| Situação | HTTP | message |
|---|---|---|
| sem sessão | 401 | Unauthorized |
| provedor diferente de google/github/telegram | 400 | Provedor indisponível |
| esta conta não tem esse provedor | 404 | Conta não ligada |
| seria o último jeito de entrar | 409 | Mantenha pelo menos um jeito de entrar (senha ou outra conta ligada) |

O botão pode chamar o DELETE e tratar o 409. `hasPassword`, `identities` e `extraLogins` explicam o caso comum, mas a decisão é a do servidor.

## Isolamento nas rotas que já existiam

Leitura e escrita de `GET/PUT /state`, `GET/PUT /alerts`, `GET /alerts/log` e `GET/POST/DELETE /telegram` (as rotas com Bearer) usam `req.user.id` do JWT, recarregado do banco. Não aceitam `userId`/`ownerId` no corpo para escolher a linha. O `PUT /alerts`, ao atualizar uma regra que já existe, filtra por `id` e `user_id` juntos.

Fora disso, o avaliador de alertas (processo interno, sem JWT) grava `problem` / `state` / `active` / `last_fired_at` pelo id da regra que ele carregou. O webhook do Telegram continua achando a conversa pelo `chat_id` que o Telegram manda, depois de um código de ligação de uso único. Isso não é a rota do JWT.
