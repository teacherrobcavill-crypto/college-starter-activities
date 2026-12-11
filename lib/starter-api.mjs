/**
 * Runtime-agnostic HTTP API & SSE hub module for College Starter Activities.
 * Works identically inside Cloudflare Workers (Durable Objects) and Node.js 22+
 * using standard Web Fetch Request/Response and TransformStream primitives.
 */

import { createStarterSession, projectForRole, SessionError } from './starter-session.mjs';

const encoder = new TextEncoder();

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function readJsonBody(request) {
  const raw = await request.text();
  if (!raw) return {};
  if (raw.length > 1_000_000) {
    throw new SessionError(413, 'Payload too large');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new SessionError(400, 'Invalid JSON');
  }
}

function defaultNetworkInfo(request, url) {
  const origin = url.origin;
  const hostname = url.hostname.toLowerCase();
  const isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  return {
    origin,
    lan_origin: null,
    public_join_url: '',
    join_origin: origin,
    is_localhost: isLocalhost,
  };
}

export function createStarterApi({
  store,
  clock = () => Date.now(),
  getNetworkInfo = defaultNetworkInfo,
  heartbeatMs = 20000,
  onError = (err) => console.error(JSON.stringify({ level: 'error', msg: 'StarterApi error', error: String(err?.message || err) })),
} = {}) {
  const starterSession = createStarterSession(store, clock);
  const sseClients = new Map();

  function broadcastSession(code) {
    const upper = code.toUpperCase();
    const clients = sseClients.get(upper);
    if (!clients || clients.size === 0) return;

    const fullState = starterSession.getState(upper, 'teacher');
    if (!fullState) return;

    for (const client of [...clients]) {
      const payload = projectForRole(fullState, client.role, client.studentId);
      const chunk = encoder.encode(`event: state\ndata: ${JSON.stringify(payload)}\n\n`);
      client.writer.write(chunk).catch(() => {
        client.cleanup();
      });
    }
  }

  function broadcastSessionEnded(code) {
    const upper = code.toUpperCase();
    const clients = sseClients.get(upper);
    if (!clients || clients.size === 0) return;

    const chunk = encoder.encode(`event: ended\ndata: ${JSON.stringify({ code: upper })}\n\n`);
    for (const client of [...clients]) {
      client.writer.write(chunk).catch(() => {}).finally(() => client.cleanup());
    }
    sseClients.delete(upper);
  }

  function close() {
    for (const set of sseClients.values()) {
      for (const client of [...set]) client.cleanup();
    }
    sseClients.clear();
  }

  async function fetch(request) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    try {
      if (pathname === '/api/health' && method === 'GET') {
        return jsonResponse({ ok: true, version: 3, time: new Date(clock()).toISOString() });
      }

      if (pathname === '/api/network-info' && method === 'GET') {
        return jsonResponse(getNetworkInfo(request, url));
      }

      if (pathname === '/api/bootstrap' && method === 'GET') {
        return jsonResponse(store.getBootstrapData());
      }

      if (pathname === '/api/teachers' && method === 'POST') {
        const body = await readJsonBody(request);
        const name = String(body.name || '').trim();
        const department = String(body.department || 'General').trim();
        if (!name) return jsonResponse({ error: 'Name is required' }, 400);
        return jsonResponse(store.createTeacher(name, department), 201);
      }

      if (pathname === '/api/rosters' && method === 'POST') {
        const body = await readJsonBody(request);
        const name = String(body.name || '').trim();
        if (!name) return jsonResponse({ error: 'Class name is required' }, 400);
        const roster = store.createRoster({
          teacher_id: String(body.teacher_id || 't_default'),
          name,
          department: String(body.department || 'General').trim(),
          level: String(body.level || 'Level 3 / BTEC').trim(),
          students: Array.isArray(body.students) ? body.students : [],
        });
        return jsonResponse(roster, 201);
      }

      const rosterMatch = pathname.match(/^\/api\/rosters\/([^/]+)$/);
      if (rosterMatch && method === 'DELETE') {
        store.deleteRoster(decodeURIComponent(rosterMatch[1]));
        return jsonResponse({ ok: true });
      }

      const rosterStudentsMatch = pathname.match(/^\/api\/rosters\/([^/]+)\/students$/);
      if (rosterStudentsMatch && method === 'POST') {
        const body = await readJsonBody(request);
        const names = Array.isArray(body.names) ? body.names : [body.name];
        return jsonResponse(store.addStudentsToRoster(decodeURIComponent(rosterStudentsMatch[1]), names));
      }

      const studentMatch = pathname.match(/^\/api\/students\/([^/]+)$/);
      if (studentMatch && method === 'PATCH') {
        const body = await readJsonBody(request);
        const resUpdate = store.updateStudent(decodeURIComponent(studentMatch[1]), body);
        if (!resUpdate) return jsonResponse({ error: 'Student not found' }, 404);
        for (const code of resUpdate.activeCodes) broadcastSession(code);
        return jsonResponse(resUpdate.student);
      }

      if (studentMatch && method === 'DELETE') {
        store.deleteStudent(decodeURIComponent(studentMatch[1]));
        return jsonResponse({ ok: true });
      }

      if (pathname === '/api/activities' && method === 'POST') {
        const body = await readJsonBody(request);
        const title = String(body.title || '').trim();
        const questions = Array.isArray(body.questions) ? body.questions : [];
        if (!title || questions.length === 0) {
          return jsonResponse({ error: 'Title and at least one question are required' }, 400);
        }
        const act = store.createActivity({
          teacher_id: String(body.teacher_id || 't_default'),
          title,
          department: String(body.department || 'General').trim(),
          is_shared: body.is_shared !== false,
          timer_seconds: Math.max(30, Number(body.timer_seconds || 300)),
          questions,
        });
        return jsonResponse(act, 201);
      }

      const activityMatch = pathname.match(/^\/api\/activities\/([^/]+)$/);
      if (activityMatch && method === 'DELETE') {
        store.deleteActivity(decodeURIComponent(activityMatch[1]));
        return jsonResponse({ ok: true });
      }

      const dupMatch = pathname.match(/^\/api\/activities\/([^/]+)\/duplicate$/);
      if (dupMatch && method === 'POST') {
        const body = await readJsonBody(request);
        const dup = store.duplicateActivity(decodeURIComponent(dupMatch[1]), body.teacher_id);
        if (!dup) return jsonResponse({ error: 'Activity not found' }, 404);
        return jsonResponse(dup, 201);
      }

      if (pathname === '/api/sessions' && method === 'POST') {
        const body = await readJsonBody(request);
        return jsonResponse(starterSession.createSession(body), 201);
      }

      const eventsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/events$/);
      if (eventsMatch && method === 'GET') {
        const code = decodeURIComponent(eventsMatch[1]).toUpperCase();
        const role = url.searchParams.get('role') || 'board';
        const studentId = url.searchParams.get('studentId') || null;
        const initial = starterSession.getState(code, role, studentId);
        if (!initial) return jsonResponse({ error: 'Session not found' }, 404);

        const { readable, writable } = new TransformStream();
        const writer = writable.getWriter();

        let cleaned = false;
        const client = {
          writer,
          role,
          studentId,
          heartbeat: null,
          cleanup: () => {
            if (cleaned) return;
            cleaned = true;
            if (client.heartbeat) clearInterval(client.heartbeat);
            const set = sseClients.get(code);
            if (set) {
              set.delete(client);
              if (set.size === 0) sseClients.delete(code);
            }
            writer.close().catch(() => {});
          },
        };

        if (!sseClients.has(code)) sseClients.set(code, new Set());
        sseClients.get(code).add(client);

        writer.write(encoder.encode(`event: state\ndata: ${JSON.stringify(initial)}\n\n`)).catch(() => {
          client.cleanup();
        });

        if (heartbeatMs > 0) {
          client.heartbeat = setInterval(() => {
            writer.write(encoder.encode(': heartbeat\n\n')).catch(() => {
              client.cleanup();
            });
          }, heartbeatMs);
        }

        if (request.signal) {
          request.signal.addEventListener('abort', () => {
            client.cleanup();
          });
        }

        return new Response(readable, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no',
          },
        });
      }

      const sessionGetMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
      if (sessionGetMatch && method === 'GET') {
        const code = decodeURIComponent(sessionGetMatch[1]).toUpperCase();
        const role = url.searchParams.get('role') || 'teacher';
        const studentId = url.searchParams.get('studentId') || null;
        const projected = starterSession.getState(code, role, studentId);
        if (!projected) return jsonResponse({ error: 'Session not found' }, 404);
        return jsonResponse(projected);
      }

      const controlMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/control$/);
      if (controlMatch && method === 'PATCH') {
        const code = decodeURIComponent(controlMatch[1]).toUpperCase();
        const updated = starterSession.applyControl(code, await readJsonBody(request));
        broadcastSession(code);
        return jsonResponse(updated);
      }

      const modMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/responses\/([^/]+)$/);
      if (modMatch && method === 'PATCH') {
        const code = decodeURIComponent(modMatch[1]).toUpperCase();
        const respId = decodeURIComponent(modMatch[2]);
        const updated = starterSession.moderateResponse(code, respId, await readJsonBody(request));
        broadcastSession(code);
        return jsonResponse(updated);
      }

      const transcribeMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/responses\/transcribe$/);
      if (transcribeMatch && method === 'POST') {
        const code = decodeURIComponent(transcribeMatch[1]).toUpperCase();
        const body = await readJsonBody(request);
        const updated = starterSession.transcribeResponses(code, body.updates || [body]);
        broadcastSession(code);
        return jsonResponse(updated);
      }

      const joinMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/join$/);
      if (joinMatch && method === 'POST') {
        const code = decodeURIComponent(joinMatch[1]).toUpperCase();
        const result = starterSession.claimSeat(code, await readJsonBody(request));
        broadcastSession(code);
        return jsonResponse({ ok: true, ...result });
      }

      const releaseMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/release-seat$/);
      if (releaseMatch && method === 'POST') {
        const code = decodeURIComponent(releaseMatch[1]).toUpperCase();
        const body = await readJsonBody(request);
        const updated = starterSession.releaseSeat(code, body.student_id);
        broadcastSession(code);
        return jsonResponse(updated);
      }

      const respondMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/respond$/);
      if (respondMatch && method === 'POST') {
        const code = decodeURIComponent(respondMatch[1]).toUpperCase();
        const studentState = starterSession.submitResponse(code, await readJsonBody(request));
        broadcastSession(code);
        return jsonResponse({ ok: true, state: studentState });
      }

      const endMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/end$/);
      if (endMatch && method === 'POST') {
        const code = decodeURIComponent(endMatch[1]).toUpperCase();
        const result = starterSession.endSession(code);
        broadcastSessionEnded(code);
        return jsonResponse(result);
      }

      return jsonResponse({ error: 'Not found' }, 404);
    } catch (err) {
      if (err instanceof SessionError) {
        return jsonResponse({ error: err.message }, err.status);
      }
      onError(err);
      return jsonResponse({ error: err?.message || 'Internal server error' }, 500);
    }
  }

  return {
    fetch,
    broadcastSession,
    broadcastSessionEnded,
    close,
    getActiveSseCount: (code) => (code ? sseClients.get(code.toUpperCase())?.size || 0 : sseClients.size),
  };
}
