import { Key, langOf, tr } from '../common/i18n';
import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AlertStream } from '../alerts/stream.service';
import { PushService } from '../push/push.service';
import { BIASES, DM_MODES, KINDS, Limiter, TFS, cleanLinks, cleanSymbol, cleanText, handleError, parseImage, scriptError } from './community.rules';

type Row = Record<string, any>;
const PAGE = 20;
const tooMany = () => new HttpException('muitas ações seguidas; tente daqui a pouco', HttpStatus.TOO_MANY_REQUESTS);

/**
 * Comunidade do TradingMiu, no modelo da comunidade do TradingView: perfil com apelido e bio, seguir,
 * ideias e "minds", comentários e curtidas, indicadores publicados (código Pine aberto) com avaliação de 1 a 5 estrelas,
 * mensagens diretas, bloqueio e denúncia. Tudo exige login. O servidor não executa os scripts publicados — só guarda o texto.
 */
@Injectable()
export class CommunityService {
  private lim = { post: new Limiter(10, 3600e3), comment: new Limiter(60, 3600e3), dm: new Limiter(120, 3600e3), dmNew: new Limiter(20, 86400e3), script: new Limiter(10, 86400e3), like: new Limiter(300, 3600e3), report: new Limiter(20, 86400e3) };
  constructor(private readonly ds: DataSource, @Optional() private readonly stream?: AlertStream, @Optional() private readonly push?: PushService) {}
  private pushLim = new Limiter(1, 600e3);   /* impulsos: no máximo um push a cada 10 min por publicação */
  private friendLim = new Limiter(30, 86400e3);
  private q(sql: string, p: unknown[] = []): Promise<Row[]> { return this.ds.query(sql, p); }

