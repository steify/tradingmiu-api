import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import { join } from 'path';
import { Subject } from 'rxjs';
import { Repository } from 'typeorm';
import { AppDownloadRelease, DownloadPlatform } from '../entities/app-download-release.entity';
import { User } from '../entities/user.entity';
import { apkVersionCode } from './apk-version';
import { assertFileExt, DOWNLOAD_PLATFORMS, parsePlatform, platformMeta } from './app-download.platforms';

const VERSION_RE = /^\d+\.\d+\.\d+([-.][\w.-]+)?$/;

@Injectable()
export class AppDownloadService {
  constructor(@InjectRepository(AppDownloadRelease) private readonly repo: Repository<AppDownloadRelease>) {}
  /** aviso em tempo real (SSE /api/app/events) quando sai uma versão nova — o app do Windows confere na hora */
  readonly published = new Subject<{ platform: string; version: string; isNew?: boolean }>();

  storageDir() {
    return process.env.APP_DOWNLOAD_DIR?.trim() || process.env.ANDROID_APK_DIR?.trim() || join(process.cwd(), 'data', 'app-downloads');
  }

  fileName(platform: DownloadPlatform, version: string, original: string) {
    const ext = platformMeta(platform).exts.find((e) => original.toLowerCase().endsWith(e)) || platformMeta(platform).exts[0];
    return `TradingMiu-${version}-${platformMeta(platform).disk}${ext}`;
  }

  filePath(platform: DownloadPlatform, version: string, original: string) {
    return join(this.storageDir(), this.fileName(platform, version, original));
  }

  publicBase() {
    return (process.env.PUBLIC_URL || 'https://tradingmiu.steify.com').replace(/\/$/, '');
  }

  downloadUrl(platform: DownloadPlatform) {
    return `${this.publicBase()}/api/app/downloads/${platform}/file`;
  }

  parseVersion(version: string) {
    const v = version.trim();
    if (!VERSION_RE.test(v)) throw new BadRequestException('version no formato X.Y.Z (ex.: 0.43.5)');
    try {
      apkVersionCode(v);
    } catch {
      throw new BadRequestException('version inválida');
    }
    return v;
  }

  private androidEnvFallback() {
    const version = process.env.ANDROID_APK_VERSION?.trim();
    const url = process.env.ANDROID_APK_URL?.trim();
    if (!version || !url) return null;
    try {
      return { version, versionCode: apkVersionCode(version), url, sha256: process.env.ANDROID_APK_SHA256?.trim().toLowerCase(), notes: process.env.ANDROID_APK_NOTES?.trim() };
    } catch {
      return null;
    }
  }

  async getRow(platform: DownloadPlatform) {
    return this.repo.findOne({ where: { platform }, relations: { updatedBy: true } });
  }

  toPublicItem(row: AppDownloadRelease) {
    const item: Record<string, unknown> = {
      platform: row.platform,
      label: platformMeta(row.platform).label,
      version: row.version,
      url: this.downloadUrl(row.platform),
      sha256: row.sha256?.toLowerCase(),
      notes: row.notes || undefined,
      fileName: row.fileName,
      fileSize: row.fileSize ? Number(row.fileSize) : null,
      updatedAt: row.updatedAt,
    };
    if (row.platform === 'android') item.versionCode = apkVersionCode(row.version);
    return item;
  }

  async listPublic() {
    const rows = await this.repo.find({ order: { platform: 'ASC' } });
    /* o ZIP do Windows saiu da lista: só o instalador */
    const items = rows.filter((r) => r.platform !== 'windows_zip' && r.fileName && r.sha256).map((r) => this.toPublicItem(r));
    if (!items.some((i) => i.platform === 'android')) {
      const env = this.androidEnvFallback();
      if (env) items.push({ platform: 'android', label: platformMeta('android').label, ...env });
    }
    return { items };
  }

  async getPublic(platformRaw: string) {
    const platform = parsePlatform(platformRaw);
    const row = await this.getRow(platform);
    if (row?.fileName && row.sha256) {
      try {
        await fs.access(this.filePath(platform, row.version, row.fileName));
      } catch {
        throw new NotFoundException({ message: 'Arquivo não encontrado no disco' });
      }
      return this.toPublicItem(row);
    }
    if (platform === 'android') {
      const env = this.androidEnvFallback();
      if (env) return { platform: 'android', label: platformMeta('android').label, ...env };
    }
    throw new NotFoundException({ message: 'Nenhum download publicado para esta plataforma' });
  }

  /** Compatível com o app Android (AppUpdate.java). */
  async getAndroidLatest() {
    const row = await this.getPublic('android');
    return {
      version: row.version as string,
      versionCode: (row as { versionCode?: number }).versionCode ?? apkVersionCode(row.version as string),
      url: row.url as string,
      ...(row.sha256 ? { sha256: row.sha256 } : {}),
      ...(row.notes ? { notes: row.notes } : {}),
    };
  }

  async adminList() {
    const map = new Map((await this.repo.find({ relations: { updatedBy: true } })).map((r) => [r.platform, r]));
    return {
      platforms: DOWNLOAD_PLATFORMS.map((p) => {
        const row = map.get(p);
        if (!row || !row.fileName) return { platform: p, label: platformMeta(p).label, published: false };
        return { published: true, ...this.toPublicItem(row), updatedBy: row.updatedBy?.email ?? null };
      }),
    };
  }

  async adminView(platformRaw: string) {
    const platform = parsePlatform(platformRaw);
    const row = await this.getRow(platform);
    if (!row?.fileName) return { platform, label: platformMeta(platform).label, published: false as const };
    return { published: true, ...this.toPublicItem(row), updatedBy: row.updatedBy?.email ?? null };
  }

