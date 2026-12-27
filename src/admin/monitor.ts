import { readFileSync } from 'fs';
import { cpus, freemem, loadavg, totalmem } from 'os';
import { monitorEventLoopDelay } from 'perf_hooks';

/**
 * Monitoramento do servidor: consumo de memória, CPU, rede (dados recebidos/enviados) e atraso do
 * processo, com uma amostra por minuto guardada por 24 h para o gráfico do painel admin. Sem dados de usuário.
 */
export interface Sample { t: number; cpu: number; rss: number; heap: number; rx: number; tx: number; lag: number; load: number; memFree: number }

/** bytes recebidos/enviados por todas as interfaces (menos a loopback), de /proc/net/dev */
export function netBytes(txt?: string): { rx: number; tx: number } | null {
  let s = txt;
  if (s == null) { try { s = readFileSync('/proc/net/dev', 'utf8'); } catch { return null; } }
  let rx = 0, tx = 0, ok = false;
  for (const line of s.split('\n').slice(2)) {
    const m = /^\s*([^:]+):\s*(.*)$/.exec(line); if (!m || m[1].trim() === 'lo') continue;
    const f = m[2].trim().split(/\s+/).map(Number); if (f.length < 9) continue;
    rx += f[0]; tx += f[8]; ok = true;
  }
  return ok ? { rx, tx } : null;
}

export class Monitor {
  private samples: Sample[] = [];
  private lastCpu = process.cpuUsage();
  private lastT = Date.now();
  private lastNet = netBytes();
  private h = monitorEventLoopDelay({ resolution: 20 });
  private timer: NodeJS.Timeout;
  readonly start = Date.now();
  constructor(private everyMs = 60000, private keep = 24 * 60) {
    this.h.enable();
    this.timer = setInterval(() => this.tick(), everyMs); this.timer.unref?.();
  }
  tick(now = Date.now()): Sample {
    const c = process.cpuUsage(this.lastCpu), dt = Math.max(1, now - this.lastT);
    const net = netBytes(), mu = process.memoryUsage();
    const s: Sample = {
      t: now,
      cpu: Math.round(((c.user + c.system) / 1000 / dt) * 1000) / 10, /* % de um núcleo */
      rss: Math.round(mu.rss / 1048576), heap: Math.round(mu.heapUsed / 1048576),
      rx: net && this.lastNet ? Math.max(0, net.rx - this.lastNet.rx) : 0,
      tx: net && this.lastNet ? Math.max(0, net.tx - this.lastNet.tx) : 0,
      lag: Math.round(this.h.mean / 1e6), load: Math.round(loadavg()[0] * 100) / 100, memFree: Math.round(freemem() / 1048576),
    };
    this.lastCpu = process.cpuUsage(); this.lastT = now; if (net) this.lastNet = net; this.h.reset();
    this.samples.push(s); if (this.samples.length > this.keep) this.samples.splice(0, this.samples.length - this.keep);
    return s;
  }
  snapshot() {
    const net = netBytes(), mu = process.memoryUsage(), last = this.samples[this.samples.length - 1];
    const day = this.samples.reduce((a, s) => ({ rx: a.rx + s.rx, tx: a.tx + s.tx }), { rx: 0, tx: 0 });
    return {
      now: new Date().toISOString(), upS: Math.round(process.uptime()), node: process.version,
      cpus: cpus().length, load: loadavg().map((x) => Math.round(x * 100) / 100),
      memMB: { rss: Math.round(mu.rss / 1048576), heap: Math.round(mu.heapUsed / 1048576), free: Math.round(freemem() / 1048576), total: Math.round(totalmem() / 1048576) },
      net: net ? { rxTotal: net.rx, txTotal: net.tx, rx24h: day.rx, tx24h: day.tx } : null,
      last: last ?? null,
      samples: this.samples,
    };
  }
  stop() { clearInterval(this.timer); this.h.disable(); }
}

export const MONITOR = new Monitor();
