/* O motor de alertas roda num processo só dele: uma rajada de preços ou um script pesado não atrasa quem usa o
   app, e a API ocupada não atrasa um alerta. A API inicia este processo, vigia e reinicia; os dois conversam pelo Redis. */
import { fork, ChildProcess } from 'child_process';
import { randomBytes } from 'crypto';
import { Logger } from '@nestjs/common';
import { join } from 'path';

export class WorkerHost {
  private log = new Logger('Alertas');
  private ch: ChildProcess | null = null;
  private beat = 0; private born = 0; private tries = 0; private closed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watch: ReturnType<typeof setInterval>;
  /** fixo entre reinícios: o processo novo reassume na hora a trava "alerts:leader" que o anterior deixou */
  readonly id = randomBytes(8).toString('hex');
  restarts = 0; lastExit: { at: number; code: number | null; signal: string | null } | null = null;
  constructor(readonly o: { file?: string; hangMs?: number; bootMs?: number; checkMs?: number; retryMs?: number } = {}) {
    this.start();
    this.watch = setInterval(() => {
      if (!this.ch) return;
      const now = Date.now(), lim = this.beat ? now - this.beat > (o.hangMs ?? 60000) : now - this.born > (o.bootMs ?? 120000);
      if (lim) { this.log.warn('processo dos alertas sem resposta: reiniciando'); this.ch.kill('SIGKILL'); }
    }, o.checkMs ?? 5000);
    this.watch.unref?.();
  }
  private start() {
    if (this.closed) return;
    this.beat = 0; this.born = Date.now();
    const ch = (this.ch = fork(this.o.file ?? join(__dirname, 'worker.js'), [], { env: { ...process.env, ALERTS_ENGINE_ID: this.id }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }));
    ch.on('message', (m) => { if (m === 'beat') { this.beat = Date.now(); if (this.beat - this.born > 60000) this.tries = 0; } });
    ch.on('error', (e) => this.log.warn(`processo dos alertas: ${e.message}`));
    ch.once('exit', (code, signal) => {
      if (this.ch === ch) this.ch = null;
      if (this.closed) return;
      this.restarts++; this.lastExit = { at: Date.now(), code, signal };
      const wait = Math.min(60000, (this.o.retryMs ?? 1000) * 2 ** Math.min(this.tries++, 6));
      this.log.warn(`processo dos alertas terminou (${signal ?? code}); reiniciando em ${wait / 1000}s`);
      this.timer = setTimeout(() => this.start(), wait);
    });
  }
  get pid() { return this.ch?.pid ?? null; }
  diag() { return { pid: this.pid, restarts: this.restarts, lastExit: this.lastExit && { agoS: Math.round((Date.now() - this.lastExit.at) / 1000), code: this.lastExit.code, signal: this.lastExit.signal } }; }
  /** encerra junto com a API; espera o motor gravar o que falta */
  async close(ms = 7000) {
    this.closed = true; clearInterval(this.watch); if (this.timer) clearTimeout(this.timer);
    const ch = this.ch; if (!ch || ch.exitCode !== null) return;
    await new Promise<void>((ok) => { const t = setTimeout(() => { ch.kill('SIGKILL'); ok(); }, ms); ch.once('exit', () => { clearTimeout(t); ok(); }); ch.kill('SIGTERM'); });
  }
}
