import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Request, Response } from 'express';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { User } from '../entities';
import { CommunityService } from './community.service';

type R = Request & { user: User };

/** Comunidade. Tudo com login, menos a imagem das ideias (para caber num <img>). */
@Controller('community')
export class CommunityController {
  constructor(private readonly c: CommunityService) {}

  @Get('posts/:id/image')
  async image(@Param('id', new ParseUUIDPipe()) id: string, @Res() res: Response) {
    const d = await this.c.image(id); if (!d) throw new NotFoundException();
    res.set({ 'Content-Type': d[0] === 0x89 ? 'image/png' : 'image/jpeg', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
    res.end(d);
  }

  @Get('scripts/:id/image')
  async scriptImage(@Param('id', new ParseUUIDPipe()) id: string, @Res() res: Response) {
    const d = await this.c.scriptImage(id); if (!d) throw new NotFoundException();
    res.set({ 'Content-Type': d[0] === 0x89 ? 'image/png' : 'image/jpeg', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
    res.end(d);
  }

  @UseGuards(JwtAuthGuard) @Get('me') me(@Req() r: R) { return this.c.myProfile(r.user.id); }
  @UseGuards(JwtAuthGuard) @Put('me') saveMe(@Req() r: R, @Body() b: Record<string, unknown>) { return this.c.saveProfile(r.user.id, b); }
  @UseGuards(JwtAuthGuard) @Get('u/:handle') profile(@Req() r: R, @Param('handle') h: string) { return this.c.profile(r.user.id, h); }
  @UseGuards(JwtAuthGuard) @Post('u/:handle/follow') @HttpCode(200) follow(@Req() r: R, @Param('handle') h: string) { return this.c.follow(r.user.id, h, true); }
  @UseGuards(JwtAuthGuard) @Delete('u/:handle/follow') unfollow(@Req() r: R, @Param('handle') h: string) { return this.c.follow(r.user.id, h, false); }
  @UseGuards(JwtAuthGuard) @Post('u/:handle/block') @HttpCode(200) block(@Req() r: R, @Param('handle') h: string) { return this.c.block(r.user.id, h, true); }
  @UseGuards(JwtAuthGuard) @Delete('u/:handle/block') unblock(@Req() r: R, @Param('handle') h: string) { return this.c.block(r.user.id, h, false); }

  @UseGuards(JwtAuthGuard) @Post('u/:handle/friend') @HttpCode(200) friend(@Req() r: R, @Param('handle') h: string) { return this.c.friend(r.user.id, h); }
  @UseGuards(JwtAuthGuard) @Delete('u/:handle/friend') unfriend(@Req() r: R, @Param('handle') h: string) { return this.c.unfriend(r.user.id, h); }
  @UseGuards(JwtAuthGuard) @Get('friends') friends(@Req() r: R) { return this.c.friends(r.user.id); }
  @UseGuards(JwtAuthGuard) @Get('people') people(@Req() r: R, @Query() q: Record<string, string>) { return this.c.people(r.user.id, q); }
  @UseGuards(JwtAuthGuard) @Get('notifications') notes(@Req() r: R) { return this.c.notes(r.user.id); }
  @UseGuards(JwtAuthGuard) @Post('notifications/read') @HttpCode(200) notesRead(@Req() r: R) { return this.c.notesRead(r.user.id); }

  @UseGuards(JwtAuthGuard) @Get('feed') feed(@Req() r: R, @Query() q: Record<string, string>) { return this.c.feed(r.user.id, q); }
  @UseGuards(JwtAuthGuard) @Post('posts') @HttpCode(200) createPost(@Req() r: R, @Body() b: Record<string, unknown>) { return this.c.createPost(r.user.id, b); }
  @UseGuards(JwtAuthGuard) @Get('posts/:id') post(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.post(r.user.id, id); }
  @UseGuards(JwtAuthGuard) @Put('posts/:id') editPost(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string, @Body() b: Record<string, unknown>) { return this.c.editPost(r.user.id, id, b); }
  @UseGuards(JwtAuthGuard) @Delete('posts/:id') delPost(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.deletePost(r.user, id); }

  @UseGuards(JwtAuthGuard) @Get(':t/:id/comments') comments(@Req() r: R, @Param('t') t: string, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.comments(r.user.id, t, id); }
  @UseGuards(JwtAuthGuard) @Post(':t/:id/comments') @HttpCode(200) comment(@Req() r: R, @Param('t') t: string, @Param('id', new ParseUUIDPipe()) id: string, @Body() b: { body?: string }) { return this.c.addComment(r.user.id, t, id, b?.body); }
  @UseGuards(JwtAuthGuard) @Delete('comments/:id') delComment(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.deleteComment(r.user, id); }
  @UseGuards(JwtAuthGuard) @Post(':t/:id/like') @HttpCode(200) like(@Req() r: R, @Param('t') t: string, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.like(r.user.id, t, id, true); }
  @UseGuards(JwtAuthGuard) @Delete(':t/:id/like') unlike(@Req() r: R, @Param('t') t: string, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.like(r.user.id, t, id, false); }

  @UseGuards(JwtAuthGuard) @Get('scripts') scripts(@Req() r: R, @Query() q: Record<string, string>) { return this.c.scripts(r.user.id, q); }
  @UseGuards(JwtAuthGuard) @Post('scripts') @HttpCode(200) publish(@Req() r: R, @Body() b: Record<string, unknown>) { return this.c.publishScript(r.user.id, b); }
  @UseGuards(JwtAuthGuard) @Get('scripts/:id') script(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.script(r.user.id, id); }
  @UseGuards(JwtAuthGuard) @Put('scripts/:id') update(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string, @Body() b: Record<string, unknown>) { return this.c.publishScript(r.user.id, b, id); }
  @UseGuards(JwtAuthGuard) @Delete('scripts/:id') delScript(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.deleteScript(r.user, id); }
  @UseGuards(JwtAuthGuard) @Post('scripts/:id/rate') @HttpCode(200) rate(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string, @Body() b: Record<string, unknown>) { return this.c.rate(r.user.id, id, b); }
  @UseGuards(JwtAuthGuard) @Get('scripts/:id/reviews') reviews(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.reviews(r.user.id, id); }
  @UseGuards(JwtAuthGuard) @Post('scripts/:id/favorite') @HttpCode(200) fav(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.favorite(r.user.id, id, true); }
  @UseGuards(JwtAuthGuard) @Delete('scripts/:id/favorite') unfav(@Req() r: R, @Param('id', new ParseUUIDPipe()) id: string) { return this.c.favorite(r.user.id, id, false); }
  @UseGuards(JwtAuthGuard) @Post('scripts/:id/use') @HttpCode(200) used(@Param('id', new ParseUUIDPipe()) id: string) { return this.c.used(id); }

  @UseGuards(JwtAuthGuard) @Get('dm') convs(@Req() r: R) { return this.c.conversations(r.user.id); }
  @UseGuards(JwtAuthGuard) @Get('dm-unread') unread(@Req() r: R) { return this.c.unread(r.user.id); }
  @UseGuards(JwtAuthGuard) @Get('dm/:handle') thread(@Req() r: R, @Param('handle') h: string, @Query('before') before?: string) { return this.c.thread(r.user.id, h, before); }
  @UseGuards(JwtAuthGuard) @Post('dm/:handle') @HttpCode(200) send(@Req() r: R, @Param('handle') h: string, @Body() b: { body?: string }) { return this.c.send(r.user.id, h, b?.body); }
  @UseGuards(JwtAuthGuard) @Post('dm/:handle/read') @HttpCode(200) read(@Req() r: R, @Param('handle') h: string) { return this.c.markRead(r.user.id, h); }

  @UseGuards(JwtAuthGuard) @Post('report') @HttpCode(200) report(@Req() r: R, @Body() b: Record<string, unknown>) { return this.c.report(r.user.id, b); }
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('admin') @Get('admin/reports') reports() { return this.c.reports(); }
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('admin') @Post('admin/moderate') @HttpCode(200) moderate(@Body() b: Record<string, unknown>) { return this.c.moderate(b); }
}
