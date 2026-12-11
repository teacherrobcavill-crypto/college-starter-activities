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

test('deconstruct question supports independent Board/Student exemplar controls, hidden tier labels, rewrite baseline, and reset on question switch', () => {
  const { store, session, standardStudent } = setup();
  try {
    const act = store.createActivity({
      title: 'Compression Deconstruct',
      department: 'Music Technology',
      teacher_id: 't_default',
      timer_seconds: 300,
      questions: [
        {
          type: 'deconstruct',
          prompt: 'Explain how attack time affects a snare drum transient.',
          answer_guide: 'Reference transient shaping and fast vs slow attack times.',
          exemplars: {
            poor: 'Attack makes the snare louder.',
            good: 'Fast attack reduces the peak, though it always sounds better.',
            excellent: 'A fast attack (1-5 ms) clamps the initial transient peak, while a slower attack (20-40 ms) lets the transient pass before gain reduction.',
          },
        },
        {
          type: 'open',
          prompt: 'Follow-up reflection question.',
        },
      ],
    });
    const roster = store.createRoster({
      teacher_id: 't_default',
      name: 'A-Level Music Tech',
      department: 'Music Technology',
      students: [{ name: 'Learner One', is_stretch: false }],
    });
    const learner = roster.students[0];
    const created = session.createSession({
      activity_id: act.id,
      roster_id: roster.id,
      teacher_id: 't_default',
    });
    const code = created.code;
    const q1 = act.questions[0];
    const q2 = act.questions[1];

    // Initially: Board has no exemplars shown, Student gets null (holding screen)
    let boardView = session.getState(code, 'board');
    let studentView = session.getState(code, 'student', learner.id);
    assert.deepEqual(boardView.active_question.exemplars, { poor: null, good: null, excellent: null });
    assert.equal(boardView.deconstruct_show_labels, false);
    assert.equal(studentView.deconstruct_exemplar, null);

    // Show Poor & Excellent on Board — Student still on holding screen
    session.applyControl(code, { deconstruct_board_tiers: ['poor', 'excellent'] });
    boardView = session.getState(code, 'board');
    studentView = session.getState(code, 'student', learner.id);
    assert.equal(boardView.active_question.exemplars.poor, q1.exemplars.poor);
    assert.equal(boardView.active_question.exemplars.good, null);
    assert.equal(boardView.active_question.exemplars.excellent, q1.exemplars.excellent);
    assert.equal(studentView.deconstruct_exemplar, null);

    // Send Poor exemplar to Students — tier_label hidden by default
    session.applyControl(code, { deconstruct_student_tier: 'poor' });
    studentView = session.getState(code, 'student', learner.id);
    assert.equal(studentView.deconstruct_exemplar.tier_key, 'poor');
    assert.equal(studentView.deconstruct_exemplar.tier_label, null);
    assert.match(studentView.deconstruct_exemplar.text, /makes the snare louder/);

    // Recall exemplar with empty string and with null — Student returns to holding state
    session.applyControl(code, { deconstruct_student_tier: '' });
    studentView = session.getState(code, 'student', learner.id);
    assert.equal(studentView.deconstruct_exemplar, null);

    session.applyControl(code, { deconstruct_student_tier: 'good' });
    studentView = session.getState(code, 'student', learner.id);
    assert.equal(studentView.deconstruct_exemplar.tier_key, 'good');

    session.applyControl(code, { deconstruct_student_tier: null });
    studentView = session.getState(code, 'student', learner.id);
    assert.equal(studentView.deconstruct_exemplar, null);

    // Re-send Poor exemplar for remaining assertions
    session.applyControl(code, { deconstruct_student_tier: 'poor' });

    // Turn on Tier Labels — Student & Board see label
    session.applyControl(code, { deconstruct_show_labels: true });
    studentView = session.getState(code, 'student', learner.id);
    boardView = session.getState(code, 'board');
    assert.equal(studentView.deconstruct_exemplar.tier_label, 'Poor Example');
    assert.equal(boardView.deconstruct_show_labels, true);

    // Student submits rewrite with original exemplar as initial_answer_text baseline
    const afterSubmit = session.submitResponse(code, {
      student_id: learner.id,
      question_id: q1.id,
      initial_answer_text: q1.exemplars.poor,
      answer_text: 'Fast attack attenuates the snare transient rather than making it louder.',
      reflection_text: 'Corrected the misconception about loudness.',
    });
    assert.equal(afterSubmit.my_responses[q1.id].initial_answer_text, q1.exemplars.poor);

    // Reveal all on Board — Board receives initial_answer_text for diff highlighting
    session.applyControl(code, { reveal_mode: 'all' });
    boardView = session.getState(code, 'board');
    assert.equal(boardView.revealed_responses.length, 1);
    assert.equal(boardView.revealed_responses[0].initial_answer_text, q1.exemplars.poor);

    // Switching question resets deconstruct Board tiers, Student tier, and Show Labels
    session.applyControl(code, { active_question_id: q2.id });
    boardView = session.getState(code, 'board');
    studentView = session.getState(code, 'student', learner.id);
    assert.deepEqual(boardView.deconstruct_board_tiers, []);
    assert.equal(boardView.deconstruct_show_labels, false);
    assert.equal(studentView.deconstruct_exemplar, null);
    assert.ok(standardStudent.id);
  } finally {
    store.close();
  }
});

