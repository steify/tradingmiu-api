import { Controller, Get, Header } from '@nestjs/common';
import { newsList } from './news';

/** GET /api/news — público (as novidades valem para todos, com ou sem conta). */
@Controller('news')
export class NewsController {
  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  list() {
    const posts = newsList();
    return { latest: posts[0]?.id ?? 0, posts };
  }
}
