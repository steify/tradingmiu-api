import { Body, Controller, Get, Param, Post, Put, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { Request } from 'express';
import { memoryStorage } from 'multer';
import { AppDownloadService } from '../app/app-download.service';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { User } from '../entities/user.entity';

class NotesDto {
  @IsString() @MaxLength(20000) notes!: string;
}

class PublishFieldsDto {
  @IsString() @Matches(/^\d+\.\d+\.\d+([-.][\w.-]+)?$/) version!: string;
  @IsOptional() @IsString() @MaxLength(20000) notes?: string;
}

class ChunkFieldsDto extends PublishFieldsDto {
  @IsString() @Matches(/^[\w-]{8,64}$/) uploadId!: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(63) index!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(64) total!: number;
  @IsString() @MaxLength(200) fileName!: string;
}

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
export class AdminDownloadsController {
  constructor(private readonly downloads: AppDownloadService) {}

  @Get('downloads')
  list() {
    return this.downloads.adminList();
  }

  /** Legado: mesma lista, foco Android. */
  @Get('android-release')
  androidLegacy() {
    return this.downloads.adminView('android');
  }

  @Get('downloads/:platform')
  one(@Param('platform') platform: string) {
    return this.downloads.adminView(platform);
  }

  @Put('downloads/:platform/notes')
  notes(@Param('platform') platform: string, @Body() dto: NotesDto, @Req() req: Request & { user: User }) {
    return this.downloads.updateNotes(platform, dto.notes, req.user);
  }

  @Put('android-release/notes')
  androidNotes(@Body() dto: NotesDto, @Req() req: Request & { user: User }) {
    return this.downloads.updateNotes('android', dto.notes, req.user);
  }

  @Post('downloads/:platform')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 400 * 1024 * 1024 },
    }),
  )
  publish(
    @Param('platform') platform: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: PublishFieldsDto,
    @Req() req: Request & { user: User },
  ) {
    return this.downloads.publish(platform, file, dto.version, dto.notes ?? '', req.user);
  }

  @Post('downloads/:platform/chunk')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 64 * 1024 * 1024 } }))
  publishChunk(
    @Param('platform') platform: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: ChunkFieldsDto,
    @Req() req: Request & { user: User },
  ) {
    return this.downloads.publishChunk(platform, file, dto, req.user);
  }

  @Post('android-release')
  @UseInterceptors(
    FileInterceptor('apk', {
      storage: memoryStorage(),
      limits: { fileSize: 200 * 1024 * 1024 },
    }),
  )
  publishAndroid(
    @UploadedFile() apk: Express.Multer.File,
    @Body() dto: PublishFieldsDto,
    @Req() req: Request & { user: User },
  ) {
    return this.downloads.publish('android', apk, dto.version, dto.notes ?? '', req.user);
  }
}