# Accounts, saved data and linked logins (Google, GitHub, Telegram)

Prefix `/api`. Auth is `Authorization: Bearer <accessToken>` unless the table says otherwise.
Dates are ISO-8601. Default Nest error body:

```json
{ "statusCode": 409, "message": "text", "error": "Conflict" }
```

Validation errors (extra field, wrong type) answer 400 with `message` as an array.
There is no session cookie. The access token is a JWT (15 min by default). The refresh token is opaque (`<id>.<secret>`),
rotates on every use, and reusing an old one revokes the whole family.

## Profile
| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/me` | Bearer | public profile, without password or identities |
| POST | `/auth/logout` | the refresh token itself | 204 |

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
`email`, `displayName` and `lastLoginAt` may be `null`.

### Sign out
`POST /auth/logout` with `{ "refreshToken": "<id>.<secret>" }`.
- Always 204, even when the refresh token is invalid.
- When the secret matches, it revokes that refresh family (it no longer renews access tokens).
- It does not invalidate the access token, which stays valid until `exp` (900 s by default). There is no JWT revocation list.

## Account and saved data
`GET /account` with Bearer. `Cache-Control: no-store`. 401 without a session.

```json
{
  "user": { "id": "uuid", "email": "ana@example.com", "displayName": null, "role": "user", "disabled": false, "createdAt": "…", "lastLoginAt": "…" },
  "hasPassword": true,
  "identities": [ { "provider": "google", "username": null, "email": "ana@gmail.com" } ],
  "extraLogins": 0,
  "data": { "state": { "saved": true, "version": 3, "updatedAt": "…" }, "lists": 2, "items": 5, "labels": 1, "alerts": 4 }
}
```

Everything belongs to the JWT's user; an `owner` field inside the JSON never selects the row.
- `hasPassword`: a non-empty password hash exists. Having an e-mail is not a password.
- `identities`: only `google`, `github` and `telegram` of this account (`provider`, `username`, `email`). No subject, token or chat id.
- `extraLogins`: number of identities of other supported providers (microsoft, facebook, apple, x). They count as a way to sign in
  when unlinking, but this API does not list, link or unlink them.
- `data.state`: whether a row exists in `user_state` (`version` 0 and `updatedAt` null when not).
- `data.alerts`: number of rows in `alert_rules` (not the firing history).
- `lists` / `items` / `labels` are counted from the arrays in `user_state.data` (`lists`/`listas`/`watchlists`,
  `labels`/`etiquetas`/`tags`, `items`/`itens`/`symbols`).

## List identities
`GET /auth/identities` with Bearer → `{ "identities": [ … ], "extraLogins": 1 }` (same shape as above).

## Link Google, GitHub or Telegram
Only `google`, `github` and `telegram`, and only when the provider is configured on the server (`GET /auth/providers`).
The callback is the usual `/api/auth/oauth/<provider>/callback`. For Telegram the route returns the URL of a page with the
login widget, which checks the link state before showing it.

The signed-in app:
1. Creates a `verifier` (43–128 base64url characters) and `cc = base64url(sha256(verifier))` — the same PKCE as login.
2. `POST /auth/oauth/<provider>/link` with Bearer:
   ```json
   { "app": "web", "cc": "<43 chars>", "port": 51234, "page": "m" }
   ```
   `port` only with `app: "desktop"` (1024–65535). `page: "m"` returns to `/m.html`. Extra fields (`userId`, `ownerId`, `role`) → 400.
   Response 200: `{ "url": "https://accounts.google.com/o/oauth2/v2/auth?..." }`.
3. The app opens `url` in the browser. The `state` is random; the account id is stored only in Redis (10 min, single use),
   taken from the JWT at the time of the POST.
4. The provider returns to the callback. The API exchanges the code with the provider and reads the `subject`
   from that answer — it never uses the e-mail to find the account.
5. If `(provider, subject)` already belongs to another user, nothing moves and no code is created; the browser gets an error.
6. Otherwise the identity is saved on this account and a single-use code (2 min) is returned where login returns it:
   web `https://<PUBLIC_URL>/#tmcode=<code>` (or `/m.html#…`), Android `tradingmiu://auth?code=<code>`,
   desktop `http://127.0.0.1:<port>/cb?code=<code>`.
7. `POST /auth/oauth/exchange` with `{ "code", "verifier" }` (no Bearer). Same answer as login plus `"linked": "google"`.
   `user.id` is the account that started the link. The app may keep its current session and just reload `GET /account`.

Callback errors are not JSON. Web: `#tmerr=<message>`; Android/desktop: `error=<message>`. Do not call the exchange then.

| Situation | HTTP on POST link | On the callback |
|---|---|---|
| no or invalid Bearer, disabled account | 401 | — |
| other provider, or provider not configured | 400 | — |
| invalid `app`/`cc`/`port`, or extra field | 400 | — |
| state reused or expired | — | "login expired, try again" |
| user cancelled at the provider | — | "login cancelled" |
| subject already linked to another account | — | "this account is already linked to another user" |
| account disabled between POST and callback | — | "account disabled" |

The message never includes the other account's e-mail, id or subject. Linking the same subject again on the same account succeeds.

## Unlink
`DELETE /auth/identities/<google|github|telegram>` with Bearer, no body → `{ "ok": true, "provider": "google" }`.
It does not call the provider (the consent stays there until the person revokes it).

The transaction locks the user row and identities, counts again and only then deletes. Ways to sign in: a non-empty password
hash and every remaining identity (google, github, apple, telegram, x). An e-mail alone does not count.

| Situation | HTTP |
|---|---|
| no session | 401 |
| other provider | 400 |
| this account does not have that provider | 404 |
| it would be the last way to sign in | 409 |

## Isolation
`GET/PUT /state`, `GET/PUT /alerts`, `GET /alerts/log` and the Telegram routes always use the JWT user (reloaded from the
database). They never accept `userId`/`ownerId` in the body. Updating an existing alert filters by `id` **and** `user_id`.