  /* ---------- perfis ---------- */
  private profSel = `u.id, u.display_name AS name, u.avatar_url AS avatar, u.created_at AS joined, u.role, p.handle, p.bio, p.links, p.dm`;
  /** todo usuário cadastrado tem perfil público: cria na hora, com apelido gerado do nome, se ainda não tiver */
  private async ensure(uid: string): Promise<string> { const [r] = await this.q(`SELECT community_ensure_profile($1) AS h`, [uid]); if (!r?.h) throw new NotFoundException('conta não encontrada'); return r.h; }
  async myProfile(uid: string) {
    await this.ensure(uid);
    const [r] = await this.q(`SELECT ${this.profSel} FROM users u LEFT JOIN community_profiles p ON p.user_id = u.id WHERE u.id = $1`, [uid]);
    if (!r) throw new NotFoundException();
    const [n] = await this.q(`SELECT (SELECT count(*) FROM community_notifications WHERE user_id = $1 AND read_at IS NULL)::int AS notes,
      (SELECT count(*) FROM community_dms WHERE to_id = $1 AND read_at IS NULL)::int AS unread`, [uid]);
    return { ...this.pubProfile(r), ...n };
  }
  private pubProfile(r: Row) { return { id: r.id, handle: r.handle ?? null, name: r.name ?? null, avatar: r.avatar ?? null, bio: r.bio ?? '', links: r.links ?? {}, dm: r.dm ?? 'all', joined: r.joined, staff: r.role === 'admin' }; }
  async saveProfile(uid: string, b: Row) {
    const handle = String(b?.handle ?? '').trim(), err = handleError(handle); if (err) throw new BadRequestException(err);
    const [taken] = await this.q(`SELECT user_id FROM community_profiles WHERE handle = $1`, [handle]);
    if (taken && taken.user_id !== uid) throw new BadRequestException('apelido já em uso');
    const dm = (DM_MODES as readonly string[]).includes(b?.dm) ? b.dm : 'all';
    await this.q(`INSERT INTO community_profiles (user_id, handle, bio, links, dm) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (user_id) DO UPDATE SET handle = EXCLUDED.handle, bio = EXCLUDED.bio, links = EXCLUDED.links, dm = EXCLUDED.dm, updated_at = now()`,
      [uid, handle, cleanText(b?.bio, 500), JSON.stringify(cleanLinks(b?.links)), dm]);
    return this.myProfile(uid);
  }
  private needHandle(uid: string): Promise<string> { return this.ensure(uid); }
  private async byHandle(h: string): Promise<Row> {
    const [r] = await this.q(`SELECT ${this.profSel} FROM community_profiles p JOIN users u ON u.id = p.user_id WHERE p.handle = $1 AND NOT u.disabled`, [String(h)]);
    if (!r) throw new NotFoundException('perfil não encontrado'); return r;
  }
  async profile(uid: string, h: string) {
    const r = await this.byHandle(h);
    const [c]: Row[] = await this.q(`SELECT
      (SELECT count(*) FROM community_follows WHERE followee_id = $1)::int AS followers,
      (SELECT count(*) FROM community_follows WHERE follower_id = $1)::int AS following,
      (SELECT count(*) FROM community_posts WHERE user_id = $1 AND kind = 'idea' AND NOT deleted AND NOT hidden)::int AS ideas,
      (SELECT count(*) FROM community_posts WHERE user_id = $1 AND kind = 'mind' AND NOT deleted AND NOT hidden)::int AS minds,
      (SELECT count(*) FROM community_scripts WHERE user_id = $1 AND NOT deleted AND NOT hidden)::int AS scripts,
      EXISTS (SELECT 1 FROM community_follows WHERE follower_id = $2 AND followee_id = $1) AS "isFollowing",
      EXISTS (SELECT 1 FROM community_blocks WHERE user_id = $2 AND blocked_id = $1) AS "blocked",
      (SELECT count(*) FROM community_friends WHERE (a_id = $1 OR b_id = $1) AND status = 'ok')::int AS friends,
      (SELECT CASE WHEN status = 'ok' THEN 'friends' WHEN requester = $2 THEN 'sent' ELSE 'received' END FROM community_friends WHERE a_id = LEAST($1::uuid, $2::uuid) AND b_id = GREATEST($1::uuid, $2::uuid)) AS friend`, [r.id, uid]);
    return { ...this.pubProfile(r), ...(c as { followers: number; following: number; ideas: number; minds: number; scripts: number; isFollowing: boolean; blocked: boolean; friends: number }), friend: r.id === uid ? null : (c.friend ?? 'none') as string, isMe: r.id === uid, canDm: r.id !== uid && (await this.dmAllowed(uid, r.id, r.dm)) };
  }
  async follow(uid: string, h: string, on: boolean) {
    const r = await this.byHandle(h); if (r.id === uid) throw new BadRequestException('não dá para seguir a si mesmo');
    if (on){ const x = await this.q(`INSERT INTO community_follows (follower_id, followee_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1`, [uid, r.id]);
      if (x.length) await this.notify(r.id, uid, 'follow'); }
    else await this.q(`DELETE FROM community_follows WHERE follower_id = $1 AND followee_id = $2`, [uid, r.id]);
    return { ok: true };
  }
  async block(uid: string, h: string, on: boolean) {
    const r = await this.byHandle(h); if (r.id === uid) throw new BadRequestException();
    if (on){ await this.q(`INSERT INTO community_blocks (user_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [uid, r.id]);
      await this.q(`DELETE FROM community_follows WHERE (follower_id = $1 AND followee_id = $2) OR (follower_id = $2 AND followee_id = $1)`, [uid, r.id]);
      await this.q(`DELETE FROM community_friends WHERE a_id = LEAST($1::uuid, $2::uuid) AND b_id = GREATEST($1::uuid, $2::uuid)`, [uid, r.id]); }
    else await this.q(`DELETE FROM community_blocks WHERE user_id = $1 AND blocked_id = $2`, [uid, r.id]);
    return { ok: true };
  }

  /* ---------- amizades ---------- */
  /** pede amizade; se a outra pessoa já tinha pedido, aceita */
  async friend(uid: string, h: string) {
    const r = await this.byHandle(h); if (r.id === uid) throw new BadRequestException('não dá para adicionar a si mesmo');
    const [b] = await this.q(`SELECT 1 FROM community_blocks WHERE (user_id = $1 AND blocked_id = $2) OR (user_id = $2 AND blocked_id = $1)`, [uid, r.id]); if (b) throw new ForbiddenException('bloqueado');
    const [x] = await this.q(`SELECT requester, status FROM community_friends WHERE a_id = LEAST($1::uuid, $2::uuid) AND b_id = GREATEST($1::uuid, $2::uuid)`, [uid, r.id]);
    if (x && x.status === 'ok') return { friend: 'friends' };
    if (x && x.requester !== uid){ await this.q(`UPDATE community_friends SET status = 'ok' WHERE a_id = LEAST($1::uuid, $2::uuid) AND b_id = GREATEST($1::uuid, $2::uuid)`, [uid, r.id]);
      await this.q(`DELETE FROM community_notifications WHERE user_id = $1 AND actor_id = $2 AND kind = 'friend_req'`, [uid, r.id]);
      await this.notify(r.id, uid, 'friend_ok'); return { friend: 'friends' }; }
    if (x) return { friend: 'sent' };
    if (!this.friendLim.hit(uid)) throw tooMany();
    await this.q(`INSERT INTO community_friends (a_id, b_id, requester) VALUES (LEAST($1::uuid, $2::uuid), GREATEST($1::uuid, $2::uuid), $1) ON CONFLICT DO NOTHING`, [uid, r.id]);
    await this.notify(r.id, uid, 'friend_req'); return { friend: 'sent' };
  }
  /** desfaz a amizade, cancela o pedido enviado ou recusa o recebido */
  async unfriend(uid: string, h: string) {
    const r = await this.byHandle(h);
    await this.q(`DELETE FROM community_friends WHERE a_id = LEAST($1::uuid, $2::uuid) AND b_id = GREATEST($1::uuid, $2::uuid)`, [uid, r.id]);
    await this.q(`DELETE FROM community_notifications WHERE kind = 'friend_req' AND ((user_id = $1 AND actor_id = $2) OR (user_id = $2 AND actor_id = $1))`, [uid, r.id]);
    return { friend: 'none' };
  }
  async friends(uid: string) {
    return this.q(`SELECT p.handle, u.display_name AS name, u.avatar_url AS avatar, f.status, (f.requester = $1) AS "sentByMe"
      FROM community_friends f JOIN users u ON u.id = CASE WHEN f.a_id = $1 THEN f.b_id ELSE f.a_id END JOIN community_profiles p ON p.user_id = u.id
      WHERE (f.a_id = $1 OR f.b_id = $1) AND NOT u.disabled ORDER BY (f.status = 'pending' AND f.requester <> $1) DESC, p.handle LIMIT 500`, [uid]);
  }
  /** os perfis mais seguidos, recalculados no máximo 1× por minuto (contar os seguidores de todos a cada visita pesava no banco) */
  private top: { at: number; ids: Promise<string[]> } | null = null;
  private topIds(): Promise<string[]> {
    if (!this.top || Date.now() - this.top.at > 60000) {
      const ids = this.q(`SELECT p.user_id FROM community_profiles p JOIN users u ON u.id = p.user_id LEFT JOIN (SELECT followee_id, count(*) AS n FROM community_follows GROUP BY 1) f ON f.followee_id = p.user_id
        WHERE NOT u.disabled ORDER BY f.n DESC NULLS LAST, p.handle LIMIT 300`).then((r) => r.map((x) => x.user_id as string));
      const me = (this.top = { at: Date.now(), ids }); ids.catch(() => { if (this.top === me) this.top = null; });
    }
    return this.top.ids;
  }
  /** pessoas: busca por apelido ou nome (todo usuário tem perfil público) */
  async people(uid: string, o: Row) {
    const qs = cleanText(o.q, 40); const p: unknown[] = [uid]; let w = '';
    if (qs){ p.push('%' + qs.replace(/[%_\\]/g, (c) => '\\' + c) + '%'); w = ` AND (p.handle ILIKE $2 OR u.display_name ILIKE $2)`; }
    else { p.push(await this.topIds()); w = ` AND u.id = ANY($2::uuid[])`; }
    return this.q(`SELECT p.handle, u.display_name AS name, u.avatar_url AS avatar, LEFT(p.bio, 140) AS bio, (u.role = 'admin') AS staff,
      (SELECT count(*) FROM community_follows WHERE followee_id = u.id)::int AS followers,
      EXISTS (SELECT 1 FROM community_follows WHERE follower_id = $1 AND followee_id = u.id) AS "isFollowing"
      FROM community_profiles p JOIN users u ON u.id = p.user_id WHERE NOT u.disabled AND u.id <> $1${w}
        AND NOT EXISTS (SELECT 1 FROM community_blocks b WHERE b.user_id = $1 AND b.blocked_id = u.id)
      ORDER BY followers DESC, p.handle LIMIT 50`, p);
  }

  /* ---------- notificações (impulsos, comentários, seguidores, amizades) ---------- */
  /* texto no idioma de quem recebe (o do app) */
  private static NOTE_KEY: Record<string, Key> = { boost: 'cnBoost', fav: 'cnFav', comment: 'cnComment', follow: 'cnFollow', friend_req: 'cnFriendReq', friend_ok: 'cnFriendOk' };
  private async notify(to: string, actor: string, kind: string, tt?: string, tid?: string, title = '') {
    if (to === actor) return;
    try {
      const [b] = await this.q(`SELECT 1 FROM community_blocks WHERE user_id = $1 AND blocked_id = $2`, [to, actor]); if (b) return;
      /* o mesmo impulso desfeito e refeito não repete a notificação */
      if (kind === 'boost' || kind === 'fav' || kind === 'follow'){ const [d] = await this.q(`SELECT 1 FROM community_notifications WHERE user_id = $1 AND actor_id = $2 AND kind = $3 AND target_id IS NOT DISTINCT FROM $4::uuid`, [to, actor, kind, tid ?? null]); if (d) return; }
      await this.q(`INSERT INTO community_notifications (user_id, actor_id, kind, target_type, target_id, title) VALUES ($1,$2,$3,$4,$5,$6)`, [to, actor, kind, tt ?? null, tid ?? null, title.slice(0, 140)]);
      const [a] = await this.q(`SELECT handle FROM community_profiles WHERE user_id = $1`, [actor]);
      const nl = await langOf(to), nk = CommunityService.NOTE_KEY[kind];
      const text = nk ? tr(nl, nk, a?.handle ?? '?', title) : '@' + (a?.handle ?? '?');
      this.stream?.emit(to, 'cn', { kind, text, tt: tt ?? null, tid: tid ?? null, h: a?.handle ?? null });
      if (this.push && (kind === 'comment' || kind === 'friend_req' || ((kind === 'boost' || kind === 'fav') && this.pushLim.hit(to + ':' + tid))))
        void this.push.sendToUser(to, tr(nl, 'cnTitle'), text).catch(() => 0);
    } catch { /* notificação nunca derruba a ação principal */ }
  }
  async notes(uid: string) {
    return this.q(`SELECT n.id, n.kind, n.target_type AS "targetType", n.target_id AS "targetId", n.title, n.created_at AS at, n.read_at AS "readAt",
      p.handle, u.display_name AS name, u.avatar_url AS avatar,
      CASE n.target_type WHEN 'script' THEN (SELECT image IS NOT NULL FROM community_scripts WHERE id = n.target_id)
        WHEN 'post' THEN (SELECT image IS NOT NULL FROM community_posts WHERE id = n.target_id) ELSE false END AS "hasImage"
      FROM community_notifications n LEFT JOIN users u ON u.id = n.actor_id LEFT JOIN community_profiles p ON p.user_id = n.actor_id
      WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT 60`, [uid]);
  }
  async notesRead(uid: string) { await this.q(`UPDATE community_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`, [uid]); return { ok: true }; }

  /* ---------- publicações ---------- */

  private postSel = (uid: string, i: number) => `po.id, po.kind, po.title, LEFT(po.body, 600) AS excerpt, po.symbol, po.tf, po.bias, (po.image IS NOT NULL) AS "hasImage",
    po.likes, po.comments, po.created_at AS at, po.updated_at AS upd, p.handle, u.display_name AS name, u.avatar_url AS avatar, (u.role = 'admin') AS staff,
    EXISTS (SELECT 1 FROM community_likes l WHERE l.target_type = 'post' AND l.target_id = po.id AND l.user_id = $${i}) AS liked, (po.user_id = $${i}) AS mine`;
  private notBlocked = (i: number) => `NOT EXISTS (SELECT 1 FROM community_blocks b WHERE b.user_id = $${i} AND b.blocked_id = po.user_id)`;
  async feed(uid: string, o: Row) {
    const p: unknown[] = [uid]; const w = [`NOT po.deleted`, `NOT po.hidden`, `NOT u.disabled`, this.notBlocked(1)];
    if ((KINDS as readonly string[]).includes(o.kind)) { p.push(o.kind); w.push(`po.kind = $${p.length}`); }
    const sym = cleanSymbol(o.symbol); if (sym) { p.push(sym.replace(/^[A-Z0-9_]+:/, '')); w.push(`regexp_replace(po.symbol, '^[A-Z0-9_]+:', '') = $${p.length}`); }
    if (o.handle) { const r = await this.byHandle(o.handle); p.push(r.id); w.push(`po.user_id = $${p.length}`); }
    if (o.tab === 'following') w.push(`po.user_id IN (SELECT followee_id FROM community_follows WHERE follower_id = $1)`);
    if (o.before) { p.push(new Date(String(o.before))); w.push(`po.created_at < $${p.length}`); }
    const order = o.tab === 'popular' ? `(po.likes * 3 + po.comments * 2)::float8 / power(extract(epoch FROM now() - po.created_at)::float8 / 3600 + 2, 1.3::float8) DESC, po.id` : `po.created_at DESC, po.id`;
    if (o.tab === 'popular') w.push(`po.created_at > now() - interval '30 days'`);
    const off = o.tab === 'popular' ? Math.max(0, Math.min(500, +o.offset || 0)) : 0;
    if (o.tab !== 'popular') return this.q(`SELECT ${this.postSel(uid, 1)} FROM community_posts po JOIN users u ON u.id = po.user_id JOIN community_profiles p ON p.user_id = po.user_id
      WHERE ${w.join(' AND ')} ORDER BY ${order} LIMIT ${PAGE}`, p);
    /* primeiro escolhe as 20 e só depois monta textos, curtidas e autor: antes isso era feito para todas as candidatas */
    return this.q(`WITH pg AS (SELECT po.id, row_number() OVER (ORDER BY ${order}) AS n FROM community_posts po JOIN users u ON u.id = po.user_id
        WHERE ${w.join(' AND ')} ORDER BY ${order} LIMIT ${PAGE} OFFSET ${off})
      SELECT ${this.postSel(uid, 1)} FROM pg JOIN community_posts po ON po.id = pg.id JOIN users u ON u.id = po.user_id JOIN community_profiles p ON p.user_id = po.user_id ORDER BY pg.n`, p);
  }
  async post(uid: string, id: string) {
    const [r] = await this.q(`SELECT ${this.postSel(uid, 2)}, po.body FROM community_posts po JOIN users u ON u.id = po.user_id JOIN community_profiles p ON p.user_id = po.user_id
      WHERE po.id = $1 AND NOT po.deleted AND (NOT po.hidden OR po.user_id = $2)`, [id, uid]);
    if (!r) throw new NotFoundException('publicação não encontrada'); delete r.excerpt; return r;
  }
  async createPost(uid: string, b: Row) {
    await this.needHandle(uid); if (!this.lim.post.hit(uid)) throw tooMany();
    const kind = (KINDS as readonly string[]).includes(b?.kind) ? b.kind : 'idea', body = cleanText(b?.body, 20000), title = cleanText(b?.title, 140);
    if (kind === 'idea' && title.length < 3) throw new BadRequestException('dê um título à ideia');
    if (body.length < (kind === 'idea' ? 20 : 2)) throw new BadRequestException(kind === 'idea' ? 'descreva a ideia (mín. 20 caracteres)' : 'escreva algo');
    const img = b?.image ? parseImage(b.image) : null; if (b?.image && !img) throw new BadRequestException('imagem inválida (JPEG/PNG até 600 KB)');
    const bias = (BIASES as readonly string[]).includes(b?.bias) ? b.bias : (kind === 'idea' ? 'neutral' : null), tf = (TFS as readonly string[]).includes(b?.tf) ? b.tf : null;
    const [r] = await this.q(`INSERT INTO community_posts (user_id, kind, title, body, symbol, tf, bias, image) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [uid, kind, kind === 'mind' ? '' : title, body, cleanSymbol(b?.symbol), tf, bias, img]);
    return this.post(uid, r.id);
  }
  async editPost(uid: string, id: string, b: Row) {
    const [r] = await this.q(`SELECT user_id, kind FROM community_posts WHERE id = $1 AND NOT deleted`, [id]); if (!r) throw new NotFoundException();
    if (r.user_id !== uid) throw new ForbiddenException();
    const body = cleanText(b?.body, 20000); if (body.length < 2) throw new BadRequestException('escreva algo');
    await this.q(`UPDATE community_posts SET title = $2, body = $3, bias = COALESCE($4, bias), updated_at = now() WHERE id = $1`,
      [id, r.kind === 'mind' ? '' : cleanText(b?.title, 140), body, (BIASES as readonly string[]).includes(b?.bias) ? b.bias : null]);
    return this.post(uid, id);
  }
  async deletePost(u: { id: string; role: string }, id: string) {
    const [r] = await this.q(`SELECT user_id FROM community_posts WHERE id = $1`, [id]); if (!r) throw new NotFoundException();
    if (r.user_id !== u.id && u.role !== 'admin') throw new ForbiddenException();
    await this.q(`UPDATE community_posts SET deleted = true, image = NULL WHERE id = $1`, [id]); return { ok: true };
  }
  async image(id: string): Promise<Buffer | null> { const [r] = await this.q(`SELECT image FROM community_posts WHERE id = $1 AND NOT deleted AND NOT hidden`, [id]); return r?.image ?? null; }

  /* ---------- comentários e curtidas ---------- */
  private table(t: string) { if (t === 'post') return 'community_posts'; if (t === 'script') return 'community_scripts'; throw new BadRequestException('tipo inválido'); }
  async comments(uid: string, t: string, id: string) {
    this.table(t);
    return this.q(`SELECT c.id, c.body, c.created_at AS at, p.handle, u.display_name AS name, u.avatar_url AS avatar, (u.role = 'admin') AS staff, (c.user_id = $3) AS mine
      FROM community_comments c JOIN users u ON u.id = c.user_id JOIN community_profiles p ON p.user_id = c.user_id
      WHERE c.target_type = $1 AND c.target_id = $2 AND NOT c.deleted AND NOT c.hidden AND NOT u.disabled
        AND NOT EXISTS (SELECT 1 FROM community_blocks b WHERE b.user_id = $3 AND b.blocked_id = c.user_id)
      ORDER BY c.created_at LIMIT 500`, [t, id, uid]);
  }
  async addComment(uid: string, t: string, id: string, body0: unknown) {
    const tb = this.table(t); await this.needHandle(uid); if (!this.lim.comment.hit(uid)) throw tooMany();
    const body = cleanText(body0, 2000); if (body.length < 1) throw new BadRequestException('comentário vazio');
    const [x] = await this.q(`SELECT user_id FROM ${tb} WHERE id = $1 AND NOT deleted AND NOT hidden`, [id]); if (!x) throw new NotFoundException();
    const [blk] = await this.q(`SELECT 1 FROM community_blocks WHERE user_id = $1 AND blocked_id = $2`, [x.user_id, uid]); if (blk) throw new ForbiddenException('o autor bloqueou você');
    await this.q(`INSERT INTO community_comments (target_type, target_id, user_id, body) VALUES ($1,$2,$3,$4)`, [t, id, uid, body]);
    await this.q(`UPDATE ${tb} SET comments = comments + 1 WHERE id = $1`, [id]);
    await this.notify(x.user_id, uid, 'comment', t, id, await this.titleOf(t, id));
    return this.comments(uid, t, id);
  }
  async deleteComment(u: { id: string; role: string }, cid: string) {
    const [c] = await this.q(`SELECT c.user_id, c.target_type, c.target_id, c.deleted FROM community_comments c WHERE c.id = $1`, [cid]); if (!c || c.deleted) throw new NotFoundException();
    const [own] = await this.q(`SELECT user_id FROM ${this.table(c.target_type)} WHERE id = $1`, [c.target_id]);
    if (c.user_id !== u.id && u.role !== 'admin' && !(own && own.user_id === u.id)) throw new ForbiddenException();   /* autor do comentário, dono da publicação ou admin */
    await this.q(`UPDATE community_comments SET deleted = true WHERE id = $1`, [cid]);
    await this.q(`UPDATE ${this.table(c.target_type)} SET comments = GREATEST(0, comments - 1) WHERE id = $1`, [c.target_id]); return { ok: true };
  }
  async like(uid: string, t: string, id: string, on: boolean) {
    const tb = this.table(t); if (!this.lim.like.hit(uid)) throw tooMany();
    const r = on ? await this.q(`INSERT INTO community_likes (target_type, target_id, user_id) SELECT $1, $2, $3 WHERE EXISTS (SELECT 1 FROM ${tb} WHERE id = $2 AND NOT deleted) ON CONFLICT DO NOTHING RETURNING 1`, [t, id, uid])
      : await this.q(`DELETE FROM community_likes WHERE target_type = $1 AND target_id = $2 AND user_id = $3 RETURNING 1`, [t, id, uid]);
    if (r.length) await this.q(`UPDATE ${tb} SET likes = GREATEST(0, likes + $2) WHERE id = $1`, [id, on ? 1 : -1]);
    const [x] = await this.q(`SELECT likes, user_id FROM ${tb} WHERE id = $1`, [id]);
    if (on && r.length && x) await this.notify(x.user_id, uid, 'boost', t, id, await this.titleOf(t, id));
    return { likes: x ? x.likes : 0, liked: on };
  }
  private async titleOf(t: string, id: string): Promise<string> {
    const [r] = t === 'script' ? await this.q(`SELECT title FROM community_scripts WHERE id = $1`, [id]) : await this.q(`SELECT COALESCE(NULLIF(title, ''), LEFT(body, 60)) AS title FROM community_posts WHERE id = $1`, [id]);
    return r?.title ?? '';
  }

  /* ---------- indicadores publicados ---------- */
  private scriptSel = (i: number) => `s.id, s.title, LEFT(s.description, 400) AS excerpt, s.kind, s.version, s.likes, s.comments, s.uses, s.rating_n AS "ratingN",
    CASE WHEN s.rating_n > 0 THEN round(s.rating_sum::numeric / s.rating_n, 2)::float ELSE NULL END AS rating, s.created_at AS at, s.updated_at AS upd,
    p.handle, u.display_name AS name, u.avatar_url AS avatar, (u.role = 'admin') AS staff, (s.user_id = $${i}) AS mine,
    EXISTS (SELECT 1 FROM community_likes l WHERE l.target_type = 'script' AND l.target_id = s.id AND l.user_id = $${i}) AS liked,
    (SELECT stars FROM community_ratings r WHERE r.script_id = s.id AND r.user_id = $${i}) AS "myStars", (s.image IS NOT NULL) AS "hasImage", s.favs,
    EXISTS (SELECT 1 FROM community_favorites f WHERE f.script_id = s.id AND f.user_id = $${i}) AS fav`;
  async scripts(uid: string, o: Row) {
    const p: unknown[] = [uid]; const w = [`NOT s.deleted`, `NOT s.hidden`, `NOT u.disabled`, `NOT EXISTS (SELECT 1 FROM community_blocks b WHERE b.user_id = $1 AND b.blocked_id = s.user_id)`];
    const qs = cleanText(o.q, 60); if (qs) { p.push('%' + qs.replace(/[%_\\]/g, (c) => '\\' + c) + '%'); w.push(`(s.title ILIKE $${p.length} OR p.handle ILIKE $${p.length})`); }
    if (o.handle) { const r = await this.byHandle(o.handle); p.push(r.id); w.push(`s.user_id = $${p.length}`); }
    if (o.kind === 'indicator' || o.kind === 'strategy') { p.push(o.kind); w.push(`s.kind = $${p.length}`); }
    if (o.fav === '1') w.push(`EXISTS (SELECT 1 FROM community_favorites f WHERE f.script_id = s.id AND f.user_id = $1)`);
    const order = o.sort === 'recent' ? 's.created_at DESC' : o.sort === 'rating' ? `(s.rating_sum + 3 * 3)::float / (s.rating_n + 3) DESC, s.rating_n DESC` : `(s.likes * 2 + s.uses) DESC, s.created_at DESC`;
    const off = Math.max(0, Math.min(1000, +o.offset || 0)), lim = Math.max(1, Math.min(100, +o.limit || PAGE));
    return this.q(`WITH pg AS (SELECT s.id, row_number() OVER (ORDER BY ${order}, s.id) AS n FROM community_scripts s JOIN users u ON u.id = s.user_id JOIN community_profiles p ON p.user_id = s.user_id
        WHERE ${w.join(' AND ')} ORDER BY ${order}, s.id LIMIT ${lim} OFFSET ${off})
      SELECT ${this.scriptSel(1)} FROM pg JOIN community_scripts s ON s.id = pg.id JOIN users u ON u.id = s.user_id JOIN community_profiles p ON p.user_id = s.user_id ORDER BY pg.n`, p);
  }
  async script(uid: string, id: string) {
    const [r] = await this.q(`SELECT ${this.scriptSel(2)}, s.description, s.source FROM community_scripts s JOIN users u ON u.id = s.user_id JOIN community_profiles p ON p.user_id = s.user_id
      WHERE s.id = $1 AND NOT s.deleted AND (NOT s.hidden OR s.user_id = $2)`, [id, uid]);
    if (!r) throw new NotFoundException('script não encontrado'); delete r.excerpt; return r;
  }
  async publishScript(uid: string, b: Row, id?: string) {
    await this.needHandle(uid); if (!id && !this.lim.script.hit(uid)) throw tooMany();
    const title = cleanText(b?.title, 80), description = cleanText(b?.description, 20000), source = String(b?.source ?? '').replace(/\r\n?/g, '\n');
    if (title.length < 3) throw new BadRequestException('dê um nome ao script'); if (description.length < 20) throw new BadRequestException('descreva o script (mín. 20 caracteres): o que faz e como usar');
    const e = scriptError(source); if (e) throw new BadRequestException(e);
    const kind = /\bstrategy\s*\(/.test(source) ? 'strategy' : 'indicator';
    const img = b?.image ? parseImage(b.image) : null; if (b?.image && !img) throw new BadRequestException('imagem inválida (JPEG/PNG até 600 KB)');
    if (id) { const [r] = await this.q(`SELECT user_id FROM community_scripts WHERE id = $1 AND NOT deleted`, [id]); if (!r) throw new NotFoundException(); if (r.user_id !== uid) throw new ForbiddenException();
      await this.q(`UPDATE community_scripts SET title = $2, description = $3, source = $4, kind = $5, version = version + 1, updated_at = now(),
        image = CASE WHEN $6::bytea IS NOT NULL THEN $6 WHEN $7 THEN NULL ELSE image END WHERE id = $1`, [id, title, description, source, kind, img, b?.image === null]); return this.script(uid, id); }
    const [r] = await this.q(`INSERT INTO community_scripts (user_id, title, description, source, kind, image) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [uid, title, description, source, kind, img]);
    return this.script(uid, r.id);
  }
  async deleteScript(u: { id: string; role: string }, id: string) {
    const [r] = await this.q(`SELECT user_id FROM community_scripts WHERE id = $1`, [id]); if (!r) throw new NotFoundException();
    if (r.user_id !== u.id && u.role !== 'admin') throw new ForbiddenException();
    await this.q(`UPDATE community_scripts SET deleted = true WHERE id = $1`, [id]); return { ok: true };
  }
  async rate(uid: string, id: string, b: Row) {
    const stars = Math.round(+b?.stars); if (!(stars >= 1 && stars <= 5)) throw new BadRequestException('nota de 1 a 5');
    await this.needHandle(uid);
    const [s] = await this.q(`SELECT user_id FROM community_scripts WHERE id = $1 AND NOT deleted AND NOT hidden`, [id]); if (!s) throw new NotFoundException();
    if (s.user_id === uid) throw new BadRequestException('não dá para avaliar o próprio script');
    const [old] = await this.q(`SELECT stars FROM community_ratings WHERE script_id = $1 AND user_id = $2`, [id, uid]);
    await this.q(`INSERT INTO community_ratings (script_id, user_id, stars, review) VALUES ($1,$2,$3,$4)
      ON CONFLICT (script_id, user_id) DO UPDATE SET stars = EXCLUDED.stars, review = EXCLUDED.review, updated_at = now()`, [id, uid, stars, cleanText(b?.review, 1000)]);
    await this.q(`UPDATE community_scripts SET rating_sum = rating_sum + $2, rating_n = rating_n + $3 WHERE id = $1`, [id, stars - (old ? old.stars : 0), old ? 0 : 1]);
    return this.script(uid, id);
  }
  async reviews(uid: string, id: string) {
    return this.q(`SELECT r.stars, r.review, r.updated_at AS at, p.handle, u.display_name AS name, u.avatar_url AS avatar, (r.user_id = $2) AS mine
      FROM community_ratings r JOIN users u ON u.id = r.user_id JOIN community_profiles p ON p.user_id = r.user_id
      WHERE r.script_id = $1 AND NOT u.disabled ORDER BY (r.review <> '') DESC, r.updated_at DESC LIMIT 200`, [id, uid]);
  }
  async scriptImage(id: string): Promise<Buffer | null> { const [r] = await this.q(`SELECT image FROM community_scripts WHERE id = $1 AND NOT deleted AND NOT hidden`, [id]); return r?.image ?? null; }
  /** favoritar um script conta como impulsionar */
  async favorite(uid: string, id: string, on: boolean) {
    if (!this.lim.like.hit(uid)) throw tooMany();
    const [s] = await this.q(`SELECT user_id, title FROM community_scripts WHERE id = $1 AND NOT deleted`, [id]); if (!s) throw new NotFoundException();
    if (on){ const r = await this.q(`INSERT INTO community_favorites (script_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1`, [id, uid]);
      if (r.length){ await this.q(`UPDATE community_scripts SET favs = favs + 1 WHERE id = $1`, [id]);
        await this.q(`INSERT INTO community_likes (target_type, target_id, user_id) VALUES ('script', $1, $2) ON CONFLICT DO NOTHING RETURNING 1`, [id, uid])
          .then((l) => l.length ? this.q(`UPDATE community_scripts SET likes = likes + 1 WHERE id = $1`, [id]) : null);
        await this.notify(s.user_id, uid, 'fav', 'script', id, s.title); } }
    else { const r = await this.q(`DELETE FROM community_favorites WHERE script_id = $1 AND user_id = $2 RETURNING 1`, [id, uid]); if (r.length) await this.q(`UPDATE community_scripts SET favs = GREATEST(0, favs - 1) WHERE id = $1`, [id]); }
    const x = await this.script(uid, id); return { fav: x.fav, liked: x.liked, likes: x.likes, favs: x.favs };
  }
  async used(id: string) { await this.q(`UPDATE community_scripts SET uses = uses + 1 WHERE id = $1 AND NOT deleted`, [id]); return { ok: true }; }

  /* ---------- mensagens diretas ---------- */
  private async dmAllowed(from: string, to: string, mode?: string): Promise<boolean> {
    if (from === to) return false;
    const [b] = await this.q(`SELECT 1 FROM community_blocks WHERE (user_id = $1 AND blocked_id = $2) OR (user_id = $2 AND blocked_id = $1)`, [from, to]); if (b) return false;
    const [fr] = await this.q(`SELECT 1 FROM community_friends WHERE a_id = LEAST($1::uuid, $2::uuid) AND b_id = GREATEST($1::uuid, $2::uuid) AND status = 'ok'`, [from, to]); if (fr) return true;
    const m = mode ?? ((await this.q(`SELECT dm FROM community_profiles WHERE user_id = $1`, [to]))[0]?.dm ?? 'all');
    if (m === 'none') { const [had] = await this.q(`SELECT 1 FROM community_dms WHERE from_id = $1 AND to_id = $2 LIMIT 1`, [to, from]); return !!had; }   /* fechado: só responde quem ele já escreveu */
    if (m === 'following') { const [f] = await this.q(`SELECT 1 FROM community_follows WHERE follower_id = $1 AND followee_id = $2`, [to, from]);
      const [had] = await this.q(`SELECT 1 FROM community_dms WHERE from_id = $1 AND to_id = $2 LIMIT 1`, [to, from]); return !!f || !!had; }
    return true;
  }
  async conversations(uid: string) {
    return this.q(`WITH m AS (SELECT DISTINCT ON (CASE WHEN from_id = $1 THEN to_id ELSE from_id END) CASE WHEN from_id = $1 THEN to_id ELSE from_id END AS other,
        body, created_at, from_id FROM community_dms WHERE from_id = $1 OR to_id = $1 ORDER BY CASE WHEN from_id = $1 THEN to_id ELSE from_id END, created_at DESC)
      SELECT p.handle, u.display_name AS name, u.avatar_url AS avatar, LEFT(m.body, 120) AS last, m.created_at AS at, (m.from_id = $1) AS "lastMine",
        (SELECT count(*) FROM community_dms d WHERE d.from_id = m.other AND d.to_id = $1 AND d.read_at IS NULL)::int AS unread
      FROM m JOIN users u ON u.id = m.other JOIN community_profiles p ON p.user_id = m.other ORDER BY m.created_at DESC LIMIT 200`, [uid]);
  }
  async unread(uid: string) { const [r] = await this.q(`SELECT (SELECT count(*) FROM community_dms WHERE to_id = $1 AND read_at IS NULL)::int AS n,
    (SELECT count(*) FROM community_notifications WHERE user_id = $1 AND read_at IS NULL)::int AS notes`, [uid]); return { unread: r.n, notes: r.notes }; }
  async thread(uid: string, h: string, before?: string) {
    const o = await this.byHandle(h), p: unknown[] = [uid, o.id]; let w = '';
    if (before) { p.push(new Date(before)); w = ` AND created_at < $3`; }
    const rows = await this.q(`SELECT id, body, created_at AS at, (from_id = $1) AS mine, read_at AS "readAt" FROM community_dms
      WHERE ((from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1))${w} ORDER BY created_at DESC LIMIT 60`, p);
    return { with: { handle: o.handle, name: o.name, avatar: o.avatar }, canDm: await this.dmAllowed(uid, o.id, o.dm), messages: rows.reverse() };
  }
  async send(uid: string, h: string, body0: unknown) {
    await this.needHandle(uid); const o = await this.byHandle(h), body = cleanText(body0, 2000); if (!body) throw new BadRequestException('mensagem vazia');
    if (!(await this.dmAllowed(uid, o.id, o.dm))) throw new ForbiddenException('esta pessoa não recebe mensagens suas');
    const [had] = await this.q(`SELECT 1 FROM community_dms WHERE (from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1) LIMIT 1`, [uid, o.id]);
    if (!this.lim.dm.hit(uid) || (!had && !this.lim.dmNew.hit(uid))) throw tooMany();
    const [m] = await this.q(`INSERT INTO community_dms (from_id, to_id, body) VALUES ($1,$2,$3) RETURNING id, body, created_at AS at`, [uid, o.id, body]);
    const me = await this.needHandle(uid);
    this.stream?.emit(o.id, 'dm', { from: me, id: m.id });
    if (this.push && this.pushLim.hit(o.id + ':dm:' + uid)) void langOf(o.id).then((l) => this.push!.sendToUser(o.id, tr(l, 'cnDm', me), body.slice(0, 140))).catch(() => 0).catch(() => 0);   /* aviso na hora nos aparelhos abertos de quem recebe */
    return { ...m, mine: true };
  }
  async markRead(uid: string, h: string) { const o = await this.byHandle(h); await this.q(`UPDATE community_dms SET read_at = now() WHERE from_id = $1 AND to_id = $2 AND read_at IS NULL`, [o.id, uid]); return { ok: true }; }

  /* ---------- denúncias e moderação ---------- */
  async report(uid: string, b: Row) {
    const t = String(b?.type); if (!['post', 'script', 'comment', 'user', 'dm'].includes(t)) throw new BadRequestException('tipo inválido');
    if (!/^[0-9a-f-]{36}$/i.test(String(b?.id))) throw new BadRequestException('id inválido'); if (!this.lim.report.hit(uid)) throw tooMany();
    await this.q(`INSERT INTO community_reports (reporter_id, target_type, target_id, reason) VALUES ($1,$2,$3,$4)`, [uid, t, b.id, cleanText(b?.reason, 500)]); return { ok: true };
  }
  async reports() {
    return this.q(`SELECT r.id, r.target_type AS type, r.target_id AS "targetId", r.reason, r.status, r.created_at AS at, p.handle AS reporter,
      CASE r.target_type WHEN 'post' THEN (SELECT LEFT(COALESCE(NULLIF(title, ''), body), 200) FROM community_posts WHERE id = r.target_id)
        WHEN 'script' THEN (SELECT title FROM community_scripts WHERE id = r.target_id) WHEN 'comment' THEN (SELECT LEFT(body, 200) FROM community_comments WHERE id = r.target_id)
        WHEN 'dm' THEN (SELECT LEFT(body, 200) FROM community_dms WHERE id = r.target_id) ELSE (SELECT handle FROM community_profiles WHERE user_id = r.target_id) END AS preview
      FROM community_reports r LEFT JOIN community_profiles p ON p.user_id = r.reporter_id ORDER BY (r.status = 'open') DESC, r.created_at DESC LIMIT 200`);
  }
  async moderate(b: Row) {
    const t = String(b?.type), hidden = !!b?.hidden, tb = t === 'post' ? 'community_posts' : t === 'script' ? 'community_scripts' : t === 'comment' ? 'community_comments' : '';
    if (tb && /^[0-9a-f-]{36}$/i.test(String(b?.id))) await this.q(`UPDATE ${tb} SET hidden = $2 WHERE id = $1`, [b.id, hidden]);
    if (b?.report) await this.q(`UPDATE community_reports SET status = $2 WHERE id = $1`, [b.report, b?.status === 'open' ? 'open' : 'done']);
    return { ok: true };
  }
}
