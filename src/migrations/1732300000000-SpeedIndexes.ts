import { MigrationInterface, QueryRunner } from 'typeorm';

/** Índices para as consultas que cresciam com o número de usuários (teste de carga, docs/CARGA.md): registro de alertas e mensagens. */
export class SpeedIndexes1732300000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE INDEX IF NOT EXISTS idx_ae_user_created ON alert_events (user_id, created_at DESC)`);
    await q.query(`DROP INDEX IF EXISTS idx_ae_user`);   /* coberto pelo de cima */
    await q.query(`CREATE INDEX IF NOT EXISTS community_dms_from ON community_dms (from_id, created_at DESC)`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_dms_to ON community_dms (to_id, created_at DESC)`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`CREATE INDEX IF NOT EXISTS idx_ae_user ON alert_events (user_id)`);
    for (const i of ['idx_ae_user_created', 'community_dms_from', 'community_dms_to']) await q.query(`DROP INDEX IF EXISTS ${i}`);
  }
}
