import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = path.join(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'starters.db');

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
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
    reveal_mode TEXT NOT NULL DEFAULT 'hidden', -- hidden | selected | all
    anonymise_board INTEGER NOT NULL DEFAULT 1,
    show_correct_mcq INTEGER NOT NULL DEFAULT 0,
    board_theme TEXT NOT NULL DEFAULT 'light', -- light | dark | cream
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

export function uid(prefix = '') {
  return (prefix ? prefix + '_' : '') + crypto.randomBytes(6).toString('hex');
}

export function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += chars[crypto.randomInt(chars.length)];
    }
    const exists = db.prepare('SELECT 1 FROM sessions WHERE code = ?').get(code);
    if (!exists) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function seedIfEmpty() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM teachers').get().c;
  if (count > 0) return;

  const t1 = 't_patel';
  const t2 = 't_davies';
  const t3 = 't_evans';

  const insertTeacher = db.prepare('INSERT INTO teachers (id, name, department) VALUES (?, ?, ?)');
  insertTeacher.run(t1, 'Ms. Patel', 'Computing');
  insertTeacher.run(t2, 'Mr. Davies', 'Psychology');
  insertTeacher.run(t3, 'Dr. Evans', 'Biology');

  // Rosters
  const r1 = 'r_comp_y1';
  const r2 = 'r_psych_12b';
  const insertRoster = db.prepare('INSERT INTO rosters (id, teacher_id, name, department) VALUES (?, ?, ?, ?)');
  insertRoster.run(r1, t1, 'BTEC Computing Yr 1 (Group A)', 'Computing');
  insertRoster.run(r2, t2, 'A-Level Psychology 12B', 'Psychology');

  const insertStudent = db.prepare('INSERT INTO students (id, roster_id, name, is_stretch) VALUES (?, ?, ?, ?)');
  const compStudents = [
    ['s_maya', 'Maya Lin', 1],
    ['s_liam', 'Liam O\'Connor', 0],
    ['s_zara', 'Zara Ahmed', 1],
    ['s_noah', 'Noah Bennett', 0],
    ['s_chloe', 'Chloe Griffiths', 0],
    ['s_dev', 'Dev Sharma', 1],
    ['s_ollie', 'Ollie Turner', 0],
    ['s_hannah', 'Hannah Brooks', 0],
    ['s_sam', 'Samira Hassan', 0],
    ['s_jack', 'Jack Morrison', 0],
  ];
  for (const [id, name, stretch] of compStudents) {
    insertStudent.run(id, r1, name, stretch);
  }

  const psychStudents = [
    ['s_p1', 'Amelia Clarke', 1],
    ['s_p2', 'Benji Foster', 0],
    ['s_p3', 'Freya Patel', 1],
    ['s_p4', 'George Hall', 0],
    ['s_p5', 'Isla Reid', 0],
    ['s_p6', 'Kieran Walsh', 0],
  ];
  for (const [id, name, stretch] of psychStudents) {
    insertStudent.run(id, r2, name, stretch);
  }

  // Activities
  const a1 = 'act_net_sec';
  const a2 = 'act_psych_mem';
  const a3 = 'act_bio_cells';

  const insertActivity = db.prepare(
    'INSERT INTO activities (id, teacher_id, title, department, is_shared, timer_seconds) VALUES (?, ?, ?, ?, ?, ?)'
  );
  insertActivity.run(a1, t1, 'Network Security & Protocols Recall', 'Computing', 1, 300);
  insertActivity.run(a2, t2, 'Working Memory Model Check-In', 'Psychology', 1, 240);
  insertActivity.run(a3, t3, 'Cell Transport & Osmosis Starter', 'Biology', 1, 300);

  const insertQ = db.prepare(
    'INSERT INTO questions (id, activity_id, position, type, prompt, options_json, correct_option) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );

  // Activity 1 Questions (all 4 types!)
  insertQ.run(
    'q_net_1',
    a1,
    1,
    'mcq',
    'Which protocol encrypts web traffic between a student browser and a college web server?',
    JSON.stringify(['HTTP (Port 80)', 'HTTPS / TLS (Port 443)', 'FTP (Port 21)', 'DNS (Port 53)']),
    1
  );
  insertQ.run(
    'q_net_2',
    a1,
    2,
    'open',
    'In one sentence, explain why a college network separates Student Wi-Fi from Staff Ethernet.',
    null,
    null
  );
  insertQ.run(
    'q_net_3',
    a1,
    3,
    'directed',
    'Give one real-world example of a social engineering attack that could target college students.',
    null,
    null
  );
  insertQ.run(
    'q_net_4',
    a1,
    4,
    'stretch',
    'Stretch Challenge: Explain how a Man-in-the-Middle attack is prevented by TLS certificate chains on public Wi-Fi.',
    null,
    null
  );

  // Activity 2 Questions
  insertQ.run(
    'q_psy_1',
    a2,
    1,
    'mcq',
    'Which component of Baddeley & Hitch\'s Working Memory Model processes visual and spatial information?',
    JSON.stringify(['Central Executive', 'Phonological Loop', 'Visuo-Spatial Sketchpad', 'Episodic Buffer']),
    2
  );
  insertQ.run(
    'q_psy_2',
    a2,
    2,
    'open',
    'Name one piece of empirical evidence that supports the Working Memory Model over the Multi-Store Model.',
    null,
    null
  );
  insertQ.run(
    'q_psy_3',
    a2,
    3,
    'stretch',
    'Stretch Challenge: Evaluate a methodological limitation of case study evidence (such as KF) when supporting the WMM.',
    null,
    null
  );

  // Activity 3 Questions
  insertQ.run(
    'q_bio_1',
    a3,
    1,
    'mcq',
    'What happens to a red blood cell placed in a strongly hypotonic (pure water) solution?',
    JSON.stringify(['It shrinks (crenation)', 'It stays the same size', 'It swells and bursts (lysis)', 'It undergoes active transport']),
    2
  );
  insertQ.run(
    'q_bio_2',
    a3,
    2,
    'open',
    'State the key difference between facilitated diffusion and active transport across a cell membrane.',
    null,
    null
  );

  // Pre-seed a live DEMO session so the user can test immediately!
  const now = Date.now();
  db.prepare(`
    INSERT INTO sessions (
      code, activity_id, roster_id, teacher_id, status,
      active_question_id, stretch_enabled, directed_student_ids_json,
      reveal_mode, anonymise_board, show_correct_mcq, board_theme,
      timer_remaining, timer_running, timer_updated_at
    ) VALUES (?, ?, ?, ?, 'active', ?, 1, ?, 'hidden', 1, 0, 'light', 300, 0, ?)
  `).run('DEMO', a1, r1, t1, 'q_net_1', JSON.stringify(['s_liam', 's_noah']), now);

  // Pre-seed a few realistic student responses in DEMO so the Teacher Console looks alive right away
  const insertPart = db.prepare(
    'INSERT INTO session_participants (session_code, student_id, client_token) VALUES (?, ?, ?)'
  );
  insertPart.run('DEMO', 's_noah', 'seed_noah');
  insertPart.run('DEMO', 's_chloe', 'seed_chloe');
  insertPart.run('DEMO', 's_dev', 'seed_dev');

  const insertResp = db.prepare(`
    INSERT INTO responses (id, session_code, question_id, student_id, answer_text, selected_option, is_revealed)
    VALUES (?, 'DEMO', ?, ?, ?, ?, 0)
  `);
  insertResp.run(uid('r'), 'q_net_1', 's_noah', null, 1);
  insertResp.run(uid('r'), 'q_net_1', 's_chloe', null, 1);
  insertResp.run(uid('r'), 'q_net_1', 's_dev', null, 0);
  insertResp.run(
    uid('r'),
    'q_net_2',
    's_noah',
    'So if a student phone has malware, it cannot reach staff admin servers or student records.',
    null
  );
  insertResp.run(
    uid('r'),
    'q_net_2',
    's_chloe',
    'To keep traffic separate for security and stop students slowing down staff systems.',
    null
  );
  insertResp.run(
    uid('r'),
    'q_net_4',
    's_dev',
    'The browser verifies the server certificate against trusted CAs, so an attacker cannot forge the public key without triggering a warning.',
    null
  );
}

