import { cleanResponseText, PHOTO_SENTINEL, renderWordDiffHtml, resolvePhotoSlots } from '/lib/response-view.mjs';

const app = document.getElementById('app');
const topTitle = document.getElementById('top-title');
const topUser = document.getElementById('top-user');
const connDot = document.getElementById('conn-dot');

const params = new URLSearchParams(window.location.search);
const pathParts = window.location.pathname.split('/').filter(Boolean);

let roomCode = (pathParts[0] === 'join' && pathParts[1] ? pathParts[1] : params.get('code') || '').toUpperCase();
let autoAsStudentId = params.get('as') || '';
let clientToken = localStorage.getItem('starter_client_token') || ('tok_' + Math.random().toString(36).slice(2, 10));
localStorage.setItem('starter_client_token', clientToken);

let studentId = autoAsStudentId || sessionStorage.getItem(`starter_student_${roomCode}`) || '';
let state = null;
let es = null;
let errorMsg = '';
let draftTextByQ = {};
let draftReflectionByQ = {};
let deconstructLoadedTierByQ = {};
let deconstructBaselineByQ = {};
let saveNotice = '';

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// Photo Spotlight needs legible handwriting on the Board: keep up to 1600px on the long edge and
// never drop JPEG quality below 0.6. If a photo is still too big, shrink its dimensions instead.
// MAX_PHOTO_CHARS stays under the server's 650,000-character photo limit.
const PHOTO_MAX_DIM = 1600;
const PHOTO_DIM_STEPS = [1600, 1400, 1200, 1000];
const PHOTO_QUALITY_STEPS = [0.82, 0.7, 0.6];
const MAX_PHOTO_CHARS = 600000;

function compressImageFile(file, maxDim = PHOTO_MAX_DIM) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Unsupported image format — try taking a photo or choosing a JPEG/PNG.'));
    };
    img.onload = () => {
      try {
        const longEdge = Math.max(img.width || 1, img.height || 1);
        const encodeAt = (dim, quality) => {
          const scale = Math.min(1, dim / longEdge);
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, w, h);
          return canvas.toDataURL('image/jpeg', quality);
        };
        let dataUrl = '';
        search: for (const dim of PHOTO_DIM_STEPS.filter((d) => d <= maxDim)) {
          for (const quality of PHOTO_QUALITY_STEPS) {
            dataUrl = encodeAt(dim, quality);
            if (dataUrl.length <= MAX_PHOTO_CHARS) break search;
          }
        }
        URL.revokeObjectURL(objectUrl);
        if (!dataUrl.startsWith('data:image/')) {
          reject(new Error('Could not encode photo — please try again.'));
          return;
        }
        resolve(dataUrl);
      } catch (e) {
        URL.revokeObjectURL(objectUrl);
        reject(e);
      }
    };
    img.src = objectUrl;
  });
}

function setConnected(ok) {
  connDot.classList.toggle('offline', !ok);
}

async function fetchInitial() {
  if (!roomCode) {
    renderCodeEntry();
    return;
  }
  errorMsg = '';
  const url = `/api/sessions/${encodeURIComponent(roomCode)}?role=student${studentId ? `&studentId=${encodeURIComponent(studentId)}` : ''}`;
  const res = await fetch(url);
  if (!res.ok) {
    errorMsg = `Room "${roomCode}" not found. Check the code on the Board.`;
    roomCode = '';
    renderCodeEntry();
    return;
  }
  state = await res.json();

  if (autoAsStudentId && (!state.me || !state.roster_students.find((s) => s.id === autoAsStudentId)?.claimed)) {
    await claimStudent(autoAsStudentId, true);
    return;
  }
  connectStream();
  render();
}

function connectStream() {
  if (es) es.close();
  if (!roomCode) return;
  const url = `/api/sessions/${encodeURIComponent(roomCode)}/events?role=student${studentId ? `&studentId=${encodeURIComponent(studentId)}` : ''}`;
  es = new EventSource(url);
  es.addEventListener('open', () => setConnected(true));
  es.addEventListener('state', (ev) => {
    setConnected(true);
    state = JSON.parse(ev.data);
    render();
  });
  es.addEventListener('ended', () => {
    es.close();
    sessionStorage.removeItem(`starter_student_${roomCode}`);
    studentId = null;
    clientToken = null;
    state = null;
    app.innerHTML = `
      <div class="card flex-col gap-2" style="text-align:center;margin-top:2rem;">
        <h2 style="margin:0;">Session Ended</h2>
        <p class="muted" style="margin:0;">Your teacher has ended this starter activity and cleared all student names.</p>
      </div>
    `;
  });
  es.addEventListener('error', () => setConnected(false));
}

