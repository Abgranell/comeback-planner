// Local server without Cloudflare: node scripts/dev.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import worker from '../worker/index.js';
const env = { ...process.env };
try { for (const l of (await readFile(new URL('../.dev.vars', import.meta.url), 'utf8')).split('\n')) { const m = l.match(/^(\w+)=(.*)$/); if (m) env[m[1]] = m[2]; } } catch {}
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
env.ASSETS = { async fetch(req) {
  const p = new URL(req.url).pathname, name = p === '/' ? 'index.html' : p.slice(1);
  if (!/^[\w-]+\.\w+$/.test(name)) return new Response('Not found', { status: 404 });
  try { return new Response(await readFile(new URL(`../public/${name}`, import.meta.url)), { headers: { 'Content-Type': types[name.split('.').pop()] || 'application/octet-stream' } }); }
  catch { return new Response('Not found', { status: 404 }); }
} };
const port = env.PORT || 8788;
createServer(async (q, s) => {
  const chunks = []; for await (const c of q) chunks.push(c);
  const r = await worker.fetch(new Request(`http://localhost:${port}${q.url}`, { method: q.method, headers: q.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
  const h = Object.fromEntries(r.headers); const c = r.headers.getSetCookie(); if (c.length) h['set-cookie'] = c;
  s.writeHead(r.status, h).end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`http://localhost:${port}`));
