import { computeTimerRemaining } from './starter-session.mjs';

function randomHex(byteLen) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomInt(max) {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] % max;
}

function parseJsonObject(text) {
  try {
    const v = JSON.parse(text || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export function uid(prefix = '') {
  return (prefix ? prefix + '_' : '') + randomHex(6);
}

export function normalizeHowToAnswer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const successCriteria = Array.isArray(raw.successCriteria)
    ? raw.successCriteria.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const steps = Array.isArray(raw.steps)
    ? raw.steps
        .map((s) => {
          if (!s || typeof s !== 'object') return null;
          const label = String(s.label || '').trim();
          const text = String(s.text || '').trim();
          const keywords = Array.isArray(s.keywords)
            ? s.keywords.map((k) => String(k || '').trim()).filter(Boolean)
            : typeof s.keywords === 'string'
              ? s.keywords.split(',').map((k) => k.trim()).filter(Boolean)
              : [];
          if (!label && !text && keywords.length === 0) return null;
          return { label, text, keywords };
        })
        .filter(Boolean)
    : [];
  const rawComp = raw.comparison && typeof raw.comparison === 'object' ? raw.comparison : {};
  const altResponse = String(rawComp.altResponse || '').trim();
  const compType = rawComp.type === 'spot-the-error' ? 'spot-the-error' : 'strong-vs-weak';
  const annotations = Array.isArray(rawComp.annotations)
    ? rawComp.annotations
        .map((a) => {
          if (!a || typeof a !== 'object') return null;
          const quote = String(a.quote || '').trim();
          const critique = String(a.critique || '').trim();
          if (!quote && !critique) return null;
          const target = a.target === 'model' ? 'model' : 'alt';
          const status = ['met', 'missed', 'error'].includes(a.status)
            ? a.status
            : target === 'model'
              ? 'met'
              : compType === 'spot-the-error'
                ? 'error'
                : 'missed';
          const criterionIndex =
            Number.isInteger(a.criterionIndex) && a.criterionIndex >= 0 ? a.criterionIndex : null;
          return { target, quote, critique, status, criterionIndex };
        })
        .filter(Boolean)
    : [];
  const enabled = Boolean(rawComp.enabled && altResponse);
  if (successCriteria.length === 0 && steps.length === 0 && !enabled) return null;
  return {
    successCriteria,
    steps,
    comparison: {
      enabled,
      type: compType,
      altResponse,
      annotations,
    },
  };
}

/**
 * Unified SQLite store for both Cloudflare Durable Object `ctx.storage.sql`
 * and Node.js `node:sqlite` (via the thin `{ exec(sql, ...params) => { toArray() } }` adapter in `db.mjs`).
 */
export function createSqliteStore(sql, { seed = true, now = () => Date.now(), close = () => {} } = {}) {
  function run(query, ...params) {
    sql.exec(query, ...params);
  }

  function get(query, ...params) {
    const rows = sql.exec(query, ...params).toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  function all(query, ...params) {
    return sql.exec(query, ...params).toArray();
  }

  const schemaStatements = [
    `CREATE TABLE IF NOT EXISTS teachers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      department TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS rosters (
      id TEXT PRIMARY KEY,
      teacher_id TEXT NOT NULL,
      name TEXT NOT NULL,
      department TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'Level 3 / BTEC',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (teacher_id) REFERENCES teachers(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS students (
      id TEXT PRIMARY KEY,
      roster_id TEXT NOT NULL,
      name TEXT NOT NULL,
      is_stretch INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (roster_id) REFERENCES rosters(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS activities (
      id TEXT PRIMARY KEY,
      teacher_id TEXT NOT NULL,
      title TEXT NOT NULL,
      department TEXT NOT NULL,
      is_shared INTEGER NOT NULL DEFAULT 1,
      timer_seconds INTEGER NOT NULL DEFAULT 300,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (teacher_id) REFERENCES teachers(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('mcq', 'open', 'directed', 'stretch', 'deconstruct')),
      prompt TEXT NOT NULL,
      options_json TEXT,
      correct_option INTEGER,
      answer_guide TEXT NOT NULL DEFAULT '',
      model_answer TEXT NOT NULL DEFAULT '',
      exemplars_json TEXT NOT NULL DEFAULT '{}',
      how_to_answer_json TEXT NOT NULL DEFAULT '{}',
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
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
      deconstruct_board_tiers_json TEXT NOT NULL DEFAULT '[]',
      deconstruct_student_tier TEXT NOT NULL DEFAULT '',
      deconstruct_show_labels INTEGER NOT NULL DEFAULT 0,
      scaffold_mode TEXT NOT NULL DEFAULT 'l0',
      scaffold_revealed_steps_json TEXT NOT NULL DEFAULT '[]',
      scaffold_highlight_keywords INTEGER NOT NULL DEFAULT 0,
      scaffold_highlight_criteria INTEGER NOT NULL DEFAULT 0,
      scaffold_show_criteria INTEGER NOT NULL DEFAULT 0,
      scaffold_swap_ab INTEGER NOT NULL DEFAULT 0,
      board_theme TEXT NOT NULL DEFAULT 'light',
      qr_expanded INTEGER NOT NULL DEFAULT 0,
      custom_join_url TEXT NOT NULL DEFAULT '',
      spotlight_response_id TEXT NOT NULL DEFAULT '',
      photo_view_json TEXT NOT NULL DEFAULT '{}',
      timer_remaining INTEGER NOT NULL DEFAULT 300,
      timer_running INTEGER NOT NULL DEFAULT 0,
      timer_updated_at INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (activity_id) REFERENCES activities(id),
      FOREIGN KEY (roster_id) REFERENCES rosters(id),
      FOREIGN KEY (teacher_id) REFERENCES teachers(id)
    )`,
    `CREATE TABLE IF NOT EXISTS session_participants (
      session_code TEXT NOT NULL,
      student_id TEXT NOT NULL,
      client_token TEXT NOT NULL,
      joined_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (session_code, student_id),
      FOREIGN KEY (session_code) REFERENCES sessions(code) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS responses (
      id TEXT PRIMARY KEY,
      session_code TEXT NOT NULL,
      question_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      answer_text TEXT,
      initial_answer_text TEXT,
      reflection_text TEXT NOT NULL DEFAULT '',
      photo_data_url TEXT NOT NULL DEFAULT '',
      initial_photo_data_url TEXT NOT NULL DEFAULT '',
      photo_transcript TEXT NOT NULL DEFAULT '',
      initial_photo_transcript TEXT NOT NULL DEFAULT '',
      selected_option INTEGER,
      is_revealed INTEGER NOT NULL DEFAULT 0,
      is_highlighted INTEGER NOT NULL DEFAULT 0,
      is_hidden INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (session_code, question_id, student_id),
      FOREIGN KEY (session_code) REFERENCES sessions(code) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
    )`,
  ];

  for (const stmt of schemaStatements) {
    run(stmt);
  }
  for (const mig of [
    "ALTER TABLE sessions ADD COLUMN qr_expanded INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sessions ADD COLUMN custom_join_url TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sessions ADD COLUMN spotlight_response_id TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sessions ADD COLUMN photo_view_json TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE rosters ADD COLUMN level TEXT NOT NULL DEFAULT 'Level 3 / BTEC'",
    "ALTER TABLE questions ADD COLUMN answer_guide TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE questions ADD COLUMN model_answer TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE questions ADD COLUMN exemplars_json TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE questions ADD COLUMN how_to_answer_json TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE sessions ADD COLUMN show_answer_guide INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sessions ADD COLUMN show_model_answer INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sessions ADD COLUMN deconstruct_board_tiers_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE sessions ADD COLUMN deconstruct_student_tier TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sessions ADD COLUMN deconstruct_show_labels INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sessions ADD COLUMN scaffold_mode TEXT NOT NULL DEFAULT 'l0'",
    "ALTER TABLE sessions ADD COLUMN scaffold_revealed_steps_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE sessions ADD COLUMN scaffold_highlight_keywords INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sessions ADD COLUMN scaffold_highlight_criteria INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sessions ADD COLUMN scaffold_show_criteria INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sessions ADD COLUMN scaffold_swap_ab INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE responses ADD COLUMN initial_answer_text TEXT",
    "ALTER TABLE responses ADD COLUMN reflection_text TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE responses ADD COLUMN photo_data_url TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE responses ADD COLUMN initial_photo_data_url TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE responses ADD COLUMN photo_transcript TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE responses ADD COLUMN initial_photo_transcript TEXT NOT NULL DEFAULT ''",
  ]) {
    try { run(mig); } catch { /* column already exists */ }
  }

  // Safely upgrade legacy questions table CHECK constraint to include 'deconstruct'
  const qSchema = get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'questions'");
  if (qSchema?.sql && !qSchema.sql.includes("'deconstruct'")) {
    try { run('PRAGMA foreign_keys = OFF'); } catch { /* ignore */ }
    run(`CREATE TABLE questions_v2 (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('mcq', 'open', 'directed', 'stretch', 'deconstruct')),
      prompt TEXT NOT NULL,
      options_json TEXT,
      correct_option INTEGER,
      answer_guide TEXT NOT NULL DEFAULT '',
      model_answer TEXT NOT NULL DEFAULT '',
      exemplars_json TEXT NOT NULL DEFAULT '{}',
      how_to_answer_json TEXT NOT NULL DEFAULT '{}',
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE
    )`);
    run(`INSERT INTO questions_v2 (id, activity_id, position, type, prompt, options_json, correct_option, answer_guide, model_answer, exemplars_json, how_to_answer_json)
      SELECT id, activity_id, position, type, prompt, options_json, correct_option, answer_guide, model_answer, exemplars_json, how_to_answer_json FROM questions`);
    run('DROP TABLE questions');
    run('ALTER TABLE questions_v2 RENAME TO questions');
    try { run('PRAGMA foreign_keys = ON'); } catch { /* ignore */ }
  }

  function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 20; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) code += chars[randomInt(chars.length)];
      if (!get('SELECT 1 AS found FROM sessions WHERE code = ?', code)) return code;
    }
    return randomHex(3).toUpperCase();
  }

  function seedIfEmpty() {
    const countRow = get('SELECT COUNT(*) AS c FROM teachers');
    if (countRow && Number(countRow.c) > 0) return;

    run('INSERT INTO teachers (id, name, department) VALUES (?, ?, ?)', 't_default', 'Teacher', 'General');

    run(
      'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)',
      'act_net_sec', 't_default', 'Network Security & Protocols Recall', 'Computing', 1, 300
    );
    run(
      'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)',
      'act_psych_mem', 't_default', 'Working Memory Model Check-In', 'Psychology', 1, 240
    );
    run(
      'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)',
      'act_bio_cells', 't_default', 'Cell Transport & Osmosis Starter', 'Biology', 1, 300
    );

    const insertQ = (...args) =>
      run('INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)', ...args);

    insertQ('q_net_1', 'act_net_sec', 1, 'mcq', 'Which protocol encrypts web traffic between a student browser and a college web server?', JSON.stringify(['HTTP (Port 80)', 'HTTPS / TLS (Port 443)', 'FTP (Port 21)', 'DNS (Port 53)']), 1);
    insertQ('q_net_2', 'act_net_sec', 2, 'open', 'In one sentence, explain why a college network separates Student Wi-Fi from Staff Ethernet.', null, null);
    insertQ('q_net_3', 'act_net_sec', 3, 'directed', 'Give one real-world example of a social engineering attack that could target college students.', null, null);
    insertQ('q_net_4', 'act_net_sec', 4, 'stretch', 'Stretch Challenge: Explain how a Man-in-the-Middle attack is prevented by TLS certificate chains on public Wi-Fi.', null, null);

    insertQ('q_psy_1', 'act_psych_mem', 1, 'mcq', "Which component of Baddeley & Hitch's Working Memory Model processes visual and spatial information?", JSON.stringify(['Central Executive', 'Phonological Loop', 'Visuo-Spatial Sketchpad', 'Episodic Buffer']), 2);
    insertQ('q_psy_2', 'act_psych_mem', 2, 'open', 'Name one piece of empirical evidence that supports the Working Memory Model over the Multi-Store Model.', null, null);
    insertQ('q_psy_3', 'act_psych_mem', 3, 'stretch', 'Stretch Challenge: Evaluate a methodological limitation of case study evidence (such as KF) when supporting the WMM.', null, null);

    insertQ('q_bio_1', 'act_bio_cells', 1, 'mcq', 'What happens to a red blood cell placed in a strongly hypotonic (pure water) solution?', JSON.stringify(['It shrinks (crenation)', 'It stays the same size', 'It swells and bursts (lysis)', 'It undergoes active transport']), 2);
    insertQ('q_bio_2', 'act_bio_cells', 2, 'open', 'State the key difference between facilitated diffusion and active transport across a cell membrane.', null, null);
  }

  function cleanupLegacyDemoSeed() {
    const hasLegacy = get("SELECT 1 AS found FROM teachers WHERE id IN ('t_patel', 't_davies', 't_evans')");
    const hasDemoSession = get("SELECT 1 AS found FROM sessions WHERE code = 'DEMO'");
    if (!hasLegacy && !hasDemoSession) return;

    run("INSERT OR IGNORE INTO teachers (id, name, department) VALUES ('t_default', 'Teacher', 'General')");
    run("UPDATE activities SET teacher_id = 't_default' WHERE teacher_id IN ('t_patel', 't_davies', 't_evans')");
    run("UPDATE rosters SET teacher_id = 't_default' WHERE teacher_id IN ('t_patel', 't_davies', 't_evans')");
    run("UPDATE sessions SET teacher_id = 't_default' WHERE teacher_id IN ('t_patel', 't_davies', 't_evans')");

    run("DELETE FROM responses WHERE session_code = 'DEMO'");
    run("DELETE FROM session_participants WHERE session_code = 'DEMO'");
    run("DELETE FROM sessions WHERE code = 'DEMO'");

    run("DELETE FROM responses WHERE student_id IN (SELECT id FROM students WHERE roster_id IN ('r_comp_y1', 'r_psych_12b'))");
    run("DELETE FROM session_participants WHERE student_id IN (SELECT id FROM students WHERE roster_id IN ('r_comp_y1', 'r_psych_12b'))");
    run("DELETE FROM students WHERE roster_id IN ('r_comp_y1', 'r_psych_12b')");
    run("DELETE FROM sessions WHERE roster_id IN ('r_comp_y1', 'r_psych_12b')");
    run("DELETE FROM rosters WHERE id IN ('r_comp_y1', 'r_psych_12b')");
    run("DELETE FROM teachers WHERE id IN ('t_patel', 't_davies', 't_evans')");
    run("DELETE FROM students WHERE id NOT IN (SELECT student_id FROM session_participants)");
  }

  if (seed) seedIfEmpty();
  cleanupLegacyDemoSeed();

  function getActivityWithQuestions(activityId) {
    const activity = get(
      `SELECT a.*, t.name AS teacher_name
       FROM activities a JOIN teachers t ON t.id = a.teacher_id
       WHERE a.id = ?`,
      activityId
    );
    if (!activity) return null;
    const questions = all('SELECT * FROM questions WHERE activity_id = ? ORDER BY position ASC', activityId).map((q) => {
      let parsedEx = {};
      try { parsedEx = q.exemplars_json ? JSON.parse(q.exemplars_json) : {}; } catch { parsedEx = {}; }
      let parsedHta = null;
      try { parsedHta = q.how_to_answer_json ? JSON.parse(q.how_to_answer_json) : null; } catch { parsedHta = null; }
      return {
        ...q,
        options: q.options_json ? JSON.parse(q.options_json) : [],
        exemplars: {
          poor: String(parsedEx.poor || ''),
          good: String(parsedEx.good || ''),
          excellent: String(parsedEx.excellent || ''),
        },
        how_to_answer: normalizeHowToAnswer(parsedHta),
      };
    });
    return { ...activity, questions };
  }

  function getRosterWithStudents(rosterId) {
    const roster = get('SELECT * FROM rosters WHERE id = ?', rosterId);
    if (!roster) return null;
    const students = all('SELECT * FROM students WHERE roster_id = ? ORDER BY name ASC', rosterId).map((s) => ({
      ...s,
      is_stretch: Boolean(s.is_stretch),
    }));
    return { ...roster, students };
  }

  function getFullSessionState(code, currentNow = now()) {
    const session = get('SELECT * FROM sessions WHERE code = ?', code.toUpperCase());
    if (!session) return null;
    const activity = getActivityWithQuestions(session.activity_id);
    const roster = getRosterWithStudents(session.roster_id);
    const participants = all('SELECT student_id, joined_at FROM session_participants WHERE session_code = ?', session.code);
    const responses = all(
      `SELECT r.*, s.name AS student_name, s.is_stretch AS student_is_stretch
       FROM responses r JOIN students s ON s.id = r.student_id
       WHERE r.session_code = ? ORDER BY r.updated_at DESC`,
      session.code
    ).map((r) => ({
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
      deconstruct_board_tiers: JSON.parse(session.deconstruct_board_tiers_json || '[]'),
      deconstruct_student_tier: session.deconstruct_student_tier || '',
      deconstruct_show_labels: Boolean(session.deconstruct_show_labels),
      scaffold_mode: session.scaffold_mode || 'l0',
      scaffold_revealed_steps: JSON.parse(session.scaffold_revealed_steps_json || '[]'),
      scaffold_highlight_keywords: Boolean(session.scaffold_highlight_keywords),
      scaffold_highlight_criteria: Boolean(session.scaffold_highlight_criteria),
      scaffold_show_criteria: Boolean(session.scaffold_show_criteria),
      scaffold_swap_ab: Boolean(session.scaffold_swap_ab),
      board_theme: session.board_theme,
      qr_expanded: Boolean(session.qr_expanded),
      custom_join_url: session.custom_join_url || '',
      spotlight_response_id: session.spotlight_response_id || '',
      photo_views: parseJsonObject(session.photo_view_json),
      timer_remaining: computeTimerRemaining(session, currentNow),
      timer_running: Boolean(session.timer_running),
      activity,
      roster,
      joined_student_ids: participants.map((p) => p.student_id),
      responses,
    };
  }

  return {
    close,
    getBootstrapData() {
      const teachers = all('SELECT * FROM teachers ORDER BY name ASC');
      const rosters = all('SELECT id FROM rosters ORDER BY created_at DESC').map((r) => getRosterWithStudents(r.id));
      const activities = all('SELECT id FROM activities ORDER BY created_at DESC').map((a) => getActivityWithQuestions(a.id));
      const sessions = all(
        `SELECT s.code, s.status, s.created_at, a.title AS activity_title, r.name AS roster_name, t.name AS teacher_name
         FROM sessions s
         JOIN activities a ON a.id = s.activity_id
         JOIN rosters r ON r.id = s.roster_id
         JOIN teachers t ON t.id = s.teacher_id
         WHERE s.status = 'active'
         ORDER BY s.created_at DESC`
      );
      return { teachers, rosters, activities, sessions };
    },
    createTeacher(name, department) {
      const id = uid('t');
      run('INSERT INTO teachers (id, name, department) VALUES (?, ?, ?)', id, name, department);
      return { id, name, department };
    },
    createRoster({ teacher_id, name, department, level = 'Level 3 / BTEC', students = [] }) {
      const rosterId = uid('r');
      run(
        'INSERT INTO rosters (id, teacher_id, name, department, level) VALUES (?, ?, ?, ?, ?)',
        rosterId, teacher_id, name, department, level
      );
      for (const s of students) {
        const sName = typeof s === 'string' ? s.trim() : String(s?.name || '').trim();
        const isStretch = typeof s === 'object' && s?.is_stretch ? 1 : 0;
        if (sName) run('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, ?)', uid('s'), rosterId, sName, isStretch);
      }
      return getRosterWithStudents(rosterId);
    },
    deleteRoster(rosterId) {
      run('DELETE FROM responses WHERE session_code IN (SELECT code FROM sessions WHERE roster_id = ?)', rosterId);
      run('DELETE FROM session_participants WHERE session_code IN (SELECT code FROM sessions WHERE roster_id = ?)', rosterId);
      run('DELETE FROM sessions WHERE roster_id = ?', rosterId);
      run('DELETE FROM responses WHERE student_id IN (SELECT id FROM students WHERE roster_id = ?)', rosterId);
      run('DELETE FROM session_participants WHERE student_id IN (SELECT id FROM students WHERE roster_id = ?)', rosterId);
      run('DELETE FROM students WHERE roster_id = ?', rosterId);
      run('DELETE FROM rosters WHERE id = ?', rosterId);
    },
    findOrCreateStudentInRoster(rosterId, studentName) {
      const clean = String(studentName || '').trim();
      if (!clean) return null;
      const existing = get('SELECT * FROM students WHERE roster_id = ? AND LOWER(TRIM(name)) = LOWER(?)', rosterId, clean);
      if (existing) return { ...existing, is_stretch: Boolean(existing.is_stretch) };
      const id = uid('s');
      run('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, 0)', id, rosterId, clean);
      return { id, roster_id: rosterId, name: clean, is_stretch: false };
    },
    addStudentsToRoster(rosterId, names) {
      for (const raw of names) {
        const n = String(raw || '').trim();
        if (n) run('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, 0)', uid('s'), rosterId, n);
      }
      return getRosterWithStudents(rosterId);
    },
    updateStudent(studentId, { is_stretch, name }) {
      if (typeof is_stretch === 'boolean') {
        run('UPDATE students SET is_stretch = ? WHERE id = ?', is_stretch ? 1 : 0, studentId);
      }
      if (typeof name === 'string' && name.trim()) {
        run('UPDATE students SET name = ? WHERE id = ?', name.trim(), studentId);
      }
      const student = get('SELECT * FROM students WHERE id = ?', studentId);
      if (!student) return null;
      const activeCodes = all("SELECT code FROM sessions WHERE roster_id = ? AND status = 'active'", student.roster_id).map((r) => r.code);
      return { student: { ...student, is_stretch: Boolean(student.is_stretch) }, activeCodes };
    },
    deleteStudent(studentId) {
      run('DELETE FROM responses WHERE student_id = ?', studentId);
      run('DELETE FROM session_participants WHERE student_id = ?', studentId);
      run('DELETE FROM students WHERE id = ?', studentId);
    },
    createActivity({ teacher_id, title, department, is_shared, timer_seconds, questions }) {
      const actId = uid('act');
      run(
        'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)',
        actId, teacher_id, title, department, is_shared ? 1 : 0, timer_seconds
      );
      questions.forEach((q, idx) => {
        const type = ['mcq', 'open', 'directed', 'stretch', 'deconstruct'].includes(q.type) ? q.type : 'open';
        const opts = type === 'mcq' && Array.isArray(q.options) ? q.options.filter(Boolean) : null;
        const correct = type === 'mcq' && q.correct_option !== null && q.correct_option !== undefined && q.correct_option !== '' ? Number(q.correct_option) : null;
        const guide = String(q.answer_guide || q.answerGuide || (typeof q.howToAnswer === 'string' ? q.howToAnswer : '') || '').trim();
        const rawHta = (q.how_to_answer && typeof q.how_to_answer === 'object')
          ? q.how_to_answer
          : (q.howToAnswer && typeof q.howToAnswer === 'object' ? q.howToAnswer : null);
        const hta = type === 'mcq' ? null : normalizeHowToAnswer(rawHta);
        const rawEx = q.exemplars && typeof q.exemplars === 'object' ? q.exemplars : {};
        const ex =
          type === 'deconstruct' || type === 'open'
            ? {
                poor: String(rawEx.poor || '').trim(),
                good: String(rawEx.good || '').trim(),
                excellent: String(rawEx.excellent || '').trim(),
              }
            : {};
        const derivedFromSteps = hta && hta.steps.length > 0 ? hta.steps.map((s) => s.text).filter(Boolean).join(' ') : '';
        const model = String(q.model_answer || q.modelAnswer || ex.excellent || derivedFromSteps || '').trim();
        run(
          'INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option, answer_guide, model_answer, exemplars_json, how_to_answer_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          uid('q'), actId, idx + 1, type, String(q.prompt || '').trim(), opts ? JSON.stringify(opts) : null, correct, guide, model, JSON.stringify(ex), JSON.stringify(hta || {})
        );
      });
      return getActivityWithQuestions(actId);
    },
    deleteActivity(activityId) {
      run('DELETE FROM responses WHERE session_code IN (SELECT code FROM sessions WHERE activity_id = ?)', activityId);
      run('DELETE FROM session_participants WHERE session_code IN (SELECT code FROM sessions WHERE activity_id = ?)', activityId);
      run('DELETE FROM sessions WHERE activity_id = ?', activityId);
      run('DELETE FROM responses WHERE question_id IN (SELECT id FROM questions WHERE activity_id = ?)', activityId);
      run('DELETE FROM questions WHERE activity_id = ?', activityId);
      run('DELETE FROM activities WHERE id = ?', activityId);
    },
    duplicateActivity(sourceId, teacherId) {
      const source = getActivityWithQuestions(sourceId);
      if (!source) return null;
      const newId = uid('act');
      run(
        'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, 0, ?)',
        newId, teacherId || source.teacher_id, `${source.title} (Copy)`, source.department, source.timer_seconds
      );
      for (const q of source.questions) {
        run(
          'INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option, answer_guide, model_answer, exemplars_json, how_to_answer_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          uid('q'), newId, q.position, q.type, q.prompt, q.options_json, q.correct_option, q.answer_guide || '', q.model_answer || '', q.exemplars_json || '{}', q.how_to_answer_json || '{}'
        );
      }
      return getActivityWithQuestions(newId);
    },
    getActivityWithQuestions,
    getRosterWithStudents,
    getFullSessionState,
    getRawSession: (code) => get('SELECT * FROM sessions WHERE code = ?', code),
    getActivityTimerSeconds: (activityId) => get('SELECT timer_seconds FROM activities WHERE id = ?', activityId)?.timer_seconds,
    insertSession({ activity_id, roster_id, teacher_id, active_question_id, timer_remaining, now: ts }) {
      const code = generateRoomCode();
      run(
        `INSERT INTO sessions (
          code, activity_id, roster_id, teacher_id, status,
          active_question_id, stretch_enabled, directed_student_ids_json,
          reveal_mode, anonymise_board, show_correct_mcq, show_answer_guide, show_model_answer,
          deconstruct_board_tiers_json, deconstruct_student_tier, deconstruct_show_labels,
          scaffold_mode, scaffold_revealed_steps_json, scaffold_highlight_keywords, scaffold_highlight_criteria, scaffold_show_criteria, scaffold_swap_ab,
          board_theme, qr_expanded, custom_join_url,
          timer_remaining, timer_running, timer_updated_at
        ) VALUES (?, ?, ?, ?, 'active', ?, 1, '[]', 'hidden', 1, 0, 0, 0, '[]', '', 0, 'l0', '[]', 0, 0, 0, 0, 'light', 0, '', ?, 0, ?)`,
        code, activity_id, roster_id, teacher_id, active_question_id, timer_remaining, ts
      );
      return code;
    },
    updateSessionControl(code, fields) {
      run(
        `UPDATE sessions SET
          active_question_id = ?, stretch_enabled = ?, directed_student_ids_json = ?,
          reveal_mode = ?, anonymise_board = ?, show_correct_mcq = ?, show_answer_guide = ?, show_model_answer = ?,
          deconstruct_board_tiers_json = ?, deconstruct_student_tier = ?, deconstruct_show_labels = ?,
          scaffold_mode = ?, scaffold_revealed_steps_json = ?, scaffold_highlight_keywords = ?, scaffold_highlight_criteria = ?, scaffold_show_criteria = ?, scaffold_swap_ab = ?,
          board_theme = ?, qr_expanded = ?, custom_join_url = ?,
          spotlight_response_id = ?, photo_view_json = ?,
          timer_remaining = ?, timer_running = ?, timer_updated_at = ?
        WHERE code = ?`,
        fields.active_question_id, fields.stretch_enabled, fields.directed_student_ids_json,
        fields.reveal_mode, fields.anonymise_board, fields.show_correct_mcq, fields.show_answer_guide ? 1 : 0, fields.show_model_answer ? 1 : 0,
        fields.deconstruct_board_tiers_json ?? '[]', fields.deconstruct_student_tier ?? '', fields.deconstruct_show_labels ? 1 : 0,
        fields.scaffold_mode ?? 'l0', fields.scaffold_revealed_steps_json ?? '[]', fields.scaffold_highlight_keywords ? 1 : 0, fields.scaffold_highlight_criteria ? 1 : 0, fields.scaffold_show_criteria ? 1 : 0, fields.scaffold_swap_ab ? 1 : 0,
        fields.board_theme, fields.qr_expanded, fields.custom_join_url,
        fields.spotlight_response_id ?? '', fields.photo_view_json ?? '{}',
        fields.timer_remaining, fields.timer_running, fields.timer_updated_at, code
      );
    },
    updateResponseModeration(code, respId, patch) {
      const current = get('SELECT * FROM responses WHERE id = ? AND session_code = ?', respId, code);
      if (!current) return false;
      const is_revealed = typeof patch.is_revealed === 'boolean' ? (patch.is_revealed ? 1 : 0) : current.is_revealed;
      const is_highlighted = typeof patch.is_highlighted === 'boolean' ? (patch.is_highlighted ? 1 : 0) : current.is_highlighted;
      const is_hidden = typeof patch.is_hidden === 'boolean' ? (patch.is_hidden ? 1 : 0) : current.is_hidden;
      run('UPDATE responses SET is_revealed = ?, is_highlighted = ?, is_hidden = ? WHERE id = ?', is_revealed, is_highlighted, is_hidden, respId);
      return true;
    },
    setSessionRevealMode(code, mode) {
      run('UPDATE sessions SET reveal_mode = ? WHERE code = ?', mode, code);
    },
    getStudentInRoster: (studentId, rosterId) => get('SELECT * FROM students WHERE id = ? AND roster_id = ?', studentId, rosterId),
    endSession(code) {
      const upper = String(code || '').toUpperCase();
      const session = get('SELECT * FROM sessions WHERE code = ?', upper);
      if (!session) return false;
      run('DELETE FROM responses WHERE session_code = ?', upper);
      run('DELETE FROM session_participants WHERE session_code = ?', upper);
      run('DELETE FROM sessions WHERE code = ?', upper);
      run('DELETE FROM students WHERE id NOT IN (SELECT student_id FROM session_participants)');
      return true;
    },
    getParticipant: (code, studentId) => get('SELECT * FROM session_participants WHERE session_code = ? AND student_id = ?', code, studentId),
    upsertParticipant(code, studentId, clientToken, force) {
      const token = String(clientToken || uid('tok'));
      const existing = get('SELECT 1 AS found FROM session_participants WHERE session_code = ? AND student_id = ?', code, studentId);
      if (!existing) {
        run('INSERT INTO session_participants (session_code, student_id, client_token) VALUES (?, ?, ?)', code, studentId, token);
      } else if (force) {
        run('UPDATE session_participants SET client_token = ? WHERE session_code = ? AND student_id = ?', token, code, studentId);
      }
      return token;
    },
    deleteParticipant: (code, studentId) => run('DELETE FROM session_participants WHERE session_code = ? AND student_id = ?', code, studentId),
    getResponse: (code, studentId, questionId) =>
      get(
        'SELECT id, answer_text, initial_answer_text, selected_option, reflection_text, photo_data_url, initial_photo_data_url FROM responses WHERE session_code = ? AND question_id = ? AND student_id = ?',
        code, questionId, studentId
      ),
    saveResponse({
      id,
      session_code,
      question_id,
      student_id,
      answer_text,
      initial_answer_text,
      selected_option,
      reflection_text,
      photo_data_url,
      initial_photo_data_url,
    }) {
      if (id) {
        run(
          'UPDATE responses SET answer_text = ?, initial_answer_text = ?, selected_option = ?, reflection_text = ?, photo_data_url = ?, initial_photo_data_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          answer_text, initial_answer_text, selected_option, reflection_text, photo_data_url, initial_photo_data_url, id
        );
      } else {
        run(
          'INSERT INTO responses (id, session_code, question_id, student_id, answer_text, initial_answer_text, selected_option, reflection_text, photo_data_url, initial_photo_data_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          uid('r'), session_code, question_id, student_id, answer_text, initial_answer_text, selected_option, reflection_text, photo_data_url, initial_photo_data_url
        );
      }
    },
    updateResponseTranscript(sessionCode, responseId, { initial_photo_transcript, photo_transcript }) {
      const sets = [];
      const vals = [];
      if (initial_photo_transcript !== undefined) {
        sets.push('initial_photo_transcript = ?');
        vals.push(String(initial_photo_transcript || ''));
      }
      if (photo_transcript !== undefined) {
        sets.push('photo_transcript = ?');
        vals.push(String(photo_transcript || ''));
      }
      if (!sets.length) return;
      vals.push(responseId, sessionCode);
      run(`UPDATE responses SET ${sets.join(', ')} WHERE id = ? AND session_code = ?`, ...vals);
    },
  };
}