async function claimStudent(idOrPayload, force = false) {
  errorMsg = '';
  const body =
    typeof idOrPayload === 'object'
      ? { ...idOrPayload, client_token: clientToken, force }
      : { student_id: idOrPayload, client_token: clientToken, force };
  const res = await fetch(`/api/sessions/${encodeURIComponent(roomCode)}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    errorMsg = data.error || 'Could not join with that name.';
    render();
    return;
  }
  studentId = data.state?.me?.id || body.student_id || '';
  clientToken = data.client_token;
  localStorage.setItem('starter_client_token', clientToken);
  sessionStorage.setItem(`starter_student_${roomCode}`, studentId);
  state = data.state;
  connectStream();
  render();
}

async function submitResponse(questionId, payload) {
  errorMsg = '';
  saveNotice = '';
  const res = await fetch(`/api/sessions/${encodeURIComponent(roomCode)}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      student_id: studentId,
      question_id: questionId,
      ...payload,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    errorMsg = data.error || 'Failed to submit answer';
    render();
    return;
  }
  state = data.state;
  saveNotice = questionId;
  render();
}

async function renderCodeEntry() {
  topTitle.textContent = 'Join Class';
  topUser.textContent = '';
  app.innerHTML = `
    <div class="card flex-col gap-3">
      <div>
        <h2 style="margin:0 0 0.25rem;">Enter Room Code</h2>
        <p class="muted" style="margin:0;font-size:0.9rem;">Type the 4-letter code shown on the Classroom Board.</p>
      </div>
      ${errorMsg ? `<div class="error-msg">${escapeHtml(errorMsg)}</div>` : ''}
      <input type="text" id="code-field" class="code-input" maxlength="6" placeholder="ABCD" value="${escapeHtml(roomCode)}" />
      <div class="flex gap-2">
        <button class="btn-primary" style="flex:1" id="join-code-btn">Continue</button>
      </div>
      <div id="active-rooms-list" class="flex-col gap-2"></div>
    </div>
  `;
  const input = document.getElementById('code-field');
  const submitCode = () => {
    const val = input.value.trim().toUpperCase();
    if (!val) return;
    roomCode = val;
    fetchInitial();
  };
  document.getElementById('join-code-btn').onclick = submitCode;
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') submitCode();
  });

  try {
    const res = await fetch('/api/bootstrap');
    if (!res.ok) return;
    const data = await res.json();
    const listEl = document.getElementById('active-rooms-list');
    if (listEl && data.sessions && data.sessions.length > 0) {
      listEl.innerHTML = `
        <div style="border-top:1px solid var(--border);padding-top:0.75rem;">
          <p class="muted" style="margin:0 0 0.4rem;font-size:0.8rem;">Or tap an active class:</p>
          <div class="flex-col gap-2">
            ${data.sessions
              .map(
                (s) => `
              <button class="btn-secondary" style="text-align:left;display:flex;justify-content:space-between;align-items:center;" data-quick-room="${escapeHtml(s.code)}">
                <span><strong>${escapeHtml(s.roster_name)}</strong> — ${escapeHtml(s.activity_title)}</span>
                <span class="mono" style="font-weight:800;color:var(--primary);">${escapeHtml(s.code)}</span>
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      `;
      listEl.querySelectorAll('[data-quick-room]').forEach((btn) => {
        btn.onclick = () => {
          roomCode = btn.dataset.quickRoom;
          fetchInitial();
        };
      });
    }
  } catch { /* ignore */ }
}

function render() {
  if (!state) return renderCodeEntry();
  topTitle.textContent = state.activity_title;
  topUser.textContent = state.me ? `${state.me.name} • ${state.code}` : `Room ${state.code}`;

  // Step 2: Enter name (or tap if already listed)
  if (!state.me) {
    const hasListed = state.roster_students && state.roster_students.length > 0;
    app.innerHTML = `
      <div class="card flex-col gap-3">
        <div>
          <span class="badge badge-neutral">${escapeHtml(state.roster_name)}</span>
          <h2 style="margin:0.4rem 0 0.2rem;">Enter your name to join</h2>
          <p class="muted" style="margin:0;font-size:0.88rem;">Type your name below to join the live starter activity.</p>
        </div>
        ${errorMsg ? `<div class="error-msg">${escapeHtml(errorMsg)}</div>` : ''}
        <div class="flex gap-2">
          <input type="text" id="student-name-field" placeholder="Your first &amp; last name..." style="flex:1;" />
          <button class="btn-primary" id="join-name-btn">Join</button>
        </div>
        ${
          hasListed
            ? `
          <div style="border-top:1px solid var(--border);padding-top:0.75rem;">
            <p class="muted" style="margin:0 0 0.5rem;font-size:0.8rem;">Or tap your name if you are already signed in:</p>
            <div class="roster-grid">
              ${state.roster_students
                .map(
                  (s) => `
                <button class="roster-btn ${s.claimed ? 'claimed' : ''}" data-student="${escapeHtml(s.id)}">
                  <strong>${escapeHtml(s.name)}</strong>
                  <span style="font-size:0.75rem;color:var(--text-muted)">${s.claimed ? 'Signed in' : 'Tap to join'}</span>
                </button>
              `
                )
                .join('')}
            </div>
          </div>
        `
            : ''
        }
      </div>
    `;
    const nameInput = document.getElementById('student-name-field');
    const doJoinByName = () => {
      const name = nameInput.value.trim();
      if (!name) return;
      claimStudent({ student_name: name });
    };
    document.getElementById('join-name-btn').onclick = doJoinByName;
    nameInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') doJoinByName();
    });
    app.querySelectorAll('[data-student]').forEach((btn) => {
      btn.onclick = () => claimStudent(btn.dataset.student);
    });
    return;
  }

  // Step 3: Active question + discreet Stretch question
  const q = state.active_question;
  const myAns = q ? state.my_responses[q.id] : null;
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

  let mainCard = '';
  if (!q) {
    mainCard = `<div class="card"><h3>Waiting for teacher to start a question...</h3></div>`;
  } else if (q.type === 'mcq') {
    mainCard = `
      <div class="card flex-col gap-2">
        <div class="flex items-center justify-between">
          <span class="badge badge-mcq">Multiple Choice</span>
          ${myAns ? `<span class="saved-pill">Answer saved</span>` : ''}
        </div>
        <h2 style="margin:0.2rem 0 0.4rem;font-size:1.15rem;">${escapeHtml(q.prompt)}</h2>
        <div class="flex-col gap-2">
          ${q.options
            .map((opt, idx) => {
              const selected = myAns && myAns.selected_option === idx;
              return `
                <button class="mcq-choice ${selected ? 'selected' : ''}" data-opt="${idx}">
                  <span class="choice-letter">${letters[idx] || idx + 1}</span>
                  <span>${escapeHtml(opt)}</span>
                </button>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  } else if (q.type === 'directed' && !state.is_directed_to_me) {
    mainCard = `
      <div class="card flex-col gap-2">
        <span class="badge badge-directed">Directed Question</span>
        <h2 style="margin:0.2rem 0;font-size:1.1rem;">${escapeHtml(q.prompt)}</h2>
        <p class="muted" style="margin:0;font-size:0.9rem;">
          This question is currently directed to selected classmates. Think about your own answer while we discuss on the Board.
        </p>
      </div>
    `;
  } else if (q.type === 'deconstruct') {
    const ex = state.deconstruct_exemplar || null;
    if (!ex) {
      if (!myAns && (draftTextByQ[q.id] === undefined || draftTextByQ[q.id] === deconstructBaselineByQ[q.id])) {
        delete draftTextByQ[q.id];
      }
      delete deconstructLoadedTierByQ[q.id];
      delete deconstructBaselineByQ[q.id];
    } else if (ex) {
      if (!deconstructLoadedTierByQ[q.id]) {
        if (draftTextByQ[q.id] === undefined && !myAns?.answer_text) {
          draftTextByQ[q.id] = ex.text;
          deconstructLoadedTierByQ[q.id] = ex.tier_key;
          deconstructBaselineByQ[q.id] = ex.text;
        } else {
          deconstructLoadedTierByQ[q.id] = ex.tier_key;
          deconstructBaselineByQ[q.id] = myAns?.initial_answer_text || ex.text;
        }
      } else if (deconstructLoadedTierByQ[q.id] !== ex.tier_key) {
        // Only auto-switch if student hasn't started typing or submitted yet
        const unmodified = !myAns && (draftTextByQ[q.id] === undefined || draftTextByQ[q.id] === deconstructBaselineByQ[q.id]);
        if (unmodified) {
          draftTextByQ[q.id] = ex.text;
          deconstructLoadedTierByQ[q.id] = ex.tier_key;
          deconstructBaselineByQ[q.id] = ex.text;
        }
      }
    }
    const hasNewExemplar = Boolean(ex && deconstructLoadedTierByQ[q.id] && deconstructLoadedTierByQ[q.id] !== ex.tier_key);
    const baselineText = deconstructBaselineByQ[q.id] || myAns?.initial_answer_text || ex?.text || '';

    if (!ex && !myAns) {
      mainCard = `
        <div class="card flex-col gap-2">
          <span class="badge badge-deconstruct">Deconstruct Question</span>
          <h2 style="margin:0.2rem 0;font-size:1.12rem;">${escapeHtml(q.prompt)}</h2>
          <div style="background:var(--teal-soft);border:1px solid var(--teal-border);border-radius:10px;padding:0.85rem;color:var(--teal);font-size:0.92rem;">
            Your teacher will send a sample answer for you to deconstruct and improve shortly.
          </div>
        </div>
      `;
    } else {
      const currentText =
        draftTextByQ[q.id] ??
        (myAns?.answer_text && myAns.answer_text !== '[Handwritten work photo]' ? myAns.answer_text : baselineText);
      const submittedText = myAns?.answer_text && myAns.answer_text !== '[Handwritten work photo]' ? myAns.answer_text : '';
      const hasRewriteDiff = Boolean(baselineText && submittedText && baselineText.trim() !== submittedText.trim());
      const diff = hasRewriteDiff ? renderWordDiffHtml(baselineText, submittedText) : null;
      const reflectionVal = draftReflectionByQ[q.id] ?? (myAns?.reflection_text || '');
      const reflectionSaved = Boolean(myAns?.reflection_text && myAns.reflection_text.trim());
      const currentPhoto = myAns?.photo_data_url || '';
      const sampleHeading = ex?.tier_label ? `${escapeHtml(ex.tier_label)} Sample Answer (Original)` : 'Sample Answer (Original)';
      mainCard = `
        <div class="card flex-col gap-2">
          <div class="flex items-center justify-between">
            <span class="badge badge-deconstruct">Deconstruct Question</span>
            ${myAns ? `<span class="saved-pill">Rewrite Saved</span>` : ''}
          </div>
          <h2 style="margin:0.2rem 0;font-size:1.12rem;">${escapeHtml(q.prompt)}</h2>
          ${
            hasNewExemplar
              ? `
            <div style="background:var(--warning-soft);border:1px solid var(--warning-border);border-radius:8px;padding:0.6rem 0.75rem;display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
              <span style="font-size:0.84rem;color:var(--warning-ink);"><strong>New sample available</strong> — your current draft has been kept safe.</span>
              <button type="button" class="btn-sm btn-primary" style="background:var(--teal);" id="load-new-sample-btn">Load New Sample</button>
            </div>
          `
              : ''
          }
          ${
            baselineText
              ? `
            <div style="background:var(--surface-alt);border:1px solid var(--border);border-radius:8px;padding:0.65rem 0.8rem;">
              <div style="font-size:0.74rem;font-weight:700;color:var(--teal);text-transform:uppercase;margin-bottom:4px;">${sampleHeading}</div>
              <div style="font-size:0.92rem;line-height:1.5;white-space:pre-wrap;">${escapeHtml(baselineText)}</div>
            </div>
          `
              : ''
          }
          ${
            hasRewriteDiff
              ? `
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;font-size:0.76rem;color:var(--muted);">
              <strong>Your improvements vs original sample:</strong>
              <span><del style="background:var(--danger-soft);color:var(--danger-ink);padding:0 3px;border-radius:3px;">Removed</del> &nbsp; <ins style="background:var(--success-border);color:var(--success-ink);text-decoration:none;font-weight:700;padding:0 3px;border-radius:3px;">Added / Improved</ins></span>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0.5rem;">
              <div style="background:var(--primary-soft);border:1px solid var(--primary-border);border-radius:8px;padding:0.55rem 0.7rem;">
                <div style="font-size:0.72rem;font-weight:700;color:var(--primary-ink);text-transform:uppercase;margin-bottom:3px;">Original Sample</div>
                <div style="font-size:0.88rem;line-height:1.45;white-space:pre-wrap;">${diff.beforeHtml}</div>
              </div>
              <div style="background:var(--success-soft);border:1px solid var(--success-border);border-radius:8px;padding:0.55rem 0.7rem;">
                <div style="font-size:0.72rem;font-weight:700;color:var(--success);text-transform:uppercase;margin-bottom:3px;">Your Rewritten Version</div>
                <div style="font-size:0.88rem;line-height:1.45;white-space:pre-wrap;">${diff.afterHtml}</div>
              </div>
            </div>
          `
              : ''
          }
          ${
            currentPhoto
              ? `
            <div style="background:var(--primary-soft);border:1px solid var(--primary-border);border-radius:10px;padding:0.55rem;" class="flex-col gap-2">
              <div class="flex items-center justify-between gap-2">
                <span style="font-size:0.8rem;font-weight:700;color:var(--primary-ink);">📷 Handwritten Work Photo</span>
                <button type="button" class="btn-sm btn-danger" id="remove-photo-btn">Remove</button>
              </div>
              <img src="${currentPhoto}" alt="Your handwritten work" style="width:100%;max-height:240px;object-fit:contain;border-radius:8px;background:var(--surface);" />
            </div>
          `
              : ''
          }
          <label style="font-size:0.82rem;font-weight:700;margin-top:0.15rem;">Edit &amp; rewrite the sample answer below:</label>
          <textarea id="main-answer" rows="5" placeholder="Fix any errors and rewrite this answer...">${escapeHtml(currentText)}</textarea>
          <div style="background:var(--teal-soft);border:1px solid var(--teal-border);border-radius:8px;padding:0.6rem;" class="flex-col gap-1">
            <div class="flex items-center justify-between gap-2">
              <label for="reflection-answer" style="font-size:0.8rem;font-weight:700;color:var(--teal);">What errors did you fix / what did you improve? (optional)</label>
              ${reflectionSaved ? `<span class="saved-pill">Saved</span>` : ''}
            </div>
            <textarea id="reflection-answer" rows="2" placeholder="Briefly note the mistakes you spotted or improvements you made...">${escapeHtml(reflectionVal)}</textarea>
          </div>
          <div class="flex items-center justify-between gap-2 wrap">
            <label class="btn-secondary btn-sm" style="cursor:pointer;margin:0;display:inline-flex;align-items:center;gap:0.35rem;">
              📷 ${currentPhoto ? 'Update Photo' : 'Photo of Handwritten Work'}
              <input type="file" id="photo-file-input" accept="image/*" capture="environment" style="display:none;" />
            </label>
            <button class="btn-primary" style="background:var(--teal);" id="submit-main-btn">${myAns ? 'Update Rewritten Answer' : 'Submit Rewritten Answer'}</button>
          </div>
          <div class="muted" style="font-size:0.78rem;">Submitting as <strong>${escapeHtml(state.me.name)}</strong> • Sent privately to your teacher first</div>
        </div>
      `;
    }
  } else {
    // Open OR Directed-to-me
    const openEx = q.type === 'open' ? state.deconstruct_exemplar || null : null;
    if (!openEx && q.type === 'open') {
      if (!myAns?.answer_text && draftTextByQ[q.id] !== undefined && draftTextByQ[q.id] === deconstructBaselineByQ[q.id]) {
        delete draftTextByQ[q.id];
      }
      delete deconstructLoadedTierByQ[q.id];
      delete deconstructBaselineByQ[q.id];
    } else if (openEx && !deconstructLoadedTierByQ[q.id] && draftTextByQ[q.id] === undefined && !myAns?.answer_text) {
      draftTextByQ[q.id] = openEx.text;
      deconstructLoadedTierByQ[q.id] = openEx.tier_key;
      deconstructBaselineByQ[q.id] = openEx.text;
    }
    const openHasNewSample = Boolean(
      openEx &&
        (deconstructLoadedTierByQ[q.id] !== openEx.tier_key ||
          (draftTextByQ[q.id] !== undefined && draftTextByQ[q.id] !== openEx.text && !deconstructLoadedTierByQ[q.id]))
    );
    const currentText = draftTextByQ[q.id] ?? cleanResponseText(myAns?.answer_text);
    const firstText = cleanResponseText(myAns?.initial_answer_text);
    const secondText = cleanResponseText(myAns?.answer_text);
    const hasSecondText = Boolean(firstText && secondText && firstText !== secondText);
    const { firstPhoto, secondPhoto, hasTwoPhotos: hasSecondPhoto } = resolvePhotoSlots(myAns);
    const hasSecond = hasSecondText || hasSecondPhoto;
    const diff = hasSecondText ? renderWordDiffHtml(firstText, secondText) : null;
    const reflectionVal = draftReflectionByQ[q.id] ?? (myAns?.reflection_text || '');
    const reflectionSaved = Boolean(myAns?.reflection_text && myAns.reflection_text.trim());
    const photoBtnLabel = hasSecondPhoto
      ? 'Update 2nd Photo'
      : firstPhoto
        ? 'Add 2nd Updated Photo (End of Lesson)'
        : 'Snap / Upload 1st Photo (Start of Lesson)';
    const openSampleHeading = openEx?.tier_label
      ? `${escapeHtml(openEx.tier_label)} Sample Answer (Starter Prompt)`
      : 'Sample Answer (Starter Prompt — Edit & Improve)';
    mainCard = `
      <div class="card flex-col gap-2">
        <div class="flex items-center justify-between">
          <span class="badge ${q.type === 'directed' ? 'badge-directed' : 'badge-open'}">
            ${q.type === 'directed' ? 'Directed Question' : 'Open Question'}
          </span>
          ${myAns ? `<span class="saved-pill">${hasSecond ? 'Updated & Saved' : '1st Response Saved'}</span>` : ''}
        </div>
        ${q.type === 'directed' ? `<div class="directed-alert">Directed to you — please submit your response</div>` : ''}
        <h2 style="margin:0.2rem 0;font-size:1.12rem;">${escapeHtml(q.prompt)}</h2>
        ${
          openEx
            ? `
          <div style="background:var(--teal-soft);border:1px solid var(--teal-border);border-radius:8px;padding:0.65rem 0.8rem;" class="flex-col gap-1">
            <div class="flex items-center justify-between gap-2 wrap">
              <div style="font-size:0.74rem;font-weight:700;color:var(--teal);text-transform:uppercase;">${openSampleHeading}</div>
              ${
                openHasNewSample
                  ? `<button type="button" class="btn-sm btn-primary" style="background:var(--teal);" id="load-new-sample-btn">Load Sample into Box</button>`
                  : ''
              }
            </div>
            <div style="font-size:0.9rem;line-height:1.5;white-space:pre-wrap;">${escapeHtml(openEx.text)}</div>
          </div>
        `
            : ''
        }
        ${
          hasSecondText
            ? `
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;font-size:0.76rem;color:var(--muted);">
            <strong>What changed from your 1st draft:</strong>
            <span><del style="background:var(--danger-soft);color:var(--danger-ink);padding:0 3px;border-radius:3px;">Removed</del> &nbsp; <ins style="background:var(--success-border);color:var(--success-ink);text-decoration:none;font-weight:700;padding:0 3px;border-radius:3px;">Added / Improved</ins></span>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0.5rem;">
            <div style="background:var(--primary-soft);border:1px solid var(--primary-border);border-radius:8px;padding:0.55rem 0.7rem;">
              <div style="font-size:0.72rem;font-weight:700;color:var(--primary-ink);text-transform:uppercase;margin-bottom:3px;">1st Response (Start)</div>
              <div style="font-size:0.88rem;line-height:1.45;white-space:pre-wrap;">${diff.beforeHtml}</div>
            </div>
            <div style="background:var(--success-soft);border:1px solid var(--success-border);border-radius:8px;padding:0.55rem 0.7rem;">
              <div style="font-size:0.72rem;font-weight:700;color:var(--success);text-transform:uppercase;margin-bottom:3px;">2nd Response (Updated)</div>
              <div style="font-size:0.88rem;line-height:1.45;white-space:pre-wrap;">${diff.afterHtml}</div>
            </div>
          </div>
        `
            : ''
        }
        ${
          hasSecondPhoto
            ? `
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:0.5rem;">
            <div style="background:var(--primary-soft);border:1px solid var(--primary-border);border-radius:8px;padding:0.5rem;">
              <div style="font-size:0.72rem;font-weight:700;color:var(--primary-ink);text-transform:uppercase;margin-bottom:4px;">1st Photo (Start)</div>
              <img src="${firstPhoto}" alt="1st handwritten work" style="width:100%;max-height:220px;object-fit:contain;border-radius:6px;background:var(--surface);" />
            </div>
            <div style="background:var(--success-soft);border:1px solid var(--success-border);border-radius:8px;padding:0.5rem;">
              <div class="flex items-center justify-between gap-1" style="margin-bottom:4px;">
                <span style="font-size:0.72rem;font-weight:700;color:var(--success);text-transform:uppercase;">2nd Photo (Updated)</span>
                <button type="button" class="btn-sm btn-danger" style="padding:2px 6px;font-size:0.7rem;" id="remove-photo-btn">Remove 2nd</button>
              </div>
              <img src="${secondPhoto}" alt="2nd updated handwritten work" style="width:100%;max-height:220px;object-fit:contain;border-radius:6px;background:var(--surface);" />
            </div>
          </div>
        `
            : firstPhoto
              ? `
          <div style="background:var(--primary-soft);border:1px solid var(--primary-border);border-radius:10px;padding:0.55rem;" class="flex-col gap-2">
            <div class="flex items-center justify-between gap-2">
              <span style="font-size:0.8rem;font-weight:700;color:var(--primary-ink);">📷 1st Photo Saved (Start of Lesson)</span>
              <button type="button" class="btn-sm btn-danger" id="remove-photo-btn">Remove</button>
            </div>
            <img src="${firstPhoto}" alt="Your 1st handwritten work" style="width:100%;max-height:240px;object-fit:contain;border-radius:8px;background:var(--surface);" />
          </div>
        `
              : ''
        }
        ${
          hasSecond
            ? `
          <div style="background:var(--warning-soft);border:2px solid var(--warning-border);border-radius:10px;padding:0.7rem;" class="flex-col gap-2">
            <div class="flex items-center justify-between gap-2">
              <strong style="font-size:0.9rem;color:var(--warning-ink);">What have you learnt from this lesson?</strong>
              ${reflectionSaved ? `<span class="saved-pill">Reflection Saved</span>` : ''}
            </div>
            <textarea id="reflection-answer" rows="2" placeholder="Summarise the key knowledge, concepts, or details you learnt today...">${escapeHtml(reflectionVal)}</textarea>
            <div class="flex items-center justify-between gap-2 wrap">
              <span class="muted" style="font-size:0.76rem;">Included underneath your Before &amp; After comparison</span>
              <button class="btn-primary btn-sm" style="background:var(--warning-border);" id="submit-reflection-btn">
                ${reflectionSaved ? 'Update Reflection' : 'Save Reflection'}
              </button>
            </div>
          </div>
        `
            : myAns
              ? `<div class="muted" style="font-size:0.8rem;">Your 1st response is saved. At the end of the lesson, update your text or tap <strong>Add 2nd Updated Photo</strong> to compare your progress and reflect on what you learnt.</div>`
              : ''
        }
        <textarea id="main-answer" rows="3" placeholder="${myAns ? 'Update and improve your written answer here...' : 'Type your response here (or snap a photo of handwritten work below)...'}">${escapeHtml(currentText)}</textarea>
        <div class="flex items-center justify-between gap-2 wrap">
          <label class="btn-secondary btn-sm" style="cursor:pointer;margin:0;display:inline-flex;align-items:center;gap:0.35rem;">
            📷 ${photoBtnLabel}
            <input type="file" id="photo-file-input" accept="image/*" capture="environment" style="display:none;" />
          </label>
          <button class="btn-primary" id="submit-main-btn">${myAns ? 'Resubmit Updated Answer' : 'Submit Answer'}</button>
        </div>
        <div class="muted" style="font-size:0.78rem;">Submitting as <strong>${escapeHtml(state.me.name)}</strong> • Sent privately to your teacher first</div>
      </div>
    `;
  }

  // Discreet Stretch Question card(s) (ONLY rendered if server routed them to this student)
  const stretchList = state.stretch_questions?.length
    ? state.stretch_questions
    : state.stretch_question
      ? [state.stretch_question]
      : [];
  const stretchCard = stretchList
    .map((sq, idx) => {
      const sqAns = state.my_responses[sq.id];
      const sqText = draftTextByQ[sq.id] ?? (sqAns?.answer_text && sqAns.answer_text !== '[Handwritten work photo]' ? sqAns.answer_text : '');
      const sqFirstPhoto = sqAns?.initial_photo_data_url || sqAns?.photo_data_url || '';
      const sqSecondPhoto = sqAns?.photo_data_url || '';
      const sqTwoPhotos = Boolean(sqFirstPhoto && sqSecondPhoto && sqFirstPhoto !== sqSecondPhoto);
      const sqPhotoLabel = sqTwoPhotos
        ? 'Update 2nd Photo'
        : sqFirstPhoto
          ? 'Add 2nd Updated Photo'
          : 'Photo of Handwritten Work';
      return `
        <div class="stretch-card flex-col gap-2">
          <div class="flex items-center justify-between">
            <span class="badge badge-stretch">Extra Challenge${stretchList.length > 1 ? ` ${idx + 1}` : ''}</span>
            ${sqAns ? `<span class="saved-pill">Submitted</span>` : ''}
          </div>
          <p style="margin:0.2rem 0;font-weight:700;font-size:1rem;">${escapeHtml(sq.prompt)}</p>
          ${
            sqTwoPhotos
              ? `
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:0.5rem;">
              <div style="background:var(--primary-soft);border:1px solid var(--primary-border);border-radius:8px;padding:0.45rem;">
                <div style="font-size:0.72rem;font-weight:700;color:var(--primary-ink);text-transform:uppercase;margin-bottom:4px;">1st Photo</div>
                <img src="${sqFirstPhoto}" alt="1st handwritten challenge work" style="width:100%;max-height:190px;object-fit:contain;border-radius:6px;background:var(--surface);" />
              </div>
              <div style="background:var(--success-soft);border:1px solid var(--success-border);border-radius:8px;padding:0.45rem;">
                <div class="flex items-center justify-between gap-1" style="margin-bottom:4px;">
                  <span style="font-size:0.72rem;font-weight:700;color:var(--success);text-transform:uppercase;">2nd Photo</span>
                  <button type="button" class="btn-sm btn-danger" style="padding:2px 6px;font-size:0.7rem;" data-stretch-remove-photo="${escapeHtml(sq.id)}">Remove 2nd</button>
                </div>
                <img src="${sqSecondPhoto}" alt="2nd handwritten challenge work" style="width:100%;max-height:190px;object-fit:contain;border-radius:6px;background:var(--surface);" />
              </div>
            </div>
          `
              : sqFirstPhoto
                ? `
            <div style="background:var(--primary-soft);border:1px solid var(--primary-border);border-radius:8px;padding:0.5rem;" class="flex-col gap-1">
              <div class="flex items-center justify-between gap-2">
                <span style="font-size:0.78rem;font-weight:700;color:var(--primary-ink);">📷 Handwritten Work Photo Saved</span>
                <button type="button" class="btn-sm btn-danger" data-stretch-remove-photo="${escapeHtml(sq.id)}">Remove</button>
              </div>
              <img src="${sqFirstPhoto}" alt="Handwritten challenge work" style="width:100%;max-height:220px;object-fit:contain;border-radius:6px;background:var(--surface);" />
            </div>
          `
                : ''
          }
          <textarea data-stretch-input="${escapeHtml(sq.id)}" rows="3" placeholder="Write your extended explanation (or snap a photo of handwritten work below)...">${escapeHtml(sqText)}</textarea>
          <div class="flex items-center justify-between gap-2 wrap">
            <label class="btn-secondary btn-sm" style="cursor:pointer;margin:0;display:inline-flex;align-items:center;gap:0.35rem;">
              📷 ${sqPhotoLabel}
              <input type="file" data-stretch-photo="${escapeHtml(sq.id)}" accept="image/*" capture="environment" style="display:none;" />
            </label>
            <button class="btn-primary" style="background:var(--purple);" data-submit-stretch="${escapeHtml(sq.id)}">
              ${sqAns ? 'Update Challenge' : 'Submit Challenge'}
            </button>
          </div>
          <span class="muted" style="font-size:0.76rem;">Uploading as <strong>${escapeHtml(state.me.name)}</strong> • Visible only to you and your teacher</span>
        </div>
      `;
    })
    .join('');

  app.innerHTML = `
    ${errorMsg ? `<div class="error-msg">${escapeHtml(errorMsg)}</div>` : ''}
    ${mainCard}
    ${stretchCard}
  `;

  // Wire handlers
  app.querySelectorAll('[data-opt]').forEach((btn) => {
    btn.onclick = () => submitResponse(q.id, { selected_option: Number(btn.dataset.opt) });
  });

  const loadNewSampleBtn = document.getElementById('load-new-sample-btn');
  if (loadNewSampleBtn && state.deconstruct_exemplar) {
    loadNewSampleBtn.onclick = () => {
      const ex = state.deconstruct_exemplar;
      draftTextByQ[q.id] = ex.text;
      deconstructLoadedTierByQ[q.id] = ex.tier_key;
      deconstructBaselineByQ[q.id] = ex.text;
      render();
    };
  }

  const mainInput = document.getElementById('main-answer');
  if (mainInput) {
    mainInput.oninput = () => {
      draftTextByQ[q.id] = mainInput.value;
    };
    document.getElementById('submit-main-btn').onclick = () => {
      const val = mainInput.value.trim();
      if (!val) return;
      const payload = { answer_text: val };
      if (q.type === 'deconstruct') {
        const baseline = deconstructBaselineByQ[q.id] || state.deconstruct_exemplar?.text || '';
        if (baseline) payload.initial_answer_text = baseline;
        const reflEl = document.getElementById('reflection-answer');
        const reflVal = reflEl ? reflEl.value.trim() : '';
        if (reflVal) payload.reflection_text = reflVal;
      }
      submitResponse(q.id, payload);
    };
  }

  const reflInput = document.getElementById('reflection-answer');
  if (reflInput) {
    reflInput.oninput = () => {
      draftReflectionByQ[q.id] = reflInput.value;
    };
    const reflBtn = document.getElementById('submit-reflection-btn');
    if (reflBtn) {
      reflBtn.onclick = () => {
        const val = reflInput.value.trim();
        if (!val) return;
        submitResponse(q.id, { reflection_text: val });
      };
    }
  }

  const photoInput = document.getElementById('photo-file-input');
  if (photoInput) {
    photoInput.onchange = async () => {
      const file = photoInput.files?.[0];
      if (!file) return;
      try {
        errorMsg = '';
        const dataUrl = await compressImageFile(file);
        const curText = mainInput?.value.trim() || '';
        const payload = { photo_data_url: dataUrl };
        if (curText) payload.answer_text = curText;
        else if (!myAns?.answer_text) payload.answer_text = '[Handwritten work photo]';
        if (q.type === 'deconstruct') {
          const baseline = deconstructBaselineByQ[q.id] || state.deconstruct_exemplar?.text || '';
          if (baseline) payload.initial_answer_text = baseline;
        }
        await submitResponse(q.id, payload);
      } catch (err) {
        errorMsg = err?.message || 'Could not process photo — please try another image.';
        render();
      }
    };
  }
  const removePhotoBtn = document.getElementById('remove-photo-btn');
  if (removePhotoBtn) {
    removePhotoBtn.onclick = () => submitResponse(q.id, { photo_data_url: '' });
  }

  app.querySelectorAll('[data-stretch-input]').forEach((el) => {
    const qid = el.dataset.stretchInput;
    el.oninput = () => {
      draftTextByQ[qid] = el.value;
    };
  });
  app.querySelectorAll('[data-stretch-photo]').forEach((inp) => {
    inp.onchange = async () => {
      const qid = inp.dataset.stretchPhoto;
      const file = inp.files?.[0];
      if (!file) return;
      try {
        errorMsg = '';
        const dataUrl = await compressImageFile(file);
        const txtEl = app.querySelector(`[data-stretch-input="${CSS.escape(qid)}"]`);
        const curText = txtEl?.value.trim() || '';
        const existingAns = state.my_responses[qid];
        const payload = { photo_data_url: dataUrl };
        if (curText) payload.answer_text = curText;
        else if (!existingAns?.answer_text) payload.answer_text = '[Handwritten work photo]';
        await submitResponse(qid, payload);
      } catch (err) {
        errorMsg = err?.message || 'Could not process photo — please try another image.';
        render();
      }
    };
  });
  app.querySelectorAll('[data-stretch-remove-photo]').forEach((btn) => {
    btn.onclick = () => submitResponse(btn.dataset.stretchRemovePhoto, { photo_data_url: '' });
  });
  app.querySelectorAll('[data-submit-stretch]').forEach((btn) => {
    btn.onclick = () => {
      const qid = btn.dataset.submitStretch;
      const el = app.querySelector(`[data-stretch-input="${CSS.escape(qid)}"]`);
      const val = el?.value.trim() || '';
      if (!val) return;
      submitResponse(qid, { answer_text: val });
    };
  });
}

fetchInitial();
