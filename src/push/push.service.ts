import { langOf, tr } from '../common/i18n';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createSign } from 'crypto';
import { Repository } from 'typeorm';
import * as webpush from 'web-push';
import { PushDevice, WebPushSub } from '../entities';

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

/** serviços de push dos navegadores aceitos como endpoint (evita usar o servidor para chamar endereços arbitrários) */
const WEB_PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9.-]+\.notify\.windows\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9.-]+\.push\.apple\.com$/,
];
export function webPushEndpointOk(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return (
      u.protocol === 'https:' &&
      !u.port &&
      endpoint.length <= 1024 &&
      WEB_PUSH_HOSTS.some((r) => r.test(u.hostname))
    );
  } catch {
    return false;
  }
}

/**
 * Push dos alertas na nuvem:
 * - Android: Firebase Cloud Messaging (API HTTP v1);
 * - navegador / PWA: Web Push com chaves VAPID (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT).
 * Push do Android pelo Firebase Cloud Messaging (API HTTP v1).
 * Credencial: conta de serviço do Firebase em FIREBASE_SERVICE_ACCOUNT (o JSON inteiro, ou ele em base64).
 * Sem a variável, o push fica desligado e o resto funciona normalmente.
 */
/* chave da conta de serviço como chegou do .env: aceita \n literal (até dobrado), \r, aspas sobrando e quebras de linha
   trocadas por espaços (colar a chave numa linha só) — remonta o PEM no formato que o OpenSSL aceita. Sem isso o Node
   recusa com "error:1E08010C:DECODER routines::unsupported". */
