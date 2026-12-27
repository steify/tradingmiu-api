import { Controller, Get, Header, MessageEvent, NotFoundException, Param, Sse, StreamableFile } from '@nestjs/common';
import { filter, interval, map, merge, Observable, share } from 'rxjs';
import { AppDownloadService } from './app-download.service';

/* um relógio só para todas as conexões abertas (antes era um por conexão) */
const ping$ = interval(25000).pipe(map(() => ({ type: 'ping', data: '' }) as MessageEvent), share());

@Controller('app')
export class AppReleaseController {
  constructor(private readonly downloads: AppDownloadService) {}

  /** eventos de publicação (SSE): {type:"update", platform, version}; "ping" a cada 25 s para o proxy não fechar a conexão */
  @Sse('events')
  @Header('X-Accel-Buffering', 'no')
  events(): Observable<MessageEvent> {
    return merge(
      this.downloads.published.pipe(filter((e) => /^(windows|linux)/.test(e.platform) || e.platform === 'android'), map((e) => ({ type: 'update', data: e }) as MessageEvent)),
      ping$,
    );
  }

  @Get('downloads')
  @Header('Cache-Control', 'public, max-age=300')
  all() {
    return this.downloads.listPublic();
  }

  @Get('downloads/:platform')
  @Header('Cache-Control', 'public, max-age=300')
  one(@Param('platform') platform: string) {
    return this.downloads.getPublic(platform);
  }

  @Get('downloads/:platform/file')
  @Header('Cache-Control', 'public, max-age=3600')
  async file(@Param('platform') platform: string) {
    try {
      const { stream, name, size, mime } = await this.downloads.openDownloadStream(platform);
      return new StreamableFile(stream, { type: mime, disposition: `attachment; filename="${name.replace(/"/g, '')}"`, length: size });
    } catch {
      throw new NotFoundException({ message: 'Arquivo indisponível' });
    }
  }

  /** atualização automática do app Windows instalado (electron-updater, provedor generic) */
  @Get('updates/win/latest.yml')
  @Header('Content-Type', 'text/yaml; charset=utf-8')
  @Header('Cache-Control', 'no-cache')
  winLatest() {
    return this.downloads.winLatestYml();
  }

  @Get('updates/win/:file')
  @Header('Cache-Control', 'public, max-age=3600')
  async winFile(@Param('file') file: string) {
    try {
      const { stream, size, mime } = await this.downloads.winUpdateStream(file);
      return new StreamableFile(stream, { type: mime, disposition: `attachment; filename="${file.replace(/"/g, '')}"`, length: size });
    } catch {
      throw new NotFoundException({ message: 'Arquivo indisponível' });
    }
  }

  @Get('android/latest')
  @Header('Cache-Control', 'public, max-age=300')
  androidLatest() {
    return this.downloads.getAndroidLatest();
  }

  @Get('android/download')
  @Header('Cache-Control', 'public, max-age=3600')
  async androidDownload() {
    return this.file('android');
  }
}