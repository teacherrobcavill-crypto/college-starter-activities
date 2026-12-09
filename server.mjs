import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import {
  db,
  uid,
  generateRoomCode,
  getActivityWithQuestions,
  getRosterWithStudents,
  getFullSessionState,
  computeTimerRemaining,
} from './db.mjs';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(process.cwd(), 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

// SSE client registry: Map<sessionCode, Set<{ res, role, studentId }>>
const sseClients = new Map();

function filterStateForRole(fullState, role, studentId) {
  if (!fullState) return null;
  if (role === 'teacher') return fullState;

  const activeQ =
    fullState.activity.questions.find((q) => q.id === fullState.active_question_id) ||
    fullState.activity.questions[0] ||
    null;

  const stretchQ = fullState.activity.questions.find((q) => q.type === 'stretch') || null;
  const nonStretchQuestions = fullState.activity.questions.filter((q) => q.type !== 'stretch');
  const activeIndex = activeQ ? nonStretchQuestions.findIndex((q) => q.id === activeQ.id) : -1;

  if (role === 'board') {
    const activeResponses = activeQ
      ? fullState.responses.filter((r) => r.question_id === activeQ.id && !r.is_hidden)
      : [];

    const totalRoster = fullState.roster.students.length;
    const joinedCount = fullState.joined_student_ids.length;
    const respondedCount = activeResponses.length;

    let revealedResponses = [];
    let mcqCounts = null;

    if (activeQ && fullState.reveal_mode !== 'hidden') {
      if (activeQ.type === 'mcq') {
        mcqCounts = activeQ.options.map((_, idx) =>
          activeResponses.filter((r) => r.selected_option === idx).length
        );
      } else {
        const list =
          fullState.reveal_mode === 'all'
            ? activeResponses
            : activeResponses.filter((r) => r.is_revealed);
        revealedResponses = list.map((r) => ({
          id: r.id,
          answer_text: r.answer_text,
          student_name: fullState.anonymise_board ? null : r.student_name,
          is_highlighted: r.is_highlighted,
        }));
      }
    }

    const directedNames =
      activeQ && activeQ.type === 'directed'
        ? fullState.roster.students
            .filter((s) => fullState.directed_student_ids.includes(s.id))
            .map((s) => s.name)
        : [];

    return {
      code: fullState.code,
      status: fullState.status,
      activity_title: fullState.activity.title,
      department: fullState.activity.department,
      roster_name: fullState.roster.name,
      question_number: activeIndex >= 0 ? activeIndex + 1 : 1,
      question_total: nonStretchQuestions.length || 1,
      active_question: activeQ
        ? {
            id: activeQ.id,
            type: activeQ.type,
            prompt: activeQ.prompt,
            options: activeQ.options,
            correct_option: fullState.show_correct_mcq ? activeQ.correct_option : null,
          }
        : null,
      directed_names: directedNames,
      reveal_mode: fullState.reveal_mode,
      anonymise_board: fullState.anonymise_board,
      show_correct_mcq: fullState.show_correct_mcq,
      board_theme: fullState.board_theme,
      timer_remaining: fullState.timer_remaining,
      timer_running: fullState.timer_running,
      stats: {
        total_roster: totalRoster,
        joined_count: joinedCount,
        responded_count: respondedCount,
      },
      mcq_counts: mcqCounts,
      revealed_responses: revealedResponses,
    };
  }

  // student role
  const me = studentId
    ? fullState.roster.students.find((s) => s.id === studentId) || null
    : null;

  const myResponses = {};
  if (me) {
    for (const r of fullState.responses) {
      if (r.student_id === me.id) {
        myResponses[r.question_id] = {
          answer_text: r.answer_text,
          selected_option: r.selected_option,
          updated_at: r.updated_at,
        };
      }
    }
  }

  const isDirectedToMe =
    Boolean(me && activeQ && activeQ.type === 'directed' && fullState.directed_student_ids.includes(me.id));

  // Discreetly deliver Stretch Question ONLY to flagged students when enabled
  const myStretchQuestion =
    me && me.is_stretch && fullState.stretch_enabled && stretchQ
      ? {
          id: stretchQ.id,
          type: stretchQ.type,
          prompt: stretchQ.prompt,
        }
      : null;

  return {
    code: fullState.code,
    status: fullState.status,
    activity_title: fullState.activity.title,
    roster_name: fullState.roster.name,
    roster_students: fullState.roster.students.map((s) => ({
      id: s.id,
      name: s.name,
      claimed: fullState.joined_student_ids.includes(s.id),
    })),
    me: me ? { id: me.id, name: me.name } : null,
    active_question: activeQ
      ? {
          id: activeQ.id,
          type: activeQ.type,
          prompt: activeQ.prompt,
          options: activeQ.options,
        }
      : null,
    is_directed_to_me: isDirectedToMe,
    stretch_question: myStretchQuestion,
    my_responses: myResponses,
    timer_remaining: fullState.timer_remaining,
    timer_running: fullState.timer_running,
  };
}

function broadcastSession(code) {
  const upper = code.toUpperCase();
  const clients = sseClients.get(upper);
  if (!clients || clients.size === 0) return;

  const fullState = getFullSessionState(upper);
  if (!fullState) return;

  for (const client of clients) {
    try {
      const payload = filterStateForRole(fullState, client.role, client.studentId);
      client.res.write(`event: state\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      clients.delete(client);
    }
  }
}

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

function serveStatic(res, filePath) {
  const full = path.join(PUBLIC_DIR, filePath);
  if (!full.startsWith(PUBLIC_DIR)) {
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const method = req.method;

  try {
    // --- API ROUTES ---
    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
    }

    if (pathname === '/api/bootstrap' && method === 'GET') {
      const teachers = db.prepare('SELECT * FROM teachers ORDER BY name ASC').all();
      const rosters = db
        .prepare('SELECT id FROM rosters ORDER BY created_at DESC')
        .all()
        .map((r) => getRosterWithStudents(r.id));
      const activities = db
        .prepare('SELECT id FROM activities ORDER BY created_at DESC')
        .all()
        .map((a) => getActivityWithQuestions(a.id));
      const sessions = db
        .prepare(`
          SELECT s.code, s.status, s.created_at, a.title AS activity_title, r.name AS roster_name, t.name AS teacher_name
          FROM sessions s
          JOIN activities a ON a.id = s.activity_id
          JOIN rosters r ON r.id = s.roster_id
          JOIN teachers t ON t.id = s.teacher_id
          WHERE s.status = 'active'
          ORDER BY s.created_at DESC
        `)
        .all();

      return sendJson(res, 200, { teachers, rosters, activities, sessions });
    }

    if (pathname === '/api/teachers' && method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const department = String(body.department || 'General').trim();
      if (!name) return sendJson(res, 400, { error: 'Name is required' });
      const id = uid('t');
      db.prepare('INSERT INTO teachers (id, name, department) VALUES (?, ?, ?)').run(id, name, department);
      return sendJson(res, 201, { id, name, department });
    }

    if (pathname === '/api/rosters' && method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const department = String(body.department || 'General').trim();
      const teacher_id = String(body.teacher_id || 't_patel');
      const studentLines = Array.isArray(body.students) ? body.students : [];
      if (!name) return sendJson(res, 400, { error: 'Roster name is required' });

      const rosterId = uid('r');
      db.prepare('INSERT INTO rosters (id, teacher_id, name, department) VALUES (?, ?, ?, ?)').run(
        rosterId,
        teacher_id,
        name,
        department
      );
      const ins = db.prepare('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, ?)');
      for (const s of studentLines) {
        const sName = typeof s === 'string' ? s.trim() : String(s?.name || '').trim();
        const isStretch = typeof s === 'object' && s?.is_stretch ? 1 : 0;
        if (sName) ins.run(uid('s'), rosterId, sName, isStretch);
      }
      return sendJson(res, 201, getRosterWithStudents(rosterId));
    }

    const rosterStudentsMatch = pathname.match(/^\/api\/rosters\/([^/]+)\/students$/);
    if (rosterStudentsMatch && method === 'POST') {
      const rosterId = rosterStudentsMatch[1];
      const body = await readBody(req);
      const names = Array.isArray(body.names) ? body.names : [body.name];
      const ins = db.prepare('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, 0)');
      for (const raw of names) {
        const n = String(raw || '').trim();
        if (n) ins.run(uid('s'), rosterId, n);
      }
      return sendJson(res, 200, getRosterWithStudents(rosterId));
    }

    const studentMatch = pathname.match(/^\/api\/students\/([^/]+)$/);
    if (studentMatch && method === 'PATCH') {
      const studentId = studentMatch[1];
      const body = await readBody(req);
      if (typeof body.is_stretch === 'boolean') {
        db.prepare('UPDATE students SET is_stretch = ? WHERE id = ?').run(body.is_stretch ? 1 : 0, studentId);
      }
      if (typeof body.name === 'string' && body.name.trim()) {
        db.prepare('UPDATE students SET name = ? WHERE id = ?').run(body.name.trim(), studentId);
      }
      const student = db.prepare('SELECT * FROM students WHERE id = ?').get(studentId);
      // Broadcast any active sessions using this roster
      if (student) {
        const activeCodes = db
          .prepare("SELECT code FROM sessions WHERE roster_id = ? AND status = 'active'")
          .all(student.roster_id);
        for (const row of activeCodes) broadcastSession(row.code);
      }
      return sendJson(res, 200, { ...student, is_stretch: Boolean(student?.is_stretch) });
    }

    if (studentMatch && method === 'DELETE') {
      const studentId = studentMatch[1];
      db.prepare('DELETE FROM students WHERE id = ?').run(studentId);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/activities' && method === 'POST') {
      const body = await readBody(req);
      const title = String(body.title || '').trim();
      const department = String(body.department || 'General').trim();
      const teacher_id = String(body.teacher_id || 't_patel');
      const is_shared = body.is_shared === false ? 0 : 1;
      const timer_seconds = Math.max(30, Number(body.timer_seconds || 300));
      const questions = Array.isArray(body.questions) ? body.questions : [];
      if (!title || questions.length === 0) {
        return sendJson(res, 400, { error: 'Title and at least one question are required' });
      }

      const actId = uid('act');
      db.prepare(
        'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(actId, teacher_id, title, department, is_shared, timer_seconds);

      const insQ = db.prepare(
        'INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      questions.forEach((q, idx) => {
        const type = ['mcq', 'open', 'directed', 'stretch'].includes(q.type) ? q.type : 'open';
        const opts = type === 'mcq' && Array.isArray(q.options) ? q.options.filter(Boolean) : null;
        const correct =
          type === 'mcq' && q.correct_option !== null && q.correct_option !== undefined && q.correct_option !== ''
            ? Number(q.correct_option)
            : null;
        insQ.run(
          uid('q'),
          actId,
          idx + 1,
          type,
          String(q.prompt || '').trim(),
          opts ? JSON.stringify(opts) : null,
          correct
        );
      });
      return sendJson(res, 201, getActivityWithQuestions(actId));
    }

    const dupMatch = pathname.match(/^\/api\/activities\/([^/]+)\/duplicate$/);
    if (dupMatch && method === 'POST') {
      const source = getActivityWithQuestions(dupMatch[1]);
      if (!source) return sendJson(res, 404, { error: 'Activity not found' });
      const body = await readBody(req);
      const teacherId = String(body.teacher_id || source.teacher_id);
      const newId = uid('act');
      db.prepare(
        'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, 0, ?)'
      ).run(newId, teacherId, `${source.title} (Copy)`, source.department, source.timer_seconds);
      const insQ = db.prepare(
        'INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      for (const q of source.questions) {
        insQ.run(uid('q'), newId, q.position, q.type, q.prompt, q.options_json, q.correct_option);
      }
      return sendJson(res, 201, getActivityWithQuestions(newId));
    }

    if (pathname === '/api/sessions' && method === 'POST') {
      const body = await readBody(req);
      const activity = getActivityWithQuestions(body.activity_id);
      const roster = getRosterWithStudents(body.roster_id);
      if (!activity || !roster) {
        return sendJson(res, 400, { error: 'Valid activity_id and roster_id required' });
      }
      const code = generateRoomCode();
      const firstQ = activity.questions.find((q) => q.type !== 'stretch') || activity.questions[0];
      db.prepare(`
        INSERT INTO sessions (
          code, activity_id, roster_id, teacher_id, status,
          active_question_id, stretch_enabled, directed_student_ids_json,
          reveal_mode, anonymise_board, show_correct_mcq, board_theme,
          timer_remaining, timer_running, timer_updated_at
        ) VALUES (?, ?, ?, ?, 'active', ?, 1, '[]', 'hidden', 1, 0, 'light', ?, 0, ?)
      `).run(
        code,
        activity.id,
        roster.id,
        String(body.teacher_id || activity.teacher_id),
        firstQ ? firstQ.id : null,
        activity.timer_seconds || 300,
        Date.now()
      );
      return sendJson(res, 201, getFullSessionState(code));
    }

    // SSE Stream: GET /api/sessions/:code/events
    const eventsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/events$/);
    if (eventsMatch && method === 'GET') {
      const code = eventsMatch[1].toUpperCase();
      const role = url.searchParams.get('role') || 'board';
      const studentId = url.searchParams.get('studentId') || null;
      const fullState = getFullSessionState(code);
      if (!fullState) return sendJson(res, 404, { error: 'Session not found' });

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const client = { res, role, studentId };
      if (!sseClients.has(code)) sseClients.set(code, new Set());
      sseClients.get(code).add(client);

      const initial = filterStateForRole(fullState, role, studentId);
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
      const full = getFullSessionState(code);
      if (!full) return sendJson(res, 404, { error: 'Session not found' });
      return sendJson(res, 200, filterStateForRole(full, role, studentId));
    }

    const controlMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/control$/);
    if (controlMatch && method === 'PATCH') {
      const code = controlMatch[1].toUpperCase();
      const session = db.prepare('SELECT * FROM sessions WHERE code = ?').get(code);
      if (!session) return sendJson(res, 404, { error: 'Session not found' });
      const body = await readBody(req);

      let active_question_id = body.active_question_id ?? session.active_question_id;
      let reveal_mode = body.reveal_mode ?? session.reveal_mode;
      let show_correct_mcq =
        typeof body.show_correct_mcq === 'boolean' ? (body.show_correct_mcq ? 1 : 0) : session.show_correct_mcq;

      // Reset reveal safely to hidden when switching questions so unmoderated text never flashes on Board
      if (body.active_question_id && body.active_question_id !== session.active_question_id) {
        reveal_mode = 'hidden';
        show_correct_mcq = 0;
      }

      const stretch_enabled =
        typeof body.stretch_enabled === 'boolean' ? (body.stretch_enabled ? 1 : 0) : session.stretch_enabled;
      const anonymise_board =
        typeof body.anonymise_board === 'boolean' ? (body.anonymise_board ? 1 : 0) : session.anonymise_board;
      const directed_student_ids_json = Array.isArray(body.directed_student_ids)
        ? JSON.stringify(body.directed_student_ids)
        : session.directed_student_ids_json;
      const board_theme = ['light', 'dark', 'cream'].includes(body.board_theme)
        ? body.board_theme
        : session.board_theme;

      let timer_remaining = computeTimerRemaining(session);
      let timer_running = session.timer_running;
      let timer_updated_at = Date.now();

      if (body.timer_action === 'start') {
        timer_running = 1;
      } else if (body.timer_action === 'pause') {
        timer_running = 0;
      } else if (body.timer_action === 'reset') {
        const act = db.prepare('SELECT timer_seconds FROM activities WHERE id = ?').get(session.activity_id);
        timer_remaining = act?.timer_seconds || 300;
        timer_running = 0;
      } else if (body.timer_action === 'add60') {
        timer_remaining += 60;
      }

      db.prepare(`
        UPDATE sessions SET
          active_question_id = ?,
          stretch_enabled = ?,
          directed_student_ids_json = ?,
          reveal_mode = ?,
          anonymise_board = ?,
          show_correct_mcq = ?,
          board_theme = ?,
          timer_remaining = ?,
          timer_running = ?,
          timer_updated_at = ?
        WHERE code = ?
      `).run(
        active_question_id,
        stretch_enabled,
        directed_student_ids_json,
        reveal_mode,
        anonymise_board,
        show_correct_mcq,
        board_theme,
        timer_remaining,
        timer_running,
        timer_updated_at,
        code
      );

      broadcastSession(code);
      return sendJson(res, 200, getFullSessionState(code));
    }

    const modMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/responses\/([^/]+)$/);
    if (modMatch && method === 'PATCH') {
      const code = modMatch[1].toUpperCase();
      const respId = modMatch[2];
      const body = await readBody(req);
      const current = db.prepare('SELECT * FROM responses WHERE id = ? AND session_code = ?').get(respId, code);
      if (!current) return sendJson(res, 404, { error: 'Response not found' });

      const is_revealed =
        typeof body.is_revealed === 'boolean' ? (body.is_revealed ? 1 : 0) : current.is_revealed;
      const is_highlighted =
        typeof body.is_highlighted === 'boolean' ? (body.is_highlighted ? 1 : 0) : current.is_highlighted;
      const is_hidden =
        typeof body.is_hidden === 'boolean' ? (body.is_hidden ? 1 : 0) : current.is_hidden;

      db.prepare(
        'UPDATE responses SET is_revealed = ?, is_highlighted = ?, is_hidden = ? WHERE id = ?'
      ).run(is_revealed, is_highlighted, is_hidden, respId);

      // If teacher toggled reveal on a specific card while board was hidden, switch reveal_mode to 'selected'
      if (body.is_revealed === true) {
        const s = db.prepare('SELECT reveal_mode FROM sessions WHERE code = ?').get(code);
        if (s && s.reveal_mode === 'hidden') {
          db.prepare("UPDATE sessions SET reveal_mode = 'selected' WHERE code = ?").run(code);
        }
      }

      broadcastSession(code);
      return sendJson(res, 200, getFullSessionState(code));
    }

    const joinMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/join$/);
    if (joinMatch && method === 'POST') {
      const code = joinMatch[1].toUpperCase();
      const body = await readBody(req);
      const studentId = String(body.student_id || '');
      const clientToken = String(body.client_token || uid('tok'));
      const session = db.prepare('SELECT * FROM sessions WHERE code = ?').get(code);
      if (!session) return sendJson(res, 404, { error: 'Session not found' });

      const student = db
        .prepare('SELECT * FROM students WHERE id = ? AND roster_id = ?')
        .get(studentId, session.roster_id);
      if (!student) return sendJson(res, 404, { error: 'Student not in this class roster' });

      const existing = db
        .prepare('SELECT * FROM session_participants WHERE session_code = ? AND student_id = ?')
        .get(code, studentId);

      if (existing && existing.client_token !== clientToken && !body.force) {
        return sendJson(res, 409, {
          error: 'This name is already signed in on another device. Ask your teacher if you need it released.',
        });
      }

      if (!existing) {
        db.prepare(
          'INSERT INTO session_participants (session_code, student_id, client_token) VALUES (?, ?, ?)'
        ).run(code, studentId, clientToken);
      } else if (body.force) {
        db.prepare(
          'UPDATE session_participants SET client_token = ? WHERE session_code = ? AND student_id = ?'
        ).run(clientToken, code, studentId);
      }

      broadcastSession(code);
      return sendJson(res, 200, {
        ok: true,
        client_token: clientToken,
        state: filterStateForRole(getFullSessionState(code), 'student', studentId),
      });
    }

    const releaseMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/release-seat$/);
    if (releaseMatch && method === 'POST') {
      const code = releaseMatch[1].toUpperCase();
      const body = await readBody(req);
      db.prepare('DELETE FROM session_participants WHERE session_code = ? AND student_id = ?').run(
        code,
        String(body.student_id || '')
      );
      broadcastSession(code);
      return sendJson(res, 200, getFullSessionState(code));
    }

    const respondMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/respond$/);
    if (respondMatch && method === 'POST') {
      const code = respondMatch[1].toUpperCase();
      const body = await readBody(req);
      const studentId = String(body.student_id || '');
      const questionId = String(body.question_id || '');
      const answerText = body.answer_text !== undefined && body.answer_text !== null ? String(body.answer_text).trim() : null;
      const selectedOption =
        body.selected_option !== undefined && body.selected_option !== null ? Number(body.selected_option) : null;

      if (!studentId || !questionId) {
        return sendJson(res, 400, { error: 'student_id and question_id required' });
      }

      const existing = db
        .prepare('SELECT id FROM responses WHERE session_code = ? AND question_id = ? AND student_id = ?')
        .get(code, questionId, studentId);

      if (existing) {
        db.prepare(
          'UPDATE responses SET answer_text = ?, selected_option = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
        ).run(answerText, selectedOption, existing.id);
      } else {
        db.prepare(`
          INSERT INTO responses (id, session_code, question_id, student_id, answer_text, selected_option)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(uid('r'), code, questionId, studentId, answerText, selectedOption);
      }

      broadcastSession(code);
      return sendJson(res, 200, {
        ok: true,
        state: filterStateForRole(getFullSessionState(code), 'student', studentId),
      });
    }

    // --- PAGE ROUTES ---
    if (pathname === '/' || pathname === '/simulator') return serveStatic(res, 'index.html');
    if (pathname === '/teacher') return serveStatic(res, 'teacher.html');
    if (pathname === '/board' || pathname.startsWith('/board/')) return serveStatic(res, 'board.html');
    if (pathname === '/join' || pathname.startsWith('/join/')) return serveStatic(res, 'student.html');

    // Static assets
    const cleanPath = pathname.replace(/^\/+/, '');
    return serveStatic(res, cleanPath);
  } catch (err) {
    console.error('[server error]', err);
    return sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`College Starter Activities running at http://${HOST}:${PORT}`);
});
