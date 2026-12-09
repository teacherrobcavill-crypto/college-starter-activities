import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { computeTimerRemaining } from './lib/starter-session.mjs';

export function uid(prefix = '') {
  return (prefix ? prefix + '_' : '') + crypto.randomBytes(6).toString('hex');
}

export function createSqliteStore(
  dbPath = path.join(process.cwd(), 'data', 'starters.db'),
  { seed = true, now = () => Date.now() } = {}
) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS teachers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      department TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS rosters (
      id TEXT PRIMARY KEY,
      teacher_id TEXT NOT NULL,
      name TEXT NOT NULL,
      department TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (teacher_id) REFERENCES teachers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS students (
      id TEXT PRIMARY KEY,
      roster_id TEXT NOT NULL,
      name TEXT NOT NULL,
      is_stretch INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (roster_id) REFERENCES rosters(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS activities (
      id TEXT PRIMARY KEY,
      teacher_id TEXT NOT NULL,
      title TEXT NOT NULL,
      department TEXT NOT NULL,
      is_shared INTEGER NOT NULL DEFAULT 1,
      timer_seconds INTEGER NOT NULL DEFAULT 300,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (teacher_id) REFERENCES teachers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('mcq', 'open', 'directed', 'stretch')),
      prompt TEXT NOT NULL,
      options_json TEXT,
      correct_option INTEGER,
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      code TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL,
      roster_id TEXT NOT NULL,
      teacher_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      active_question_id TEXT,
      stretch_enabled INTEGER NOT NULL DEFAULT 1,
      directed_student_ids_json TEXT NOT NULL DEFAULT '[]',
      reveal_mode TEXT NOT NULL DEFAULT 'hidden',
      anonymise_board INTEGER NOT NULL DEFAULT 1,
      show_correct_mcq INTEGER NOT NULL DEFAULT 0,
      board_theme TEXT NOT NULL DEFAULT 'light',
      qr_expanded INTEGER NOT NULL DEFAULT 0,
      custom_join_url TEXT NOT NULL DEFAULT '',
      timer_remaining INTEGER NOT NULL DEFAULT 300,
      timer_running INTEGER NOT NULL DEFAULT 0,
      timer_updated_at INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (activity_id) REFERENCES activities(id),
      FOREIGN KEY (roster_id) REFERENCES rosters(id),
      FOREIGN KEY (teacher_id) REFERENCES teachers(id)
    );

    CREATE TABLE IF NOT EXISTS session_participants (
      session_code TEXT NOT NULL,
      student_id TEXT NOT NULL,
      client_token TEXT NOT NULL,
      joined_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (session_code, student_id),
      FOREIGN KEY (session_code) REFERENCES sessions(code) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS responses (
      id TEXT PRIMARY KEY,
      session_code TEXT NOT NULL,
      question_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      answer_text TEXT,
      selected_option INTEGER,
      is_revealed INTEGER NOT NULL DEFAULT 0,
      is_highlighted INTEGER NOT NULL DEFAULT 0,
      is_hidden INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (session_code, question_id, student_id),
      FOREIGN KEY (session_code) REFERENCES sessions(code) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
    );
  `);

  for (const sql of [
    "ALTER TABLE sessions ADD COLUMN qr_expanded INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sessions ADD COLUMN custom_join_url TEXT NOT NULL DEFAULT ''",
  ]) {
    try { db.exec(sql); } catch { /* column already exists */ }
  }

  function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 20; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) code += chars[crypto.randomInt(chars.length)];
      if (!db.prepare('SELECT 1 FROM sessions WHERE code = ?').get(code)) return code;
    }
    return crypto.randomBytes(3).toString('hex').toUpperCase();
  }

  function seedIfEmpty() {
    if (db.prepare('SELECT COUNT(*) AS c FROM teachers').get().c > 0) return;

    const insertTeacher = db.prepare('INSERT INTO teachers (id, name, department) VALUES (?, ?, ?)');
    insertTeacher.run('t_patel', 'Ms. Patel', 'Computing');
    insertTeacher.run('t_davies', 'Mr. Davies', 'Psychology');
    insertTeacher.run('t_evans', 'Dr. Evans', 'Biology');

    const insertRoster = db.prepare('INSERT INTO rosters (id, teacher_id, name, department) VALUES (?, ?, ?, ?)');
    insertRoster.run('r_comp_y1', 't_patel', 'BTEC Computing Yr 1 (Group A)', 'Computing');
    insertRoster.run('r_psych_12b', 't_davies', 'A-Level Psychology 12B', 'Psychology');

    const insertStudent = db.prepare('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, ?)');
    for (const [id, name, stretch] of [
      ['s_maya', 'Maya Lin', 1],
      ['s_liam', "Liam O'Connor", 0],
      ['s_zara', 'Zara Ahmed', 1],
      ['s_noah', 'Noah Bennett', 0],
      ['s_chloe', 'Chloe Griffiths', 0],
      ['s_dev', 'Dev Sharma', 1],
      ['s_ollie', 'Ollie Turner', 0],
      ['s_hannah', 'Hannah Brooks', 0],
      ['s_sam', 'Samira Hassan', 0],
      ['s_jack', 'Jack Morrison', 0],
    ]) {
      insertStudent.run(id, 'r_comp_y1', name, stretch);
    }
    for (const [id, name, stretch] of [
      ['s_p1', 'Amelia Clarke', 1],
      ['s_p2', 'Benji Foster', 0],
      ['s_p3', 'Freya Patel', 1],
      ['s_p4', 'George Hall', 0],
      ['s_p5', 'Isla Reid', 0],
      ['s_p6', 'Kieran Walsh', 0],
    ]) {
      insertStudent.run(id, 'r_psych_12b', name, stretch);
    }

    const insertActivity = db.prepare(
      'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)'
    );
    insertActivity.run('act_net_sec', 't_patel', 'Network Security & Protocols Recall', 'Computing', 1, 300);
    insertActivity.run('act_psych_mem', 't_davies', 'Working Memory Model Check-In', 'Psychology', 1, 240);
    insertActivity.run('act_bio_cells', 't_evans', 'Cell Transport & Osmosis Starter', 'Biology', 1, 300);

    const insertQ = db.prepare(
      'INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    insertQ.run('q_net_1', 'act_net_sec', 1, 'mcq', 'Which protocol encrypts web traffic between a student browser and a college web server?', JSON.stringify(['HTTP (Port 80)', 'HTTPS / TLS (Port 443)', 'FTP (Port 21)', 'DNS (Port 53)']), 1);
    insertQ.run('q_net_2', 'act_net_sec', 2, 'open', 'In one sentence, explain why a college network separates Student Wi-Fi from Staff Ethernet.', null, null);
    insertQ.run('q_net_3', 'act_net_sec', 3, 'directed', 'Give one real-world example of a social engineering attack that could target college students.', null, null);
    insertQ.run('q_net_4', 'act_net_sec', 4, 'stretch', 'Stretch Challenge: Explain how a Man-in-the-Middle attack is prevented by TLS certificate chains on public Wi-Fi.', null, null);

    insertQ.run('q_psy_1', 'act_psych_mem', 1, 'mcq', "Which component of Baddeley & Hitch's Working Memory Model processes visual and spatial information?", JSON.stringify(['Central Executive', 'Phonological Loop', 'Visuo-Spatial Sketchpad', 'Episodic Buffer']), 2);
    insertQ.run('q_psy_2', 'act_psych_mem', 2, 'open', 'Name one piece of empirical evidence that supports the Working Memory Model over the Multi-Store Model.', null, null);
    insertQ.run('q_psy_3', 'act_psych_mem', 3, 'stretch', 'Stretch Challenge: Evaluate a methodological limitation of case study evidence (such as KF) when supporting the WMM.', null, null);

    insertQ.run('q_bio_1', 'act_bio_cells', 1, 'mcq', 'What happens to a red blood cell placed in a strongly hypotonic (pure water) solution?', JSON.stringify(['It shrinks (crenation)', 'It stays the same size', 'It swells and bursts (lysis)', 'It undergoes active transport']), 2);
    insertQ.run('q_bio_2', 'act_bio_cells', 2, 'open', 'State the key difference between facilitated diffusion and active transport across a cell membrane.', null, null);

    db.prepare(`
      INSERT INTO sessions (
        code, activity_id, roster_id, teacher_id, status,
        active_question_id, stretch_enabled, directed_student_ids_json,
        reveal_mode, anonymise_board, show_correct_mcq, board_theme,
        timer_remaining, timer_running, timer_updated_at
      ) VALUES ('DEMO', 'act_net_sec', 'r_comp_y1', 't_patel', 'active', 'q_net_1', 1, ?, 'hidden', 1, 0, 'light', 300, 0, ?)
    `).run(JSON.stringify(['s_liam', 's_noah']), now());

    const insertPart = db.prepare('INSERT INTO session_participants (session_code, student_id, client_token) VALUES (?, ?, ?)');
    insertPart.run('DEMO', 's_noah', 'seed_noah');
    insertPart.run('DEMO', 's_chloe', 'seed_chloe');
    insertPart.run('DEMO', 's_dev', 'seed_dev');

    const insertResp = db.prepare('INSERT INTO responses (id, session_code, question_id, student_id, answer_text, selected_option, is_revealed) VALUES (?, \'DEMO\', ?, ?, ?, ?, 0)');
    insertResp.run(uid('r'), 'q_net_1', 's_noah', null, 1);
    insertResp.run(uid('r'), 'q_net_1', 's_chloe', null, 1);
    insertResp.run(uid('r'), 'q_net_1', 's_dev', null, 0);
    insertResp.run(uid('r'), 'q_net_2', 's_noah', 'So if a student phone has malware, it cannot reach staff admin servers or student records.', null);
    insertResp.run(uid('r'), 'q_net_2', 's_chloe', 'To keep traffic separate for security and stop students slowing down staff systems.', null);
    insertResp.run(uid('r'), 'q_net_4', 's_dev', 'The browser verifies the server certificate against trusted CAs, so an attacker cannot forge the public key without triggering a warning.', null);
  }

  if (seed) seedIfEmpty();

  function getActivityWithQuestions(activityId) {
    const activity = db.prepare(`
      SELECT a.*, t.name AS teacher_name
      FROM activities a JOIN teachers t ON t.id = a.teacher_id
      WHERE a.id = ?
    `).get(activityId);
    if (!activity) return null;
    const questions = db.prepare('SELECT * FROM questions WHERE activity_id = ? ORDER BY position ASC').all(activityId).map((q) => ({
      ...q,
      options: q.options_json ? JSON.parse(q.options_json) : [],
    }));
    return { ...activity, questions };
  }

  function getRosterWithStudents(rosterId) {
    const roster = db.prepare('SELECT * FROM rosters WHERE id = ?').get(rosterId);
    if (!roster) return null;
    const students = db.prepare('SELECT * FROM students WHERE roster_id = ? ORDER BY name ASC').all(rosterId).map((s) => ({
      ...s,
      is_stretch: Boolean(s.is_stretch),
    }));
    return { ...roster, students };
  }

  function getFullSessionState(code, currentNow = now()) {
    const session = db.prepare('SELECT * FROM sessions WHERE code = ?').get(code.toUpperCase());
    if (!session) return null;
    const activity = getActivityWithQuestions(session.activity_id);
    const roster = getRosterWithStudents(session.roster_id);
    const participants = db.prepare('SELECT student_id, joined_at FROM session_participants WHERE session_code = ?').all(session.code);
    const responses = db.prepare(`
      SELECT r.*, s.name AS student_name, s.is_stretch AS student_is_stretch
      FROM responses r JOIN students s ON s.id = r.student_id
      WHERE r.session_code = ? ORDER BY r.updated_at DESC
    `).all(session.code).map((r) => ({
      ...r,
      is_revealed: Boolean(r.is_revealed),
      is_highlighted: Boolean(r.is_highlighted),
      is_hidden: Boolean(r.is_hidden),
      student_is_stretch: Boolean(r.student_is_stretch),
    }));

    return {
      code: session.code,
      status: session.status,
      active_question_id: session.active_question_id,
      stretch_enabled: Boolean(session.stretch_enabled),
      directed_student_ids: JSON.parse(session.directed_student_ids_json || '[]'),
      reveal_mode: session.reveal_mode,
      anonymise_board: Boolean(session.anonymise_board),
      show_correct_mcq: Boolean(session.show_correct_mcq),
      board_theme: session.board_theme,
      qr_expanded: Boolean(session.qr_expanded),
      custom_join_url: session.custom_join_url || '',
      timer_remaining: computeTimerRemaining(session, currentNow),
      timer_running: Boolean(session.timer_running),
      activity,
      roster,
      joined_student_ids: participants.map((p) => p.student_id),
      responses,
    };
  }

  return {
    close: () => db.close(),
    getBootstrapData() {
      const teachers = db.prepare('SELECT * FROM teachers ORDER BY name ASC').all();
      const rosters = db.prepare('SELECT id FROM rosters ORDER BY created_at DESC').all().map((r) => getRosterWithStudents(r.id));
      const activities = db.prepare('SELECT id FROM activities ORDER BY created_at DESC').all().map((a) => getActivityWithQuestions(a.id));
      const sessions = db.prepare(`
        SELECT s.code, s.status, s.created_at, a.title AS activity_title, r.name AS roster_name, t.name AS teacher_name
        FROM sessions s
        JOIN activities a ON a.id = s.activity_id
        JOIN rosters r ON r.id = s.roster_id
        JOIN teachers t ON t.id = s.teacher_id
        WHERE s.status = 'active'
        ORDER BY s.created_at DESC
      `).all();
      return { teachers, rosters, activities, sessions };
    },
    createTeacher(name, department) {
      const id = uid('t');
      db.prepare('INSERT INTO teachers (id, name, department) VALUES (?, ?, ?)').run(id, name, department);
      return { id, name, department };
    },
    createRoster({ teacher_id, name, department, students }) {
      const rosterId = uid('r');
      db.prepare('INSERT INTO rosters (id, teacher_id, name, department) VALUES (?, ?, ?, ?)').run(rosterId, teacher_id, name, department);
      const ins = db.prepare('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, ?)');
      for (const s of students) {
        const sName = typeof s === 'string' ? s.trim() : String(s?.name || '').trim();
        const isStretch = typeof s === 'object' && s?.is_stretch ? 1 : 0;
        if (sName) ins.run(uid('s'), rosterId, sName, isStretch);
      }
      return getRosterWithStudents(rosterId);
    },
    addStudentsToRoster(rosterId, names) {
      const ins = db.prepare('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, 0)');
      for (const raw of names) {
        const n = String(raw || '').trim();
        if (n) ins.run(uid('s'), rosterId, n);
      }
      return getRosterWithStudents(rosterId);
    },
    updateStudent(studentId, { is_stretch, name }) {
      if (typeof is_stretch === 'boolean') {
        db.prepare('UPDATE students SET is_stretch = ? WHERE id = ?').run(is_stretch ? 1 : 0, studentId);
      }
      if (typeof name === 'string' && name.trim()) {
        db.prepare('UPDATE students SET name = ? WHERE id = ?').run(name.trim(), studentId);
      }
      const student = db.prepare('SELECT * FROM students WHERE id = ?').get(studentId);
      if (!student) return null;
      const activeCodes = db.prepare("SELECT code FROM sessions WHERE roster_id = ? AND status = 'active'").all(student.roster_id).map((r) => r.code);
      return { student: { ...student, is_stretch: Boolean(student.is_stretch) }, activeCodes };
    },
    deleteStudent(studentId) {
      db.prepare('DELETE FROM students WHERE id = ?').run(studentId);
    },
    createActivity({ teacher_id, title, department, is_shared, timer_seconds, questions }) {
      const actId = uid('act');
      db.prepare('INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)').run(actId, teacher_id, title, department, is_shared ? 1 : 0, timer_seconds);
      const insQ = db.prepare('INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)');
      questions.forEach((q, idx) => {
        const type = ['mcq', 'open', 'directed', 'stretch'].includes(q.type) ? q.type : 'open';
        const opts = type === 'mcq' && Array.isArray(q.options) ? q.options.filter(Boolean) : null;
        const correct = type === 'mcq' && q.correct_option !== null && q.correct_option !== undefined && q.correct_option !== '' ? Number(q.correct_option) : null;
        insQ.run(uid('q'), actId, idx + 1, type, String(q.prompt || '').trim(), opts ? JSON.stringify(opts) : null, correct);
      });
      return getActivityWithQuestions(actId);
    },
    duplicateActivity(sourceId, teacherId) {
      const source = getActivityWithQuestions(sourceId);
      if (!source) return null;
      const newId = uid('act');
      db.prepare('INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, 0, ?)').run(newId, teacherId || source.teacher_id, `${source.title} (Copy)`, source.department, source.timer_seconds);
      const insQ = db.prepare('INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const q of source.questions) {
        insQ.run(uid('q'), newId, q.position, q.type, q.prompt, q.options_json, q.correct_option);
      }
      return getActivityWithQuestions(newId);
    },
    getActivityWithQuestions,
    getRosterWithStudents,
    getFullSessionState,
    getRawSession: (code) => db.prepare('SELECT * FROM sessions WHERE code = ?').get(code),
    getActivityTimerSeconds: (activityId) => db.prepare('SELECT timer_seconds FROM activities WHERE id = ?').get(activityId)?.timer_seconds,
    insertSession({ activity_id, roster_id, teacher_id, active_question_id, timer_remaining, now: ts }) {
      const code = generateRoomCode();
      db.prepare(`
        INSERT INTO sessions (
          code, activity_id, roster_id, teacher_id, status,
          active_question_id, stretch_enabled, directed_student_ids_json,
          reveal_mode, anonymise_board, show_correct_mcq, board_theme,
          qr_expanded, custom_join_url,
          timer_remaining, timer_running, timer_updated_at
        ) VALUES (?, ?, ?, ?, 'active', ?, 1, '[]', 'hidden', 1, 0, 'light', 0, '', ?, 0, ?)
      `).run(code, activity_id, roster_id, teacher_id, active_question_id, timer_remaining, ts);
      return code;
    },
    updateSessionControl(code, fields) {
      db.prepare(`
        UPDATE sessions SET
          active_question_id = ?, stretch_enabled = ?, directed_student_ids_json = ?,
          reveal_mode = ?, anonymise_board = ?, show_correct_mcq = ?, board_theme = ?,
          qr_expanded = ?, custom_join_url = ?,
          timer_remaining = ?, timer_running = ?, timer_updated_at = ?
        WHERE code = ?
      `).run(
        fields.active_question_id, fields.stretch_enabled, fields.directed_student_ids_json,
        fields.reveal_mode, fields.anonymise_board, fields.show_correct_mcq, fields.board_theme,
        fields.qr_expanded, fields.custom_join_url,
        fields.timer_remaining, fields.timer_running, fields.timer_updated_at, code
      );
    },
    updateResponseModeration(code, respId, patch) {
      const current = db.prepare('SELECT * FROM responses WHERE id = ? AND session_code = ?').get(respId, code);
      if (!current) return false;
      const is_revealed = typeof patch.is_revealed === 'boolean' ? (patch.is_revealed ? 1 : 0) : current.is_revealed;
      const is_highlighted = typeof patch.is_highlighted === 'boolean' ? (patch.is_highlighted ? 1 : 0) : current.is_highlighted;
      const is_hidden = typeof patch.is_hidden === 'boolean' ? (patch.is_hidden ? 1 : 0) : current.is_hidden;
      db.prepare('UPDATE responses SET is_revealed = ?, is_highlighted = ?, is_hidden = ? WHERE id = ?').run(is_revealed, is_highlighted, is_hidden, respId);
      return true;
    },
    setSessionRevealMode(code, mode) {
      db.prepare('UPDATE sessions SET reveal_mode = ? WHERE code = ?').run(mode, code);
    },
    getStudentInRoster: (studentId, rosterId) => db.prepare('SELECT * FROM students WHERE id = ? AND roster_id = ?').get(studentId, rosterId),
    getParticipant: (code, studentId) => db.prepare('SELECT * FROM session_participants WHERE session_code = ? AND student_id = ?').get(code, studentId),
    upsertParticipant(code, studentId, clientToken, force) {
      const token = String(clientToken || uid('tok'));
      const existing = db.prepare('SELECT 1 FROM session_participants WHERE session_code = ? AND student_id = ?').get(code, studentId);
      if (!existing) {
        db.prepare('INSERT INTO session_participants (session_code, student_id, client_token) VALUES (?, ?, ?)').run(code, studentId, token);
      } else if (force) {
        db.prepare('UPDATE session_participants SET client_token = ? WHERE session_code = ? AND student_id = ?').run(token, code, studentId);
      }
      return token;
    },
    deleteParticipant: (code, studentId) => db.prepare('DELETE FROM session_participants WHERE session_code = ? AND student_id = ?').run(code, studentId),
    upsertResponse(code, studentId, questionId, answerText, selectedOption) {
      const existing = db.prepare('SELECT id FROM responses WHERE session_code = ? AND question_id = ? AND student_id = ?').get(code, questionId, studentId);
      if (existing) {
        db.prepare('UPDATE responses SET answer_text = ?, selected_option = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(answerText, selectedOption, existing.id);
      } else {
        db.prepare('INSERT INTO responses (id, session_code, question_id, student_id, answer_text, selected_option) VALUES (?, ?, ?, ?, ?, ?)').run(uid('r'), code, questionId, studentId, answerText, selectedOption);
      }
    },
  };
}
