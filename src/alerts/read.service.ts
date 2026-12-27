import { createHmac, timingSafeEqual } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS } from '../common/redis.provider';
import { AlertStream } from './stream.service';

export type ReadState = { seen: number; read: string[] };
/** quantos disparos lidos um a um a conta guarda */
export const READ_MAX = 1000;
/** chave de um disparo no registro: "c" + horário em ms (13 dígitos) + texto — a mesma no app, no push e no stream */
export const READ_KEY = /^c\d{13}/;

/**
 * "Lido" das notificações da conta: "lido até" (marcar todos) e os disparos lidos um a um; os aparelhos abertos ficam
 * sabendo na hora pelo /alerts/stream. Usado pelo app (com login) e pela ação "Marcar como lido" da notificação do
 * Android (sem login: a notificação leva uma assinatura que só vale para aquele disparo daquela conta).
 */
@Injectable()
export class AlertReadService {
  private mem = new Map<string, ReadState>();
  constructor(
    private readonly stream: AlertStream,
    @Optional() @Inject(REDIS) private readonly redis?: Redis,
  ) {}

  async get(uid: string): Promise<ReadState> {
    if (this.redis) {
      try {
        const raw = await this.redis.get(`alerts:read:${uid}`);
        if (raw) { const j = JSON.parse(raw); return { seen: +j.seen || 0, read: Array.isArray(j.read) ? j.read : [] }; }
      } catch { /* ok */ }
      return { seen: 0, read: [] };
    }
    return this.mem.get(uid) ?? { seen: 0, read: [] };
  }

  /** aplica "lido até" (seen) e/ou disparos lidos (key, keys) e avisa os outros aparelhos */
  async mark(uid: string, body: { seen?: unknown; key?: unknown; keys?: unknown }): Promise<ReadState> {
    const st = await this.get(uid);
    const s = body?.seen;
    const seen = typeof s === 'number' && isFinite(s) && s > 0 && s < Date.now() + 86400000 ? s : 0;
    const raw = ([] as unknown[]).concat(typeof body?.key === 'string' ? [body.key] : [], Array.isArray(body?.keys) ? body.keys.slice(0, 500) : []);
    const keys = [...new Set(raw.filter((k): k is string => typeof k === 'string' && READ_KEY.test(k)).map((k) => k.slice(0, 520)))];
    if (seen > st.seen) { st.seen = seen; st.read = []; }
    const add = keys.filter((k) => !st.read.includes(k));
    if (add.length) st.read = st.read.concat(add).slice(-READ_MAX);
    if (this.redis) await this.redis.set(`alerts:read:${uid}`, JSON.stringify(st)).catch(() => undefined);
    else this.mem.set(uid, st);
    if (seen || add.length) this.stream.read(uid, { seen: seen || undefined, key: add.length === 1 ? add[0] : undefined, keys: add.length > 1 ? add : undefined });
    return st;
  }

  /** assinatura que vai na notificação do Android: vale só para este disparo desta conta */
  sign(uid: string, key: string): string {
    return createHmac('sha256', secret()).update(uid + '|' + key).digest('base64url').slice(0, 32);
  }
  verify(uid: string, key: string, sig: string): boolean {
    if (typeof sig !== 'string' || sig.length !== 32) return false;
    const a = Buffer.from(this.sign(uid, key)), b = Buffer.from(sig);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

const secret = () => 'tm-read|' + (process.env.JWT_SECRET ?? '');
