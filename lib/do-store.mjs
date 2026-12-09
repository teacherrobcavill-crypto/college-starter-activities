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

export function uid(prefix = '') {
  return (prefix ? prefix + '_' : '') + randomHex(6);
}

/**
 * SQLite store adapter for Cloudflare Durable Object `ctx.storage.sql`
 * (and any compatible `{ exec(sql, ...params) => { toArray() } }` interface).
 */
export function createDoStore(sql, { seed = true, now = () => Date.now() } = {}) {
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
      type TEXT NOT NULL CHECK (type IN ('mcq', 'open', 'directed', 'stretch')),
      prompt TEXT NOT NULL,
      options_json TEXT,
      correct_option INTEGER,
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

    run('INSERT INTO teachers (id, name, department) VALUES (?, ?, ?)', 't_patel', 'Ms. Patel', 'Computing');
    run('INSERT INTO teachers (id, name, department) VALUES (?, ?, ?)', 't_davies', 'Mr. Davies', 'Psychology');
    run('INSERT INTO teachers (id, name, department) VALUES (?, ?, ?)', 't_evans', 'Dr. Evans', 'Biology');

    run('INSERT INTO rosters (id, teacher_id, name, department) VALUES (?, ?, ?, ?)', 'r_comp_y1', 't_patel', 'BTEC Computing Yr 1 (Group A)', 'Computing');
    run('INSERT INTO rosters (id, teacher_id, name, department) VALUES (?, ?, ?, ?)', 'r_psych_12b', 't_davies', 'A-Level Psychology 12B', 'Psychology');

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
      run('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, ?)', id, 'r_comp_y1', name, stretch);
    }
    for (const [id, name, stretch] of [
      ['s_p1', 'Amelia Clarke', 1],
      ['s_p2', 'Benji Foster', 0],
      ['s_p3', 'Freya Patel', 1],
      ['s_p4', 'George Hall', 0],
      ['s_p5', 'Isla Reid', 0],
      ['s_p6', 'Kieran Walsh', 0],
    ]) {
      run('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, ?)', id, 'r_psych_12b', name, stretch);
    }

    run(
      'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)',
      'act_net_sec', 't_patel', 'Network Security & Protocols Recall', 'Computing', 1, 300
    );
    run(
      'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)',
      'act_psych_mem', 't_davies', 'Working Memory Model Check-In', 'Psychology', 1, 240
    );
    run(
      'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)',
      'act_bio_cells', 't_evans', 'Cell Transport & Osmosis Starter', 'Biology', 1, 300
    );

    const insertQ = (id, actId, pos, type, prompt, opts, correct) => {
      run(
        'INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, actId, pos, type, prompt, opts, correct
      );
    };
    insertQ('q_net_1', 'act_net_sec', 1, 'mcq', 'Which protocol encrypts web traffic between a student browser and a college web server?', JSON.stringify(['HTTP (Port 80)', 'HTTPS / TLS (Port 443)', 'FTP (Port 21)', 'DNS (Port 53)']), 1);
    insertQ('q_net_2', 'act_net_sec', 2, 'open', 'In one sentence, explain why a college network separates Student Wi-Fi from Staff Ethernet.', null, null);
    insertQ('q_net_3', 'act_net_sec', 3, 'directed', 'Give one real-world example of a social engineering attack that could target college students.', null, null);
    insertQ('q_net_4', 'act_net_sec', 4, 'stretch', 'Stretch Challenge: Explain how a Man-in-the-Middle attack is prevented by TLS certificate chains on public Wi-Fi.', null, null);

    insertQ('q_psy_1', 'act_psych_mem', 1, 'mcq', "Which component of Baddeley & Hitch's Working Memory Model processes visual and spatial information?", JSON.stringify(['Central Executive', 'Phonological Loop', 'Visuo-Spatial Sketchpad', 'Episodic Buffer']), 2);
    insertQ('q_psy_2', 'act_psych_mem', 2, 'open', 'Name one piece of empirical evidence that supports the Working Memory Model over the Multi-Store Model.', null, null);
    insertQ('q_psy_3', 'act_psych_mem', 3, 'stretch', 'Stretch Challenge: Evaluate a methodological limitation of case study evidence (such as KF) when supporting the WMM.', null, null);

    insertQ('q_bio_1', 'act_bio_cells', 1, 'mcq', 'What happens to a red blood cell placed in a strongly hypotonic (pure water) solution?', JSON.stringify(['It shrinks (crenation)', 'It stays the same size', 'It swells and bursts (lysis)', 'It undergoes active transport']), 2);
    insertQ('q_bio_2', 'act_bio_cells', 2, 'open', 'State the key difference between facilitated diffusion and active transport across a cell membrane.', null, null);

    run(
      `INSERT INTO sessions (
        code, activity_id, roster_id, teacher_id, status,
        active_question_id, stretch_enabled, directed_student_ids_json,
        reveal_mode, anonymise_board, show_correct_mcq, board_theme,
        timer_remaining, timer_running, timer_updated_at
      ) VALUES ('DEMO', 'act_net_sec', 'r_comp_y1', 't_patel', 'active', 'q_net_1', 1, ?, 'hidden', 1, 0, 'light', 300, 0, ?)`,
      JSON.stringify(['s_liam', 's_noah']),
      now()
    );

    run('INSERT INTO session_participants (session_code, student_id, client_token) VALUES (?, ?, ?)', 'DEMO', 's_noah', 'seed_noah');
    run('INSERT INTO session_participants (session_code, student_id, client_token) VALUES (?, ?, ?)', 'DEMO', 's_chloe', 'seed_chloe');
    run('INSERT INTO session_participants (session_code, student_id, client_token) VALUES (?, ?, ?)', 'DEMO', 's_dev', 'seed_dev');

    const insertResp = (qId, sId, text, opt) => {
      run(
        "INSERT INTO responses (id, session_code, question_id, student_id, answer_text, selected_option, is_revealed) VALUES (?, 'DEMO', ?, ?, ?, ?, 0)",
        uid('r'), qId, sId, text, opt
      );
    };
    insertResp('q_net_1', 's_noah', null, 1);
    insertResp('q_net_1', 's_chloe', null, 1);
    insertResp('q_net_1', 's_dev', null, 0);
    insertResp('q_net_2', 's_noah', 'So if a student phone has malware, it cannot reach staff admin servers or student records.', null);
    insertResp('q_net_2', 's_chloe', 'To keep traffic separate for security and stop students slowing down staff systems.', null);
    insertResp('q_net_4', 's_dev', 'The browser verifies the server certificate against trusted CAs, so an attacker cannot forge the public key without triggering a warning.', null);
  }

  if (seed) seedIfEmpty();

  function getActivityWithQuestions(activityId) {
    const activity = get(
      `SELECT a.*, t.name AS teacher_name
       FROM activities a JOIN teachers t ON t.id = a.teacher_id
       WHERE a.id = ?`,
      activityId
    );
    if (!activity) return null;
    const questions = all('SELECT * FROM questions WHERE activity_id = ? ORDER BY position ASC', activityId).map((q) => ({
      ...q,
      options: q.options_json ? JSON.parse(q.options_json) : [],
    }));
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
    createRoster({ teacher_id, name, department, students }) {
      const rosterId = uid('r');
      run('INSERT INTO rosters (id, teacher_id, name, department) VALUES (?, ?, ?, ?)', rosterId, teacher_id, name, department);
      for (const s of students) {
        const sName = typeof s === 'string' ? s.trim() : String(s?.name || '').trim();
        const isStretch = typeof s === 'object' && s?.is_stretch ? 1 : 0;
        if (sName) run('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, ?)', uid('s'), rosterId, sName, isStretch);
      }
      return getRosterWithStudents(rosterId);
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
        const type = ['mcq', 'open', 'directed', 'stretch'].includes(q.type) ? q.type : 'open';
        const opts = type === 'mcq' && Array.isArray(q.options) ? q.options.filter(Boolean) : null;
        const correct = type === 'mcq' && q.correct_option !== null && q.correct_option !== undefined && q.correct_option !== '' ? Number(q.correct_option) : null;
        run(
          'INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)',
          uid('q'), actId, idx + 1, type, String(q.prompt || '').trim(), opts ? JSON.stringify(opts) : null, correct
        );
      });
      return getActivityWithQuestions(actId);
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
          'INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)',
          uid('q'), newId, q.position, q.type, q.prompt, q.options_json, q.correct_option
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
          reveal_mode, anonymise_board, show_correct_mcq, board_theme,
          qr_expanded, custom_join_url,
          timer_remaining, timer_running, timer_updated_at
        ) VALUES (?, ?, ?, ?, 'active', ?, 1, '[]', 'hidden', 1, 0, 'light', 0, '', ?, 0, ?)`,
        code, activity_id, roster_id, teacher_id, active_question_id, timer_remaining, ts
      );
      return code;
    },
    updateSessionControl(code, fields) {
      run(
        `UPDATE sessions SET
          active_question_id = ?, stretch_enabled = ?, directed_student_ids_json = ?,
          reveal_mode = ?, anonymise_board = ?, show_correct_mcq = ?, board_theme = ?,
          qr_expanded = ?, custom_join_url = ?,
          timer_remaining = ?, timer_running = ?, timer_updated_at = ?
        WHERE code = ?`,
        fields.active_question_id, fields.stretch_enabled, fields.directed_student_ids_json,
        fields.reveal_mode, fields.anonymise_board, fields.show_correct_mcq, fields.board_theme,
        fields.qr_expanded, fields.custom_join_url,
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
    upsertResponse(code, studentId, questionId, answerText, selectedOption) {
      const existing = get('SELECT id FROM responses WHERE session_code = ? AND question_id = ? AND student_id = ?', code, questionId, studentId);
      if (existing) {
        run('UPDATE responses SET answer_text = ?, selected_option = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', answerText, selectedOption, existing.id);
      } else {
        run(
          'INSERT INTO responses (id, session_code, question_id, student_id, answer_text, selected_option) VALUES (?, ?, ?, ?, ?, ?)',
          uid('r'), code, questionId, studentId, answerText, selectedOption
        );
      }
    },
  };
}
