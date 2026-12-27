import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Request } from 'express';
import { ILike, Repository } from 'typeorm';
import { AuthService, toPublic } from '../auth/auth.service';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { Role, User } from '../entities/user.entity';
import { RefreshToken, UserState } from '../entities';
import { MONITOR } from './monitor';
import { AlertEngine } from '../alerts/engine.service';
import { Optional } from '@nestjs/common';

class ListQuery {
  @IsOptional() @IsString() @MaxLength(254) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}
class RoleDto { @IsIn(['user', 'admin']) role!: Role; }
class DisableDto { @IsBoolean() disabled!: boolean; }
class ResetDto { @IsString() @MinLength(8) @MaxLength(128) password!: string; }

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
export class AdminController {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(RefreshToken) private readonly tokens: Repository<RefreshToken>,
    @InjectRepository(UserState) private readonly states: Repository<UserState>,
    private readonly auth: AuthService,
    @Optional() private readonly engine?: AlertEngine,
  ) {}

  @Get('users')
  async list(@Query() q: ListQuery) {
    const like = q.q ? ILike(`%${q.q.replace(/[%_\\]/g, (c) => '\\' + c)}%`) : null;
    const where = like ? [{ email: like }, { displayName: like }] : {};
    const [items, total] = await this.users.findAndCount({ where, order: { createdAt: 'DESC' }, skip: (q.page - 1) * q.limit, take: q.limit });
    return { items: items.map(toPublic), total, page: q.page, limit: q.limit };
  }

  /** monitoramento do servidor (memória, CPU, rede, atraso) + situação dos alertas e das fontes de dados */
  @Get('server')
  server() {
    let alerts: unknown = null;
    try { const d: any = this.engine?.diag(); if (d) alerts = { rules: d.rules, rulesWithProblem: d.rulesWithProblem, pineWorkers: d.pineWorkers, pineQueue: d.pineQueue, pineStreams: d.pineStreams, leader: d.leader, market: d.market, lastFireAgoS: d.lastFireAgoS }; } catch { /* sem avaliador */ }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ccxtLoaded = Object.keys(require.cache).some((k) => /[\\/]node_modules[\\/]ccxt[\\/]/.test(k));
    return { ...MONITOR.snapshot(), ccxtLoaded, alerts };
  }

  @Get('stats')
  async stats() {
    const r = await this.users.query(`SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE role='admin')::int AS admins,
      count(*) FILTER (WHERE disabled)::int AS disabled,
      count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS "newLast7d",
      count(*) FILTER (WHERE last_login_at > now() - interval '24 hours')::int AS "activeLast24h"
      FROM users`);
    const withState = await this.states.count();
    return { ...r[0], withState };
  }

  private async get(id: string) {
    const u = await this.users.findOne({ where: { id } });
    if (!u) throw new NotFoundException();
    return u;
  }

  @Patch('users/:id/role')
  async role(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RoleDto, @Req() req: Request & { user: User }) {
    if (id === req.user.id && dto.role !== 'admin') throw new BadRequestException('Não pode remover seu próprio admin');
    const u = await this.get(id);
    await this.users.update(id, { role: dto.role });
    await this.auth.revokeAll(id);
    return toPublic({ ...u, role: dto.role });
  }

  @Patch('users/:id/disabled')
  async disable(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DisableDto, @Req() req: Request & { user: User }) {
    if (id === req.user.id && dto.disabled) throw new BadRequestException('Não pode desativar a si mesmo');
    const u = await this.get(id);
    await this.users.update(id, { disabled: dto.disabled });
    if (dto.disabled) await this.auth.revokeAll(id);
    return toPublic({ ...u, disabled: dto.disabled });
  }

  @Post('users/:id/reset-password') @HttpCode(204)
  async reset(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResetDto) {
    await this.get(id);
    await this.users.update(id, { passwordHash: await this.auth.hashPassword(dto.password) });
    await this.auth.revokeAll(id);
  }
}
