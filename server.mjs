import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { createSqliteStore } from './db.mjs';
import { createStarterSession, projectForRole, SessionError } from './lib/starter-session.mjs';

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

function getNetworkInfo(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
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
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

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

export function createApp({ store, clock = () => Date.now() } = {}) {
  const activeStore = store || createSqliteStore();
  const starterSession = createStarterSession(activeStore, clock);
  const sseClients = new Map();

  function broadcastSession(code) {
    const upper = code.toUpperCase();
    const clients = sseClients.get(upper);
    if (!clients || clients.size === 0) return;

    const fullState = starterSession.getState(upper, 'teacher');
    if (!fullState) return;

    for (const client of clients) {
      try {
        const payload = projectForRole(fullState, client.role, client.studentId);
        client.res.write(`event: state\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        clients.delete(client);
      }
    }
  }

  function broadcastSessionEnded(code) {
    const upper = code.toUpperCase();
    const clients = sseClients.get(upper);
    if (!clients || clients.size === 0) return;
    for (const client of [...clients]) {
      try {
        client.res.write(`event: ended\ndata: ${JSON.stringify({ code: upper })}\n\n`);
        client.res.end();
      } catch { /* ignore */ }
    }
    sseClients.delete(upper);
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = req.method;

    try {
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, { ok: true, time: new Date(clock()).toISOString() });
      }

      if (pathname === '/api/network-info' && method === 'GET') {
        return sendJson(res, 200, getNetworkInfo(req));
      }

      if (pathname === '/api/bootstrap' && method === 'GET') {
        return sendJson(res, 200, activeStore.getBootstrapData());
      }

      if (pathname === '/api/teachers' && method === 'POST') {
        const body = await readBody(req);
        const name = String(body.name || '').trim();
        const department = String(body.department || 'General').trim();
        if (!name) return sendJson(res, 400, { error: 'Name is required' });
        return sendJson(res, 201, activeStore.createTeacher(name, department));
      }

      if (pathname === '/api/rosters' && method === 'POST') {
        const body = await readBody(req);
        const name = String(body.name || '').trim();
        if (!name) return sendJson(res, 400, { error: 'Class name is required' });
        const roster = activeStore.createRoster({
          teacher_id: String(body.teacher_id || 't_default'),
          name,
          department: String(body.department || 'General').trim(),
          level: String(body.level || 'Level 3 / BTEC').trim(),
          students: Array.isArray(body.students) ? body.students : [],
        });
        return sendJson(res, 201, roster);
      }

      const rosterMatch = pathname.match(/^\/api\/rosters\/([^/]+)$/);
      if (rosterMatch && method === 'DELETE') {
        activeStore.deleteRoster(decodeURIComponent(rosterMatch[1]));
        return sendJson(res, 200, { ok: true });
      }

      const rosterStudentsMatch = pathname.match(/^\/api\/rosters\/([^/]+)\/students$/);
      if (rosterStudentsMatch && method === 'POST') {
        const body = await readBody(req);
        const names = Array.isArray(body.names) ? body.names : [body.name];
        return sendJson(res, 200, activeStore.addStudentsToRoster(rosterStudentsMatch[1], names));
      }

      const studentMatch = pathname.match(/^\/api\/students\/([^/]+)$/);
      if (studentMatch && method === 'PATCH') {
        const body = await readBody(req);
        const resUpdate = activeStore.updateStudent(studentMatch[1], body);
        if (!resUpdate) return sendJson(res, 404, { error: 'Student not found' });
        for (const code of resUpdate.activeCodes) broadcastSession(code);
        return sendJson(res, 200, resUpdate.student);
      }

      if (studentMatch && method === 'DELETE') {
        activeStore.deleteStudent(studentMatch[1]);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/activities' && method === 'POST') {
        const body = await readBody(req);
        const title = String(body.title || '').trim();
        const questions = Array.isArray(body.questions) ? body.questions : [];
        if (!title || questions.length === 0) {
          return sendJson(res, 400, { error: 'Title and at least one question are required' });
        }
        const act = activeStore.createActivity({
          teacher_id: String(body.teacher_id || 't_default'),
          title,
          department: String(body.department || 'General').trim(),
          is_shared: body.is_shared !== false,
          timer_seconds: Math.max(30, Number(body.timer_seconds || 300)),
          questions,
        });
        return sendJson(res, 201, act);
      }

      const activityMatch = pathname.match(/^\/api\/activities\/([^/]+)$/);
      if (activityMatch && method === 'DELETE') {
        activeStore.deleteActivity(decodeURIComponent(activityMatch[1]));
        return sendJson(res, 200, { ok: true });
      }

      const dupMatch = pathname.match(/^\/api\/activities\/([^/]+)\/duplicate$/);
      if (dupMatch && method === 'POST') {
        const body = await readBody(req);
        const dup = activeStore.duplicateActivity(dupMatch[1], body.teacher_id);
        if (!dup) return sendJson(res, 404, { error: 'Activity not found' });
        return sendJson(res, 201, dup);
      }

      if (pathname === '/api/sessions' && method === 'POST') {
        const body = await readBody(req);
        return sendJson(res, 201, starterSession.createSession(body));
      }

      const eventsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/events$/);
      if (eventsMatch && method === 'GET') {
        const code = eventsMatch[1].toUpperCase();
        const role = url.searchParams.get('role') || 'board';
        const studentId = url.searchParams.get('studentId') || null;
        const initial = starterSession.getState(code, role, studentId);
        if (!initial) return sendJson(res, 404, { error: 'Session not found' });

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });

        const client = { res, role, studentId };
        if (!sseClients.has(code)) sseClients.set(code, new Set());
        sseClients.get(code).add(client);

        res.write(`event: state\ndata: ${JSON.stringify(initial)}\n\n`);

        const heartbeat = setInterval(() => {
          try {
            res.write(`: heartbeat\n\n`);
          } catch {
            clearInterval(heartbeat);
          }
        }, 20000);

        req.on('close', () => {
          clearInterval(heartbeat);
          sseClients.get(code)?.delete(client);
        });
        return;
      }

      const sessionGetMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
      if (sessionGetMatch && method === 'GET') {
        const code = sessionGetMatch[1].toUpperCase();
        const role = url.searchParams.get('role') || 'teacher';
        const studentId = url.searchParams.get('studentId') || null;
        const projected = starterSession.getState(code, role, studentId);
        if (!projected) return sendJson(res, 404, { error: 'Session not found' });
        return sendJson(res, 200, projected);
      }

      const controlMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/control$/);
      if (controlMatch && method === 'PATCH') {
        const code = controlMatch[1].toUpperCase();
        const updated = starterSession.applyControl(code, await readBody(req));
        broadcastSession(code);
        return sendJson(res, 200, updated);
      }

      const modMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/responses\/([^/]+)$/);
      if (modMatch && method === 'PATCH') {
        const code = modMatch[1].toUpperCase();
        const updated = starterSession.moderateResponse(code, modMatch[2], await readBody(req));
        broadcastSession(code);
        return sendJson(res, 200, updated);
      }

      const transcribeMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/responses\/transcribe$/);
      if (transcribeMatch && method === 'POST') {
        const code = transcribeMatch[1].toUpperCase();
        const body = await readBody(req);
        const updated = starterSession.transcribeResponses(code, body.updates || [body]);
        broadcastSession(code);
        return sendJson(res, 200, updated);
      }

      const joinMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/join$/);
      if (joinMatch && method === 'POST') {
        const code = joinMatch[1].toUpperCase();
        const result = starterSession.claimSeat(code, await readBody(req));
        broadcastSession(code);
        return sendJson(res, 200, { ok: true, ...result });
      }

      const releaseMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/release-seat$/);
      if (releaseMatch && method === 'POST') {
        const code = releaseMatch[1].toUpperCase();
        const body = await readBody(req);
        const updated = starterSession.releaseSeat(code, body.student_id);
        broadcastSession(code);
        return sendJson(res, 200, updated);
      }

      const respondMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/respond$/);
      if (respondMatch && method === 'POST') {
        const code = respondMatch[1].toUpperCase();
        const studentState = starterSession.submitResponse(code, await readBody(req));
        broadcastSession(code);
        return sendJson(res, 200, { ok: true, state: studentState });
      }

      const endMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/end$/);
      if (endMatch && method === 'POST') {
        const code = endMatch[1].toUpperCase();
        const result = starterSession.endSession(code);
        broadcastSessionEnded(code);
        return sendJson(res, 200, result);
      }

      // Page routes & static assets (including shared /lib/*.mjs)
      if (pathname === '/' || pathname === '/teacher') return serveStatic(res, PUBLIC_DIR, 'teacher.html');
      if (pathname === '/simulator') return serveStatic(res, PUBLIC_DIR, 'index.html');
      if (pathname === '/board' || pathname.startsWith('/board/')) return serveStatic(res, PUBLIC_DIR, 'board.html');
      if (pathname === '/join' || pathname.startsWith('/join/')) return serveStatic(res, PUBLIC_DIR, 'student.html');
      if (pathname.startsWith('/lib/')) return serveStatic(res, LIB_DIR, pathname.slice(5));

      return serveStatic(res, PUBLIC_DIR, pathname.replace(/^\/+/, ''));
    } catch (err) {
      if (err instanceof SessionError) {
        return sendJson(res, err.status, { error: err.message });
      }
      console.error('[server error]', err);
      return sendJson(res, 500, { error: err.message || 'Internal server error' });
    }
  });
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
