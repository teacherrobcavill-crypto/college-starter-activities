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

    // Open question answer_guide & model_answer: private to teacher until revealed on board
    const guidedAct = store.createActivity({
      teacher_id: 't_default',
      title: 'A-Level Audio Open Q',
      department: 'Music Tech',
      is_shared: true,
      timer_seconds: 300,
      questions: [
        {
          type: 'open',
          prompt: 'Explain the Nyquist-Shannon sampling theorem.',
          answer_guide: 'Structure: define sampling rate, state 2x max frequency, reference A-Level text.',
          model_answer: 'A signal must be sampled at least twice its highest frequency component to avoid aliasing.',
        },
        {
          type: 'open',
          prompt: 'What is quantisation noise?',
          answer_guide: '',
          model_answer: '',
        },
      ],
    });
    const guidedSess = session.createSession({
      activity_id: guidedAct.id,
      roster_id: shell.id,
      teacher_id: 't_default',
    });
    const tState = session.getState(guidedSess.code, 'teacher');
    assert.match(tState.activity.questions[0].answer_guide, /Nyquist|sampling rate/);
    assert.match(tState.activity.questions[0].model_answer, /aliasing/);

    const bHidden = session.getState(guidedSess.code, 'board');
    assert.equal(bHidden.has_answer_guide, true);
    assert.equal(bHidden.has_model_answer, true);
    assert.equal(bHidden.active_question.answer_guide, null);
    assert.equal(bHidden.active_question.model_answer, null);

    session.applyControl(guidedSess.code, { show_answer_guide: true, show_model_answer: true });
    const bShown = session.getState(guidedSess.code, 'board');
    assert.match(bShown.active_question.answer_guide, /sampling rate/);
    assert.match(bShown.active_question.model_answer, /aliasing/);

    // Switching question resets show_answer_guide and show_model_answer
    session.applyControl(guidedSess.code, { active_question_id: guidedAct.questions[1].id });
    const bReset = session.getState(guidedSess.code, 'board');
    assert.equal(bReset.show_answer_guide, false);
    assert.equal(bReset.show_model_answer, false);

    // Resubmitting an open response preserves initial_answer_text alongside updated answer_text
    const stu = session.claimSeat(guidedSess.code, { student_name: 'Taylor' });
    session.submitResponse(guidedSess.code, {
      student_id: stu.state.me.id,
      question_id: guidedAct.questions[0].id,
      answer_text: 'First draft answer',
    });
    const afterUpdate = session.submitResponse(guidedSess.code, {
      student_id: stu.state.me.id,
      question_id: guidedAct.questions[0].id,
      answer_text: 'Improved end-of-lesson answer with Nyquist details',
    });
    assert.equal(afterUpdate.my_responses[guidedAct.questions[0].id].initial_answer_text, 'First draft answer');
    assert.equal(afterUpdate.my_responses[guidedAct.questions[0].id].answer_text, 'Improved end-of-lesson answer with Nyquist details');

    const afterReflection = session.submitResponse(guidedSess.code, {
      student_id: stu.state.me.id,
      question_id: guidedAct.questions[0].id,
      reflection_text: 'I learnt why 44.1 kHz prevents aliasing up to 20 kHz.',
    });
    assert.equal(afterReflection.my_responses[guidedAct.questions[0].id].initial_answer_text, 'First draft answer');
    assert.equal(afterReflection.my_responses[guidedAct.questions[0].id].answer_text, 'Improved end-of-lesson answer with Nyquist details');
    assert.equal(afterReflection.my_responses[guidedAct.questions[0].id].reflection_text, 'I learnt why 44.1 kHz prevents aliasing up to 20 kHz.');

    const tinyPhoto = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    const secondPhoto = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
    const afterPhoto = session.submitResponse(guidedSess.code, {
      student_id: stu.state.me.id,
      question_id: guidedAct.questions[0].id,
      photo_data_url: tinyPhoto,
    });
    assert.equal(afterPhoto.my_responses[guidedAct.questions[0].id].photo_data_url, tinyPhoto);
    assert.equal(afterPhoto.my_responses[guidedAct.questions[0].id].initial_photo_data_url, tinyPhoto);
    assert.equal(afterPhoto.my_responses[guidedAct.questions[0].id].reflection_text, 'I learnt why 44.1 kHz prevents aliasing up to 20 kHz.');

    const afterSecondPhoto = session.submitResponse(guidedSess.code, {
      student_id: stu.state.me.id,
      question_id: guidedAct.questions[0].id,
      photo_data_url: secondPhoto,
    });
    assert.equal(afterSecondPhoto.my_responses[guidedAct.questions[0].id].initial_photo_data_url, tinyPhoto);
    assert.equal(afterSecondPhoto.my_responses[guidedAct.questions[0].id].photo_data_url, secondPhoto);

    assert.throws(
      () => session.submitResponse(guidedSess.code, { student_id: stu.state.me.id, question_id: guidedAct.questions[0].id, photo_data_url: 'javascript:alert(1)' }),
      /Invalid photo format/
    );

    session.endSession(guidedSess.code);
    store.deleteActivity(guidedAct.id);

    store.deleteActivity('act_bio_cells');
    assert.equal(store.getActivityWithQuestions('act_bio_cells'), null);

    store.deleteRoster(shell.id);
    assert.equal(store.getRosterWithStudents(shell.id), null);
  } finally {
    sql.close();
  }
});
