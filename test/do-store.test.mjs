import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createDoStore } from '../lib/do-store.mjs';
import { createStarterSession } from '../lib/starter-session.mjs';

function makeMockDoSql() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  return {
    close: () => db.close(),
    exec(query, ...params) {
      const trimmed = query.trim().toUpperCase();
      if (trimmed.startsWith('SELECT')) {
        const rows = db.prepare(query).all(...params);
        return { toArray: () => rows };
      }
      db.prepare(query).run(...params);
      return { toArray: () => [] };
    },
  };
}

test('createDoStore seeds clean defaults without demo names or sessions and works with createStarterSession', () => {
  const sql = makeMockDoSql();
  try {
    const store = createDoStore(sql, { now: () => 1_700_000_000_000 });
    const session = createStarterSession(store, () => 1_700_000_000_000);

    const boot = store.getBootstrapData();
    assert.equal(boot.teachers.length, 1);
    assert.equal(boot.teachers[0].name, 'Teacher');
    assert.equal(boot.rosters.length, 0);
    assert.equal(boot.activities.length, 3);
    assert.equal(boot.sessions.length, 0);

    const roster = store.createRoster({
      teacher_id: 't_default',
      name: 'Class 1',
      department: 'Computing',
      students: [
        { name: 'Student A', is_stretch: true },
        { name: 'Student B', is_stretch: false },
      ],
    });
    const stretchStudent = roster.students.find((s) => s.is_stretch);
    const stdStudent = roster.students.find((s) => !s.is_stretch);

    const created = session.createSession({
      activity_id: 'act_net_sec',
      roster_id: roster.id,
      teacher_id: 't_default',
    });

    const stretchView = session.getState(created.code, 'student', stretchStudent.id);
    const stdView = session.getState(created.code, 'student', stdStudent.id);
    assert.ok(stretchView.stretch_question);
    assert.equal(stdView.stretch_question, null);

    const claim = session.claimSeat(created.code, { student_id: stdStudent.id });
    assert.ok(claim.client_token);

    session.submitResponse(created.code, {
      student_id: stdStudent.id,
      question_id: 'q_net_2',
      answer_text: 'Isolates untrusted student devices from staff VLANs.',
    });

    session.applyControl(created.code, { active_question_id: 'q_net_2' });
    session.applyControl(created.code, { reveal_mode: 'all' });
    const board = session.getState(created.code, 'board');
    assert.ok(board.revealed_responses.some((r) => r.answer_text.includes('staff VLANs')));

    // Empty-shell class/subject + QR self-join by name + delete
    const shell = store.createRoster({
      teacher_id: 't_default',
      name: 'Group B',
      department: 'Music Production',
      level: 'Level 3 / BTEC',
      students: [],
    });
    assert.equal(shell.students.length, 0);
    assert.equal(shell.level, 'Level 3 / BTEC');

    const shellSession = session.createSession({
      activity_id: 'act_net_sec',
      roster_id: shell.id,
      teacher_id: 't_default',
    });
    const selfJoin = session.claimSeat(shellSession.code, { student_name: 'Jordan Lee' });
    assert.equal(selfJoin.state.me.name, 'Jordan Lee');

    session.submitResponse(shellSession.code, {
      student_id: selfJoin.state.me.id,
      question_id: 'q_net_1',
      selected_option: 1,
    });
    session.applyControl(shellSession.code, { reveal_mode: 'all' });
    const boardHiddenNames = session.getState(shellSession.code, 'board');
    assert.equal(boardHiddenNames.mcq_names_by_option, null);

    session.applyControl(shellSession.code, { anonymise_board: false });
    const boardShownNames = session.getState(shellSession.code, 'board');
    assert.deepEqual(boardShownNames.mcq_names_by_option[1], ['Jordan Lee']);

    session.endSession(shellSession.code);
    assert.equal(session.getState(shellSession.code, 'board'), null);
    assert.equal(store.getRosterWithStudents(shell.id).students.length, 0);

    store.deleteActivity('act_bio_cells');
    assert.equal(store.getActivityWithQuestions('act_bio_cells'), null);

    store.deleteRoster(shell.id);
    assert.equal(store.getRosterWithStudents(shell.id), null);
  } finally {
    sql.close();
  }
});
