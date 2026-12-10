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

  const roster = store.createRoster({
    teacher_id: 't_default',
    name: 'Test Class',
    department: 'Computing',
    students: [
      { name: 'Student Stretch', is_stretch: true },
      { name: 'Student Standard', is_stretch: false },
      { name: 'Student Three', is_stretch: false },
    ],
  });
  const stretchStudent = roster.students.find((s) => s.is_stretch);
  const standardStudent = roster.students.find((s) => !s.is_stretch);
  const thirdStudent = roster.students.filter((s) => !s.is_stretch)[1];

  const created = session.createSession({
    activity_id: 'act_net_sec',
    roster_id: roster.id,
    teacher_id: 't_default',
  });
  const code = created.code;

  session.submitResponse(code, {
    student_id: standardStudent.id,
    question_id: 'q_net_2',
    answer_text: 'Isolates student traffic from staff servers.',
  });

  return { store, session, advance, code, stretchStudent, standardStudent, thirdStudent };
}

test('discreet Stretch Question is delivered ONLY to Stretch-flagged students', () => {
  const { session, store, code, stretchStudent, standardStudent } = setup();
  const stretchView = session.getState(code, 'student', stretchStudent.id);
  const stdView = session.getState(code, 'student', standardStudent.id);

  assert.ok(stretchView.stretch_question, 'Flagged student should receive Stretch Question');
  assert.equal(stdView.stretch_question, null, 'Standard student must not receive Stretch Question');

  session.applyControl(code, { stretch_enabled: false });
  const afterDisable = session.getState(code, 'student', stretchStudent.id);
  assert.equal(afterDisable.stretch_question, null);
  store.close();
});

test('switching active question resets Board reveal_mode to hidden and hides correct MCQ', () => {
  const { session, store, code } = setup();
  session.applyControl(code, { reveal_mode: 'all', show_correct_mcq: true });

  let board = session.getState(code, 'board');
  assert.equal(board.reveal_mode, 'all');
  assert.equal(board.show_correct_mcq, true);

  session.applyControl(code, { active_question_id: 'q_net_2' });
  board = session.getState(code, 'board');
  assert.equal(board.reveal_mode, 'hidden');
  assert.equal(board.show_correct_mcq, false);
  store.close();
});

test('revealing a single response promotes Board reveal_mode from hidden to selected', () => {
  const { session, store, code } = setup();
  session.applyControl(code, { active_question_id: 'q_net_2' });
  const teacher = session.getState(code, 'teacher');
  const openResp = teacher.responses.find((r) => r.question_id === 'q_net_2');
  assert.ok(openResp);

  session.moderateResponse(code, openResp.id, { is_revealed: true });
  const board = session.getState(code, 'board');
  assert.equal(board.reveal_mode, 'selected');
  assert.equal(board.revealed_responses.length, 1);
  assert.equal(board.revealed_responses[0].student_name, null, 'Board should anonymise by default');
  store.close();
});

test('seat claim prevents impersonation without force and allows teacher release', () => {
  const { session, store, code, thirdStudent } = setup();
  session.claimSeat(code, { student_id: thirdStudent.id, client_token: 'tok_a' });

  assert.throws(
    () => session.claimSeat(code, { student_id: thirdStudent.id, client_token: 'tok_b' }),
    (err) => err instanceof SessionError && err.status === 409
  );

  session.releaseSeat(code, thirdStudent.id);
  const reclaimed = session.claimSeat(code, { student_id: thirdStudent.id, client_token: 'tok_b' });
  assert.equal(reclaimed.client_token, 'tok_b');
  store.close();
});

test('timer advances deterministically with injected clock', () => {
  const { session, advance, store, code } = setup();
  session.applyControl(code, { timer_action: 'start' });
  advance(45_000);
  const board = session.getState(code, 'board');
  assert.equal(board.timer_remaining, 255);
  store.close();
});

test('qr_expanded and custom_join_url persist and project to board', () => {
  const { session, store, code } = setup();
  let board = session.getState(code, 'board');
  assert.equal(board.qr_expanded, false);
  assert.equal(board.custom_join_url, '');

  session.applyControl(code, {
    qr_expanded: true,
    custom_join_url: 'https://starters.college.ac.uk/',
  });
  board = session.getState(code, 'board');
  assert.equal(board.qr_expanded, true);
  assert.equal(board.custom_join_url, 'https://starters.college.ac.uk');

  session.applyControl(code, { qr_expanded: false, custom_join_url: '' });
  board = session.getState(code, 'board');
  assert.equal(board.qr_expanded, false);
  assert.equal(board.custom_join_url, '');
  store.close();
});

