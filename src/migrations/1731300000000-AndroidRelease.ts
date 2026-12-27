import { MigrationInterface, QueryRunner } from 'typeorm';

/** Versão publicada do APK Android (uma linha: id = current). */
export class AndroidRelease1731300000000 implements MigrationInterface {
  name = 'AndroidRelease1731300000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE android_apk_release (
      id varchar(16) PRIMARY KEY,
      version varchar(32) NOT NULL,
      notes text NOT NULL DEFAULT '',
      file_name varchar(255),
      sha256 char(64),
      file_size bigint,
      updated_at timestamptz NOT NULL DEFAULT now(),
      updated_by uuid REFERENCES users(id) ON DELETE SET NULL)`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE android_apk_release`);
  }
}