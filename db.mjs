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
      level TEXT NOT NULL DEFAULT 'Level 3 / BTEC',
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
      answer_guide TEXT NOT NULL DEFAULT '',
      model_answer TEXT NOT NULL DEFAULT '',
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
      show_answer_guide INTEGER NOT NULL DEFAULT 0,
      show_model_answer INTEGER NOT NULL DEFAULT 0,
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
      initial_answer_text TEXT,
      reflection_text TEXT NOT NULL DEFAULT '',
      photo_data_url TEXT NOT NULL DEFAULT '',
      initial_photo_data_url TEXT NOT NULL DEFAULT '',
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
    "ALTER TABLE rosters ADD COLUMN level TEXT NOT NULL DEFAULT 'Level 3 / BTEC'",
    "ALTER TABLE questions ADD COLUMN answer_guide TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE questions ADD COLUMN model_answer TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sessions ADD COLUMN show_answer_guide INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sessions ADD COLUMN show_model_answer INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE responses ADD COLUMN initial_answer_text TEXT",
    "ALTER TABLE responses ADD COLUMN reflection_text TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE responses ADD COLUMN photo_data_url TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE responses ADD COLUMN initial_photo_data_url TEXT NOT NULL DEFAULT ''",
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
    insertTeacher.run('t_default', 'Teacher', 'General');

    const insertActivity = db.prepare(
      'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)'
    );
    insertActivity.run('act_net_sec', 't_default', 'Network Security & Protocols Recall', 'Computing', 1, 300);
    insertActivity.run('act_psych_mem', 't_default', 'Working Memory Model Check-In', 'Psychology', 1, 240);
    insertActivity.run('act_bio_cells', 't_default', 'Cell Transport & Osmosis Starter', 'Biology', 1, 300);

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
      show_answer_guide: Boolean(session.show_answer_guide),
      show_model_answer: Boolean(session.show_model_answer),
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
    createRoster({ teacher_id, name, department, level = 'Level 3 / BTEC', students = [] }) {
      const rosterId = uid('r');
      db.prepare('INSERT INTO rosters (id, teacher_id, name, department, level) VALUES (?, ?, ?, ?, ?)').run(rosterId, teacher_id, name, department, level);
      const ins = db.prepare('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, ?)');
      for (const s of students) {
        const sName = typeof s === 'string' ? s.trim() : String(s?.name || '').trim();
        const isStretch = typeof s === 'object' && s?.is_stretch ? 1 : 0;
        if (sName) ins.run(uid('s'), rosterId, sName, isStretch);
      }
      return getRosterWithStudents(rosterId);
    },
    deleteRoster(rosterId) {
      db.prepare('DELETE FROM sessions WHERE roster_id = ?').run(rosterId);
      db.prepare('DELETE FROM rosters WHERE id = ?').run(rosterId);
    },
    findOrCreateStudentInRoster(rosterId, studentName) {
      const clean = String(studentName || '').trim();
      if (!clean) return null;
      const existing = db.prepare('SELECT * FROM students WHERE roster_id = ? AND LOWER(TRIM(name)) = LOWER(?)').get(rosterId, clean);
      if (existing) return { ...existing, is_stretch: Boolean(existing.is_stretch) };
      const id = uid('s');
      db.prepare('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, 0)').run(id, rosterId, clean);
      return { id, roster_id: rosterId, name: clean, is_stretch: false };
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
      const insQ = db.prepare('INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option, answer_guide, model_answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      questions.forEach((q, idx) => {
        const type = ['mcq', 'open', 'directed', 'stretch'].includes(q.type) ? q.type : 'open';
        const opts = type === 'mcq' && Array.isArray(q.options) ? q.options.filter(Boolean) : null;
        const correct = type === 'mcq' && q.correct_option !== null && q.correct_option !== undefined && q.correct_option !== '' ? Number(q.correct_option) : null;
        const guide = String(q.answer_guide || q.answerGuide || '').trim();
        const model = String(q.model_answer || q.modelAnswer || '').trim();
        insQ.run(uid('q'), actId, idx + 1, type, String(q.prompt || '').trim(), opts ? JSON.stringify(opts) : null, correct, guide, model);
      });
      return getActivityWithQuestions(actId);
    },
    deleteActivity(activityId) {
      db.prepare('DELETE FROM sessions WHERE activity_id = ?').run(activityId);
      db.prepare('DELETE FROM activities WHERE id = ?').run(activityId);
    },
    duplicateActivity(sourceId, teacherId) {
      const source = getActivityWithQuestions(sourceId);
      if (!source) return null;
      const newId = uid('act');
      db.prepare('INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, 0, ?)').run(newId, teacherId || source.teacher_id, `${source.title} (Copy)`, source.department, source.timer_seconds);
      const insQ = db.prepare('INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option, answer_guide, model_answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const q of source.questions) {
        insQ.run(uid('q'), newId, q.position, q.type, q.prompt, q.options_json, q.correct_option, q.answer_guide || '', q.model_answer || '');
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
          reveal_mode, anonymise_board, show_correct_mcq, show_answer_guide, show_model_answer, board_theme,
          qr_expanded, custom_join_url,
          timer_remaining, timer_running, timer_updated_at
        ) VALUES (?, ?, ?, ?, 'active', ?, 1, '[]', 'hidden', 1, 0, 0, 0, 'light', 0, '', ?, 0, ?)
      `).run(code, activity_id, roster_id, teacher_id, active_question_id, timer_remaining, ts);
      return code;
    },
    updateSessionControl(code, fields) {
      db.prepare(`
        UPDATE sessions SET
          active_question_id = ?, stretch_enabled = ?, directed_student_ids_json = ?,
          reveal_mode = ?, anonymise_board = ?, show_correct_mcq = ?, show_answer_guide = ?, show_model_answer = ?, board_theme = ?,
          qr_expanded = ?, custom_join_url = ?,
          timer_remaining = ?, timer_running = ?, timer_updated_at = ?
        WHERE code = ?
      `).run(
        fields.active_question_id, fields.stretch_enabled, fields.directed_student_ids_json,
        fields.reveal_mode, fields.anonymise_board, fields.show_correct_mcq, fields.show_answer_guide ? 1 : 0, fields.show_model_answer ? 1 : 0, fields.board_theme,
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
    endSession(code) {
      const upper = String(code || '').toUpperCase();
      const session = db.prepare('SELECT * FROM sessions WHERE code = ?').get(upper);
      if (!session) return false;
      db.prepare('DELETE FROM responses WHERE session_code = ?').run(upper);
      db.prepare('DELETE FROM session_participants WHERE session_code = ?').run(upper);
      db.prepare('DELETE FROM sessions WHERE code = ?').run(upper);
      db.prepare('DELETE FROM students WHERE id NOT IN (SELECT student_id FROM session_participants)').run();
      return true;
    },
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
    upsertResponse(code, studentId, questionId, answerText, selectedOption, reflectionText, photoDataUrl) {
      const existing = db.prepare('SELECT id, answer_text, initial_answer_text, selected_option, reflection_text, photo_data_url, initial_photo_data_url FROM responses WHERE session_code = ? AND question_id = ? AND student_id = ?').get(code, questionId, studentId);
      if (existing) {
        const preservedInitial =
          existing.initial_answer_text !== null && existing.initial_answer_text !== undefined
            ? existing.initial_answer_text
            : existing.answer_text;
        const nextAnswer = answerText !== undefined ? answerText : existing.answer_text;
        const nextOpt = selectedOption !== undefined ? selectedOption : existing.selected_option;
        const nextReflection = reflectionText !== undefined ? reflectionText : (existing.reflection_text || '');
        const existingFirstPhoto = existing.initial_photo_data_url || existing.photo_data_url || '';
        let nextInitialPhoto = existingFirstPhoto;
        let nextPhoto = existing.photo_data_url || '';
        if (photoDataUrl !== undefined) {
          if (photoDataUrl) {
            nextInitialPhoto = existingFirstPhoto || photoDataUrl;
            nextPhoto = photoDataUrl;
          } else if (existingFirstPhoto && existing.photo_data_url && existing.photo_data_url !== existingFirstPhoto) {
            nextInitialPhoto = existingFirstPhoto;
            nextPhoto = existingFirstPhoto;
          } else {
            nextInitialPhoto = '';
            nextPhoto = '';
          }
        }
        db.prepare('UPDATE responses SET answer_text = ?, initial_answer_text = ?, selected_option = ?, reflection_text = ?, photo_data_url = ?, initial_photo_data_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(nextAnswer, preservedInitial, nextOpt, nextReflection, nextPhoto, nextInitialPhoto, existing.id);
      } else {
        const cleanAnswer = answerText !== undefined ? answerText : null;
        const cleanOpt = selectedOption !== undefined ? selectedOption : null;
        const cleanReflection = reflectionText !== undefined ? reflectionText : '';
        const cleanPhoto = photoDataUrl !== undefined ? photoDataUrl : '';
        db.prepare('INSERT INTO responses (id, session_code, question_id, student_id, answer_text, initial_answer_text, selected_option, reflection_text, photo_data_url, initial_photo_data_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(uid('r'), code, questionId, studentId, cleanAnswer, cleanAnswer, cleanOpt, cleanReflection, cleanPhoto, cleanPhoto);
      }
    },
  };
}
