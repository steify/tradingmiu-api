import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Comunidade v2:
 * - todo usuário cadastrado já tem perfil público (apelido gerado do nome; dá para trocar depois) — não precisa "criar perfil";
 * - scripts com imagem de prévia, favoritos (favoritar = impulsionar), "Impulsionar" no lugar da nota de 1 a 5;
 * - amizades (pedido/aceite) e notificações (impulsos, comentários, seguidores, amizades).
 */
export class CommunityV21731800000000 implements MigrationInterface {
  name = 'CommunityV21731800000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE OR REPLACE FUNCTION community_ensure_profile(uid uuid) RETURNS text AS $$
      DECLARE nm text; base text; h text; i int := 0; got text;
      BEGIN
        SELECT handle INTO got FROM community_profiles WHERE user_id = uid; IF got IS NOT NULL THEN RETURN got; END IF;
        SELECT display_name INTO nm FROM users WHERE id = uid; IF NOT FOUND THEN RETURN NULL; END IF;
        base := left(regexp_replace(translate(lower(coalesce(nm, '')), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn'), '[^a-z0-9_]', '', 'g'), 14);
        IF length(base) < 3 THEN base := 'trader'; END IF;
        IF base IN ('admin','administrador','adm','root','suporte','support','tradingmiu','steify','moderador','moderator','mod','sistema','system','oficial','official','null','undefined','me','eu') THEN base := base || '_'; IF length(base) < 3 THEN base := 'trader'; END IF; END IF;
        LOOP
          h := CASE WHEN i = 0 THEN base ELSE base || (100 + floor(random() * 9900))::int END;
          IF i > 30 THEN h := 'trader' || substr(replace(uid::text, '-', ''), 1, 10); END IF;
          INSERT INTO community_profiles (user_id, handle) VALUES (uid, h) ON CONFLICT DO NOTHING;
          SELECT handle INTO got FROM community_profiles WHERE user_id = uid; IF got IS NOT NULL THEN RETURN got; END IF;
          i := i + 1; IF i > 32 THEN RETURN NULL; END IF;
        END LOOP;
      END $$ LANGUAGE plpgsql`);
    /* cadastro novo já nasce com perfil (sem nunca travar o cadastro se algo falhar) */
    await q.query(`CREATE OR REPLACE FUNCTION community_profile_trg() RETURNS trigger AS $$
      BEGIN BEGIN PERFORM community_ensure_profile(NEW.id); EXCEPTION WHEN others THEN NULL; END; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await q.query(`DROP TRIGGER IF EXISTS community_profile_auto ON users`);
    await q.query(`CREATE TRIGGER community_profile_auto AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION community_profile_trg()`);
    await q.query(`SELECT community_ensure_profile(id) FROM users WHERE id NOT IN (SELECT user_id FROM community_profiles)`);

    await q.query(`ALTER TABLE community_scripts ADD COLUMN IF NOT EXISTS image bytea`);
    await q.query(`ALTER TABLE community_scripts ADD COLUMN IF NOT EXISTS favs int NOT NULL DEFAULT 0`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_favorites (
      script_id uuid NOT NULL REFERENCES community_scripts(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (script_id, user_id))`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_favorites_user ON community_favorites (user_id, created_at DESC)`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_friends (
      a_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      b_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      requester uuid NOT NULL,
      status varchar(8) NOT NULL DEFAULT 'pending',
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (a_id, b_id), CHECK (a_id < b_id))`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_friends_b ON community_friends (b_id)`);
    await q.query(`CREATE TABLE IF NOT EXISTS community_notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_id uuid REFERENCES users(id) ON DELETE CASCADE,
      kind varchar(12) NOT NULL,
      target_type varchar(8), target_id uuid, title varchar(140) NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz)`);
    await q.query(`CREATE INDEX IF NOT EXISTS community_notifications_user ON community_notifications (user_id, created_at DESC)`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TRIGGER IF EXISTS community_profile_auto ON users`);
    await q.query(`DROP FUNCTION IF EXISTS community_profile_trg()`);
    await q.query(`DROP FUNCTION IF EXISTS community_ensure_profile(uuid)`);
    for (const t of ['community_notifications', 'community_friends', 'community_favorites']) await q.query(`DROP TABLE IF EXISTS ${t}`);
    await q.query(`ALTER TABLE community_scripts DROP COLUMN IF EXISTS image, DROP COLUMN IF EXISTS favs`);
  }
}