seedIfEmpty();

export function getActivityWithQuestions(activityId) {
  const activity = db.prepare(`
    SELECT a.*, t.name AS teacher_name
    FROM activities a
    JOIN teachers t ON t.id = a.teacher_id
    WHERE a.id = ?
  `).get(activityId);
  if (!activity) return null;
  const questions = db
    .prepare('SELECT * FROM questions WHERE activity_id = ? ORDER BY position ASC')
    .all(activityId)
    .map((q) => ({
      ...q,
      options: q.options_json ? JSON.parse(q.options_json) : [],
    }));
  return { ...activity, questions };
}

export function getRosterWithStudents(rosterId) {
  const roster = db.prepare('SELECT * FROM rosters WHERE id = ?').get(rosterId);
  if (!roster) return null;
  const students = db
    .prepare('SELECT * FROM students WHERE roster_id = ? ORDER BY name ASC')
    .all(rosterId)
    .map((s) => ({ ...s, is_stretch: Boolean(s.is_stretch) }));
  return { ...roster, students };
}

export function computeTimerRemaining(session) {
  if (!session.timer_running) return Math.max(0, session.timer_remaining);
  const elapsed = Math.floor((Date.now() - session.timer_updated_at) / 1000);
  return Math.max(0, session.timer_remaining - elapsed);
}

export function getFullSessionState(code) {
  const session = db.prepare('SELECT * FROM sessions WHERE code = ?').get(code.toUpperCase());
  if (!session) return null;

  const activity = getActivityWithQuestions(session.activity_id);
  const roster = getRosterWithStudents(session.roster_id);
  const participants = db
    .prepare('SELECT student_id, joined_at FROM session_participants WHERE session_code = ?')
    .all(session.code);
  const responses = db
    .prepare(`
      SELECT r.*, s.name AS student_name, s.is_stretch AS student_is_stretch
      FROM responses r
      JOIN students s ON s.id = r.student_id
      WHERE r.session_code = ?
      ORDER BY r.updated_at DESC
    `)
    .all(session.code)
    .map((r) => ({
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
    timer_remaining: computeTimerRemaining(session),
    timer_running: Boolean(session.timer_running),
    activity,
    roster,
    joined_student_ids: participants.map((p) => p.student_id),
    responses,
  };
}
