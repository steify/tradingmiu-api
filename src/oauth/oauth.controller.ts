import { All, BadRequestException, Body, Controller, Delete, Get, Header, Headers, HttpCode, Logger, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/guards';
import { User } from '../entities';
import { callbackError } from './policy';
import { OAuthService, StartOpts } from './oauth.service';
import { publicUrl } from './providers';

class ExchangeDto {
  @IsString() @MinLength(20) @MaxLength(100) code!: string;
  @IsString() @Matches(/^[A-Za-z0-9_-]{43,128}$/) verifier!: string;
}

class LinkStartDto {
  @IsIn(['web', 'android', 'desktop']) app!: 'web' | 'android' | 'desktop';
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/) cc!: string;
  @IsOptional() @IsInt() @Min(1024) @Max(65535) port?: number;
  @IsOptional() @IsIn(['m']) page?: 'm';
}

/**
 * Login social (Google, Apple, GitHub, Telegram, X).
 * 1. o app abre no navegador GET /auth/oauth/:p/start?app=web|android|desktop&cc=<sha256(verifier)>[&port=][&page=m]
 * 2. o provedor volta em /auth/oauth/:p/callback; a API cria/vincula a conta e devolve ao app um código de uso único
 *    (web: #tmcode= na página; android: tradingmiu://auth?code=; desktop: http://127.0.0.1:<port>/cb?code=)
 * 3. o app chama POST /auth/oauth/exchange {code, verifier} e recebe os tokens (mesmo formato do /auth/login)
 * Conta já logada: POST /auth/oauth/:p/link (Bearer, p = google|github|telegram) devolve a URL do provedor/widget.
 * O callback é o mesmo; o state no Redis é que amarra o vínculo à sessão. Ver docs/CONTA.md.
 */
@Controller('auth')
export class OAuthController {
  private readonly log = new Logger('OAuth');
  constructor(private readonly oauth: OAuthService) {}

  @Get('providers')
  providers() { return { providers: this.oauth.providers() }; }

  @Get('oauth/:p/start')
  async start(@Param('p') p: string, @Query() q: Record<string, string>, @Res() res: Response, @Headers('accept-language') al?: string) {
    const prov = this.oauth.assertProvider(p);
    const o = this.oauth.parseStart(q);
    const { state, url } = await this.oauth.start(prov, o);
    res.setHeader('Cache-Control', 'no-store');
    if (url) return res.redirect(302, url);
    res.type('html').send(this.oauth.telegramPage(state, false, al));
  }

  @Get('oauth/telegram/link/start')
  async telegramLinkStart(@Query('state') state: string, @Res() res: Response, @Headers('accept-language') al?: string) {
    await this.oauth.assertTelegramLinkState(state);
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(this.oauth.telegramPage(state, true, al));
  }

  /** GET (Google, GitHub, X, Telegram) ou POST form_post (Apple) */
  @All('oauth/:p/callback')
  async callback(@Param('p') p: string, @Req() req: Request, @Res() res: Response) {
    const prov = this.oauth.assertProvider(p);
    const q: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...(req.query as object), ...(req.method === 'POST' && req.body && typeof req.body === 'object' ? req.body : {}) })) if (typeof v === 'string') q[k] = v;
    const st = await this.oauth.takeState(q.state, prov);
    let out: { redirect?: string; html?: string };
    try {
      if (q.error) throw new Error(q.error === 'access_denied' || q.error === 'user_cancelled_authorize' ? 'Login cancelado' : q.error_description || q.error);
      if (prov !== 'telegram' && !q.code) throw new Error('Sem código do provedor');
      out = this.oauth.returnTarget(st, { code: await this.oauth.finish(prov, st, q) }, req.headers['accept-language']);
    } catch (e: unknown) {
      this.log.warn(`${prov}: ${e instanceof Error ? e.message : e}`);
      out = this.oauth.returnTarget(st as StartOpts, { error: callbackError(e) }, req.headers['accept-language']);
    }
    res.setHeader('Cache-Control', 'no-store');
    if (out.redirect) return res.redirect(303, out.redirect);
    res.type('html').send(out.html);
  }

  @Post('oauth/exchange') @HttpCode(200)
  exchange(@Body() dto: ExchangeDto) { return this.oauth.exchange(dto.code, dto.verifier); }

  /** Sessão atual + PKCE do app. A URL abre o provedor/widget; o id da conta não vai na query. */
  @Post('oauth/:p/link') @UseGuards(JwtAuthGuard) @HttpCode(200) @Header('Cache-Control', 'no-store')
  async link(@Param('p') p: string, @Body() dto: LinkStartDto, @Req() req: Request & { user: User }) {
    const prov = this.oauth.assertLinkProvider(p);
    const q: Record<string, string> = { app: dto.app, cc: dto.cc };
    if (dto.port !== undefined) q.port = String(dto.port);
    if (dto.page) q.page = dto.page;
    const { state, url } = await this.oauth.start(prov, this.oauth.parseStart(q), req.user.id);
    if (prov === 'telegram') return { url: `${publicUrl()}/api/auth/oauth/telegram/link/start?state=${encodeURIComponent(state)}` };
    if (!url) throw new BadRequestException('Provedor indisponível');
    return { url };
  }

  @Get('identities') @UseGuards(JwtAuthGuard) @Header('Cache-Control', 'no-store')
  identities(@Req() req: Request & { user: User }) { return this.oauth.listIdentities(req.user.id); }

  @Delete('identities/:provider') @UseGuards(JwtAuthGuard) @Header('Cache-Control', 'no-store')
  async unlink(@Param('provider') provider: string, @Req() req: Request & { user: User }) {
    const name = this.oauth.assertUnlinkProvider(provider);
    await this.oauth.unlinkIdentity(req.user.id, name);
    return { ok: true, provider: name };
  }
}