test('transcribeResponses persists handwritten photo transcripts and projects them to the Board', () => {
  const { store, session, code, thirdStudent } = setup();
  try {
    const qId = 'q_net_2';
    const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    session.submitResponse(code, {
      student_id: thirdStudent.id,
      question_id: qId,
      answer_text: '[Handwritten work photo]',
      photo_data_url: photo,
    });
    const teacherBefore = session.getState(code, 'teacher');
    const resp = teacherBefore.responses.find((r) => r.student_id === thirdStudent.id && r.question_id === qId);
    assert.ok(resp);

    const updated = session.transcribeResponses(code, [
      {
        response_id: resp.id,
        initial_photo_transcript: 'VLANs separate broadcast domains.',
        photo_transcript: 'VLANs separate broadcast domains for security.',
      },
    ]);
    const saved = updated.responses.find((r) => r.id === resp.id);
    assert.equal(saved.initial_photo_transcript, 'VLANs separate broadcast domains.');
    assert.equal(saved.photo_transcript, 'VLANs separate broadcast domains for security.');

    session.applyControl(code, { active_question_id: qId });
    session.applyControl(code, { reveal_mode: 'all' });
    const board = session.getState(code, 'board');
    const boardResp = board.revealed_responses.find((r) => r.id === resp.id);
    assert.equal(boardResp.photo_transcript, 'VLANs separate broadcast domains for security.');
  } finally {
    store.close();
  }
});

test('open questions persist and project optional Poor/Good/Excellent exemplars when teacher sends them', () => {
  const { store, session } = setup();
  try {
    const act = store.createActivity({
      title: 'Open Scaffold Test',
      department: 'Biology',
      teacher_id: 't_default',
      timer_seconds: 300,
      questions: [
        {
          type: 'open',
          prompt: 'Explain mitosis.',
          answer_guide: 'Cover prophase to telophase.',
          exemplars: {
            poor: 'Cells split randomly.',
            good: 'Cells copy DNA and divide into two.',
            excellent: 'Mitosis produces two genetically identical daughter cells through PMAT.',
          },
        },
      ],
    });
    const roster = store.createRoster({
      teacher_id: 't_default',
      name: 'Bio Y12',
      department: 'Biology',
      students: [{ name: 'Student 1', is_stretch: false }],
    });
    const learner = roster.students[0];
    const { code } = session.createSession({ activity_id: act.id, roster_id: roster.id, teacher_id: 't_default' });

    // Default: blank screen for student, hidden on Board
    let studentView = session.getState(code, 'student', learner.id);
    let boardView = session.getState(code, 'board');
    assert.equal(studentView.deconstruct_exemplar, null);
    assert.equal(boardView.has_exemplars.poor, true);
    assert.equal(boardView.active_question.exemplars.poor, null);

    // Teacher sends Poor exemplar to students & shows Good on Board
    session.applyControl(code, { deconstruct_student_tier: 'poor', deconstruct_board_tiers: ['good'] });
    studentView = session.getState(code, 'student', learner.id);
    boardView = session.getState(code, 'board');
    assert.equal(studentView.deconstruct_exemplar.text, 'Cells split randomly.');
    assert.equal(studentView.deconstruct_exemplar.tier_label, null);
    assert.equal(boardView.active_question.exemplars.good, 'Cells copy DNA and divide into two.');
  } finally {
    store.close();
  }
});

