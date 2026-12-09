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

test('createDoStore seeds default data and works with createStarterSession', () => {
  const sql = makeMockDoSql();
  try {
    const store = createDoStore(sql, { now: () => 1_700_000_000_000 });
    const session = createStarterSession(store, () => 1_700_000_000_000);

    const boot = store.getBootstrapData();
    assert.equal(boot.teachers.length, 3);
    assert.equal(boot.rosters.length, 2);
    assert.equal(boot.activities.length, 3);
    assert.ok(boot.sessions.some((s) => s.code === 'DEMO'));

    // Verify Stretch privacy invariant on DO store
    const maya = session.getState('DEMO', 'student', 's_maya');
    const liam = session.getState('DEMO', 'student', 's_liam');
    assert.ok(maya.stretch_question);
    assert.equal(liam.stretch_question, null);

    // Verify seat claim + response submission + moderation
    const claim = session.claimSeat('DEMO', { student_id: 's_liam' });
    assert.ok(claim.client_token);

    session.submitResponse('DEMO', {
      student_id: 's_liam',
      question_id: 'q_net_2',
      answer_text: 'Isolates untrusted student devices from staff VLANs.',
    });

    session.applyControl('DEMO', { active_question_id: 'q_net_2' });
    session.applyControl('DEMO', { reveal_mode: 'all' });
    const board = session.getState('DEMO', 'board');
    assert.ok(board.revealed_responses.some((r) => r.answer_text.includes('staff VLANs')));
  } finally {
    sql.close();
  }
});
