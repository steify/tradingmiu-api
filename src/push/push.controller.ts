import { tr } from '../common/i18n';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards';
import { User } from '../entities';
import { PushService, webPushEndpointOk } from './push.service';

class DeviceDto {
  @IsString() @Matches(/^[A-Za-z0-9_:\-.]{20,512}$/) token!: string;
  @IsOptional() @IsIn(['android']) platform?: string;
}
class TokenDto {
  @IsString() @Matches(/^[A-Za-z0-9_:\-.]{20,512}$/) token!: string;
}

class WebKeysDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{40,128}$/) p256dh!: string;
  @IsString() @Matches(/^[A-Za-z0-9_-]{8,64}$/) auth!: string;
}
class WebSubDto {
  @IsString() @MaxLength(1024) endpoint!: string;
  @ValidateNested() @Type(() => WebKeysDto) keys!: WebKeysDto;
  @IsOptional() @IsString() @MaxLength(120) label?: string;
}
class WebEndpointDto {
  @IsString() @MaxLength(1024) endpoint!: string;
}

/** aparelhos que recebem o push dos alertas na nuvem */
@Controller('push')
@UseGuards(JwtAuthGuard)
export class PushController {
  constructor(private readonly push: PushService) {}

  @Get()
  async status(@Req() req: Request & { user: User }) {
    return {
      enabled: this.push.enabled(),
      devices: await this.push.count(req.user.id),
      web: {
        enabled: this.push.webEnabled(),
        key: this.push.vapid()?.publicKey ?? null,
        subs: await this.push.countWeb(req.user.id),
      },
    };
  }

  /** Web Push: inscrição do navegador / PWA (PushSubscription.toJSON()) */
  @Post('web')
  @HttpCode(200)
  addWeb(@Req() req: Request & { user: User }, @Body() dto: WebSubDto) {
    if (!webPushEndpointOk(dto.endpoint))
      throw new BadRequestException('Serviço de push não aceito');
    return this.push.registerWeb(
      req.user.id,
      dto.endpoint,
      dto.keys.p256dh,
      dto.keys.auth,
      dto.label,
    );
  }

  @Delete('web')
  delWeb(@Req() req: Request & { user: User }, @Body() dto: WebEndpointDto) {
    return this.push.unregisterWeb(req.user.id, dto.endpoint);
  }

  @Post('devices')
  @HttpCode(200)
  add(@Req() req: Request & { user: User }, @Body() dto: DeviceDto) {
    return this.push.register(
      req.user.id,
      dto.token,
      dto.platform ?? 'android',
    );
  }

  @Delete('devices')
  del(@Req() req: Request & { user: User }, @Body() dto: TokenDto) {
    return this.push.unregister(req.user.id, dto.token);
  }

  @Post('test')
  @HttpCode(200)
  async test(@Req() req: Request & { user: User }) {
    const diag: { stage: string; token?: string; status?: number; code?: string }[] = [];
    const sent = await this.push.sendToUser(
      req.user.id,
      'TradingMiu',
      tr(req.user.lang, 'pushTest'),
      diag,
    );
    /* diagnóstico: projeto do Firebase do servidor (tem de ser o mesmo do google-services.json do APK), aparelhos e resultado */
    return {
      sent,
      enabled: this.push.enabled(),
      project: this.push.project(),
      devices: await this.push.count(req.user.id),
      diag,
    };
  }
}
