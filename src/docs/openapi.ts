import { readFileSync } from 'fs';
import { join } from 'path';
import { TOOLS } from '../mcp/mcp.controller';
import { DOWNLOAD_PLATFORMS } from '../app/app-download.platforms';

/**
 * Documentação da API (OpenAPI 3.1) mostrada em /api/docs, nos idiomas do app.
 * Só entram aqui as rotas que servem a quem usa a API de fora. As outras ficam em INTERNAL, e docs.spec.ts falha quando uma rota nova
 * não está em nenhum dos dois lugares.
 */
export const LANGS = ['en', 'pt', 'es', 'de', 'fr', 'it', 'nl', 'sv', 'pl', 'uk', 'ru', 'tr', 'ar', 'he', 'fa', 'ur', 'hi', 'id', 'ms', 'fil', 'vi', 'th', 'ja', 'ko', 'zh-CN', 'zh-TW'] as const;
export type Lang = (typeof LANGS)[number];
/** traduções: um arquivo por idioma em i18n/, com o texto em inglês como chave (o português fica ao lado do inglês, aqui) */
const TEXTS = Object.fromEntries(LANGS.filter((l) => l !== 'en' && l !== 'pt').map((l) => [l, JSON.parse(readFileSync(join(__dirname, 'i18n', l + '.json'), 'utf8'))])) as Record<string, Record<string, string>>;

/** rotas de uso do próprio app, de administração ou de serviços externos: não são documentadas */
export const INTERNAL: RegExp[] = [
  /^\S+ \/(admin|community|telegram|push|trade|feedback|docs)(\/|$)/,
  /^\S+ \/auth\/(signup|providers|identities|oauth)(\/|$)/,
  /^\S+ \/(account|avatar|me\/avatar)(\/|$)/,
  /^\S+ \/plan\/(billing|checkout|portal|trial|stripe)(\/|$)/,
  /^\S+ \/health\/alerts$/,
  /^(GET|PUT) \/state$/,
  /^PUT \/alerts$/,
  /^\S+ \/alerts\/(read|read-push|compare|engine)$/,
  /^\S+ \/app\/(events|updates|android)(\/|$)/,
  /^(GET|DELETE) \/mcp$/,
];

/** descrição das ferramentas do MCP em inglês (em português, vale a do próprio MCP) */
const TOOLS_EN: Record<string, string> = {
  get_plan: 'Account plan (free, pro or trader), alert limits and whether the free trial is still available.',
  list_watchlists: 'Watchlists of the account, as synced by the app.',
  list_alerts: 'Cloud alerts of the account (price, Pine and Multi RSI), with status and last trigger.',
  alert_history: 'Latest alert triggers of the account, newest first.',
  create_price_alert: 'Creates a cloud price alert. It also appears in the app.',
  set_alert_active: 'Turns a cloud alert on or off by its id.',
  delete_alert: 'Deletes a cloud alert by its id. It is also removed from the app.',
  get_quotes: 'Last price, daily change, high, low and volume for several symbols or for one watchlist.',
  get_candles: 'Candles (OHLCV) of one symbol, oldest first.',
  get_technicals: 'RSI, MACD, moving averages, Stochastic, CCI, ADX, ATR, Williams %R and the technical rating, per timeframe.',
  scan_watchlist: 'Technical summary of a whole watchlist in one timeframe.',
};

const version = (): string => { try { return JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } };
type Obj = Record<string, any>;
const STR = { type: 'string' }, INT = { type: 'integer' }, NUM = { type: 'number' }, BOOL = { type: 'boolean' }, DATE = { type: 'string', format: 'date-time' };
const nul = (s: Obj) => ({ ...s, type: [s.type, 'null'] });
const arr = (items: Obj) => ({ type: 'array', items });
const ref = (n: string) => ({ $ref: '#/components/schemas/' + n });
/** objeto: todos os campos são obrigatórios, menos os listados em `opt` */
const obj = (properties: Obj, opt: string[] = []) => ({ type: 'object', properties, required: Object.keys(properties).filter((k) => !opt.includes(k)) });

