import test from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteStore } from '../db.mjs';
import { createStarterApi } from '../lib/starter-api.mjs';

function makeApi() {
  const store = createSqliteStore(':memory:', { seed: true });
  const api = createStarterApi({ store, heartbeatMs: 0, onError: () => {} });
  return { store, api };
}

function jsonReq(path, method = 'GET', body) {
  return new Request(`http://localhost${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

test('starter-api handles full lifecycle: roster, activity, session, join, respond, transcribe, and errors', async () => {
  const { store, api } = makeApi();
  try {
    const health = await api.fetch(jsonReq('/api/health'));
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    // 400 on invalid JSON & missing fields
    const badJson = await api.fetch(
      new Request('http://localhost/api/rosters', { method: 'POST', body: '{bad' })
    );
    assert.equal(badJson.status, 400);

    // 413 on oversized payload
    const huge = await api.fetch(
      new Request('http://localhost/api/rosters', { method: 'POST', body: 'x'.repeat(1_000_005) })
    );
    assert.equal(huge.status, 413);

    // Create roster & activity
    const rosterRes = await api.fetch(
      jsonReq('/api/rosters', 'POST', { name: 'Year 12 Music Tech', department: 'Music Technology', level: 'A-Level' })
    );
    assert.equal(rosterRes.status, 201);
    const roster = await rosterRes.json();

    const actRes = await api.fetch(
      jsonReq('/api/activities', 'POST', {
        title: 'Compression Starter',
        department: 'Music Technology',
        questions: [{ type: 'open', prompt: 'Explain ratio.' }],
      })
    );
    assert.equal(actRes.status, 201);
    const act = await actRes.json();

    // Create session
    const sessRes = await api.fetch(
      jsonReq('/api/sessions', 'POST', { activity_id: act.id, roster_id: roster.id, teacher_id: 't_default' })
    );
    assert.equal(sessRes.status, 201);
    const sess = await sessRes.json();

    // Student joins by name & submits handwritten photo
    const joinRes = await api.fetch(
      jsonReq(`/api/sessions/${sess.code}/join`, 'POST', { student_name: 'Alex', client_token: 'tok_1' })
    );
    assert.equal(joinRes.status, 200);
    const joined = await joinRes.json();
    const studentId = joined.state.me.id;

    const respRes = await api.fetch(
      jsonReq(`/api/sessions/${sess.code}/respond`, 'POST', {
        student_id: studentId,
        question_id: act.questions[0].id,
        answer_text: '[Handwritten work photo]',
        photo_data_url: 'data:image/jpeg;base64,/9j/4AAQ',
      })
    );
    assert.equal(respRes.status, 200);

    const teacherState = await (await api.fetch(jsonReq(`/api/sessions/${sess.code}?role=teacher`))).json();
    const respId = teacherState.responses[0].id;

    // Transcribe endpoint updates response
    const trRes = await api.fetch(
      jsonReq(`/api/sessions/${sess.code}/responses/transcribe`, 'POST', {
        updates: [{ response_id: respId, photo_transcript: 'Ratio sets attenuation above threshold.' }],
      })
    );
    assert.equal(trRes.status, 200);
    const afterTr = await trRes.json();
    assert.equal(afterTr.responses[0].photo_transcript, 'Ratio sets attenuation above threshold.');

    // Unknown session returns 404
    const missing = await api.fetch(jsonReq('/api/sessions/ZZZZ?role=board'));
    assert.equal(missing.status, 404);
  } finally {
    api.close();
    store.close();
  }
});

test('starter-api SSE hub streams role-projected state updates, ends sessions, and cleans up empty sets', async () => {
  const { store, api } = makeApi();
  try {
    const roster = store.createRoster({ teacher_id: 't_default', name: 'Class A', department: 'Computing' });
    const act = store.createActivity({
      teacher_id: 't_default',
      title: 'Test Starter',
      department: 'Computing',
      timer_seconds: 300,
      questions: [{ type: 'open', prompt: 'What is HTTP?' }],
    });
    const sess = await (
      await api.fetch(jsonReq('/api/sessions', 'POST', { activity_id: act.id, roster_id: roster.id, teacher_id: 't_default' }))
    ).json();

    const ac = new AbortController();
    const sseRes = await api.fetch(
      new Request(`http://localhost/api/sessions/${sess.code}/events?role=board`, { signal: ac.signal })
    );
    assert.equal(sseRes.status, 200);
    assert.equal(api.getActiveSseCount(sess.code), 1);

    const reader = sseRes.body.getReader();
    const dec = new TextDecoder();

    // 1. Initial state event
    const firstChunk = dec.decode((await reader.read()).value);
    assert.match(firstChunk, /^event: state\ndata: /);

    // 2. Control PATCH triggers broadcast to Board subscriber
    await api.fetch(jsonReq(`/api/sessions/${sess.code}/control`, 'PATCH', { reveal_mode: 'all' }));
    const secondChunk = dec.decode((await reader.read()).value);
    assert.match(secondChunk, /"reveal_mode":"all"/);

    // 3. Ending session emits event: ended and cleans up client set
    await api.fetch(jsonReq(`/api/sessions/${sess.code}/end`, 'POST'));
    const endChunk = dec.decode((await reader.read()).value);
    assert.match(endChunk, /^event: ended\ndata: /);
    assert.equal(api.getActiveSseCount(sess.code), 0);

    reader.releaseLock();
  } finally {
    api.close();
    store.close();
  }
});
