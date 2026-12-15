// ローカル確認用サーバー。public/ を配り、functions/ の同じコードを動かす（KVはメモリ上）。
//   npm run dev            … http://localhost:8788 （合言葉は起動時に表示。MEMO_TOKEN で固定も可）
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'public');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

export function memoryKV() {
  const m = new Map();
  return {
    async get(k, type) {
      const v = m.get(k);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    async put(k, v) { m.set(k, String(v)); },
    _map: m,
  };
}

async function globalHeaders() {
  // _headers の「/*」ブロックだけ読んで、実際の配信と同じ見た目にする
  const txt = await readFile(path.join(pub, '_headers'), 'utf8');
  const out = {};
  let on = false;
  for (const line of txt.split('\n')) {
    if (!line.trim()) { on = false; continue; }
    if (!/^\s/.test(line)) { on = line.trim() === '/*'; continue; }
    if (on) {
      const i = line.indexOf(':');
      out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return out;
}

export async function createApp({ token = randomBytes(32).toString('base64url') } = {}) {
  const kv = memoryKV();
  const env = { MEMOS: kv, MEMO_TOKEN: token };
  const hdrs = await globalHeaders();
  const routes = {
    '/api/memos': (await import(pathToFileURL(path.join(root, 'functions/api/memos.js')))).onRequest,
    '/api/add': (await import(pathToFileURL(path.join(root, 'functions/api/add.js')))).onRequest,
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const handler = routes[url.pathname];
      if (handler) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        const request = new Request(url, {
          method: req.method,
          headers: req.headers,
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
        });
        const r = await handler({ request, env });
        res.writeHead(r.status, Object.fromEntries(r.headers));
        res.end(Buffer.from(await r.arrayBuffer()));
        return;
      }
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith('/')) rel += 'index.html';
      const file = path.join(pub, rel);
      if (!file.startsWith(pub + path.sep) || path.basename(file).startsWith('_')) {
        res.writeHead(404).end('not found');
        return;
      }
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', ...hdrs });
      res.end(data);
    } catch (e) {
      res.writeHead(e && e.code === 'ENOENT' ? 404 : 500).end(e && e.code === 'ENOENT' ? 'not found' : 'error');
    }
  });
  return { server, env, token, kv };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8788);
  const { server, token } = await createApp({ token: process.env.MEMO_TOKEN || undefined });
  server.listen(port, () => {
    console.log(`http://localhost:${port}`);
    console.log('合言葉:', token);
    console.log(`合言葉つきのリンク: http://localhost:${port}/#k=${token}`);
  });
}
