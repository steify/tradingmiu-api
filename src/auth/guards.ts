import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Role, User } from '../entities/user.entity';
import { normLang, rememberLang } from '../common/i18n';

export const ROLES = 'roles';
export const Roles = (...r: Role[]) => SetMetadata(ROLES, r);

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, @InjectRepository(User) private readonly users: Repository<User>) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const h: string = req.headers.authorization ?? '';
    if (!h.startsWith('Bearer ')) throw new UnauthorizedException();
    let payload: { sub: string };
    try { payload = await this.jwt.verifyAsync(h.slice(7)); } catch { throw new UnauthorizedException(); }
    const user = await this.users.findOne({ where: { id: payload.sub } });
    if (!user || user.disabled) throw new UnauthorizedException();
    /* idioma do app (Accept-Language): guarda na conta para Telegram/push/comunidade */
    const l = normLang(req.headers['accept-language']);
    if (l && l !== user.lang) { user.lang = l; void this.users.update({ id: user.id }, { lang: l }).catch(() => undefined); }
    rememberLang(user.id, normLang(user.lang));
    req.user = user; // papel sempre lido do banco, não do token
    return true;
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(ctx: ExecutionContext) {
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES, [ctx.getHandler(), ctx.getClass()]);
    if (!roles?.length) return true;
    const user: User | undefined = ctx.switchToHttp().getRequest().user;
    if (!user || !roles.includes(user.role)) throw new ForbiddenException();
    return true;
  }
}
