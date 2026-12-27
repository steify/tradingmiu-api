import { MigrationInterface, QueryRunner } from 'typeorm';

/** Foto de perfil enviada pelo próprio usuário (bytes pequenos, servidos em /api/avatar/:id). */
export class UserAvatarData1731600000000 implements MigrationInterface {
  name = 'UserAvatarData1731600000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data bytea`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS avatar_data`);
  }
}