  async publish(platformRaw: string, file: Express.Multer.File, version: string, notes: string, admin: User) {
    const platform = parsePlatform(platformRaw);
    if (!file?.buffer?.length) throw new BadRequestException('Envie o arquivo');
    assertFileExt(platform, file.originalname);
    const ver = this.parseVersion(version);
    const note = (notes ?? '').slice(0, 20000);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const dir = this.storageDir();
    await fs.mkdir(dir, { recursive: true });
    const stored = this.fileName(platform, ver, file.originalname);
    const dest = join(dir, stored);
    const old = await this.getRow(platform);
    if (old?.fileName && old.version !== ver) {
      try {
        await fs.unlink(join(dir, old.fileName));
      } catch {
        /* ignora */
      }
    }
    await fs.writeFile(dest, file.buffer);
    const now = new Date();
    const patch = { version: ver, notes: note, fileName: stored, sha256, fileSize: String(file.size), updatedAt: now, updatedBy: admin };
    if (old) await this.repo.update({ platform }, patch);
    else await this.repo.save(this.repo.create({ platform, ...patch }));
    this.published.next({ platform, version: ver, isNew: !old || old.version !== ver });
    return this.adminView(platform);
  }

  /** Envio em partes (0.50.3): o proxy na frente da API recusa corpos grandes (413), então o instalador vem em pedaços. */
  async publishChunk(platformRaw: string, chunk: Express.Multer.File, f: { uploadId: string; index: number; total: number; fileName: string; version: string; notes?: string }, admin: User) {
    const platform = parsePlatform(platformRaw);
    if (!/^[\w-]{8,64}$/.test(f.uploadId)) throw new BadRequestException('uploadId inválido');
    const total = Number(f.total), index = Number(f.index);
    if (!Number.isInteger(total) || total < 1 || total > 64 || !Number.isInteger(index) || index < 0 || index >= total) throw new BadRequestException('Parte inválida');
    if (!chunk?.buffer?.length) throw new BadRequestException('Envie a parte');
    assertFileExt(platform, f.fileName);
    const dir = join(this.storageDir(), '.up-' + f.uploadId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(join(dir, String(index)), chunk.buffer);
    const have = (await fs.readdir(dir)).filter((n) => /^\d+$/.test(n) && Number(n) < total);
    if (have.length < total) return { received: index, total, done: false };
    const parts: Buffer[] = [];
    for (let i = 0; i < total; i++) parts.push(await fs.readFile(join(dir, String(i))));
    const buffer = Buffer.concat(parts);
    await fs.rm(dir, { recursive: true, force: true });
    const file = { buffer, originalname: f.fileName, size: buffer.length } as Express.Multer.File;
    const view = await this.publish(platform, file, f.version, f.notes ?? '', admin);
    return { received: index, total, done: true, view };
  }

  async updateNotes(platformRaw: string, notes: string, admin: User) {
    const platform = parsePlatform(platformRaw);
    const row = await this.getRow(platform);
    if (!row?.fileName) throw new BadRequestException('Publique um arquivo antes de editar as notas');
    await this.repo.update({ platform }, { notes: (notes ?? '').slice(0, 20000), updatedAt: new Date(), updatedBy: admin });
    return this.adminView(platform);
  }

  async openDownloadStream(platformRaw: string) {
    const platform = parsePlatform(platformRaw);
    const row = await this.getRow(platform);
    if (!row?.fileName) throw new NotFoundException();
    const path = join(this.storageDir(), row.fileName);
    const st = await fs.stat(path);
    const mime = platformMeta(platform).mime;
    const dlName = row.fileName.replace(/^TradingMiu-/, 'TradingMiu-');
    return { stream: createReadStream(path), name: dlName, size: st.size, mime };
  }

  /* ---------- atualização do app Windows (electron-updater, provedor "generic") ----------
     O app instalado pelo instalador (.exe) consulta GET /api/app/updates/win/latest.yml e baixa o arquivo indicado ali
     (GET /api/app/updates/win/<arquivo>). O sha512 (base64), que o electron-updater confere, é calculado uma vez por versão. */
  private sha512Cache = new Map<string, string>();
  winUpdateFileName(version: string) { return `TradingMiu-Setup-${version}.exe`; }
  async winLatestYml(): Promise<string> {
    const row = await this.getRow('windows');
    if (!row?.fileName) throw new NotFoundException();
    const path = join(this.storageDir(), row.fileName), st = await fs.stat(path), key = row.version + '|' + row.fileName + '|' + st.size;
    let sha = this.sha512Cache.get(key);
    if (!sha) {
      sha = await new Promise<string>((res, rej) => { const h = createHash('sha512'); createReadStream(path).on('data', (c) => h.update(c)).on('error', rej).on('end', () => res(h.digest('base64'))); });
      this.sha512Cache.set(key, sha);
    }
    const name = this.winUpdateFileName(row.version), date = (row.updatedAt ? new Date(row.updatedAt) : new Date()).toISOString();
    return `version: ${row.version}\nfiles:\n  - url: ${name}\n    sha512: ${sha}\n    size: ${st.size}\npath: ${name}\nsha512: ${sha}\nreleaseDate: '${date}'\n`;
  }
  async winUpdateStream(file: string) {
    const row = await this.getRow('windows');
    if (!row?.fileName || file !== this.winUpdateFileName(row.version)) throw new NotFoundException();
    return this.openDownloadStream('windows');
  }
}