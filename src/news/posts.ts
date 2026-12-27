/**
 * Novidades do TradingMiu (aba "Novidades" do app). As postagens são escritas
 * em todos os idiomas do app e publicadas aqui (o deploy da API leva para todos).
 * Depois de incluir uma postagem: npm run build && node scripts/i18n-rust.js (um teste acusa se faltar).
 *
 * Cada postagem: id crescente e único (nunca reutilizar), data (yyyy-mm-dd), título e corpo por idioma.
 * Idiomas: pt en en-IN de fr es it pl tr ru id ms th vi ja ko zh-CN zh-TW ar he (o app cai para en e depois pt).
 * Corpo em texto simples: parágrafos separados por linha em branco, linhas começando com "- " viram lista,
 * **negrito** e links https://… viram link. Nada de HTML.
 */
export interface NewsPost {
  id: number;
  date: string;
  title: Record<string, string>;
  body: Record<string, string>;
}

export const POSTS: NewsPost[] = [];
