import { MigrationInterface, QueryRunner } from 'typeorm';

/** Foto de perfil vinda do login social. avatar_provider='none' = removida pelo usuário. */
export class UserAvatar1731500000000 implements MigrationInterface {
  name = 'UserAvatar1731500000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url varchar(1000)`);
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_provider varchar(16)`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS avatar_provider`);
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS avatar_url`);
  }
}
