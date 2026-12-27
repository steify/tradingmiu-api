import { MigrationInterface, QueryRunner } from 'typeorm';

/** Token pessoal do MCP (agentes de IA) — só o hash SHA-256 fica no banco. */
export class McpToken1732000000000 implements MigrationInterface {
  name = 'McpToken1732000000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users
      ADD COLUMN IF NOT EXISTS mcp_token_hash varchar(64) NULL,
      ADD COLUMN IF NOT EXISTS mcp_token_at timestamptz NULL`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS users_mcp_token_hash ON users (mcp_token_hash) WHERE mcp_token_hash IS NOT NULL`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS users_mcp_token_hash`);
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS mcp_token_hash, DROP COLUMN IF EXISTS mcp_token_at`);
  }
}
