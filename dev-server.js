// Local server: the same handler Vercel runs, plus the files in public/.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import handler from './lib/app.js';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path.startsWith('/api/')) return handler(req, res);
  const file = path === '/' ? '/index.html' : extname(path) ? path : path + '.html';
  try {
    const body = await readFile(new URL('./public' + file, import.meta.url));
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'text/plain' }).end(body);
  } catch { res.writeHead(404).end('Not found'); }
}).listen(process.env.PORT || 3000, () => console.log('http://localhost:' + (process.env.PORT || 3000)));
