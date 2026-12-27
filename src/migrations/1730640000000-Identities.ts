import { MigrationInterface, QueryRunner } from 'typeorm';

/** Login social: contas sem senha/sem email (X e Telegram não informam email) e vínculos por provedor. */
export class Identities1730640000000 implements MigrationInterface {
  name = 'Identities1730640000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users ALTER COLUMN email DROP NOT NULL`);
    await q.query(`ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL`);
    await q.query(`ALTER TABLE users ADD COLUMN display_name varchar(120)`);
    await q.query(`CREATE TABLE user_identities (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider varchar(16) NOT NULL,
      subject varchar(255) NOT NULL,
      email citext,
      username varchar(255),
      last_login_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (provider, subject))`);
    await q.query(`CREATE INDEX idx_ui_user ON user_identities(user_id)`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE user_identities`);
    await q.query(`ALTER TABLE users DROP COLUMN display_name`);
    await q.query(`DELETE FROM users WHERE email IS NULL OR password_hash IS NULL`);
    await q.query(`ALTER TABLE users ALTER COLUMN password_hash SET NOT NULL`);
    await q.query(`ALTER TABLE users ALTER COLUMN email SET NOT NULL`);
  }
}
