import { NewsPost, POSTS } from './posts';

/** Postagens válidas, mais nova primeiro. Recusa id repetido, data inválida e postagem sem pt/en. */
export function newsList(posts: NewsPost[] = POSTS): NewsPost[] {
  const seen = new Set<number>();
  return posts
    .filter(p => {
      const ok = Number.isInteger(p.id) && p.id > 0 && !seen.has(p.id) && /^\d{4}-\d{2}-\d{2}$/.test(p.date)
        && !!p.title?.pt && !!p.title?.en && !!p.body?.pt && !!p.body?.en;
      if (ok) seen.add(p.id);
      return ok;
    })
    .sort((a, b) => b.id - a.id);
}
