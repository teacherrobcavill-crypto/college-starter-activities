/**
 * Teacher Console HTTP API & SSE transport adapter.
 * Single seam for all fetch() and EventSource calls made by the Teacher Console.
 */

async function requestJson(url, { method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

export function createTeacherApi() {
  return {
    fetchBootstrap: () => requestJson('/api/bootstrap'),
    fetchNetworkInfo: () => requestJson('/api/network-info'),

    createRoster: (payload) => requestJson('/api/rosters', { method: 'POST', body: payload }),
    deleteRoster: (id) => requestJson(`/api/rosters/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    addRosterStudents: (id, names) =>
      requestJson(`/api/rosters/${encodeURIComponent(id)}/students`, { method: 'POST', body: { names } }),

    updateStudent: (id, patch) =>
      requestJson(`/api/students/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
    deleteStudent: (id) => requestJson(`/api/students/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    createActivity: (payload) => requestJson('/api/activities', { method: 'POST', body: payload }),
    deleteActivity: (id) => requestJson(`/api/activities/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    duplicateActivity: (id, teacher_id) =>
      requestJson(`/api/activities/${encodeURIComponent(id)}/duplicate`, { method: 'POST', body: { teacher_id } }),

    createSession: (payload) => requestJson('/api/sessions', { method: 'POST', body: payload }),
    controlSession: (code, patch) =>
      requestJson(`/api/sessions/${encodeURIComponent(code)}/control`, { method: 'PATCH', body: patch }),
    moderateResponse: (code, respId, patch) =>
      requestJson(`/api/sessions/${encodeURIComponent(code)}/responses/${encodeURIComponent(respId)}`, {
        method: 'PATCH',
        body: patch,
      }),
    transcribeResponses: (code, updates) =>
      requestJson(`/api/sessions/${encodeURIComponent(code)}/responses/transcribe`, {
        method: 'POST',
        body: { updates },
      }),
    releaseSeat: (code, student_id) =>
      requestJson(`/api/sessions/${encodeURIComponent(code)}/release-seat`, {
        method: 'POST',
        body: { student_id },
      }),
    endSession: (code) => requestJson(`/api/sessions/${encodeURIComponent(code)}/end`, { method: 'POST' }),

    connectSessionStream(code, { onState, onEnded } = {}) {
      const es = new EventSource(`/api/sessions/${encodeURIComponent(code)}/events?role=teacher`);
      if (onState) {
        es.addEventListener('state', (ev) => onState(JSON.parse(ev.data)));
      }
      if (onEnded) {
        es.addEventListener('ended', () => onEnded());
      }
      return es;
    },
  };
}
