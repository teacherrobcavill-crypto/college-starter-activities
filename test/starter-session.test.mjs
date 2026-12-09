import test from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteStore } from '../db.mjs';
import { createStarterSession, SessionError } from '../lib/starter-session.mjs';

function setup() {
  let now = 1_000_000;
  const clock = () => now;
  const advance = (ms) => { now += ms; };
  const store = createSqliteStore(':memory:', { seed: true, now: clock });
  const session = createStarterSession(store, clock);
  return { store, session, advance };
}

test('discreet Stretch Question is delivered ONLY to Stretch-flagged students', () => {
  const { session, store } = setup();
  const maya = session.getState('DEMO', 'student', 's_maya');
  const liam = session.getState('DEMO', 'student', 's_liam');

  assert.ok(maya.stretch_question, 'Maya (flagged) should receive Stretch Question');
  assert.equal(liam.stretch_question, null, 'Liam (standard) must not receive Stretch Question');

  // Disabling stretch hides it from Maya too
  session.applyControl('DEMO', { stretch_enabled: false });
  const mayaAfter = session.getState('DEMO', 'student', 's_maya');
  assert.equal(mayaAfter.stretch_question, null);
  store.close();
});

test('switching active question resets Board reveal_mode to hidden and hides correct MCQ', () => {
  const { session, store } = setup();
  session.applyControl('DEMO', { reveal_mode: 'all', show_correct_mcq: true });

  let board = session.getState('DEMO', 'board');
  assert.equal(board.reveal_mode, 'all');
  assert.equal(board.show_correct_mcq, true);

  session.applyControl('DEMO', { active_question_id: 'q_net_2' });
  board = session.getState('DEMO', 'board');
  assert.equal(board.reveal_mode, 'hidden');
  assert.equal(board.show_correct_mcq, false);
  store.close();
});

test('revealing a single response promotes Board reveal_mode from hidden to selected', () => {
  const { session, store } = setup();
  session.applyControl('DEMO', { active_question_id: 'q_net_2' });
  const teacher = session.getState('DEMO', 'teacher');
  const openResp = teacher.responses.find((r) => r.question_id === 'q_net_2');
  assert.ok(openResp);

  session.moderateResponse('DEMO', openResp.id, { is_revealed: true });
  const board = session.getState('DEMO', 'board');
  assert.equal(board.reveal_mode, 'selected');
  assert.equal(board.revealed_responses.length, 1);
  assert.equal(board.revealed_responses[0].student_name, null, 'Board should anonymise by default');
  store.close();
});

test('seat claim prevents impersonation without force and allows teacher release', () => {
  const { session, store } = setup();
  session.claimSeat('DEMO', { student_id: 's_ollie', client_token: 'tok_a' });

  assert.throws(
    () => session.claimSeat('DEMO', { student_id: 's_ollie', client_token: 'tok_b' }),
    (err) => err instanceof SessionError && err.status === 409
  );

  session.releaseSeat('DEMO', 's_ollie');
  const reclaimed = session.claimSeat('DEMO', { student_id: 's_ollie', client_token: 'tok_b' });
  assert.equal(reclaimed.client_token, 'tok_b');
  store.close();
});

test('timer advances deterministically with injected clock', () => {
  const { session, advance, store } = setup();
  session.applyControl('DEMO', { timer_action: 'start' });
  advance(45_000);
  const board = session.getState('DEMO', 'board');
  assert.equal(board.timer_remaining, 255);
  store.close();
});

test('qr_expanded and custom_join_url persist and project to board', () => {
  const { session, store } = setup();
  let board = session.getState('DEMO', 'board');
  assert.equal(board.qr_expanded, false);
  assert.equal(board.custom_join_url, '');

  session.applyControl('DEMO', {
    qr_expanded: true,
    custom_join_url: 'https://starters.college.ac.uk/',
  });
  board = session.getState('DEMO', 'board');
  assert.equal(board.qr_expanded, true);
  assert.equal(board.custom_join_url, 'https://starters.college.ac.uk');

  session.applyControl('DEMO', { qr_expanded: false, custom_join_url: '' });
  board = session.getState('DEMO', 'board');
  assert.equal(board.qr_expanded, false);
  assert.equal(board.custom_join_url, '');
  store.close();
});

test('renderQrSvg produces valid SVG with 4-module quiet zone for join URLs', async () => {
  const { renderJoinQrSvg } = await import('../public/qr.js');
  const svg = renderJoinQrSvg('http://192.168.1.42:3000/join/DEMO', 340);
  assert.match(svg, /^<svg[^>]+width="340" height="340"/);
  assert.match(svg, /viewBox="0 0 37 37"/); // Version 3 (29x29) + 2*4 quiet = 37
  assert.ok(svg.includes('<rect x="4" y="4" width="1" height="1"/>'), 'Top-left finder starts at quiet=4');
});
