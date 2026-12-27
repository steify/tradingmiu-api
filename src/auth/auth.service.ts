import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { hash, verify, Algorithm } from '@node-rs/argon2';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { IsNull, MoreThan, Repository } from 'typeorm';
import { RefreshToken, User } from '../entities';

const ARGON = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
/** tolerância para duas janelas que renovam a sessão quase juntas */
const TWIN_MS = 15000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface Tokens { accessToken: string; refreshToken: string; expiresIn: number; user: PublicUser }
export type PublicUser = Pick<User, 'id' | 'email' | 'displayName' | 'avatarUrl' | 'role' | 'disabled' | 'createdAt' | 'lastLoginAt'>;
export const toPublic = (u: User): PublicUser => ({ id: u.id, email: u.email, displayName: u.displayName ?? null, avatarUrl: u.avatarUrl ?? null, role: u.role, disabled: u.disabled, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt });

@Injectable()
export class AuthService {
  readonly accessTtl = Number(process.env.JWT_ACCESS_TTL_SEC ?? 900);
  readonly refreshTtlDays = Number(process.env.REFRESH_TTL_DAYS ?? 30);
  private dummyHash?: Promise<string>;

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(RefreshToken) private readonly tokens: Repository<RefreshToken>,
    private readonly jwt: JwtService,
  ) {}

  hashPassword(p: string) { return hash(p, ARGON); }

  async signup(email: string, password: string): Promise<Tokens> {
    if (await this.users.exists({ where: { email } })) throw new ConflictException('Email já cadastrado');
    const user = await this.users.save(this.users.create({ email, passwordHash: await this.hashPassword(password), role: 'user' }));
    return this.issue(user, randomUUID());
  }

  /** Retorna null em credencial inválida (o controller conta a falha no throttle). */
  async validate(email: string, password: string): Promise<User | null> {
    const user = await this.users.createQueryBuilder('u').addSelect('u.passwordHash').where('u.email = :email', { email }).getOne();
    if (!user) {
      this.dummyHash ??= this.hashPassword('dummy-password-timing');
      await verify(await this.dummyHash, password).catch(() => false);
      return null;
    }
    if (!user.passwordHash || !(await verify(user.passwordHash, password).catch(() => false))) return null;
    if (user.disabled) throw new ForbiddenException('Conta desativada');
    return user;
  }

  async login(user: User): Promise<Tokens> {
    await this.users.update(user.id, { lastLoginAt: new Date() });
    user.lastLoginAt = new Date();
    return this.issue(user, randomUUID());
  }

  async refresh(raw: string): Promise<Tokens> {
    const [id, secret] = raw.split('.');
    const row = id && secret ? await this.tokens.findOne({ where: { id } }).catch(() => null) : null;
    if (!row || row.tokenHash !== sha256(secret)) throw new UnauthorizedException('Refresh inválido');
    if (row.revokedAt) {
      // duas janelas renovando quase juntas: a que chega logo depois ganha a sua própria sessão, sem mexer na da outra.
      // Só nos primeiros segundos da troca e com a família viva: depois de sair, trocar a senha ou bloquear a conta, não vale.
      if (row.replacedBy && Date.now() - +row.revokedAt < TWIN_MS && (await this.tokens.count({ where: { familyId: row.familyId, revokedAt: IsNull(), expiresAt: MoreThan(new Date()) } }))) {
        const twin = await this.users.findOne({ where: { id: row.userId } });
        if (!twin || twin.disabled) throw new UnauthorizedException();
        return this.issue(twin, row.familyId);
      }
      // resposta da renovação perdida (ex.: o computador dormiu com o pedido em andamento): o sucessor nunca foi usado.
      // Troca por um novo em vez de derrubar a sessão. Se o sucessor já foi usado, é reuso de verdade: revoga a família.
      const succ = row.replacedBy ? await this.tokens.findOne({ where: { id: row.replacedBy } }).catch(() => null) : null;
      const lost = succ && !succ.revokedAt && !succ.replacedBy && succ.expiresAt > new Date();
      if (!lost) {
        await this.tokens.update({ familyId: row.familyId, revokedAt: IsNull() }, { revokedAt: new Date() });
        throw new UnauthorizedException('Refresh reutilizado');
      }
      const user = await this.users.findOne({ where: { id: row.userId } });
      if (!user || user.disabled) throw new UnauthorizedException();
      const next = await this.issue(user, row.familyId);
      await this.tokens.update(succ.id, { revokedAt: new Date(), replacedBy: next.refreshToken.split('.')[0] });
      return next;
    }
    if (row.expiresAt < new Date()) throw new UnauthorizedException('Refresh expirado');
    const user = await this.users.findOne({ where: { id: row.userId } });
    if (!user || user.disabled) throw new UnauthorizedException();
    const next = await this.issue(user, row.familyId);
    await this.tokens.update(row.id, { revokedAt: new Date(), replacedBy: next.refreshToken.split('.')[0] });
    return next;
  }

  /** keep=false remove a foto e bloqueia o preenchimento automático; true libera para o próximo login social. */
  async setAvatar(userId: string, keep: boolean): Promise<User> {
    await this.users.update(userId, { avatarUrl: null, avatarData: null, avatarProvider: keep ? null : 'none' });
    const u = await this.users.findOne({ where: { id: userId } });
    if (!u) throw new UnauthorizedException();
    return u;
  }

  /** Foto escolhida pelo usuário: guarda os bytes e aponta avatar_url para /api/avatar/:id (com versão para o cache). */
  async uploadAvatar(userId: string, data: Buffer): Promise<User> {
    const url = `${(process.env.PUBLIC_URL || 'https://tradingmiu.steify.com').trim().replace(/\/+$/, '')}/api/avatar/${userId}?v=${Date.now().toString(36)}`;
    await this.users.update(userId, { avatarData: data, avatarUrl: url, avatarProvider: 'upload' });
    const u = await this.users.findOne({ where: { id: userId } });
    if (!u) throw new UnauthorizedException();
    return u;
  }

  async avatarBytes(userId: string): Promise<Buffer | null> {
    const u = await this.users.createQueryBuilder('u').addSelect('u.avatarData').where('u.id = :id', { id: userId }).getOne();
    return u && u.avatarProvider === 'upload' && u.avatarData ? u.avatarData : null;
  }

  async logout(raw: string) {
    const [id, secret] = raw.split('.');
    const row = id && secret ? await this.tokens.findOne({ where: { id } }).catch(() => null) : null;
    if (row && row.tokenHash === sha256(secret)) await this.tokens.update({ familyId: row.familyId, revokedAt: IsNull() }, { revokedAt: new Date() });
  }

  revokeAll(userId: string) { return this.tokens.update({ userId, revokedAt: IsNull() }, { revokedAt: new Date() }); }

  private async issue(user: User, familyId: string): Promise<Tokens> {
    const secret = randomBytes(32).toString('base64url');
    const row = await this.tokens.save(this.tokens.create({
      userId: user.id, familyId, tokenHash: sha256(secret),
      expiresAt: new Date(Date.now() + this.refreshTtlDays * 86400_000), revokedAt: null, replacedBy: null,
    }));
    const accessToken = await this.jwt.signAsync({ sub: user.id, role: user.role }, { expiresIn: this.accessTtl });
    return { accessToken, refreshToken: `${row.id}.${secret}`, expiresIn: this.accessTtl, user: toPublic(user) };
  }
}