export function normalizePem(raw: string): string {
  let k = raw.trim().replace(/^["']|["']$/g, '').replace(/\\+r/g, '').replace(/\\+n/g, '\n').replace(/\r/g, '');
  const m = /-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/.exec(k);
  if (!m) return k;
  const body = m[2].replace(/[^A-Za-z0-9+/=]/g, '');
  return `-----BEGIN ${m[1]}-----\n${body.replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END ${m[1]}-----\n`;
}

@Injectable()
export class PushService {
  private log = new Logger('Push');
  /** trocável nos testes */
  fetcher: typeof fetch = (...a) => fetch(...a);
  private token: { v: string; exp: number } | null = null;

  /** trocável nos testes */
  webSend: (
    sub: webpush.PushSubscription,
    payload: string,
    opt: webpush.RequestOptions,
  ) => Promise<{ statusCode: number }> = (sub, payload, opt) =>
    webpush.sendNotification(sub, payload, opt);

  constructor(
    @InjectRepository(PushDevice)
    private readonly devices: Repository<PushDevice>,
    @InjectRepository(WebPushSub)
    private readonly webSubs: Repository<WebPushSub>,
  ) {}

  /* ---------- Web Push (navegador / PWA) ---------- */
  vapid(): { publicKey: string; privateKey: string; subject: string } | null {
    const publicKey = (process.env.VAPID_PUBLIC_KEY ?? '').trim(),
      privateKey = (process.env.VAPID_PRIVATE_KEY ?? '').trim();
    if (!publicKey || !privateKey) return null;
    const subject =
      (process.env.VAPID_SUBJECT ?? '').trim() || 'https://tradingmiu.steify.com';
    return { publicKey, privateKey, subject };
  }
  webEnabled() {
    return !!this.vapid();
  }
  async registerWeb(
    userId: string,
    endpoint: string,
    p256dh: string,
    auth: string,
    label?: string,
  ) {
    await this.webSubs.upsert(
      {
        userId,
        endpoint,
        p256dh,
        auth,
        label: label ? label.slice(0, 120) : null,
        lastSeenAt: new Date(),
      },
      ['endpoint'],
    );
    const n = await this.webSubs.count({ where: { userId } });
    if (n > 10) {
      const old = await this.webSubs.find({
        where: { userId },
        order: { lastSeenAt: 'ASC' },
        take: n - 10,
      });
      await this.webSubs.delete(old.map((d) => d.id));
    }
    return { ok: true, enabled: this.webEnabled() };
  }
  async unregisterWeb(userId: string, endpoint: string) {
    await this.webSubs.delete({ userId, endpoint });
    return { ok: true };
  }
  async countWeb(userId: string) {
    return this.webSubs.count({ where: { userId } });
  }
  /** envia para os navegadores da conta; inscrição vencida (404/410) é removida */
  async sendWeb(userId: string, title: string, body: string): Promise<number> {
    const v = this.vapid();
    if (!v) return 0;
    const list = await this.webSubs.find({ where: { userId } });
    if (!list.length) return 0;
    const payload = JSON.stringify({
      title: title.slice(0, 120),
      body: body.slice(0, 1000),
      t: Date.now(),
    });
    let ok = 0;
    for (const s of list) {
      if (!webPushEndpointOk(s.endpoint)) {
        await this.webSubs.delete({ id: s.id });
        continue;
      }
      try {
        await this.webSend(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          payload,
          {
            vapidDetails: {
              subject: v.subject,
              publicKey: v.publicKey,
              privateKey: v.privateKey,
            },
            TTL: 3600,
            urgency: 'high',
            timeout: 10000,
          },
        );
        ok++;
      } catch (e: any) {
        const code = e?.statusCode;
        if (code === 404 || code === 410) {
          await this.webSubs.delete({ id: s.id });
          this.log.log(`inscrição web removida (${code})`);
        } else this.log.warn(`Web Push ${code ?? ''} ${e?.message ?? e}`);
      }
    }
    return ok;
  }

  account(): ServiceAccount | null {
    const raw = (process.env.FIREBASE_SERVICE_ACCOUNT ?? '').trim();
    if (!raw) return null;
    try {
      const j = JSON.parse(
        raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'),
      );
      if (!j.project_id || !j.client_email || !j.private_key) return null;
      return {
        project_id: j.project_id,
        client_email: j.client_email,
        private_key: normalizePem(String(j.private_key)),
      };
    } catch {
      this.log.warn('FIREBASE_SERVICE_ACCOUNT inválido');
      return null;
    }
  }
  enabled() {
    return !!this.account();
  }
  project() {
    return this.account()?.project_id ?? null;
  }

  async register(userId: string, token: string, platform: string) {
    await this.devices.upsert(
      { userId, token, platform, lastSeenAt: new Date() },
      ['token'],
    );
    const n = await this.devices.count({ where: { userId } });
    if (n > 10) {
      // limite de aparelhos por conta: tira os mais antigos
      const old = await this.devices.find({
        where: { userId },
        order: { lastSeenAt: 'ASC' },
        take: n - 10,
      });
      await this.devices.delete(old.map((d) => d.id));
    }
    return { ok: true, enabled: this.enabled() };
  }
  async unregister(userId: string, token: string) {
    await this.devices.delete({ userId, token });
    return { ok: true };
  }
  async count(userId: string) {
    return this.devices.count({ where: { userId } });
  }

  /** token de acesso OAuth2 da conta de serviço (JWT RS256 → oauth2.googleapis.com), guardado por ~55 min */
  private async accessToken(sa: ServiceAccount): Promise<string> {
    if (this.token && this.token.exp > Date.now()) return this.token.v;
    const now = Math.floor(Date.now() / 1000),
      b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = b64({ alg: 'RS256', typ: 'JWT' });
    const body = b64({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    });
    const sig = createSign('RSA-SHA256')
      .update(`${head}.${body}`)
      .sign(sa.private_key)
      .toString('base64url');
    const r = await this.fetcher('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${head}.${body}.${sig}`,
      }).toString(),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token)
      throw new Error(
        `token do Firebase: ${r.status} ${j.error_description ?? j.error ?? ''}`,
      );
    this.token = { v: j.access_token, exp: Date.now() + 55 * 60000 };
    return this.token.v;
  }

  /** 0.53.3: versão nova do app Android publicada → avisa TODOS os aparelhos Android (de todas as contas).
   *  Mensagem só "data" com act=update: o app mostra "TradingMiu X disponível" e, ao tocar, abre a aba Perfil (botão Atualizar).
   *  O próprio app ignora se já estiver na versão (vc). Devolve quantos aparelhos o Firebase aceitou. */
  async sendUpdateAll(version: string, versionCode: number): Promise<number> {
    const sa = this.account();
    if (!sa) return 0;
    const list = await this.devices.find();
    if (!list.length) return 0;
    let at: string;
    try {
      at = await this.accessToken(sa);
    } catch (e: any) {
      this.log.warn('aviso de atualização: ' + e.message);
      return 0;
    }
    const seen = new Set<string>();
    let ok = 0;
    for (const d of list) {
      if (seen.has(d.token)) continue;
      seen.add(d.token);
      try {
        const r = await this.fetcher(
          `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${at}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message: {
                token: d.token,
                data: {
                  act: 'update',
                  ver: version,
                  vc: String(versionCode),
                  title: 'TradingMiu ' + version,
                  body: tr(await langOf((d as { userId?: string }).userId), 'pushUpdate'),
                },
                android: { priority: 'HIGH', ttl: '604800s', collapse_key: 'tm-update' },
              },
            }),
          },
        );
        if (r.ok) { ok++; continue; }
        const j: any = await r.json().catch(() => ({}));
        const code = j?.error?.details?.find((x: any) => x.errorCode)?.errorCode ?? j?.error?.status;
        if (r.status === 404 || code === 'UNREGISTERED') await this.devices.delete({ id: d.id });
      } catch (e: any) {
        this.log.warn(`aviso de atualização falhou: ${e.message}`);
      }
    }
    this.log.log(`aviso da versão ${version} enviado a ${ok} aparelho(s)`);
    return ok;
  }

  /** envia para todos os aparelhos (Android) e navegadores (Web Push) da conta; devolve quantos receberam */
  async sendToUser(
    userId: string,
    title: string,
    body: string,
    diag?: { stage: string; token?: string; status?: number; code?: string }[],
    /* som escolhido no alerta (chave do app, ligado, repetições): o Android toca este e não o padrão */
    snd?: { s: string; on: boolean; r: number },
    /* chave do disparo + conta + assinatura: ação "Marcar como lido" da notificação do Android */
    rd?: { k: string; u: string; s: string },
  ): Promise<number> {
    const [a, w] = await Promise.all([
      this.sendAndroid(userId, title, body, diag, snd, rd),
      this.sendWeb(userId, title, body).catch(() => 0),
    ]);
    return a + w;
  }

  async sendAndroid(
    userId: string,
    title: string,
    body: string,
    /* diagnóstico (botão "Testar notificação"): o resultado de cada aparelho, para o app mostrar o motivo da falha */
    diag?: { stage: string; token?: string; status?: number; code?: string }[],
    snd?: { s: string; on: boolean; r: number },
    /* chave do disparo + conta + assinatura: ação "Marcar como lido" da notificação do Android */
    rd?: { k: string; u: string; s: string },
  ): Promise<number> {
    const sa = this.account();
    if (!sa) { diag?.push({ stage: 'sem FIREBASE_SERVICE_ACCOUNT no servidor' }); return 0; }
    const list = await this.devices.find({ where: { userId } });
    if (!list.length) { diag?.push({ stage: 'nenhum aparelho registrado na conta' }); return 0; }
    let at: string;
    try {
      at = await this.accessToken(sa);
    } catch (e: any) {
      this.log.warn(e.message);
      /* pista sem expor a chave: tem os marcadores BEGIN/END? quantos caracteres de base64 (uma chave RSA 2048 tem ~1620)? */
      const pk = sa.private_key, bl = (/-----BEGIN [A-Z ]+-----([\s\S]*?)-----END/.exec(pk)?.[1] ?? '').replace(/\s/g, '').length;
      diag?.push({ stage: 'credencial do Firebase recusada: ' + String(e.message).slice(0, 120) +
        ` [chave: ${/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(pk) ? 'BEGIN ok' : 'SEM BEGIN'}, ${bl} caracteres base64]` });
      return 0;
    }
    let ok = 0;
    for (const d of list) {
      try {
        const r = await this.fetcher(
          `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${at}`,
              'Content-Type': 'application/json',
            },
            /* só "data" (sem "notification"): o app recebe a mensagem mesmo fechado, mostra a notificação sem som próprio
               e toca o som do alerta pelo volume de MÍDIA. Apps antigos leem title/body de data. */
            body: JSON.stringify({
              message: {
                token: d.token,
                data: {
                  title: title.slice(0, 120),
                  body: body.slice(0, 1000),
                  ...(snd && snd.s ? { snd: snd.s, sndOn: snd.on ? '1' : '0', rep: String(snd.r || 1) } : {}),
                  ...(rd ? { rk: rd.k, ru: rd.u, rs: rd.s } : {}),
                },
                android: { priority: 'HIGH' },
              },
            }),
          },
        );
        if (r.ok) {
          ok++;
          diag?.push({ stage: 'entregue ao Firebase', token: d.token.slice(-8), status: r.status });
          continue;
        }
        const j: any = await r.json().catch(() => ({}));
        const code =
          j?.error?.details?.find((x: any) => x.errorCode)?.errorCode ??
          j?.error?.status;
        if (
          r.status === 404 ||
          code === 'UNREGISTERED' ||
          code === 'INVALID_ARGUMENT'
        ) {
          await this.devices.delete({ id: d.id });
          this.log.log(`aparelho removido (${code ?? r.status})`);
        } else this.log.warn(`FCM ${r.status} ${code ?? ''}`);
        diag?.push({ stage: 'recusado pelo Firebase', token: d.token.slice(-8), status: r.status, code: String(code ?? '') });
      } catch (e: any) {
        this.log.warn(`FCM falhou: ${e.message}`);
        diag?.push({ stage: 'falha de rede com o Firebase: ' + String(e.message).slice(0, 80), token: d.token.slice(-8) });
      }
    }
    return ok;
  }
}
