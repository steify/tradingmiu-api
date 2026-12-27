import { MigrationInterface, QueryRunner } from 'typeorm';

/** inscrições de Web Push (navegador / PWA) para os alertas na nuvem */
export class WebPush1731200000000 implements MigrationInterface {
  name = 'WebPush1731200000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE web_push_subs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint varchar(1024) NOT NULL UNIQUE,
      p256dh varchar(128) NOT NULL,
      auth varchar(64) NOT NULL,
      label varchar(120),
      created_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE INDEX idx_wps_user ON web_push_subs(user_id)`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE web_push_subs`);
  }
}
