import { MigrationInterface, QueryRunner } from 'typeorm';

/** Cobrança pela Stripe: cliente, assinatura e situação da assinatura de cada conta. */
export class Stripe1732200000000 implements MigrationInterface {
  name = 'Stripe1732200000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_customer_id varchar(64) NULL`);
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_subscription_id varchar(64) NULL`);
    await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_status varchar(24) NULL`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS users_stripe_customer_idx ON users (stripe_customer_id) WHERE stripe_customer_id IS NOT NULL`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS users_stripe_customer_idx`);
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS stripe_status, DROP COLUMN IF EXISTS stripe_subscription_id, DROP COLUMN IF EXISTS stripe_customer_id`);
  }
}