test('renderQrSvg produces valid SVG with 4-module quiet zone for join URLs', async () => {
  const { renderJoinQrSvg } = await import('../public/qr.js');
  const svg = renderJoinQrSvg('http://192.168.1.42:3000/join/ABCD', 340);
  assert.match(svg, /^<svg[^>]+width="340" height="340"/);
  assert.match(svg, /viewBox="0 0 37 37"/);
  assert.ok(svg.includes('<rect x="4" y="4" width="1" height="1"/>'), 'Top-left finder starts at quiet=4');
});

test('submitResponse preserves initial text, reflection, and 1st/2nd photo versioning and reverts on 2nd photo removal', () => {
  const { session, store, code, thirdStudent } = setup();
  try {
    const qId = 'q_net_2';
    const firstPhoto = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    const secondPhoto = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';

    // 1st text submission
    session.submitResponse(code, {
      student_id: thirdStudent.id,
      question_id: qId,
      answer_text: 'First draft answer',
    });

    // 2nd text submission preserves initial_answer_text
    const afterUpdate = session.submitResponse(code, {
      student_id: thirdStudent.id,
      question_id: qId,
      answer_text: 'Improved end-of-lesson answer',
    });
    assert.equal(afterUpdate.my_responses[qId].initial_answer_text, 'First draft answer');
    assert.equal(afterUpdate.my_responses[qId].answer_text, 'Improved end-of-lesson answer');

    // Reflection update preserves both text versions
    const afterReflection = session.submitResponse(code, {
      student_id: thirdStudent.id,
      question_id: qId,
      reflection_text: 'I learnt why VLANs isolate traffic.',
    });
    assert.equal(afterReflection.my_responses[qId].initial_answer_text, 'First draft answer');
    assert.equal(afterReflection.my_responses[qId].answer_text, 'Improved end-of-lesson answer');
    assert.equal(afterReflection.my_responses[qId].reflection_text, 'I learnt why VLANs isolate traffic.');

    // 1st photo sets both initial_photo_data_url and photo_data_url
    const afterPhoto1 = session.submitResponse(code, {
      student_id: thirdStudent.id,
      question_id: qId,
      photo_data_url: firstPhoto,
    });
    assert.equal(afterPhoto1.my_responses[qId].initial_photo_data_url, firstPhoto);
    assert.equal(afterPhoto1.my_responses[qId].photo_data_url, firstPhoto);
    assert.equal(afterPhoto1.my_responses[qId].reflection_text, 'I learnt why VLANs isolate traffic.');

    // 2nd photo preserves 1st photo in initial_photo_data_url
    const afterPhoto2 = session.submitResponse(code, {
      student_id: thirdStudent.id,
      question_id: qId,
      photo_data_url: secondPhoto,
    });
    assert.equal(afterPhoto2.my_responses[qId].initial_photo_data_url, firstPhoto);
    assert.equal(afterPhoto2.my_responses[qId].photo_data_url, secondPhoto);

    // Removing the 2nd photo reverts photo_data_url back to the 1st photo
    const afterRemove2 = session.submitResponse(code, {
      student_id: thirdStudent.id,
      question_id: qId,
      photo_data_url: '',
    });
    assert.equal(afterRemove2.my_responses[qId].initial_photo_data_url, firstPhoto);
    assert.equal(afterRemove2.my_responses[qId].photo_data_url, firstPhoto);

    // Removing the remaining 1st photo clears both photo fields
    const afterRemove1 = session.submitResponse(code, {
      student_id: thirdStudent.id,
      question_id: qId,
      photo_data_url: '',
    });
    assert.equal(afterRemove1.my_responses[qId].initial_photo_data_url, '');
    assert.equal(afterRemove1.my_responses[qId].photo_data_url, '');

    // Invalid photo format rejected
    assert.throws(
      () => session.submitResponse(code, { student_id: thirdStudent.id, question_id: qId, photo_data_url: 'javascript:alert(1)' }),
      /Invalid photo format/
    );
  } finally {
    store.close();
  }
});

