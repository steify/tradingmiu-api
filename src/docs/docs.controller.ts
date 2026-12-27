import { Controller, Get, Header, NotFoundException, Param, Req, Res } from '@nestjs/common';
import { createReadStream } from 'fs';
import { join } from 'path';
import { createGunzip } from 'zlib';
import { Request, Response } from 'express';
import { buildSpec, LANGS } from './openapi';

/** Página da documentação (Scalar, hospedado aqui). Nada vem de fora e a página só fala com esta API: a CSP garante as duas coisas. */
const CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const DIR = join(__dirname, '..', '..', 'public', 'docs');
const PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TradingMiu API</title><link rel="icon" href="/api/docs/icon.svg" type="image/svg+xml">
<style>body{margin:0;background:#fff}@media (prefers-color-scheme:dark){body{background:#0b1320}}
#top{position:sticky;top:0;z-index:20;box-sizing:border-box;height:44px;display:flex;align-items:center;gap:10px;padding:0 14px;background:#0b1320;color:#e6ebf5;font:600 14px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border-bottom:1px solid #243247}
#top a{display:flex;align-items:center;gap:8px;color:inherit;text-decoration:none}#top img{width:24px;height:24px}
#lang{margin-inline-start:auto;height:30px;max-width:50vw;padding:0 8px;border:1px solid #33445e;border-radius:6px;background:#121c2c;color:inherit;font:inherit;font-weight:500}#lang:focus-visible,#top a:focus-visible{outline:2px solid #8fa3ff;outline-offset:2px}</style></head>
<body><header id="top"><a href="/"><img src="/api/docs/icon.svg" alt="">TradingMiu</a><select id="lang" aria-label="Language"></select></header><div id="app"></div><noscript>JavaScript is required. OpenAPI: /api/docs/openapi.en.json</noscript><script src="/api/docs/scalar.js"></script><script src="/api/docs/ui.js"></script><script src="/api/docs/page.js"></script></body>
</html>`;
const FILES: Record<string, string> = { 'page.js': 'text/javascript; charset=utf-8', 'ui.js': 'text/javascript; charset=utf-8', 'icon.svg': 'image/svg+xml' };

@Controller('docs')
export class DocsController {
  /** um documento por idioma, montado no primeiro pedido */
  private specs = new Map<string, string>();
  private spec(file: string): string | undefined {
    const l = LANGS.find((x) => file === `openapi.${x}.json`);
    if (l && !this.specs.has(l)) this.specs.set(l, JSON.stringify(buildSpec(l)));
    return l && this.specs.get(l);
  }

  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', CSP)
  @Header('Cache-Control', 'no-cache')
  page() { return PAGE; }

  @Get(':file')
  file(@Param('file') file: string, @Req() req: Request, @Res() res: Response) {
    const spec = this.spec(file);
    if (spec) return res.set('Cache-Control', 'public, max-age=300').type('application/json').send(spec);
    if (file === 'scalar.js') {
      res.set({ 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400', Vary: 'Accept-Encoding' });
      const src = createReadStream(join(DIR, 'scalar.js.gz')).on('error', () => res.destroy());
      if (req.acceptsEncodings('gzip')) { res.set('Content-Encoding', 'gzip'); return src.pipe(res); }
      return src.pipe(createGunzip()).on('error', () => res.destroy()).pipe(res);
    }
    if (!Object.hasOwn(FILES, file)) throw new NotFoundException();
    return res.set('Cache-Control', 'no-cache').type(FILES[file]).sendFile(file, { root: DIR, cacheControl: false });
  }
}
