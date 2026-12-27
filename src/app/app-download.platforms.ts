import { BadRequestException } from '@nestjs/common';
import type { DownloadPlatform } from '../entities/app-download-release.entity';

const PLATFORMS: Record<DownloadPlatform, { label: string; exts: string[]; mime: string; disk: string }> = {
  android: { label: 'Android (APK)', exts: ['.apk'], mime: 'application/vnd.android.package-archive', disk: 'android' },
  windows: { label: 'Windows (instalador)', exts: ['.exe'], mime: 'application/x-msdownload', disk: 'windows' },
  macos: { label: 'macOS', exts: ['.dmg', '.zip'], mime: 'application/octet-stream', disk: 'macos' },
  windows_zip: { label: 'Windows (ZIP)', exts: ['.zip'], mime: 'application/zip', disk: 'windows-zip' },
  linux: { label: 'Linux (AppImage)', exts: ['.appimage'], mime: 'application/octet-stream', disk: 'linux' },
  linux_deb: { label: 'Linux (.deb)', exts: ['.deb'], mime: 'application/vnd.debian.binary-package', disk: 'linux-deb' },
};

export const DOWNLOAD_PLATFORMS = Object.keys(PLATFORMS) as DownloadPlatform[];

export function parsePlatform(raw: string): DownloadPlatform {
  const p = (raw || '').toLowerCase() as DownloadPlatform;
  if (!PLATFORMS[p]) throw new BadRequestException('Plataforma inválida');
  return p;
}

export function platformMeta(p: DownloadPlatform) {
  return PLATFORMS[p];
}

export function assertFileExt(p: DownloadPlatform, name: string) {
  const low = name.toLowerCase();
  if (!platformMeta(p).exts.some((e) => low.endsWith(e))) throw new BadRequestException(`Arquivo precisa ser: ${platformMeta(p).exts.join(' ou ')}`);
}