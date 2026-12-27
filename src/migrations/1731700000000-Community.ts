import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Comunidade: perfil público (apelido, bio, links), seguir,
 * publicações (ideias e "minds"), comentários, curtidas, indicadores publicados com avaliação (1–5 estrelas), mensagens
 * diretas, bloqueios e denúncias (moderação pelos administradores).
 */
export class Community1731700000000 implements MigrationInterface {
  name = 'Community1731700000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE EXTENSION IF NOT EXISTS citext`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_profiles (
      user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      handle citext UNIQUE NOT NULL,
      bio varchar(500) NOT NULL DEFAULT '',
      links jsonb NOT NULL DEFAULT '{}'::jsonb,
      dm varchar(12) NOT NULL DEFAULT 'all',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_follows (
      follower_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      followee_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (follower_id, followee_id))`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_follows_followee ON community_follows (followee_id)`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_posts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind varchar(8) NOT NULL,
      title varchar(140) NOT NULL DEFAULT '',
      body text NOT NULL,
      symbol varchar(40), tf varchar(8), bias varchar(8),
      image bytea,
      likes int NOT NULL DEFAULT 0, comments int NOT NULL DEFAULT 0,
      hidden boolean NOT NULL DEFAULT false, deleted boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_posts_recent ON community_posts (created_at DESC)`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_posts_user ON community_posts (user_id, created_at DESC)`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_posts_symbol ON community_posts (symbol)`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_scripts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title varchar(80) NOT NULL, description text NOT NULL DEFAULT '',
      source text NOT NULL, kind varchar(10) NOT NULL DEFAULT 'indicator',
      version int NOT NULL DEFAULT 1,
      likes int NOT NULL DEFAULT 0, comments int NOT NULL DEFAULT 0, uses int NOT NULL DEFAULT 0,
      rating_sum int NOT NULL DEFAULT 0, rating_n int NOT NULL DEFAULT 0,
      hidden boolean NOT NULL DEFAULT false, deleted boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_scripts_user ON community_scripts (user_id, created_at DESC)`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_comments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      target_type varchar(8) NOT NULL, target_id uuid NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body varchar(2000) NOT NULL,
      hidden boolean NOT NULL DEFAULT false, deleted boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_comments_target ON community_comments (target_type, target_id, created_at)`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_likes (
      target_type varchar(8) NOT NULL, target_id uuid NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (target_type, target_id, user_id))`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_ratings (
      script_id uuid NOT NULL REFERENCES community_scripts(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      stars smallint NOT NULL, review varchar(1000) NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (script_id, user_id))`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_dms (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      from_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      to_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body varchar(2000) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz)`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_dms_pair ON community_dms (LEAST(from_id, to_id), GREATEST(from_id, to_id), created_at DESC)`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_dms_unread ON community_dms (to_id) WHERE read_at IS NULL`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_blocks (
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, blocked_id))`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_reports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_type varchar(8) NOT NULL, target_id uuid NOT NULL,
      reason varchar(500) NOT NULL DEFAULT '', status varchar(10) NOT NULL DEFAULT 'open',
      created_at timestamptz NOT NULL DEFAULT now())`);
  }
  async down(q: QueryRunner): Promise<void> {
    for (const t of ['community_reports', 'community_blocks', 'community_dms', 'community_ratings', 'community_likes', 'community_comments', 'community_scripts', 'community_posts', 'community_follows', 'community_profiles'])
      await q.query(`DROP TABLE IF EXISTS ${t}`);
  }
}
