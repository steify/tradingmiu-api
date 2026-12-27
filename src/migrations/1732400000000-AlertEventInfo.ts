import { MigrationInterface, QueryRunner } from 'typeorm';

/** Histórico de disparos com nome, ativo e tempo gráfico do alerta (o CSV traz isso mesmo de alertas já excluídos). */
export class AlertEventInfo1732400000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE alert_events ADD COLUMN IF NOT EXISTS name varchar(120), ADD COLUMN IF NOT EXISTS symbol varchar(64), ADD COLUMN IF NOT EXISTS tf varchar(16)`);
    /* disparos antigos: preenche os de alertas que ainda existem */
    await q.query(`UPDATE alert_events e SET name = LEFT(COALESCE(NULLIF(r.params->>'name', ''), NULLIF(r.params->>'title', '')), 120), symbol = LEFT(NULLIF(r.params->>'symbol', ''), 64), tf = LEFT(NULLIF(r.params->>'tf', ''), 16)
      FROM alert_rules r WHERE r.id = e.rule_id AND e.name IS NULL AND e.symbol IS NULL`);
  }
  async down(q: QueryRunner): Promise<void> { await q.query(`ALTER TABLE alert_events DROP COLUMN IF EXISTS name, DROP COLUMN IF EXISTS symbol, DROP COLUMN IF EXISTS tf`); }
}
