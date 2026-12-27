import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Inject, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { randomInt, randomUUID } from 'crypto';
import { Request } from 'express';
import Redis from 'ioredis';
import { JwtAuthGuard } from '../auth/guards';
import { REDIS } from '../common/redis.provider';
import { User } from '../entities';
import { PAIR_TTL, newCode, validBox, validPub } from './pair';

type Pair = { u: string; pub: string; label: string; box?: { pub: string; iv: string; ct: string } };

/** /api/trade/pair — pareamento entre aparelhos da MESMA conta; o pacote é cifrado de ponta a ponta pelos aparelhos */
@Controller('trade/pair')
@UseGuards(JwtAuthGuard)
export class PairController {
  private tries = new Map<string, number[]>();
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  private async load(id: string): Promise<Pair | null> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    const raw = await this.redis.get('trade:pair:' + id); if (!raw) return null;
    try { return JSON.parse(raw) as Pair; } catch { return null; }
  }

  /** aparelho novo: registra a chave pública e recebe o código para digitar no outro aparelho */
  @Post()
  @HttpCode(200)
  async open(@Req() req: Request & { user: User }, @Body() b: { pub?: string; label?: string }) {
    if (!validPub(b?.pub)) throw new BadRequestException('chave pública inválida');
    const id = randomUUID(), label = String(b.label ?? '').replace(/[^\p{L}\p{N} ._()-]/gu, '').slice(0, 40);
    let code = '';
    for (let i = 0; i < 8 && !code; i++) {
      const c = newCode(() => randomInt(1e6) / 1e6);
      const ok = await this.redis.set(`trade:paircode:${req.user.id}:${c}`, id, 'EX', PAIR_TTL, 'NX');
      if (ok === 'OK') code = c;
    }
    if (!code) throw new HttpException('tente de novo', HttpStatus.SERVICE_UNAVAILABLE);
    await this.redis.set('trade:pair:' + id, JSON.stringify({ u: req.user.id, pub: b.pub, label } as Pair), 'EX', PAIR_TTL);
    return { id, code, ttl: PAIR_TTL };
  }

  /** aparelho que tem as contas: acha o pareamento pelo código (só da mesma conta; até 10 tentativas por 5 min) */
  @Get('code/:code')
  async byCode(@Req() req: Request & { user: User }, @Param('code') code: string) {
    const now = Date.now(), L = (this.tries.get(req.user.id) ?? []).filter((t) => now - t < PAIR_TTL * 1000);
    if (L.length >= 10) throw new HttpException('muitas tentativas; aguarde alguns minutos', HttpStatus.TOO_MANY_REQUESTS);
    L.push(now); this.tries.set(req.user.id, L);
    if (!/^\d{6}$/.test(code)) throw new NotFoundException();
    const id = await this.redis.get(`trade:paircode:${req.user.id}:${code}`);
    const p = id ? await this.load(id) : null;
    if (!p || p.u !== req.user.id || p.box) throw new NotFoundException('código não encontrado ou vencido');
    return { id, pub: p.pub, label: p.label };
  }

  /** aparelho que tem as contas: entrega o pacote cifrado para aquele aparelho */
  @Post(':id/box')
  @HttpCode(200)
  async put(@Req() req: Request & { user: User }, @Param('id') id: string, @Body() b: { pub?: string; iv?: string; ct?: string }) {
    const p = await this.load(id);
    if (!p || p.u !== req.user.id) throw new NotFoundException();
    if (p.box) throw new BadRequestException('já entregue');
    if (!validBox(b)) throw new BadRequestException('pacote inválido');
    p.box = { pub: b.pub!, iv: b.iv!, ct: b.ct! };
    const ttl = await this.redis.ttl('trade:pair:' + id);
    await this.redis.set('trade:pair:' + id, JSON.stringify(p), 'EX', Math.max(30, ttl));
    return { ok: true };
  }

  /** aparelho novo: espera o pacote; ao receber, o pareamento é apagado */
  @Get(':id')
  async get(@Req() req: Request & { user: User }, @Param('id') id: string) {
    const p = await this.load(id);
    if (!p || p.u !== req.user.id) throw new NotFoundException('vencido');
    if (!p.box) return { ready: false };
    await this.redis.del('trade:pair:' + id);
    return { ready: true, box: p.box };
  }

  @Delete(':id')
  @HttpCode(200)
  async cancel(@Req() req: Request & { user: User }, @Param('id') id: string) {
    const p = await this.load(id);
    if (p && p.u === req.user.id) await this.redis.del('trade:pair:' + id);
    return { ok: true };
  }
}