/** `keys` recebe os textos em inglês usados (o teste confere se todos os idiomas têm todos) */
export function buildSpec(lang: Lang, keys?: Set<string>): Obj {
  const t = (en: string, pt: string) => { if (keys) keys.add(en); return lang === 'en' ? en : lang === 'pt' ? pt : TEXTS[lang][en] ?? en; };
  const d = (s: Obj, en: string, pt: string) => ({ ...s, description: t(en, pt) });
  const json = (description: string, schema: Obj, example?: unknown) => ({ description, content: { 'application/json': { schema, ...(example === undefined ? {} : { example }) } } });
  const err = (en: string, pt: string) => json(t(en, pt), ref('Error'));
  const ok = (schema: Obj, example?: unknown) => json('OK', schema, example);
  const E400 = err('Invalid data', 'Dados inválidos'), E404 = err('Not found', 'Não encontrado');
  const E401 = err('Missing, invalid or expired token', 'Token ausente, inválido ou vencido');
  const E429 = { ...err('Too many requests. Wait the number of seconds in `Retry-After`.', 'Muitas chamadas. Aguarde os segundos indicados em `Retry-After`.'),
    headers: { 'Retry-After': { description: t('Seconds to wait', 'Segundos a esperar'), schema: INT } } };
  const body = (schema: Obj, extra: Obj = {}) => ({ required: true, content: { 'application/json': { schema, ...extra } } });
  const session = [{ session: [] }], open: Obj[] = [];
  const op = (tag: string, id: string, en: string, pt: string, o: Obj) => ({ tags: [tag], operationId: id, summary: t(en, pt), ...o });
  const T = {
    mcp: t('AI agents (MCP)', 'Agentes de IA (MCP)'), alerts: t('Alerts', 'Alertas'), acc: t('Account and session', 'Conta e sessão'),
    lists: t('Watchlists', 'Listas de ativos'), plans: t('Plans', 'Planos'), app: t('Downloads and news', 'Downloads e novidades'), srv: t('Server', 'Servidor'),
  };
  const platform = { name: 'platform', in: 'path', required: true, schema: { type: 'string', enum: DOWNLOAD_PLATFORMS }, example: 'windows' };
  const rpc = (name: string, args: Obj) => ({ summary: name, value: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });

  return {
    openapi: '3.1.0',
    info: {
      title: 'TradingMiu API', version: version(), license: { name: 'AGPL-3.0-or-later', identifier: 'AGPL-3.0-or-later' },
      description: [
        t('Quotes, candles, indicators, watchlists and alerts of your TradingMiu account.', 'Cotações, velas, indicadores, listas e alertas da sua conta do TradingMiu.'), '',
        '## ' + t('Which access to use', 'Qual acesso usar'),
        '- **' + t('Personal token', 'Token pessoal') + ' (`tmm_…`)**: ' + t('for scripts and AI agents. It works only on `POST /mcp`. Create it in the app, in **{menu}**. Creating a new one disables the previous one.', 'para scripts e agentes de IA. Vale só em `POST /mcp`. Crie no app, em **{menu}**. Criar um novo desativa o anterior.').replace('{menu}', t('Settings › General › AI agents (MCP)', 'Configurações › Geral › Agentes de IA (MCP)')),
        '- **' + t('App session', 'Sessão do app') + '**: ' + t('the token returned by `POST /auth/login`. It expires in minutes and gives access to the whole account. Use it only in your own scripts, with your own account. Never ask other people for their password.', 'o token devolvido por `POST /auth/login`. Vence em minutos e dá acesso à conta inteira. Use só nos seus próprios scripts, com a sua conta. Nunca peça a senha de outra pessoa.'), '',
        t('The API **does not send orders** and has no access to exchange keys: they stay encrypted on your device.', 'A API **não envia ordens** e não tem acesso às chaves das corretoras: elas ficam cifradas no seu aparelho.'), '',
        '## ' + t('Limits', 'Limites'),
        t('Each account can make up to 600 requests per minute, 200 of them changes. MCP allows 120 calls per minute. Above that, the answer is `429` with `Retry-After`.', 'Cada conta pode fazer até 600 chamadas por minuto, sendo 200 de alteração. O MCP aceita 120 chamadas por minuto. Acima disso, a resposta é `429` com `Retry-After`.'), '',
        '## ' + t('Format', 'Formato'),
        t('Symbols use `EXCHANGE:SYMBOL`, such as `BINANCE:BTCUSDT` or `BYBIT:ETHUSDT.P`. Dates are in UTC (ISO 8601). Error messages follow the `Accept-Language` header.', 'Os ativos usam `CORRETORA:ATIVO`, como `BINANCE:BTCUSDT` ou `BYBIT:ETHUSDT.P`. As datas estão em UTC (ISO 8601). As mensagens de erro seguem o cabeçalho `Accept-Language`.'),
      ].join('\n'),
    },
    servers: [{ url: '/api' }],
    tags: [
      { name: T.mcp, description: t('One address for AI agents and scripts, with your personal token.', 'Um endereço só para agentes de IA e scripts, com o seu token pessoal.') },
      { name: T.alerts, description: t('Alerts that run on the server, even with the app closed.', 'Alertas que rodam no servidor, mesmo com o app fechado.') },
      { name: T.lists }, { name: T.acc }, { name: T.plans }, { name: T.app }, { name: T.srv },
    ],
    paths: {
      '/mcp': { post: op(T.mcp, 'mcp', 'Call the MCP server', 'Chamar o servidor MCP', {
        security: [{ personalToken: [] }],
        description: [
          t('JSON-RPC 2.0 over HTTP ([Model Context Protocol](https://modelcontextprotocol.io), Streamable HTTP with JSON answers). Methods: `initialize`, `ping`, `tools/list` and `tools/call`. Send one call or a batch of up to 20.', 'JSON-RPC 2.0 sobre HTTP ([Model Context Protocol](https://modelcontextprotocol.io), Streamable HTTP com respostas JSON). Métodos: `initialize`, `ping`, `tools/list` e `tools/call`. Envie uma chamada ou um lote de até 20.'), '',
          t('When a tool fails, the answer is still `200`, with `isError: true` in `result`.', 'Quando uma ferramenta falha, a resposta continua sendo `200`, com `isError: true` em `result`.'), '',
          '**' + t('Tools', 'Ferramentas') + '**', '', ...TOOLS.map((x) => `- \`${x.name}\`: ${t(TOOLS_EN[x.name], x.description)}`),
        ].join('\n'),
        requestBody: body({ oneOf: [ref('RpcRequest'), { type: 'array', maxItems: 20, items: ref('RpcRequest') }] }, { examples: {
          tools: { summary: 'tools/list', value: { jsonrpc: '2.0', id: 1, method: 'tools/list' } },
          quotes: rpc('get_quotes', { symbols: ['BINANCE:BTCUSDT', 'BYBIT:ETHUSDT.P'] }),
          candles: rpc('get_candles', { symbol: 'BINANCE:BTCUSDT', timeframe: '1h', limit: 100 }),
          technicals: rpc('get_technicals', { symbol: 'BINANCE:BTCUSDT', timeframes: ['1h', '4h', '1d'] }),
          alert: rpc('create_price_alert', { symbol: 'BINANCE:BTCUSDT', price: 100000, condition: 'up', once: true }),
        } }),
        responses: {
          200: ok({ oneOf: [ref('RpcResponse'), arr(ref('RpcResponse'))] }, { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"ok":true}' }], structuredContent: { ok: true } } }),
          202: { description: t('Only notifications (calls without `id`): no body', 'Só notificações (chamadas sem `id`): sem corpo') },
          401: E401, 413: json(t('Batch with more than 20 calls', 'Lote com mais de 20 chamadas'), ref('McpError')), 429: json(t('More than 120 calls in one minute', 'Mais de 120 chamadas em um minuto'), ref('McpError')),
        } }) },
      '/mcp/token': {
        get: op(T.mcp, 'getMcpToken', 'Check the personal token', 'Consultar o token pessoal', { security: session,
          description: t('Says whether there is an active token. The token itself is never shown again.', 'Diz se existe um token ativo. O token em si nunca mais é mostrado.'),
          responses: { 200: ok(obj({ active: BOOL, createdAt: nul(DATE), url: STR })), 401: E401 } }),
        post: op(T.mcp, 'createMcpToken', 'Create the personal token', 'Criar o token pessoal', { security: session,
          description: t('Creates a token and disables the previous one. Save it: it appears only in this answer.', 'Cria um token e desativa o anterior. Guarde-o: ele só aparece nesta resposta.'),
          responses: { 200: ok(obj({ token: STR, createdAt: DATE, url: STR })), 401: E401, 429: E429 } }),
        delete: op(T.mcp, 'deleteMcpToken', 'Delete the personal token', 'Excluir o token pessoal', { security: session, responses: { 200: ok(ref('Ok')), 401: E401 } }),
      },
      '/alerts': { get: op(T.alerts, 'listAlerts', 'List alerts', 'Listar alertas', { security: session,
        description: t('Every cloud alert of the account. To create, pause or delete alerts, use the MCP tools.', 'Todos os alertas da conta na nuvem. Para criar, pausar ou excluir alertas, use as ferramentas do MCP.'),
        responses: { 200: ok(obj({ gone: d(arr(STR), 'Alerts deleted on another device in the last 30 days', 'Alertas excluídos em outro aparelho nos últimos 30 dias'), rules: arr(ref('Alert')) })), 401: E401, 429: E429 } }) },
      '/alerts/log': { get: op(T.alerts, 'alertLog', 'Latest triggers', 'Últimos disparos', { security: session,
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 50 }, description: t('How many triggers', 'Quantos disparos') },
          { name: 'since', in: 'query', schema: DATE, description: t('Only triggers after this date', 'Só os disparos depois desta data') }],
        responses: { 200: ok(obj({ events: arr(obj({ t: DATE, text: STR, sent: d(STR, 'Result of the notifications', 'Resultado dos avisos'), cid: d(nul(STR), 'Alert id', 'Id do alerta') })) })), 401: E401, 429: E429 } }) },
      '/alerts/log/all': { get: op(T.alerts, 'alertLogAll', 'Full trigger history', 'Histórico completo de disparos', { security: session,
        description: t('Newest first, 5,000 per page. Send `next` as `cursor` to get the next page. On the last page, `next` is `null`.', 'Do mais novo para o mais antigo, 5.000 por página. Envie `next` em `cursor` para pedir a página seguinte. Na última, `next` é `null`.'),
        parameters: [{ name: 'cursor', in: 'query', schema: STR, description: t('`next` of the previous page', '`next` da página anterior') }],
        responses: { 200: ok(obj({ events: arr(obj({ t: DATE, text: STR, sent: STR, name: nul(STR), symbol: nul(STR), tf: d(nul(STR), 'Timeframe', 'Tempo gráfico') })), next: nul(STR) })), 400: E400, 401: E401, 429: E429 } }) },
      '/alerts/stream': { get: op(T.alerts, 'alertStream', 'Triggers in real time', 'Disparos em tempo real', { security: session,
        description: t('Server-Sent Events. Each trigger arrives as `event: alert`. Other events (`read`, `sync`, `dm`, `cn`) are for the app and can be ignored. Up to 10 open connections per account: the oldest one is closed.',
          'Server-Sent Events. Cada disparo chega como `event: alert`. Os outros eventos (`read`, `sync`, `dm`, `cn`) são do app e podem ser ignorados. Até 10 conexões abertas por conta: a mais antiga é fechada.'),
        responses: { 200: { description: t('Open connection', 'Conexão aberta'), content: { 'text/event-stream': { schema: STR, example: 'event: alert\ndata: {"t":"2026-12-24T12:00:00.000Z","text":"BTCUSDT 100000","cid":"a1b2"}\n\n' } } }, 401: E401, 429: E429 } }) },
      '/alerts/webhook-info': { get: op(T.alerts, 'webhookInfo', 'Outgoing IP of the webhooks', 'IP de saída dos webhooks', { security: session,
        description: t('Allow this IP in the service that receives the alert webhook.', 'Libere este IP no serviço que recebe o webhook do alerta.'),
        responses: { 200: ok(obj({ ip: nul(STR) })), 401: E401 } }) },
      '/alerts/webhook-test': { post: op(T.alerts, 'webhookTest', 'Send a test webhook', 'Enviar um webhook de teste', { security: session,
        description: t('Up to 5 tests per minute. Markers such as `{{ticker}}`, `{{close}}`, `{{interval}}` and `{{message}}` are replaced in `msg`.', 'Até 5 testes por minuto. Marcadores como `{{ticker}}`, `{{close}}`, `{{interval}}` e `{{message}}` são trocados em `msg`.'),
        requestBody: body(obj({ url: { type: 'string', format: 'uri', maxLength: 500 }, msg: { type: 'string', maxLength: 4000 }, symbol: STR, tf: STR }, ['msg', 'symbol', 'tf']), { example: { url: 'https://example.com/hook', msg: '{{ticker}}: {{message}}', symbol: 'BINANCE:BTCUSDT' } }),
        responses: { 200: ok(obj({ ok: BOOL, status: d(INT, 'HTTP status returned by the address (0 = no answer)', 'Status HTTP devolvido pelo endereço (0 = sem resposta)'), err: nul(STR), body: d(STR, 'What was sent', 'O que foi enviado') })), 400: E400, 401: E401, 429: E429 } }) },
      '/alerts/tv-hook': { get: op(T.alerts, 'tradingViewHook', 'Address for TradingView alerts', 'Endereço para alertas do TradingView', { security: session,
        description: t('Secret address of the account to paste in the TradingView webhook field. It is used only to compare triggers.', 'Endereço secreto da conta para colar no campo de webhook do TradingView. Serve só para comparar disparos.'),
        parameters: [{ name: 'renew', in: 'query', schema: { type: 'string', enum: ['1'] }, description: t('Replace the address with a new one', 'Trocar o endereço por um novo') }],
        responses: { 200: ok(obj({ path: STR })), 401: E401 } }) },
      '/alerts/tv/{tok}': { post: op(T.alerts, 'tradingViewReceive', 'Receive a TradingView alert', 'Receber um alerta do TradingView', { security: open,
        description: t('No login: the secret code in the address identifies the account. Up to 120 per minute.', 'Sem login: o código secreto do endereço identifica a conta. Até 120 por minuto.'),
        parameters: [{ name: 'tok', in: 'path', required: true, schema: STR, description: t('Secret code from `/alerts/tv-hook`', 'Código secreto dado em `/alerts/tv-hook`') }],
        requestBody: { required: true, content: { 'text/plain': { schema: STR, example: 'BTCUSDT crossing 100000' } } },
        responses: { 200: ok(ref('Ok')), 404: E404 } }) },
      '/state/sync': { get: op(T.lists, 'watchlists', 'Synced watchlists', 'Listas sincronizadas', { security: session,
        description: t('Watchlists as saved by the app. Items that start with `###` are section titles. `at` is the time of the last change, in milliseconds.', 'Listas de ativos como o app salvou. Itens que começam com `###` são títulos de seção. `at` é o horário da última mudança, em milissegundos.'),
        responses: { 200: ok(obj({ version: INT,
          lists: obj({ at: NUM, lists: { type: 'object', additionalProperties: arr(STR) }, flags: d({ type: 'object' }, 'Color flags of the symbols', 'Bandeiras de cor dos ativos') }, ['lists', 'flags']),
          quiet: d(obj({ at: NUM, quiet: {} }, ['quiet']), 'Do-not-disturb schedule', 'Horário de não perturbar') })), 401: E401, 429: E429 } }) },
      '/auth/login': { post: op(T.acc, 'login', 'Sign in', 'Entrar', { security: open,
        requestBody: body(obj({ email: { type: 'string', format: 'email', maxLength: 254 }, password: { type: 'string', format: 'password', minLength: 1, maxLength: 128 } }), { example: { email: 'you@example.com', password: '••••••••' } }),
        responses: { 200: ok(ref('Session')), 400: E400, 401: err('Wrong email or password', 'E-mail ou senha errados'), 429: E429 } }) },
      '/auth/refresh': { post: op(T.acc, 'refresh', 'Renew the session', 'Renovar a sessão', { security: open,
        description: t('Returns a new pair of tokens. Each `refreshToken` works once: using an old one ends the session.', 'Devolve um novo par de tokens. Cada `refreshToken` vale uma vez: usar um antigo encerra a sessão.'),
        requestBody: body(ref('Refresh')), responses: { 200: ok(ref('Session')), 400: E400, 401: E401, 429: E429 } }) },
      '/auth/logout': { post: op(T.acc, 'logout', 'Sign out', 'Sair', { security: open, requestBody: body(ref('Refresh')),
        responses: { 204: { description: t('Session ended', 'Sessão encerrada') }, 400: E400 } }) },
      '/me': { get: op(T.acc, 'me', 'My profile', 'Meu perfil', { security: session, responses: { 200: ok(ref('User')), 401: E401 } }) },
      '/plan': { get: op(T.plans, 'plan', 'My plan', 'Meu plano', { security: session, responses: { 200: ok(ref('Plan')), 401: E401 } }) },
      '/plan/catalog': { get: op(T.plans, 'catalog', 'Plans, limits and prices', 'Planos, limites e preços', { security: open,
        responses: { 200: ok(obj({ plans: { type: 'object', additionalProperties: ref('Limits') }, prices: d(obj({ pro: ref('Price'), trader: ref('Price'), botLot: ref('Price'), annualMonths: INT }), 'Monthly prices. The yearly plan costs `annualMonths` months.', 'Preços por mês. O plano anual custa `annualMonths` meses.'), trialDays: INT })) } }) },
      '/app/downloads': { get: op(T.app, 'downloads', 'Available downloads', 'Downloads disponíveis', { security: open, responses: { 200: ok(obj({ items: arr(ref('Download')) })) } }) },
      '/app/downloads/{platform}': { get: op(T.app, 'download', 'Latest version for a platform', 'Última versão de uma plataforma', { security: open, parameters: [platform], responses: { 200: ok(ref('Download')), 400: E400, 404: E404 } }) },
      '/app/downloads/{platform}/file': { get: op(T.app, 'downloadFile', 'Download the file', 'Baixar o arquivo', { security: open, parameters: [platform],
        description: t('Check the file with the `sha256` given by the previous route.', 'Confira o arquivo com o `sha256` dado pela rota anterior.'),
        responses: { 200: { description: t('File', 'Arquivo'), content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } }, 404: E404 } }) },
      '/news': { get: op(T.app, 'news', 'News', 'Novidades', { security: open,
        responses: { 200: ok(obj({ latest: d(INT, 'Id of the newest post', 'Id da postagem mais nova'), posts: arr(obj({ id: INT, date: { type: 'string', format: 'date' }, title: ref('Texts'), body: ref('Texts') })) })) } }) },
      '/health': { get: op(T.srv, 'health', 'Server status', 'Situação do servidor', { security: open,
        responses: { 200: ok(obj({ status: { type: 'string', enum: ['ok', 'degraded'] }, db: STR, redis: STR, time: DATE, server: STR, node: STR, streams: d(INT, 'Open real-time connections', 'Conexões em tempo real abertas') }, ['server', 'node', 'streams'])), 503: { description: t('Database or Redis unavailable', 'Banco ou Redis fora do ar') } } }) },
    },
    components: {
      securitySchemes: {
        personalToken: { type: 'http', scheme: 'bearer', bearerFormat: 'tmm_…', description: t('Personal token, created in the app. Works only on `/mcp`.', 'Token pessoal, criado no app. Vale só em `/mcp`.') },
        session: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: t('`accessToken` returned by `/auth/login`.', '`accessToken` devolvido por `/auth/login`.') },
      },
      schemas: {
        Error: obj({ statusCode: INT, message: { oneOf: [STR, arr(STR)] }, error: STR, retryAfter: INT }, ['error', 'retryAfter', 'statusCode']),
        McpError: obj({ error: STR }),
        Ok: obj({ ok: { type: 'boolean', const: true } }),
        Texts: { type: 'object', description: t('Text by language', 'Texto por idioma'), additionalProperties: STR, required: ['pt', 'en'] },
        RpcRequest: obj({ jsonrpc: { type: 'string', const: '2.0' }, id: { type: ['string', 'integer', 'null'] }, method: { type: 'string', enum: ['initialize', 'ping', 'tools/list', 'tools/call'] }, params: { type: 'object' } }, ['id', 'params']),
        RpcResponse: obj({ jsonrpc: { type: 'string', const: '2.0' }, id: { type: ['string', 'integer', 'null'] }, result: { type: 'object' }, error: obj({ code: INT, message: STR }) }, ['result', 'error']),
        Refresh: obj({ refreshToken: { type: 'string', minLength: 10, maxLength: 200 } }),
        User: obj({ id: { type: 'string', format: 'uuid' }, email: nul(STR), displayName: nul(STR), avatarUrl: nul(STR), role: { type: 'string', enum: ['user', 'admin'] }, disabled: BOOL, createdAt: DATE, lastLoginAt: nul(DATE) }),
        Session: obj({ accessToken: STR, refreshToken: STR, expiresIn: d(INT, 'Validity of `accessToken`, in seconds', 'Validade do `accessToken`, em segundos'), user: ref('User') }),
        Limits: obj({ priceAlerts: INT, scriptAlerts: INT, orders: BOOL, bots: INT }),
        Price: obj({ usd: NUM, brl: NUM }),
        Plan: obj({ plan: { type: 'string', enum: ['free', 'pro', 'trader'] }, source: { type: 'string', enum: ['free', 'paid', 'trial', 'admin'] }, limits: ref('Limits'), unlimited: BOOL, trialAvailable: BOOL, trialEndsAt: nul(DATE), paidUntil: nul(DATE), botLots: INT }),
        Alert: obj({ cid: d(STR, 'Alert id', 'Id do alerta'), kind: { type: 'string', enum: ['price', 'pine', 'multirsi'] }, active: BOOL, params: d({ type: 'object' }, 'Settings, which depend on the kind', 'Configuração, que depende do tipo'),
          problem: d(nul(STR), 'Why the alert cannot be evaluated, if any', 'Por que o alerta não pode ser avaliado, se houver motivo'), lastFiredAt: nul(DATE) }),
        Download: obj({ platform: STR, label: STR, version: STR, url: STR, sha256: STR, notes: STR, fileName: STR, fileSize: d(nul(INT), 'Bytes', 'Bytes'), versionCode: d(INT, 'Android only', 'Só no Android'), updatedAt: DATE }, ['sha256', 'notes', 'fileName', 'fileSize', 'versionCode', 'updatedAt']),
      },
    },
  };
}
