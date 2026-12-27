import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Request, Response } from 'express';
import { avatarType, parseAvatarUpload } from './avatar';
import { User } from '../entities';
import { AuthService, toPublic } from './auth.service';
import { CredentialsDto, LoginDto, RefreshDto } from './dto';
import { JwtAuthGuard } from './guards';
import { LoginThrottleService } from './login-throttle.service';

@Controller()
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly throttle: LoginThrottleService) {}

  @Post('auth/signup')
  async signup(@Body() dto: CredentialsDto, @Req() req: Request) {
    await this.throttle.hit('signup', req.ip ?? 'unknown', Number(process.env.SIGNUP_MAX_PER_IP ?? 10), 3600);
    return this.auth.signup(dto.email, dto.password);
  }

  @Post('auth/login') @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request) {
    const ip = req.ip ?? 'unknown';
    await this.throttle.assertAllowed(ip, dto.email);
    const user = await this.auth.validate(dto.email, dto.password);
    if (!user) {
      await this.throttle.registerFailure(ip, dto.email);
      throw new UnauthorizedException('Email ou senha inválidos');
    }
    await this.throttle.reset(dto.email);
    return this.auth.login(user);
  }

  @Post('auth/refresh') @HttpCode(200)
  async refresh(@Body() dto: RefreshDto, @Req() req: Request) {
    await this.throttle.hit('refresh', req.ip ?? 'unknown', 120, 60);
    return this.auth.refresh(dto.refreshToken);
  }

  @Post('auth/logout') @HttpCode(204)
  async logout(@Body() dto: RefreshDto) { await this.auth.logout(dto.refreshToken); }

  @Get('me') @UseGuards(JwtAuthGuard)
  me(@Req() req: Request & { user: User }) { return toPublic(req.user); }

  /** Tira a foto de perfil; não volta a ser preenchida pelos logins até ser restaurada. */
  @Delete('me/avatar') @UseGuards(JwtAuthGuard) @HttpCode(200)
  async dropAvatar(@Req() req: Request & { user: User }) { return toPublic(await this.auth.setAvatar(req.user.id, false)); }

  /** Foto escolhida no aparelho (data URL JPEG/PNG, até 64 KB; o app já manda recortada em 128 px). */
  @Post('me/avatar') @UseGuards(JwtAuthGuard) @HttpCode(200)
  async uploadAvatar(@Req() req: Request & { user: User }, @Body() b: { image?: string }) {
    const img = parseAvatarUpload(b?.image);
    if (!img) throw new BadRequestException('Imagem inválida (JPEG ou PNG até 64 KB)');
    return toPublic(await this.auth.uploadAvatar(req.user.id, img.data));
  }

  /** Serve a foto enviada (pública pelo id da conta, como as fotos dos provedores). */
  @Get('avatar/:id')
  async avatar(@Param('id', new ParseUUIDPipe()) id: string, @Res() res: Response) {
    const d = await this.auth.avatarBytes(id);
    if (!d) throw new NotFoundException();
    res.set({ 'Content-Type': avatarType(d), 'Cache-Control': 'public, max-age=604800, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
    res.end(d);
  }

  /** Volta a usar a foto do próximo login social. */
  @Post('me/avatar/restore') @UseGuards(JwtAuthGuard) @HttpCode(200)
  async restoreAvatar(@Req() req: Request & { user: User }) { return toPublic(await this.auth.setAvatar(req.user.id, true)); }
}
