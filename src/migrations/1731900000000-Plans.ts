import { MigrationInterface, QueryRunner } from 'typeorm';

/** Planos e teste grátis de 60 dias. */
export class Plans1731900000000 implements MigrationInterface {
  name = 'Plans1731900000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users
      ADD COLUMN IF NOT EXISTS plan varchar(10) NOT NULL DEFAULT 'free',
      ADD COLUMN IF NOT EXISTS plan_until timestamptz NULL,
      ADD COLUMN IF NOT EXISTS trial_started_at timestamptz NULL,
      ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz NULL,
      ADD COLUMN IF NOT EXISTS bot_lots int NOT NULL DEFAULT 0`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS plan, DROP COLUMN IF EXISTS plan_until,
      DROP COLUMN IF EXISTS trial_started_at, DROP COLUMN IF EXISTS trial_ends_at, DROP COLUMN IF EXISTS bot_lots`);
  }
}
