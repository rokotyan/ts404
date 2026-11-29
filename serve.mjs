import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const assets = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['style.css', 'text/css; charset=utf-8'],
  ['app.mjs', 'text/javascript; charset=utf-8'],
  ['legacy-pattern.mjs', 'text/javascript; charset=utf-8'],
  ['legacy-filter.mjs', 'text/javascript; charset=utf-8'],
  ['legacy-voice.mjs', 'text/javascript; charset=utf-8'],
  ['synth-core.mjs', 'text/javascript; charset=utf-8'],
  ['synth-worklet.mjs', 'text/javascript; charset=utf-8'],
  ['wav-worker.mjs', 'text/javascript; charset=utf-8'],
]);
const port = Number(process.argv[2] ?? 4040);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Choose a port between 1 and 65535.');

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    const assetType = assets.get(name);
    const pattern = /^[\w -]+\.pat$/i.test(name);
    if (!assetType && !pattern) {
      response.writeHead(404).end();
      return;
    }
    const file = new URL((pattern ? '../' : './') + encodeURIComponent(name), import.meta.url);
    const bytes = await readFile(file);
    response.writeHead(200, {
      'Content-Type': assetType ?? 'application/octet-stream',
      'Content-Length': bytes.length,
      'Cache-Control': 'no-store',
    }).end(request.method === 'HEAD' ? undefined : bytes);
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' ? 404 : error instanceof URIError ? 400 : 500).end();
  }
});

server.listen(port, '127.0.0.1', () => console.log('TS-404 Web is running at http://127.0.0.1:' + port));
