import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { createSqliteStore } from './db.mjs';
import { createStarterApi } from './lib/starter-api.mjs';

const PUBLIC_DIR = path.join(process.cwd(), 'public');
const LIB_DIR = path.join(process.cwd(), 'lib');

export function detectLanIpv4() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue; // skip link-local
      let score = 0;
      if (/^(en|eth|wlan|wi-fi|wifi)/i.test(name)) score += 10;
      if (/(docker|veth|br-|virbr|wsl|utun|tun|tap)/i.test(name)) score -= 10;
      if (addr.address.startsWith('192.168.') || addr.address.startsWith('10.')) score += 5;
      candidates.push({ address: addr.address, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address || null;
}

function getNodeNetworkInfo(request) {
  const proto = String(request.headers.get('x-forwarded-proto') || 'http').split(',')[0].trim();
  const hostHeader = String(request.headers.get('x-forwarded-host') || request.headers.get('host') || 'localhost')
    .split(',')[0]
    .trim();
  const origin = `${proto}://${hostHeader}`;
  const hostname = hostHeader.replace(/:\d+$/, '').toLowerCase();
  const isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  const portMatch = hostHeader.match(/:(\d+)$/);
  const port = portMatch ? `:${portMatch[1]}` : '';
  const lanIp = detectLanIpv4();
  const lanOrigin = lanIp ? `http://${lanIp}${port}` : null;
  const publicJoinUrl = (process.env.PUBLIC_JOIN_URL || '').trim().replace(/\/+$/, '');
  const joinOrigin = publicJoinUrl || (isLocalhost && lanOrigin ? lanOrigin : origin);
  return {
    origin,
    lan_origin: lanOrigin,
    public_join_url: publicJoinUrl,
    join_origin: joinOrigin,
    is_localhost: isLocalhost,
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

function serveStatic(res, baseDir, filePath) {
  const full = path.resolve(baseDir, filePath);
  const rel = path.relative(baseDir, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(full, (err, content) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const ext = path.extname(full);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
}

async function nodeReqToFetchRequest(req, url, signal) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((val) => headers.append(k, val));
    else if (v !== undefined) headers.set(k, v);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  let body;
  if (hasBody) {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    body = Buffer.concat(chunks);
  }
  return new Request(url.toString(), {
    method: req.method,
    headers,
    body: hasBody ? body : undefined,
    signal,
  });
}

async function writeFetchResponseToNode(fetchRes, res) {
  const headers = {};
  fetchRes.headers.forEach((value, key) => {
    headers[key] = value;
  });
  if (fetchRes.headers.get('content-type')?.includes('text/event-stream')) {
    headers.Connection = 'keep-alive';
  }
  res.writeHead(fetchRes.status, headers);
  if (!fetchRes.body) {
    res.end();
    return;
  }
  const reader = fetchRes.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } catch {
    // client disconnected
  } finally {
    reader.releaseLock();
    if (!res.writableEnded) res.end();
  }
}

export function createApp({ store, clock = () => Date.now() } = {}) {
  const activeStore = store || createSqliteStore();
  const api = createStarterApi({
    store: activeStore,
    clock,
    getNetworkInfo: getNodeNetworkInfo,
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      const ac = new AbortController();
      req.on('close', () => ac.abort());
      try {
        const fetchReq = await nodeReqToFetchRequest(req, url, ac.signal);
        const fetchRes = await api.fetch(fetchReq);
        await writeFetchResponseToNode(fetchRes, res);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: err?.message || 'Internal server error' }));
        }
      }
      return;
    }

    // Page routes & static assets (including shared /lib/*.mjs)
    if (pathname === '/' || pathname === '/teacher') return serveStatic(res, PUBLIC_DIR, 'teacher.html');
    if (pathname === '/simulator') return serveStatic(res, PUBLIC_DIR, 'index.html');
    if (pathname === '/board' || pathname.startsWith('/board/')) return serveStatic(res, PUBLIC_DIR, 'board.html');
    if (pathname === '/join' || pathname.startsWith('/join/')) return serveStatic(res, PUBLIC_DIR, 'student.html');
    if (pathname.startsWith('/lib/')) return serveStatic(res, LIB_DIR, pathname.slice(5));

    return serveStatic(res, PUBLIC_DIR, pathname.replace(/^\/+/, ''));
  });

  server.on('close', () => api.close());
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const PORT = Number(process.env.PORT || 3000);
  const HOST = process.env.HOST || '0.0.0.0';
  const server = createApp();
  server.listen(PORT, HOST, () => {
    const lanIp = detectLanIpv4();
    console.log(`College Starter Activities running at http://localhost:${PORT}`);
    if (lanIp) console.log(`Student LAN join origin: http://${lanIp}:${PORT}`);
  });
}
