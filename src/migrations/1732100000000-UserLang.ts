import { MigrationInterface, QueryRunner } from 'typeorm';

/** Idioma da conta (o do app), para Telegram, push e avisos da comunidade nos idiomas do app. */
export class UserLang1732100000000 implements MigrationInterface {
  name = 'UserLang1732100000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS lang varchar(8) NULL`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS lang`);
  }
}
