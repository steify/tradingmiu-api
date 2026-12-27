import { MigrationInterface, QueryRunner } from 'typeorm';

/** Alertas na nuvem: regras sincronizadas pelo app, histórico de disparos e vínculo com o Telegram (@TradingMiuBot). */
export class CloudAlerts1731000000000 implements MigrationInterface {
  name = 'CloudAlerts1731000000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE alert_rules (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      cid varchar(64) NOT NULL,
      kind varchar(16) NOT NULL,
      active boolean NOT NULL DEFAULT true,
      params jsonb NOT NULL,
      state jsonb NOT NULL DEFAULT '{}'::jsonb,
      last_fired_at timestamptz,
      problem varchar(200),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (user_id, cid))`);
    await q.query(`CREATE INDEX idx_ar_user ON alert_rules(user_id)`);
    await q.query(`CREATE TABLE alert_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      rule_id uuid REFERENCES alert_rules(id) ON DELETE SET NULL,
      text varchar(500) NOT NULL,
      sent varchar(100) NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE INDEX idx_ae_user ON alert_events(user_id)`);
    await q.query(`CREATE INDEX idx_ae_created ON alert_events(created_at)`);
    await q.query(`CREATE TABLE telegram_links (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      chat_id varchar(32) NOT NULL UNIQUE,
      username varchar(64),
      first_name varchar(128),
      linked_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE TABLE push_devices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token varchar(512) NOT NULL UNIQUE,
      platform varchar(16) NOT NULL DEFAULT 'android',
      created_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE INDEX idx_pd_user ON push_devices(user_id)`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE push_devices`);
    await q.query(`DROP TABLE telegram_links`);
    await q.query(`DROP TABLE alert_events`);
    await q.query(`DROP TABLE alert_rules`);
  }
}
