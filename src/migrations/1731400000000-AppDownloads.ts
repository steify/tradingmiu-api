import { MigrationInterface, QueryRunner } from 'typeorm';

/** Downloads por plataforma (android, windows, macos, windows_zip). */
export class AppDownloads1731400000000 implements MigrationInterface {
  name = 'AppDownloads1731400000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE app_download_release (
      platform varchar(16) PRIMARY KEY,
      version varchar(32) NOT NULL,
      notes text NOT NULL DEFAULT '',
      file_name varchar(255),
      sha256 char(64),
      file_size bigint,
      updated_at timestamptz NOT NULL DEFAULT now(),
      updated_by uuid REFERENCES users(id) ON DELETE SET NULL)`);
    await q.query(`
      INSERT INTO app_download_release (platform, version, notes, file_name, sha256, file_size, updated_at, updated_by)
      SELECT 'android', version, notes, file_name, sha256, file_size, updated_at, updated_by
      FROM android_apk_release WHERE id = 'current'
      ON CONFLICT DO NOTHING`);
    await q.query(`DROP TABLE IF EXISTS android_apk_release`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE android_apk_release (
      id varchar(16) PRIMARY KEY,
      version varchar(32) NOT NULL,
      notes text NOT NULL DEFAULT '',
      file_name varchar(255),
      sha256 char(64),
      file_size bigint,
      updated_at timestamptz NOT NULL DEFAULT now(),
      updated_by uuid REFERENCES users(id) ON DELETE SET NULL)`);
    await q.query(`
      INSERT INTO android_apk_release (id, version, notes, file_name, sha256, file_size, updated_at, updated_by)
      SELECT 'current', version, notes, file_name, sha256, file_size, updated_at, updated_by
      FROM app_download_release WHERE platform = 'android'`);
    await q.query(`DROP TABLE app_download_release`);
  }
}