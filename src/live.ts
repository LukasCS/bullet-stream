// The live chart's server: `npm start`, then open http://localhost:4064
// It runs all four transports at once on this machine, measures them every second and sends the
// readings to the page as server-sent events. It also serves the built page from site/.
import { createReadStream, existsSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BULLETS } from './bench.ts';
import { mark, reading, rig } from './meter.ts';
import type { Reading, Rig } from './meter.ts';
import { KINDS } from './transports.ts';

const SITE = fileURLToPath(new URL('../site/', import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };

export interface Live {
  port: number;
  close(): Promise<void>;
}

export async function live(port: number): Promise<Live> {
  let bullets = 100;
  let rigs: Rig[] = [];
  let marks: ReturnType<typeof mark>[] = [];
  let switching = false;
  const listeners = new Set<http.ServerResponse>();

  async function start(count: number) {
    switching = true;
    await Promise.all(rigs.map((one) => one.close()));
    bullets = count;
    rigs = await Promise.all(KINDS.map(({ id }) => rig(id, count)));
    marks = rigs.map(mark);
    switching = false;
  }

  const timer = setInterval(() => {
    if (switching || !rigs.length) return;
    const readings: Reading[] = rigs.map((one, i) => reading(one, marks[i]));
    marks = rigs.map(mark);
    const event = `data: ${JSON.stringify({ at: Date.now(), bullets, readings })}\n\n`;
    for (const res of listeners) res.write(event);
  }, 1000);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/live/info') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ live: true, bullets, choices: BULLETS }));
    }
    if (url.pathname === '/live/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': connected\n\n');
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
      return undefined;
    }
    if (url.pathname === '/live/bullets' && req.method === 'POST') {
      const count = Number(url.searchParams.get('count'));
      if (!BULLETS.includes(count)) return res.writeHead(400).end();
      await start(count);
      return res.writeHead(204).end();
    }
    // Everything else is a file of the built page. The path is resolved and must stay inside site/.
    const file = path.resolve(SITE, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
    if (!file.startsWith(path.resolve(SITE)) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end('not found');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' });
    return createReadStream(file).pipe(res);
  });

  await start(bullets);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      clearInterval(timer);
      for (const res of listeners) res.end();
      await Promise.all(rigs.map((one) => one.close()));
      await new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); });
    },
  };
}

if (import.meta.main) {
  if (!existsSync(path.join(SITE, 'index.html'))) {
    console.error('site/ is missing: run `npm run build` first');
    process.exit(1);
  }
  const port = Number(process.env.PORT ?? 4064);
  const running = await live(port);
  console.log(`Bullet Stream is live on http://localhost:${port} (Ctrl+C stops it)`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, async () => {
      await running.close();
      process.exit(0);
    });
  }
}