test('scaffolding switcher supports Backward Fading L0-L3, live step reveal, Comparative Modelling, and resets on question switch', () => {
  const { store, session } = setup();
  try {
    const act = store.createActivity({
      title: 'Compression Scaffolding',
      department: 'Music Technology',
      teacher_id: 't_default',
      timer_seconds: 300,
      questions: [
        {
          type: 'open',
          prompt: 'Explain how a fast attack affects a snare transient.',
          howToAnswer: {
            successCriteria: [
              'Names the specific parameter',
              'Links setting to audible outcome',
            ],
            steps: [
              { label: 'Identify', text: 'Set a fast attack time (1-5 ms).', keywords: ['attack', '1-5 ms'] },
              { label: 'Explain Mechanism', text: 'Gain reduction engages immediately on the transient peak.', keywords: ['gain reduction', 'transient'] },
              { label: 'Link to Context', text: 'This softens the initial crack and reduces punch.', keywords: ['punch'] },
            ],
            comparison: {
              enabled: true,
              type: 'strong-vs-weak',
              altResponse: 'Fast attack makes the snare louder.',
              annotations: [
                { target: 'alt', quote: 'makes the snare louder', critique: 'Misconception: compression attenuates peaks.', status: 'error', criterionIndex: 1 },
              ],
            },
          },
        },
        {
          type: 'open',
          prompt: 'What does ratio control?',
        },
      ],
    });
    const roster = store.createRoster({
      teacher_id: 't_default',
      name: 'MT Y12',
      department: 'Music Technology',
      students: [{ name: 'Alex', is_stretch: false }],
    });
    const learner = roster.students[0];
    const { code } = session.createSession({ activity_id: act.id, roster_id: roster.id, teacher_id: 't_default' });

    // L0 default: hidden on Board, Success Criteria off by default, never sent to student
    let boardView = session.getState(code, 'board');
    let studentView = session.getState(code, 'student', learner.id);
    assert.equal(boardView.scaffold_mode, 'l0');
    assert.equal(boardView.scaffold_show_criteria, false);
    assert.equal(boardView.has_how_to_answer, true);
    assert.equal(boardView.has_comparison, true);
    assert.equal(boardView.active_question.how_to_answer, null);
    assert.equal(studentView.active_question.how_to_answer, undefined);

    // Success Criteria can be toggled on BEFORE examples (in l0)
    session.applyControl(code, { scaffold_show_criteria: true });
    boardView = session.getState(code, 'board');
    assert.equal(boardView.scaffold_show_criteria, true);
    assert.equal(boardView.active_question.how_to_answer.mode, 'l0');
    assert.deepEqual(boardView.active_question.how_to_answer.successCriteria, [
      'Names the specific parameter',
      'Links setting to audible outcome',
    ]);

    // Turn Success Criteria back off, then L3: all 3 steps shown without criteria
    session.applyControl(code, { scaffold_show_criteria: false, scaffold_mode: 'l3', scaffold_highlight_keywords: true });
    boardView = session.getState(code, 'board');
    assert.equal(boardView.scaffold_highlight_keywords, true);
    assert.deepEqual(boardView.active_question.how_to_answer.successCriteria, []);
    assert.equal(boardView.active_question.how_to_answer.steps.length, 3);
    assert.equal(boardView.active_question.how_to_answer.steps.every((s) => !s.masked && s.text), true);

    // L2: masks final step (index 2) until clicked via toggle_scaffold_step
    session.applyControl(code, { scaffold_mode: 'l2' });
    boardView = session.getState(code, 'board');
    assert.equal(boardView.active_question.how_to_answer.steps[0].masked, false);
    assert.equal(boardView.active_question.how_to_answer.steps[1].masked, false);
    assert.equal(boardView.active_question.how_to_answer.steps[2].masked, true);
    assert.equal(boardView.active_question.how_to_answer.steps[2].text, '');

    session.applyControl(code, { toggle_scaffold_step: 2 });
    boardView = session.getState(code, 'board');
    assert.equal(boardView.active_question.how_to_answer.steps[2].masked, false);
    assert.match(boardView.active_question.how_to_answer.steps[2].text, /reduces punch/);

    // L1: resets revealed steps and masks all 3 steps
    session.applyControl(code, { scaffold_mode: 'l1' });
    boardView = session.getState(code, 'board');
    assert.equal(boardView.active_question.how_to_answer.steps.every((s) => s.masked && s.text === ''), true);
    assert.deepEqual(boardView.active_question.how_to_answer.steps[0].keywords, ['attack', '1-5 ms']);

    // Compare mode: derives primaryResponse from steps, hides annotations until scaffold_highlight_criteria is true
    session.applyControl(code, { scaffold_mode: 'compare', scaffold_swap_ab: true });
    boardView = session.getState(code, 'board');
    assert.equal(boardView.active_question.how_to_answer.mode, 'compare');
    assert.match(boardView.active_question.how_to_answer.comparison.primaryResponse, /Set a fast attack time/);
    assert.equal(boardView.active_question.how_to_answer.comparison.swapAb, true);
    assert.deepEqual(boardView.active_question.how_to_answer.comparison.annotations, []);

    session.applyControl(code, { scaffold_highlight_criteria: true, scaffold_show_criteria: true });
    boardView = session.getState(code, 'board');
    assert.equal(boardView.active_question.how_to_answer.comparison.annotations.length, 1);
    assert.equal(boardView.active_question.how_to_answer.successCriteria.length, 2);

    // Switching questions resets scaffold state to l0
    session.applyControl(code, { active_question_id: act.questions[1].id });
    boardView = session.getState(code, 'board');
    assert.equal(boardView.scaffold_mode, 'l0');
    assert.equal(boardView.scaffold_highlight_keywords, false);
    assert.equal(boardView.scaffold_highlight_criteria, false);
    assert.equal(boardView.scaffold_show_criteria, false);
    assert.equal(boardView.scaffold_swap_ab, false);
  } finally {
    store.close();
  }
});






