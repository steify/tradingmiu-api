/* gera api-rs/src/i18n.json (src/common/i18n.ts) e news.json (src/news/posts.ts) (rode depois de "npm run build"). O teste i18n.spec.ts confere. */
const { M } = require('../dist/common/i18n'), fs = require('fs');
fs.writeFileSync(require('path').join(__dirname, '../api-rs/src/i18n.json'), JSON.stringify(M) + '\n');
/* novidades: o servidor em Rust responde /api/news com este arquivo */
const posts = require('../dist/news/news').newsList();
fs.writeFileSync(require('path').join(__dirname, '../api-rs/src/news.json'), JSON.stringify({ latest: posts[0]?.id ?? 0, posts }) + '\n');
