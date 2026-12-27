import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { normLang, trPt } from './i18n';

/** Traduz a mensagem dos erros (escrita em português no código) para o idioma do pedido (Accept-Language que o app manda). */
@Catch(HttpException)
export class I18nFilter extends BaseExceptionFilter implements ExceptionFilter {
  catch(e: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp(), req = ctx.getRequest(), res = ctx.getResponse();
    const lang = normLang(req?.headers?.['accept-language']);
    if (!lang || lang === 'pt' || !res?.status) return super.catch(e, host);
    const status = e.getStatus(), body = e.getResponse();
    if (typeof body === 'string') return res.status(status).json({ statusCode: status, message: trPt(lang, body) });
    const b = { ...(body as Record<string, unknown>) };
    if (typeof b.message === 'string') b.message = trPt(lang, b.message);
    return res.status(status).json(b);
  }
}