test('Board Theme accepts the five Board Themes and ignores unknown names', () => {
  const { session, code } = setup();
  for (const theme of ['classic', 'light', 'dark', 'cream', 'brand']) {
    session.applyControl(code, { board_theme: theme });
    assert.equal(session.getState(code, 'board').board_theme, theme);
  }
  session.applyControl(code, { board_theme: 'neon' });
  assert.equal(session.getState(code, 'board').board_theme, 'brand');
});

test('Photo Spotlight: spotlight, rotation and zoom persist and project to board; question switch resets spotlight and zoom only', () => {
  const { session, store, code, thirdStudent } = setup();
  try {
    const teacher = session.getState(code, 'teacher');
    const qId = teacher.activity.questions.find((q) => q.type === 'open' || q.type === 'deconstruct').id;
    const otherQ = teacher.activity.questions.find((q) => q.id !== qId && q.type !== 'stretch').id;
    session.applyControl(code, { active_question_id: qId });
    const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    session.submitResponse(code, { student_id: thirdStudent.id, question_id: qId, photo_data_url: photo });
    const respId = session
      .getState(code, 'teacher')
      .responses.find((r) => r.student_id === thirdStudent.id && r.question_id === qId).id;

    // Not revealed yet: spotlight id is not leaked to the Board
    session.applyControl(code, { spotlight_response_id: respId });
    let board = session.getState(code, 'board');
    assert.equal(board.spotlight_response_id, '');

    session.applyControl(code, { reveal_mode: 'all' });
    board = session.getState(code, 'board');
    assert.equal(board.spotlight_response_id, respId);
    assert.deepEqual(board.photo_views[respId], { rot: 0, zoom: 'full' });
    assert.equal(board.revealed_responses.find((r) => r.id === respId).initial_photo_data_url, photo);

    session.applyControl(code, { photo_rotate: respId });
    session.applyControl(code, { photo_cycle_zoom: respId });
    board = session.getState(code, 'board');
    assert.deepEqual(board.photo_views[respId], { rot: 90, zoom: 'top' });

    session.applyControl(code, { photo_cycle_zoom: respId });
    assert.equal(session.getState(code, 'board').photo_views[respId].zoom, 'bottom');

    // Switching question closes the spotlight and resets zoom, but keeps rotation
    session.applyControl(code, { active_question_id: otherQ });
    session.applyControl(code, { active_question_id: qId });
    session.applyControl(code, { reveal_mode: 'all' });
    board = session.getState(code, 'board');
    assert.equal(board.spotlight_response_id, '');
    assert.deepEqual(board.photo_views[respId], { rot: 90, zoom: 'full' });
  } finally {
    store.close();
  }
});
