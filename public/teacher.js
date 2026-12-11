import { launchGemini, importFromClipboard, parseGeminiOutput } from '/gemini.js';
import { extractTextFromFileBuffer, parseImportedText } from '/lib/text-importer.mjs';
import { buildResponsesCsv, buildResponsesHtml, buildResponsesPlainText, hasUpdatedResponse, renderWordDiffHtml, sanitizeFilename } from '/lib/response-exporter.mjs';
import { buildHandwritingPrompt, buildPhotoBatchPdf, collectPhotoItems, parseHandwritingOutput, splitPhotoBatches } from '/lib/handwriting-batch.mjs';

const app = document.getElementById('app');
const teacherPicker = document.getElementById('teacher-picker');
const navTabs = document.getElementById('nav-tabs');

let bootstrap = { teachers: [], rosters: [], activities: [], sessions: [] };
let currentTeacherId = 't_default';
let activeSessionCode = new URLSearchParams(window.location.search).get('code')?.toUpperCase() || '';
let activeTab = 'rosters';
let selectedRosterId = '';
let sessionState = null;
let es = null;
let networkInfo = { join_origin: window.location.origin };
let exportNotice = '';
let handwritingState = { status: '', statusType: 'info', pendingItemsByScope: {}, tidyEverydayWords: true };

// Authoring form state
let draftTitle = '';
let draftQuestions = [
  { type: 'mcq', prompt: '', options: ['', '', '', ''], correct_option: 0 },
  { type: 'open', prompt: '', options: [], correct_option: null },
];
let docImportState = {
  text: '',
  fileName: '',
  status: '',
  statusType: 'info',
};
let geminiState = {
  subject: 'Computing',
  topic: '',
  level: 'Level 3 / BTEC',
  count: 3,
  mix: 'custom',
  customTypes: ['mcq', 'open', 'stretch', 'mcq', 'open', 'stretch', 'mcq', 'open', 'mcq', 'open'],
  status: '',
  statusType: 'info',
  lastPrompt: '',
  showPromptBox: false,
};
let libraryFilter = 'all';
let librarySearch = '';

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function typeBadge(type) {
  const map = {
    mcq: ['MCQ', 'badge-mcq'],
    open: ['Open', 'badge-open'],
    directed: ['Directed', 'badge-directed'],
    stretch: ['Stretch', 'badge-stretch'],
    deconstruct: ['Deconstruct', 'badge-deconstruct'],
  };
  const [label, cls] = map[type] || [type, 'badge-neutral'];
  return `<span class="badge ${cls}">${label}</span>`;
}

async function loadBootstrap() {
  const res = await fetch('/api/bootstrap');
  bootstrap = await res.json();
  if (!bootstrap.teachers.some((t) => t.id === currentTeacherId) && bootstrap.teachers[0]) {
    currentTeacherId = bootstrap.teachers[0].id;
  }
  teacherPicker.innerHTML = bootstrap.teachers
    .map((t) => `<option value="${escapeHtml(t.id)}" ${t.id === currentTeacherId ? 'selected' : ''}>${escapeHtml(t.name)} (${escapeHtml(t.department)})</option>`)
    .join('');

  if (!selectedRosterId && bootstrap.rosters[0]) {
    selectedRosterId = bootstrap.rosters[0].id;
  } else if (selectedRosterId && !bootstrap.rosters.some((r) => r.id === selectedRosterId)) {
    selectedRosterId = bootstrap.rosters[0]?.id || '';
  }

  if (!activeSessionCode && bootstrap.sessions[0]) {
    activeSessionCode = bootstrap.sessions[0].code;
  }
  if (activeSessionCode) connectSession(activeSessionCode);
  updateTabsUI();
  render();
}

function connectSession(code) {
  if (es) es.close();
  activeSessionCode = code.toUpperCase();
  es = new EventSource(`/api/sessions/${encodeURIComponent(activeSessionCode)}/events?role=teacher`);
  es.addEventListener('state', (ev) => {
    sessionState = JSON.parse(ev.data);
    if (activeTab === 'live') render();
  });
  es.addEventListener('ended', async () => {
    es.close();
    sessionState = null;
    activeSessionCode = '';
    await loadBootstrap();
    if (activeTab === 'live') activeTab = 'library';
    setTabUI();
    render();
  });
}

async function controlSession(patch) {
  if (!sessionState) return;
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionState.code)}/control`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (res.ok) {
    sessionState = await res.json();
    render();
  }
}

async function moderateResponse(respId, patch) {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionState.code)}/responses/${encodeURIComponent(respId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (res.ok) {
    sessionState = await res.json();
    render();
  }
}

async function launchSession(activityId, rosterId) {
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ activity_id: activityId, roster_id: rosterId, teacher_id: currentTeacherId }),
  });
  if (res.ok) {
    sessionState = await res.json();
    activeTab = 'live';
    updateTabsUI();
    connectSession(sessionState.code);
    await loadBootstrap();
  }
}

function updateTabsUI() {
  navTabs.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === activeTab);
  });
}

function renderLiveTab() {
  if (!sessionState) {
    return `
      <div class="card flex-col gap-2">
        <h2 style="margin:0;">No active session selected</h2>
        <p class="muted" style="margin:0;">Create a class roster first, then launch a Starter Activity from the Activity Library.</p>
        <div class="flex gap-2 wrap" style="margin-top:0.4rem;">
          <button class="btn-primary" id="empty-go-rosters">1. Create a Class / Subject</button>
          <button class="btn-secondary" id="empty-go-library">2. Open Activity Library</button>
        </div>
      </div>
    `;
  }

  const s = sessionState;
  const nonStretch = s.activity.questions.filter((q) => q.type !== 'stretch');
  const stretchQ = s.activity.questions.find((q) => q.type === 'stretch') || null;
  const activeQ = s.activity.questions.find((q) => q.id === s.active_question_id) || nonStretch[0];
  const activeResponses = activeQ ? s.responses.filter((r) => r.question_id === activeQ.id) : [];
  const stretchResponses = stretchQ ? s.responses.filter((r) => r.question_id === stretchQ.id) : [];
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

  let mcqSummaryHtml = '';
  if (activeQ && activeQ.type === 'mcq') {
    const visibleResps = activeResponses.filter((r) => !r.is_hidden);
    const total = visibleResps.length;
    mcqSummaryHtml = `
      <div class="card flex-col gap-2">
        <div class="flex items-center justify-between wrap gap-2">
          <strong>MCQ Live Breakdown (${total} votes)</strong>
          <button class="btn-sm ${s.show_correct_mcq ? 'btn-success' : 'btn-secondary'}" id="toggle-correct-btn">
            ${s.show_correct_mcq ? 'Correct Answer Shown' : 'Show Correct Answer'}
          </button>
        </div>
        ${activeQ.options
          .map((opt, idx) => {
            const count = visibleResps.filter((r) => r.selected_option === idx).length;
            const pct = total > 0 ? Math.round((count / total) * 100) : 0;
            const isCorrect = activeQ.correct_option === idx;
            return `
              <div class="flex items-center gap-2">
                <span class="mono" style="font-weight:800;width:20px;">${letters[idx]}</span>
                <span style="min-width:140px;font-size:0.88rem;font-weight:${isCorrect ? '700' : '500'};">
                  ${escapeHtml(opt)} ${isCorrect ? '✓' : ''}
                </span>
                <div class="mcq-mini-bar"><div class="mcq-mini-fill" style="width:${pct}%"></div></div>
                <span class="mono" style="font-size:0.82rem;min-width:62px;text-align:right;">${count} (${pct}%)</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  const joinOrigin = (s.custom_join_url || networkInfo.join_origin || window.location.origin).replace(/\/+$/, '');
  const fullJoinUrl = `${joinOrigin}/join/${s.code}`;

  return `
    <div class="card flex items-center justify-between wrap gap-2">
      <div class="flex items-center gap-3 wrap">
        <div>
          <div class="muted" style="font-size:0.75rem;font-weight:700;text-transform:uppercase;">Live Room Code</div>
          <div class="mono" style="font-size:1.5rem;font-weight:900;color:var(--primary);letter-spacing:0.1em;">${escapeHtml(s.code)}</div>
        </div>
        <div>
          <div style="font-weight:800;font-size:1.05rem;">${escapeHtml(s.activity.title)}</div>
          <div class="muted" style="font-size:0.85rem;">${escapeHtml(s.roster.name)} • ${s.joined_student_ids.length} joined</div>
          <div class="muted" style="font-size:0.78rem;margin-top:2px;">Phones: scan QR on Board • Lab PCs: copy link for Teams/VLE or enter code <strong>${escapeHtml(s.code)}</strong></div>
        </div>
      </div>
      <div class="flex items-center gap-2 wrap">
        <select id="session-switcher" style="width:auto;">
          ${bootstrap.sessions
            .map((sess) => `<option value="${escapeHtml(sess.code)}" ${sess.code === s.code ? 'selected' : ''}>Room ${escapeHtml(sess.code)} — ${escapeHtml(sess.activity_title)}</option>`)
            .join('')}
        </select>
        <button class="btn-sm btn-secondary" id="copy-join-link-btn" data-join-url="${escapeHtml(fullJoinUrl)}">Copy PC Join Link</button>
        <button class="btn-sm ${s.qr_expanded ? 'btn-primary' : 'btn-secondary'}" id="toggle-large-qr-btn">
          ${s.qr_expanded ? 'Large QR: ON' : 'Large QR'}
        </button>
        <a class="btn-secondary btn-sm" style="text-decoration:none;" href="/board/${escapeHtml(s.code)}" target="_blank">Open Board</a>
        <a class="btn-secondary btn-sm" style="text-decoration:none;" href="/join/${escapeHtml(s.code)}" target="_blank">Open Student Join</a>
        <button class="btn-danger btn-sm" id="end-session-btn" title="End this session and wipe all student names from the system">End Session &amp; Wipe Names</button>
      </div>
    </div>

    <div class="live-grid">
      <!-- LEFT: Control Deck -->
      <div class="flex-col gap-3">
        <div class="card flex-col gap-2">
          <strong style="font-size:0.9rem;">1. Active Board Question</strong>
          <div class="flex-col gap-2">
            ${nonStretch
              .map(
                (q, i) => `
              <button class="q-item ${activeQ && activeQ.id === q.id ? 'active' : ''}" data-select-q="${escapeHtml(q.id)}">
                <div class="flex items-center justify-between">
                  ${typeBadge(q.type)}
                  <span class="muted" style="font-size:0.75rem;">Q${i + 1}</span>
                </div>
                <div style="font-size:0.88rem;font-weight:600;color:var(--text);">${escapeHtml(q.prompt)}</div>
              </button>
            `
              )
              .join('')}
          </div>
          ${
            (() => {
              const stretchQs = s.activity.questions.filter((q) => q.type === 'stretch');
              if (stretchQs.length === 0) return '';
              const joinedStudents = s.roster.students.filter((st) => s.joined_student_ids.includes(st.id));
              return `
                <div style="margin-top:0.4rem;padding:0.75rem;background:var(--purple-soft);border-radius:10px;border:1px solid #c4b5fd;" class="flex-col gap-2">
                  <div class="flex items-center justify-between gap-2 wrap">
                    <span class="badge badge-stretch">Discreet Stretch (${stretchQs.length})</span>
                    <button class="btn-sm ${s.stretch_enabled ? 'btn-primary' : 'btn-secondary'}" style="${s.stretch_enabled ? 'background:var(--purple);' : ''}" id="toggle-stretch-btn">
                      ${s.stretch_enabled ? 'Sent to Assigned' : 'Disabled'}
                    </button>
                  </div>
                  ${stretchQs
                    .map(
                      (sq, idx) => `
                    <div class="flex items-center justify-between gap-2" style="background:#ffffff;padding:0.45rem 0.6rem;border-radius:8px;border:1px solid #ddd6fe;">
                      <div style="font-size:0.82rem;color:#3b0764;flex:1;">
                        <strong>S${idx + 1}:</strong> ${escapeHtml(sq.prompt)}
                      </div>
                      <button class="btn-sm ${activeQ && activeQ.id === sq.id ? 'btn-primary' : 'btn-secondary'}" data-select-q="${escapeHtml(sq.id)}" title="Put this stretch question on the Board">
                        ${activeQ && activeQ.id === sq.id ? 'On Board' : 'Put on Board'}
                      </button>
                    </div>
                  `
                    )
                    .join('')}
                  <div>
                    <div style="font-size:0.76rem;font-weight:700;color:#5b21b6;margin-bottom:0.35rem;">Assign stretch to joined students (before putting on Board):</div>
                    ${
                      joinedStudents.length > 0
                        ? `<div class="chip-grid">
                            ${joinedStudents
                              .map(
                                (st) => `<button type="button" class="student-chip ${st.is_stretch ? 'directed-on' : ''}" data-assign-stretch="${escapeHtml(st.id)}" data-val="${!st.is_stretch}" title="Click to toggle stretch assignment">
                                  ${escapeHtml(st.name)} ${st.is_stretch ? '✦' : ''}
                                </button>`
                              )
                              .join('')}
                          </div>`
                        : `<div class="muted" style="font-size:0.78rem;">Waiting for students to join via QR code…</div>`
                    }
                  </div>
                </div>
              `;
            })()
          }
        </div>

        ${
          activeQ && activeQ.type === 'directed'
            ? `
          <div class="card flex-col gap-2">
            <strong style="font-size:0.9rem;">Directed Question Targets</strong>
            <p class="muted" style="margin:0;font-size:0.8rem;">Tap student(s) to direct this question to their screen.</p>
            <div class="chip-grid">
              ${s.roster.students
                .map((st) => {
                  const on = s.directed_student_ids.includes(st.id);
                  return `<button class="student-chip ${on ? 'directed-on' : ''}" data-direct-student="${escapeHtml(st.id)}">${escapeHtml(st.name)} ${on ? '★' : ''}</button>`;
                })
                .join('')}
            </div>
          </div>
        `
            : ''
        }

        <div class="card flex-col gap-2">
          <div class="flex items-center justify-between">
            <strong style="font-size:0.9rem;">Timer & Board Theme</strong>
            <span class="mono" style="font-size:1.1rem;font-weight:800;">${formatTime(s.timer_remaining)}</span>
          </div>
          <div class="flex gap-1 wrap">
            <button class="btn-sm ${s.timer_running ? 'btn-danger' : 'btn-primary'}" id="timer-toggle-btn">
              ${s.timer_running ? 'Pause' : 'Start'}
            </button>
            <button class="btn-sm btn-secondary" id="timer-add-btn">+1 min</button>
            <button class="btn-sm btn-secondary" id="timer-reset-btn">Reset</button>
          </div>
          <div class="flex gap-1 wrap" style="margin-top:0.25rem;">
            ${['light', 'dark', 'cream']
              .map(
                (t) => `<button class="btn-sm ${s.board_theme === t ? 'btn-primary' : 'btn-secondary'}" data-board-theme="${t}">Board: ${t}</button>`
              )
              .join('')}
          </div>
        </div>

        <div class="card flex-col gap-2">
          <strong style="font-size:0.9rem;">Joined Students (click to release seat)</strong>
          <div class="chip-grid">
            ${s.roster.students
              .map((st) => {
                const joined = s.joined_student_ids.includes(st.id);
                return `<button class="student-chip ${joined ? 'joined' : ''}" ${joined ? `data-release-seat="${escapeHtml(st.id)}" title="Click to release seat"` : 'disabled'}>
                  ${escapeHtml(st.name)}${st.is_stretch ? ' ✦' : ''}
                </button>`;
              })
              .join('')}
          </div>
        </div>
      </div>

      <!-- RIGHT: Private Response Inbox & Board Reveal -->
      <div class="flex-col gap-3">
        <div class="card flex items-center justify-between wrap gap-2">
          <div>
            <strong style="font-size:0.95rem;">Board Projection Controls</strong>
            <div class="muted" style="font-size:0.8rem;">Responses stay private here until you reveal them.</div>
          </div>
          <div class="flex items-center gap-1 wrap">
            <button class="btn-sm ${s.reveal_mode === 'hidden' ? 'btn-primary' : 'btn-secondary'}" data-reveal-mode="hidden">Hide on Board</button>
            <button class="btn-sm ${s.reveal_mode === 'selected' ? 'btn-primary' : 'btn-secondary'}" data-reveal-mode="selected">Reveal Selected</button>
            <button class="btn-sm ${s.reveal_mode === 'all' ? 'btn-success' : 'btn-secondary'}" data-reveal-mode="all">Reveal All</button>
            <button class="btn-sm ${!s.anonymise_board ? 'btn-success' : 'btn-secondary'}" id="toggle-anon-btn">
              ${s.anonymise_board ? 'Show Names' : 'Names: Shown'}
            </button>
          </div>
        </div>

        ${mcqSummaryHtml}

        ${
          activeQ &&
          (activeQ.type === 'deconstruct' ||
            (activeQ.type === 'open' &&
              activeQ.exemplars &&
              (activeQ.exemplars.poor || activeQ.exemplars.good || activeQ.exemplars.excellent)))
            ? (() => {
                const isOpenScaffold = activeQ.type === 'open';
                const ex = activeQ.exemplars || {};
                const boardTiers = Array.isArray(s.deconstruct_board_tiers) ? s.deconstruct_board_tiers : [];
                const studentTier = s.deconstruct_student_tier || '';
                const showLabels = Boolean(s.deconstruct_show_labels);
                const tierMeta = [
                  { key: 'poor', label: 'Poor', color: '#b91c1c', border: '#fecaca', bg: '#fef2f2', desc: 'Obvious errors & misunderstandings' },
                  { key: 'good', label: 'Good', color: '#b45309', border: '#fde68a', bg: '#fffbeb', desc: 'Mostly accurate with identifiable errors' },
                  { key: 'excellent', label: 'Excellent', color: '#15803d', border: '#bbf7d0', bg: '#f0fdf4', desc: 'Full-marks A-Level standard' },
                ];
                return `
          <div class="card flex-col gap-2" style="border:2px solid #14b8a6;background:#f0fdfa;">
            <div class="flex items-center justify-between wrap gap-2">
              <div>
                <strong style="font-size:0.95rem;color:#0f766e;">${isOpenScaffold ? 'Teacher Guidance &amp; Optional Sample Prompts' : 'Deconstruct Question Controls'}</strong>
                <div class="muted" style="font-size:0.78rem;">${
                  isOpenScaffold
                    ? 'Students start from a blank screen/paper by default, or send a sample answer below to prompt editing &amp; improvement.'
                    : 'Choose independently what to show on the Board and which sample answer students receive to edit.'
                }</div>
              </div>
              <button class="btn-sm ${showLabels ? 'btn-primary' : 'btn-secondary'}" id="toggle-deconstruct-labels-btn" title="Show or hide Poor/Good/Excellent labels on the Board and student devices">
                Tier Labels: ${showLabels ? 'Shown' : 'Hidden'}
              </button>
            </div>
            <div style="background:#ffffff;border:1px solid #99f6e4;border-radius:10px;padding:0.65rem;" class="flex-col gap-2">
              <div class="flex items-center justify-between wrap gap-2">
                <strong style="font-size:0.82rem;color:#0f766e;">Show on Board (multi-select):</strong>
                <div class="flex gap-1 wrap">
                  ${
                    activeQ.answer_guide
                      ? `<button class="btn-sm ${s.show_answer_guide ? 'btn-success' : 'btn-secondary'}" id="toggle-answer-guide-btn">How to Answer: ${s.show_answer_guide ? 'On' : 'Off'}</button>`
                      : ''
                  }
                  ${tierMeta
                    .filter((t) => ex[t.key])
                    .map(
                      (t) => `
                    <button class="btn-sm ${boardTiers.includes(t.key) ? 'btn-success' : 'btn-secondary'}" data-live-board-tier="${t.key}">
                      ${t.label}: ${boardTiers.includes(t.key) ? 'On' : 'Off'}
                    </button>
                  `
                    )
                    .join('')}
                </div>
              </div>
              <div class="flex items-center justify-between wrap gap-2" style="border-top:1px solid var(--border);padding-top:0.5rem;">
                <strong style="font-size:0.82rem;color:#0f766e;">${isOpenScaffold ? 'Send Sample Prompt to Students:' : 'Send to Students to Edit:'}</strong>
                <div class="flex gap-1 wrap">
                  <button class="btn-sm ${!studentTier ? 'btn-primary' : 'btn-secondary'}" data-live-student-tier="">${isOpenScaffold ? 'None (Blank Screen)' : 'None (Hold)'}</button>
                  ${tierMeta
                    .filter((t) => ex[t.key])
                    .map(
                      (t) => `
                    <button class="btn-sm ${studentTier === t.key ? 'btn-primary' : 'btn-secondary'}" style="${studentTier === t.key ? 'background:#0f766e;' : ''}" data-live-student-tier="${t.key}">
                      ${t.label}${studentTier === t.key ? ' ✓' : ''}
                    </button>
                  `
                    )
                    .join('')}
                </div>
              </div>
            </div>
            ${
              activeQ.answer_guide
                ? `
              <div style="background:#ffffff;border:1px solid #bfdbfe;border-radius:10px;padding:0.65rem;" class="flex-col gap-1">
                <strong style="font-size:0.82rem;color:var(--primary-hover);">How to Answer (Structure, Knowledge &amp; A-Level Resources)</strong>
                <div style="font-size:0.86rem;white-space:pre-wrap;line-height:1.45;">${escapeHtml(activeQ.answer_guide)}</div>
              </div>
            `
                : ''
            }
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0.5rem;">
              ${tierMeta
                .filter((t) => ex[t.key])
                .map(
                  (t) => `
                <div style="background:${t.bg};border:1px solid ${t.border};border-radius:10px;padding:0.6rem;" class="flex-col gap-1">
                  <div class="flex items-center justify-between gap-1">
                    <strong style="font-size:0.82rem;color:${t.color};">${t.label}</strong>
                    <span class="muted" style="font-size:0.72rem;">${t.desc}</span>
                  </div>
                  <div style="font-size:0.84rem;white-space:pre-wrap;line-height:1.45;">${escapeHtml(ex[t.key])}</div>
                </div>
              `
                )
                .join('')}
            </div>
          </div>
        `;
              })()
            : activeQ && (activeQ.answer_guide || activeQ.model_answer)
            ? `
          <div class="card flex-col gap-2" style="border:2px solid #cbd5e1;background:#f8fafc;">
            <div class="flex items-center justify-between wrap gap-2">
              <div>
                <strong style="font-size:0.95rem;">Teacher Guidance &amp; A-Level Model Answer</strong>
                <div class="muted" style="font-size:0.78rem;">Visible to you only until you click Show on Board.</div>
              </div>
            </div>
            ${
              activeQ.answer_guide
                ? `
              <div style="background:#ffffff;border:1px solid #bfdbfe;border-radius:10px;padding:0.7rem;" class="flex-col gap-1">
                <div class="flex items-center justify-between gap-2 wrap">
                  <strong style="font-size:0.84rem;color:var(--primary-hover);">How to Answer (Structure, Knowledge &amp; A-Level Resources)</strong>
                  <button class="btn-sm ${s.show_answer_guide ? 'btn-success' : 'btn-secondary'}" id="toggle-answer-guide-btn">
                    ${s.show_answer_guide ? 'Shown on Board' : 'Show on Board'}
                  </button>
                </div>
                <div style="font-size:0.88rem;white-space:pre-wrap;line-height:1.45;">${escapeHtml(activeQ.answer_guide)}</div>
              </div>
            `
                : ''
            }
            ${
              activeQ.model_answer
                ? `
              <div style="background:#ffffff;border:1px solid #bbf7d0;border-radius:10px;padding:0.7rem;" class="flex-col gap-1">
                <div class="flex items-center justify-between gap-2 wrap">
                  <strong style="font-size:0.84rem;color:#15803d;">Model Answer (A-Level Standard)</strong>
                  <button class="btn-sm ${s.show_model_answer ? 'btn-success' : 'btn-secondary'}" id="toggle-model-answer-btn">
                    ${s.show_model_answer ? 'Shown on Board' : 'Show on Board'}
                  </button>
                </div>
                <div style="font-size:0.88rem;white-space:pre-wrap;line-height:1.45;">${escapeHtml(activeQ.model_answer)}</div>
              </div>
            `
                : ''
            }
          </div>
        `
            : ''
        }

        <div class="card flex-col gap-2">
          <div class="flex items-center justify-between wrap gap-2">
            <strong>Incoming Responses (${activeResponses.length})</strong>
            <span class="muted" style="font-size:0.8rem;">${activeQ ? escapeHtml(activeQ.prompt.slice(0, 65)) : ''}</span>
          </div>
          ${
            activeQ && activeQ.type !== 'mcq'
              ? (() => {
                  const isDeconstruct = activeQ.type === 'deconstruct';
                  const updatedCount = activeResponses.filter((r) => !r.is_hidden && hasUpdatedResponse(r)).length;
                  const allPhotos = collectPhotoItems(activeResponses, { onlyUntranscribed: false });
                  const pendingPhotos = collectPhotoItems(activeResponses, { onlyUntranscribed: true });
                  return `
            <div class="flex-col gap-1" style="background:var(--surface-alt);border:1px solid var(--border);border-radius:8px;padding:0.5rem 0.65rem;">
              <div class="flex items-center justify-between wrap gap-2">
                <span style="font-size:0.8rem;font-weight:700;color:${isDeconstruct ? '#0f766e' : 'var(--primary-hover)'};">
                  ${
                    isDeconstruct
                      ? 'Export Deconstruct Response Grid (Original vs Rewritten):'
                      : `Export Written Responses${updatedCount > 0 ? ` (${updatedCount} updated)` : ''}:`
                  }
                </span>
                <div class="flex items-center gap-1 wrap">
                  <button type="button" class="btn-sm btn-secondary" data-export-resp="word">Word (.doc)</button>
                  <button type="button" class="btn-sm btn-secondary" data-export-resp="pdf">PDF</button>
                  <button type="button" class="btn-sm btn-secondary" data-export-resp="gdoc">Google Doc ↗</button>
                  <button type="button" class="btn-sm btn-secondary" data-export-resp="csv">CSV</button>
                </div>
              </div>
              ${
                isDeconstruct
                  ? ''
                  : `
              <label class="flex items-center gap-1" style="font-size:0.78rem;color:var(--muted);cursor:pointer;margin:0;">
                <input type="checkbox" id="export-compare-chk" ${updatedCount > 0 ? 'checked' : ''} style="width:auto;" />
                <span>Side-by-side Before &amp; After comparison (1st Response vs Updated End-of-Lesson Response)</span>
              </label>
              `
              }
              ${
                allPhotos.length > 0
                  ? `
                <div style="border-top:1px solid var(--border);margin-top:0.35rem;padding-top:0.45rem;" class="flex-col gap-1">
                  <div class="flex items-center justify-between wrap gap-2">
                    <span style="font-size:0.78rem;font-weight:700;color:#0f766e;">
                      📷 Handwriting Recognition (College Gemini) — ${allPhotos.length} photo${allPhotos.length === 1 ? '' : 's'}${pendingPhotos.length > 0 ? `, ${pendingPhotos.length} awaiting transcription` : ', all transcribed'}
                    </span>
                    <button type="button" class="btn-sm btn-primary" style="background:#0f766e;" data-hw-launch="active">
                      1. Download Photo Batch PDF &amp; Open Gemini ↗
                    </button>
                  </div>
                  <label class="flex items-center gap-1" style="font-size:0.76rem;color:var(--muted);cursor:pointer;margin:0;">
                    <input type="checkbox" data-hw-tidy-chk ${handwritingState.tidyEverydayWords ? 'checked' : ''} style="width:auto;" />
                    <span>Tidy everyday words (preserve key terminology — untick for strict verbatim)</span>
                  </label>
                  <textarea rows="2" class="mono" style="font-size:0.78rem;background:#ffffff;border:1px dashed #14b8a6;" data-hw-paste="active" placeholder="2. Paste Gemini's JSON transcription reply here (Ctrl+V / Cmd+V) — auto-fills editable text for every student photo..."></textarea>
                  ${
                    handwritingState.status
                      ? `<div style="font-size:0.78rem;font-weight:600;padding:0.35rem 0.55rem;border-radius:6px;background:${
                          handwritingState.statusType === 'error' ? 'var(--danger-soft);color:var(--danger)' : 'var(--success-soft);color:var(--success)'
                        };">${escapeHtml(handwritingState.status)}</div>`
                      : ''
                  }
                </div>
              `
                  : ''
              }
            </div>
            ${
              exportNotice
                ? `<div style="font-size:0.8rem;font-weight:600;padding:0.4rem 0.6rem;border-radius:8px;background:var(--success-soft);color:var(--success);">${escapeHtml(exportNotice)}</div>`
                : ''
            }
          `;
                })()
              : ''
          }
          ${
            activeResponses.length === 0
              ? `<p class="muted" style="margin:0.5rem 0;">Waiting for students to submit responses...</p>`
              : activeResponses
                  .map((r) => {
                    const isMcq = activeQ && activeQ.type === 'mcq';
                    const isDeconstruct = activeQ && activeQ.type === 'deconstruct';
                    const isUpdated = !isMcq && hasUpdatedResponse(r);
                    const displayAnswer = isMcq
                      ? `${letters[r.selected_option] || '?'}: ${activeQ.options[r.selected_option] || ''}`
                      : r.answer_text;
                    return `
                      <div class="resp-inbox-card ${r.is_revealed ? 'revealed' : ''} ${r.is_highlighted ? 'highlighted' : ''} ${r.is_hidden ? 'hidden-card' : ''}">
                        <div class="flex items-center justify-between gap-2 wrap">
                          <strong>
                            ${escapeHtml(r.student_name)}
                            ${r.student_is_stretch ? '<span class="badge badge-stretch">Stretch</span>' : ''}
                            ${isUpdated ? `<span class="badge badge-open" style="background:#dcfce7;color:#15803d;">${isDeconstruct ? 'Rewritten' : 'Updated'}</span>` : ''}
                          </strong>
                          <div class="flex gap-1">
                            ${
                              !isMcq
                                ? `
                              <button class="btn-sm ${r.is_revealed ? 'btn-primary' : 'btn-secondary'}" data-mod-reveal="${r.id}" data-val="${!r.is_revealed}">
                                ${r.is_revealed ? 'On Board' : 'Show on Board'}
                              </button>
                              <button class="btn-sm ${r.is_highlighted ? 'btn-success' : 'btn-secondary'}" data-mod-hl="${r.id}" data-val="${!r.is_highlighted}">
                                Highlight
                              </button>
                            `
                                : ''
                            }
                            <button class="btn-sm btn-danger" data-mod-hide="${r.id}" data-val="${!r.is_hidden}">
                              ${r.is_hidden ? 'Unhide' : 'Mute'}
                            </button>
                          </div>
                        </div>
                        ${
                          (() => {
                            const firstPhoto = r.initial_photo_data_url || r.photo_data_url || '';
                            const secondPhoto = r.photo_data_url || '';
                            const twoPhotos = Boolean(firstPhoto && secondPhoto && firstPhoto !== secondPhoto);
                            const textDiffers = Boolean(
                              r.initial_answer_text && r.answer_text && r.initial_answer_text.trim() !== r.answer_text.trim()
                            );
                            const refl = String(r.reflection_text || '').trim();
                            const textBlock = textDiffers
                              ? (() => {
                                  const diff = renderWordDiffHtml(r.initial_answer_text, r.answer_text);
                                  return `
                                    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0.5rem;margin-top:0.25rem;">
                                      <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:0.45rem 0.6rem;">
                                        <div style="font-size:0.72rem;font-weight:700;color:#1d4ed8;text-transform:uppercase;">${isDeconstruct ? 'Original Sample' : '1st Response'}</div>
                                        <div style="font-size:0.88rem;line-height:1.45;white-space:pre-wrap;">${diff.beforeHtml}</div>
                                      </div>
                                      <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:0.45rem 0.6rem;">
                                        <div style="font-size:0.72rem;font-weight:700;color:#15803d;text-transform:uppercase;">${isDeconstruct ? 'Student Rewrite (Improvements Highlighted)' : '2nd Response (Changes Highlighted)'}</div>
                                        <div style="font-size:0.88rem;line-height:1.45;white-space:pre-wrap;">${diff.afterHtml}</div>
                                      </div>
                                    </div>
                                  `;
                                })()
                              : displayAnswer && displayAnswer !== '[Handwritten work photo]'
                                ? `<div style="font-size:0.95rem;white-space:pre-wrap;">${escapeHtml(displayAnswer)}</div>`
                                : '';
                            const photoBlock = twoPhotos
                              ? `
                                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0.5rem;margin-top:0.35rem;">
                                  <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:0.45rem;" class="flex-col gap-1">
                                    <div style="font-size:0.72rem;font-weight:700;color:#1d4ed8;text-transform:uppercase;">1st Photo (Start)</div>
                                    <a href="${firstPhoto}" target="_blank" rel="noopener noreferrer" title="Open full-size 1st photo">
                                      <img src="${firstPhoto}" alt="1st handwritten work by ${escapeHtml(r.student_name)}" style="width:100%;max-height:190px;object-fit:contain;border-radius:6px;background:#fff;" />
                                    </a>
                                    <textarea rows="2" style="font-size:0.8rem;" data-edit-transcript="${r.id}:initial" placeholder="Transcribed 1st photo text (editable)...">${escapeHtml(r.initial_photo_transcript || '')}</textarea>
                                  </div>
                                  <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:0.45rem;" class="flex-col gap-1">
                                    <div style="font-size:0.72rem;font-weight:700;color:#15803d;text-transform:uppercase;">2nd Photo (Updated)</div>
                                    <a href="${secondPhoto}" target="_blank" rel="noopener noreferrer" title="Open full-size 2nd photo">
                                      <img src="${secondPhoto}" alt="2nd handwritten work by ${escapeHtml(r.student_name)}" style="width:100%;max-height:190px;object-fit:contain;border-radius:6px;background:#fff;" />
                                    </a>
                                    <textarea rows="2" style="font-size:0.8rem;" data-edit-transcript="${r.id}:current" placeholder="Transcribed 2nd photo text (editable)...">${escapeHtml(r.photo_transcript || '')}</textarea>
                                  </div>
                                </div>
                                <div class="flex justify-end" style="margin-top:0.25rem;">
                                  <button type="button" class="btn-sm btn-secondary" data-save-transcript="${r.id}">Save Transcription Edit</button>
                                </div>
                              `
                              : firstPhoto
                                ? `
                                <div style="margin-top:0.4rem;" class="flex-col gap-1">
                                  <a href="${firstPhoto}" target="_blank" rel="noopener noreferrer" title="Click to open full-size photo">
                                    <img src="${firstPhoto}" alt="Handwritten work by ${escapeHtml(r.student_name)}" style="max-width:100%;max-height:200px;object-fit:contain;border-radius:8px;border:1px solid var(--border);background:#fff;" />
                                  </a>
                                  <div class="flex gap-1 items-center" style="align-items:flex-start;">
                                    <textarea rows="2" style="flex:1;font-size:0.82rem;" data-edit-transcript="${r.id}:single" placeholder="Transcribed handwriting text (use College Gemini above, or type/edit directly)...">${escapeHtml(r.photo_transcript || r.initial_photo_transcript || '')}</textarea>
                                    <button type="button" class="btn-sm btn-secondary" data-save-transcript="${r.id}">Save</button>
                                  </div>
                                </div>
                              `
                                : '';
                            const reflBlock = refl
                              ? `<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:0.45rem 0.6rem;margin-top:0.35rem;">
                                  <div style="font-size:0.72rem;font-weight:700;color:#b45309;text-transform:uppercase;">${isDeconstruct ? 'What I Fixed / Improved' : 'What I Learnt During the Lesson'}</div>
                                  <div style="font-size:0.86rem;white-space:pre-wrap;">${escapeHtml(refl)}</div>
                                </div>`
                              : '';
                            return textBlock + photoBlock + reflBlock;
                          })()
                        }
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>

        ${
          stretchQ
            ? (() => {
                const stretchPhotos = collectPhotoItems(stretchResponses, { onlyUntranscribed: false });
                const stretchPending = collectPhotoItems(stretchResponses, { onlyUntranscribed: true });
                return `
          <div class="card flex-col gap-2" style="border-color:#c4b5fd;">
            <div class="flex items-center justify-between wrap gap-2">
              <strong style="color:var(--purple);">Private Stretch Challenge Responses (${stretchResponses.length})</strong>
              <div class="flex items-center gap-1 wrap">
                <button type="button" class="btn-sm btn-secondary" data-export-stretch="word">Word (.doc)</button>
                <button type="button" class="btn-sm btn-secondary" data-export-stretch="pdf">PDF</button>
                <button type="button" class="btn-sm btn-secondary" data-export-stretch="gdoc">Google Doc ↗</button>
                <button type="button" class="btn-sm btn-secondary" data-export-stretch="csv">CSV</button>
              </div>
            </div>
            ${
              stretchPhotos.length > 0
                ? `
              <div style="background:#faf5ff;border:1px solid #d8b4fe;border-radius:8px;padding:0.5rem 0.65rem;" class="flex-col gap-1">
                <div class="flex items-center justify-between wrap gap-2">
                  <span style="font-size:0.78rem;font-weight:700;color:var(--purple);">
                    📷 Stretch Handwriting Recognition — ${stretchPhotos.length} photo${stretchPhotos.length === 1 ? '' : 's'}${stretchPending.length > 0 ? `, ${stretchPending.length} awaiting transcription` : ', all transcribed'}
                  </span>
                  <button type="button" class="btn-sm btn-primary" style="background:var(--purple);" data-hw-launch="stretch">
                    1. Download Stretch Photo PDF &amp; Open Gemini ↗
                  </button>
                </div>
                <label class="flex items-center gap-1" style="font-size:0.76rem;color:var(--muted);cursor:pointer;margin:0;">
                  <input type="checkbox" data-hw-tidy-chk ${handwritingState.tidyEverydayWords ? 'checked' : ''} style="width:auto;" />
                  <span>Tidy everyday words (preserve key terminology — untick for strict verbatim)</span>
                </label>
                <textarea rows="2" class="mono" style="font-size:0.78rem;background:#ffffff;border:1px dashed #a855f7;" data-hw-paste="stretch" placeholder="2. Paste Gemini's JSON transcription reply here (Ctrl+V / Cmd+V)..."></textarea>
              </div>
            `
                : ''
            }
            ${
              stretchResponses.length === 0
                ? `<p class="muted" style="margin:0.25rem 0;font-size:0.88rem;">No Stretch responses yet. Flagged students see the extra challenge discreetly on their device.</p>`
                : stretchResponses
                    .map((r) => {
                      const sp1 = r.initial_photo_data_url || r.photo_data_url || '';
                      const sp2 = r.photo_data_url || '';
                      const sTwo = Boolean(sp1 && sp2 && sp1 !== sp2);
                      return `
                    <div class="resp-inbox-card" style="background:#faf5ff;border-color:#d8b4fe;">
                      <strong>${escapeHtml(r.student_name)}</strong>
                      ${r.answer_text && r.answer_text !== '[Handwritten work photo]' ? `<div style="font-size:0.92rem;white-space:pre-wrap;">${escapeHtml(r.answer_text)}</div>` : ''}
                      ${
                        sTwo
                          ? `
                        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0.5rem;margin-top:0.35rem;">
                          <div class="flex-col gap-1">
                            <div style="font-size:0.72rem;font-weight:700;color:#1d4ed8;">1ST PHOTO</div>
                            <a href="${sp1}" target="_blank" rel="noopener noreferrer"><img src="${sp1}" alt="1st stretch photo" style="width:100%;max-height:170px;object-fit:contain;border-radius:6px;background:#fff;" /></a>
                            <textarea rows="2" style="font-size:0.8rem;" data-edit-transcript="${r.id}:initial" placeholder="Transcribed 1st photo...">${escapeHtml(r.initial_photo_transcript || '')}</textarea>
                          </div>
                          <div class="flex-col gap-1">
                            <div style="font-size:0.72rem;font-weight:700;color:#15803d;">2ND PHOTO</div>
                            <a href="${sp2}" target="_blank" rel="noopener noreferrer"><img src="${sp2}" alt="2nd stretch photo" style="width:100%;max-height:170px;object-fit:contain;border-radius:6px;background:#fff;" /></a>
                            <textarea rows="2" style="font-size:0.8rem;" data-edit-transcript="${r.id}:current" placeholder="Transcribed 2nd photo...">${escapeHtml(r.photo_transcript || '')}</textarea>
                          </div>
                        </div>
                        <div class="flex justify-end" style="margin-top:0.25rem;">
                          <button type="button" class="btn-sm btn-secondary" data-save-transcript="${r.id}">Save Transcription Edit</button>
                        </div>
                      `
                          : sp1
                            ? `
                        <div class="flex-col gap-1" style="margin-top:0.35rem;">
                          <a href="${sp1}" target="_blank" rel="noopener noreferrer"><img src="${sp1}" alt="Stretch handwritten work" style="max-width:100%;max-height:190px;object-fit:contain;border-radius:6px;background:#fff;" /></a>
                          <div class="flex gap-1 items-center" style="align-items:flex-start;">
                            <textarea rows="2" style="flex:1;font-size:0.8rem;" data-edit-transcript="${r.id}:single" placeholder="Transcribed handwriting text...">${escapeHtml(r.photo_transcript || r.initial_photo_transcript || '')}</textarea>
                            <button type="button" class="btn-sm btn-secondary" data-save-transcript="${r.id}">Save</button>
                          </div>
                        </div>
                      `
                            : ''
                      }
                    </div>
                  `;
                    })
                    .join('')
            }
          </div>
        `;
              })()
            : ''
        }
      </div>
    </div>
  `;
}

function activityMatchesSearch(a, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const hay = [
    a.title || '',
    a.department || '',
    ...(a.questions || []).map((item) => item.prompt || ''),
  ]
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}

function renderLibraryTab() {
  const selectedRoster = bootstrap.rosters.find((r) => r.id === selectedRosterId) || bootstrap.rosters[0] || null;
  const rosterOptions = bootstrap.rosters.length
    ? bootstrap.rosters
        .map(
          (r) =>
            `<option value="${escapeHtml(r.id)}" ${selectedRoster && selectedRoster.id === r.id ? 'selected' : ''}>${escapeHtml(r.name)} — ${escapeHtml(r.department)} (${escapeHtml(r.level || 'Level 3 / BTEC')})</option>`
        )
        .join('')
    : '<option value="">No class / subject yet — create one first</option>';

  let visibleCount = 0;
  const activityCardsHtml = bootstrap.activities
    .map((a) => {
      const visible = activityMatchesSearch(a, librarySearch);
      if (visible) visibleCount += 1;
      const searchText = [
        a.title || '',
        a.department || '',
        ...(a.questions || []).map((q) => q.prompt || ''),
      ]
        .join(' ')
        .toLowerCase();
      return `
          <div class="card flex-col gap-2" data-act-search="${escapeHtml(searchText)}" style="${visible ? '' : 'display:none;'}">
            <div class="flex items-center justify-between gap-2">
              <div>
                <strong>${escapeHtml(a.title)}</strong>
                <div class="muted" style="font-size:0.8rem;">
                  ${escapeHtml(a.department)} • ${a.questions.length} questions • ${Math.round(a.timer_seconds / 60)}m
                </div>
              </div>
              <div class="flex gap-1">
                <button class="btn-sm btn-primary" data-launch-act="${escapeHtml(a.id)}">Launch Live</button>
                <button class="btn-sm btn-secondary" data-dup-act="${escapeHtml(a.id)}">Duplicate</button>
                <button class="btn-sm btn-danger" data-delete-act="${escapeHtml(a.id)}">Delete</button>
              </div>
            </div>
            <div class="flex gap-1 wrap">
              ${a.questions.map((q) => typeBadge(q.type)).join('')}
            </div>
          </div>
        `;
    })
    .join('');

  return `
    <div class="two-col">
      <!-- LEFT: Saved Starter Activities -->
      <div class="flex-col gap-2">
        <div class="card flex-col gap-2">
          <div class="flex items-center justify-between wrap gap-2">
            <h2 style="margin:0;font-size:1.1rem;">Starter Activity Library</h2>
          </div>
          <input type="text" id="lib-search" placeholder="Search by title, subject, or question keyword..." value="${escapeHtml(librarySearch)}" />
          <div class="flex items-center gap-2">
            <label style="font-size:0.82rem;font-weight:700;white-space:nowrap;">Launch with class:</label>
            <select id="launch-roster-select">${rosterOptions}</select>
          </div>
        </div>

        <div id="lib-activities-list" class="flex-col gap-2">
          ${activityCardsHtml}
          <div id="lib-search-empty" class="card muted" style="text-align:center;font-size:0.88rem;${visibleCount === 0 ? '' : 'display:none;'}">
            No matching starter activities found.
          </div>
        </div>
      </div>

      <!-- RIGHT: College Gemini Generator + Fast Starter Author -->
      <div class="flex-col gap-3">
        <div class="card flex-col gap-2" style="border:2px solid #93c5fd;background:#f8fbff;">
          <div>
            <h2 style="margin:0;font-size:1.05rem;color:var(--primary-hover);">Generate with College Gemini</h2>
            <p class="muted" style="margin:0.2rem 0 0;font-size:0.82rem;">Copies a tailored prompt &amp; opens college Gemini. Paste Gemini's JSON reply below to auto-fill your starter.</p>
          </div>
          <div class="flex gap-2 wrap">
            <input type="text" id="g-subject" style="flex:1;min-width:120px;" placeholder="Subject" value="${escapeHtml(geminiState.subject)}" />
            <select id="g-level" style="flex:1;min-width:130px;">
              ${['Level 2 / GCSE', 'Level 3 / BTEC', 'A-Level Year 1', 'A-Level Year 2', 'T-Level']
                .map((lv) => `<option value="${lv}" ${geminiState.level === lv ? 'selected' : ''}>${lv}</option>`)
                .join('')}
            </select>
            <select id="g-count" style="width:auto;">
              ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<option value="${n}" ${Number(geminiState.count) === n ? 'selected' : ''}>${n} Q${n === 1 ? '' : 's'}</option>`).join('')}
            </select>
          </div>
          <div class="flex items-center gap-1 wrap" style="background:#ffffff;border:1px solid #bfdbfe;border-radius:8px;padding:0.45rem 0.6rem;">
            <span style="font-size:0.78rem;font-weight:700;color:var(--primary-hover);margin-right:0.25rem;">Click to toggle:</span>
            ${Array.from({ length: Number(geminiState.count) || 3 }, (_, i) => {
              const raw = geminiState.customTypes[i];
              const t = raw === 'open' || raw === 'deconstruct' || raw === 'stretch' ? raw : 'mcq';
              const label = t === 'stretch' ? 'Stretch' : t === 'deconstruct' ? 'Deconstruct' : t === 'open' ? 'Open' : 'MCQ';
              const cls = t === 'open' ? 'btn-success' : 'btn-primary';
              const style =
                t === 'stretch'
                  ? 'background:var(--purple);color:#fff;'
                  : t === 'deconstruct'
                    ? 'background:#0f766e;color:#fff;'
                    : '';
              return `<button type="button" class="btn-sm ${cls}" style="${style}" data-g-qtype="${i}" title="Click to cycle Q${i + 1}: MCQ → Open → Deconstruct → Stretch">Q${i + 1}: ${label}</button>`;
            }).join('')}
            <span style="flex:1;"></span>
            <button type="button" class="btn-sm btn-secondary" id="g-all-mcq-btn">All MCQ</button>
            <button type="button" class="btn-sm btn-secondary" id="g-all-open-btn">All Open</button>
          </div>
          ${
            geminiState.customTypes.slice(0, Number(geminiState.count) || 3).includes('stretch')
              ? `<div class="muted" style="font-size:0.76rem;">Stretch questions are automatically placed after all MCQ, Open &amp; Deconstruct questions in the Gemini prompt.</div>`
              : ''
          }
          <div class="flex gap-2 items-center" style="align-items:flex-start;">
            <textarea id="g-topic" rows="4" style="flex:1;font-size:0.95rem;padding:0.65rem;" placeholder="Lesson topic or prompt — type, or click 🎤 and speak (optional if dropping a file/notes below)">${escapeHtml(geminiState.topic)}</textarea>
            <button type="button" class="btn btn-secondary" id="g-mic-btn" title="Speak your prompt">🎤 Speak</button>
          </div>
          <select id="g-mic-device" style="font-size:0.82rem;" title="Microphone / audio input"><option value="">Microphone: system default</option></select>
          <div id="g-mic-status" style="font-size:0.8rem;color:var(--primary-hover);"></div>
          <div id="doc-dropzone" style="border:2px dashed #93c5fd;border-radius:10px;padding:0.7rem;background:#ffffff;" class="flex-col gap-2">
            <div class="flex items-center justify-between gap-2 wrap">
              <span style="font-size:0.82rem;font-weight:700;color:var(--primary-hover);">Attach Lesson File or Paste Text / Google Doc</span>
              <div class="flex items-center gap-1">
                <label class="btn-sm btn-secondary" style="cursor:pointer;margin:0;">
                  Attach File
                  <input type="file" id="doc-file-input" accept=".pptx,.docx,.pdf,.xlsx,.csv,.txt,.md,.text" style="display:none;" />
                </label>
                <button type="button" class="btn-sm btn-secondary" id="doc-apply-btn" title="Parse pasted MCQs directly into the editor below">Populate Editor</button>
                ${
                  docImportState.fileName || docImportState.text
                    ? `<button type="button" class="btn-sm btn-danger" id="doc-clear-btn" title="Clear attached file / text">Clear</button>`
                    : ''
                }
              </div>
            </div>
            ${
              docImportState.fileName
                ? `<div style="font-size:0.78rem;font-weight:600;padding:0.3rem 0.55rem;border-radius:6px;background:var(--primary-soft);color:var(--primary-hover);display:inline-flex;align-items:center;gap:0.4rem;">
                    📎 ${escapeHtml(docImportState.fileName)} (${docImportState.text.length.toLocaleString()} chars included in prompt)
                  </div>`
                : ''
            }
            <textarea id="doc-paste-box" rows="3" style="font-size:0.82rem;" placeholder="Drop PowerPoint (.pptx), Word (.docx), PDF, Excel/Sheets (.xlsx/.csv), or paste notes / Google Docs, Sheets, Slides text here — included automatically when you copy the Gemini prompt...">${escapeHtml(docImportState.text)}</textarea>
            ${
              docImportState.status
                ? `<div style="font-size:0.8rem;font-weight:600;padding:0.4rem 0.6rem;border-radius:8px;background:${
                    docImportState.statusType === 'error'
                      ? 'var(--danger-soft);color:var(--danger)'
                      : 'var(--success-soft);color:var(--success)'
                  };">${escapeHtml(docImportState.status)}</div>`
                : ''
            }
          </div>
          <div class="flex gap-2 wrap">
            <a class="btn-primary btn-sm" style="text-decoration:none;display:inline-flex;align-items:center;" id="g-launch-btn" href="https://gemini.google.com/app" target="_blank" rel="noopener noreferrer">1. Copy Prompt &amp; Open Gemini ↗</a>
            <button class="btn-secondary btn-sm" id="g-copy-only-btn">Copy Prompt Only</button>
            <button class="btn-secondary btn-sm" id="g-import-clip-btn">2. Import from Clipboard</button>
          </div>
          <div style="background:#eff6ff;border:2px solid #3b82f6;border-radius:10px;padding:0.65rem;" class="flex-col gap-1">
            <label for="g-paste-box" style="font-size:0.85rem;font-weight:800;color:var(--primary-hover);">2. Paste Gemini's Reply Here (Ctrl+V / Cmd+V)</label>
            <textarea id="g-paste-box" rows="4" class="mono" style="font-size:0.84rem;background:#ffffff;border:2px dashed #60a5fa;padding:0.6rem;" placeholder="Click here and press Ctrl+V / Cmd+V — auto-imports Gemini's JSON reply into your starter immediately..."></textarea>
          </div>
          ${
            geminiState.status
              ? `<div style="font-size:0.82rem;font-weight:600;padding:0.45rem 0.65rem;border-radius:8px;background:${
                  geminiState.statusType === 'error'
                    ? 'var(--danger-soft);color:var(--danger)'
                    : geminiState.statusType === 'success'
                      ? 'var(--success-soft);color:var(--success)'
                      : 'var(--surface);border:1px solid var(--border)'
                };">${escapeHtml(geminiState.status)}</div>`
              : ''
          }
          ${
            geminiState.showPromptBox && geminiState.lastPrompt
              ? `<textarea readonly rows="3" class="mono" style="font-size:0.78rem;">${escapeHtml(geminiState.lastPrompt)}</textarea>`
              : ''
          }
        </div>

      <div class="card flex-col gap-3">
        <div class="flex items-center justify-between gap-2 wrap">
          <div>
            <h2 style="margin:0;font-size:1.1rem;">Quick Create / Review Starter Activity</h2>
            <p class="muted" style="margin:0.2rem 0 0;font-size:0.84rem;">Build or edit a 1–5 question starter in under 2 minutes, or review questions imported from Gemini above.</p>
          </div>
          <button class="btn-primary btn-sm" id="save-act-top-btn">Save Starter Activity</button>
        </div>

        <div class="flex-col gap-2">
          <input type="text" id="new-act-title" value="${escapeHtml(draftTitle)}" placeholder="Activity Title (e.g. Algebra Rearranging Warm-Up)" />
          <div class="flex gap-2">
            <input type="text" id="new-act-dept" placeholder="Subject / Course" value="${escapeHtml(selectedRoster?.department || geminiState.subject || 'General')}" />
            <input type="number" id="new-act-timer" style="max-width:130px;" value="300" min="60" step="30" title="Timer seconds" />
          </div>
        </div>

        <div class="flex-col gap-2" id="draft-questions-box">
          ${draftQuestions
            .map(
              (dq, idx) => `
            <div style="border:1px solid var(--border);border-radius:10px;padding:0.75rem;background:var(--surface-alt);" class="flex-col gap-2">
              <div class="flex items-center justify-between gap-2">
                <select data-dq-type="${idx}" style="width:auto;">
                  <option value="mcq" ${dq.type === 'mcq' ? 'selected' : ''}>Multiple Choice</option>
                  <option value="open" ${dq.type === 'open' ? 'selected' : ''}>Open Question (Whole Class)</option>
                  <option value="deconstruct" ${dq.type === 'deconstruct' ? 'selected' : ''}>Deconstruct Question (Poor / Good / Excellent)</option>
                  <option value="directed" ${dq.type === 'directed' ? 'selected' : ''}>Directed Question (Individuals)</option>
                  <option value="stretch" ${dq.type === 'stretch' ? 'selected' : ''}>Stretch Question (Discreet)</option>
                </select>
                <button class="btn-sm btn-danger" data-dq-remove="${idx}">Remove</button>
              </div>
              <input type="text" data-dq-prompt="${idx}" placeholder="Question prompt..." value="${escapeHtml(dq.prompt)}" />
              ${
                dq.type === 'mcq'
                  ? `
                <div class="flex-col gap-1">
                  ${(dq.options.length ? dq.options : ['', '', '', ''])
                    .map(
                      (opt, oi) => `
                    <div class="flex items-center gap-1">
                      <input type="radio" name="correct_${idx}" data-dq-correct="${idx}" value="${oi}" ${dq.correct_option === oi ? 'checked' : ''} style="width:auto;" title="Mark as correct" />
                      <input type="text" data-dq-opt="${idx}:${oi}" placeholder="Option ${['A', 'B', 'C', 'D'][oi]}" value="${escapeHtml(opt)}" />
                    </div>
                  `
                    )
                    .join('')}
                </div>
              `
                  : dq.type === 'deconstruct' || dq.type === 'open'
                    ? `
                <div class="flex-col gap-1">
                  <label style="font-size:0.76rem;font-weight:700;color:var(--primary-hover);">How to Answer — Structure, Knowledge &amp; A-Level Resources</label>
                  <textarea rows="2" style="font-size:0.82rem;" data-dq-guide="${idx}" placeholder="Key points, structure, and A-Level texts/resources students need...">${escapeHtml(dq.answer_guide || dq.answerGuide || '')}</textarea>
                  <label style="font-size:0.76rem;font-weight:700;color:#b91c1c;">1. Poor Sample Answer (Obvious errors &amp; misunderstandings)</label>
                  <textarea rows="2" style="font-size:0.82rem;" data-dq-ex="${idx}:poor" placeholder="Weak answer with obvious factual/conceptual errors...">${escapeHtml(dq.exemplars?.poor || '')}</textarea>
                  <label style="font-size:0.76rem;font-weight:700;color:#b45309;">2. Good Sample Answer (Mostly accurate, identifiable errors)</label>
                  <textarea rows="2" style="font-size:0.82rem;" data-dq-ex="${idx}:good" placeholder="Mostly accurate answer with subtle errors students can spot...">${escapeHtml(dq.exemplars?.good || '')}</textarea>
                  <label style="font-size:0.76rem;font-weight:700;color:#15803d;">3. Excellent / Model Answer (Full-Marks A-Level Standard)</label>
                  <textarea rows="2" style="font-size:0.82rem;" data-dq-ex="${idx}:excellent" placeholder="Full-marks A-Level exam standard answer...">${escapeHtml(dq.exemplars?.excellent || dq.model_answer || dq.modelAnswer || '')}</textarea>
                </div>
              `
                  : `
                <div class="flex-col gap-1">
                  <label style="font-size:0.76rem;font-weight:700;color:var(--primary-hover);">How to Answer — Structure, Knowledge &amp; A-Level Resources (Teacher view until shown)</label>
                  <textarea rows="2" style="font-size:0.82rem;" data-dq-guide="${idx}" placeholder="Key points, structure, and A-Level texts/resources students need...">${escapeHtml(dq.answer_guide || dq.answerGuide || '')}</textarea>
                  <label style="font-size:0.76rem;font-weight:700;color:#15803d;">Model Answer — A-Level Standard (Teacher view until shown)</label>
                  <textarea rows="2" style="font-size:0.82rem;" data-dq-model="${idx}" placeholder="Full A-Level standard model answer...">${escapeHtml(dq.model_answer || dq.modelAnswer || '')}</textarea>
                </div>
              `
              }
            </div>
          `
            )
            .join('')}
        </div>

        <div class="flex items-center justify-between wrap gap-2">
          <div class="flex gap-1 wrap">
            <button class="btn-sm btn-secondary" data-add-q="mcq">+ MCQ</button>
            <button class="btn-sm btn-secondary" data-add-q="open">+ Open</button>
            <button class="btn-sm btn-secondary" data-add-q="deconstruct">+ Deconstruct</button>
            <button class="btn-sm btn-secondary" data-add-q="directed">+ Directed</button>
            <button class="btn-sm btn-secondary" data-add-q="stretch">+ Stretch</button>
          </div>
          <button class="btn-primary" id="save-act-btn">Save Starter Activity</button>
        </div>
      </div>
      </div>
    </div>
  `;
}

function renderRostersTab() {
  const levels = ['Level 2 / GCSE', 'Level 3 / BTEC', 'A-Level Year 1', 'A-Level Year 2', 'T-Level'];
  return `
    <div class="two-col">
      <div class="flex-col gap-2">
        ${bootstrap.rosters.length === 0
          ? `<div class="card flex-col gap-1">
              <strong>No classes or subjects yet</strong>
              <p class="muted" style="margin:0;font-size:0.86rem;">Create an empty class/subject shell on the right. Students will join live via QR code when you launch a starter.</p>
            </div>`
          : bootstrap.rosters
          .map(
            (r) => `
          <div class="card flex-col gap-2" style="${selectedRosterId === r.id ? 'border:2px solid var(--primary);' : ''}">
            <div class="flex items-center justify-between gap-2 wrap">
              <div>
                <strong>${escapeHtml(r.name)}</strong>
                <div class="muted" style="font-size:0.82rem;">
                  ${escapeHtml(r.department)} • ${escapeHtml(r.level || 'Level 3 / BTEC')}
                </div>
              </div>
              <div class="flex gap-1 wrap">
                <button class="btn-sm btn-primary" data-select-roster="${escapeHtml(r.id)}">Select &amp; Continue to Activity Library →</button>
                <button class="btn-sm btn-danger" data-delete-roster="${escapeHtml(r.id)}">Delete</button>
              </div>
            </div>
          </div>
        `
          )
          .join('')}
      </div>

      <div class="card flex-col gap-2" style="align-self:start;">
        <h2 style="margin:0;font-size:1.1rem;">Create a Class / Subject</h2>
        <p class="muted" style="margin:0;font-size:0.84rem;">Set up your class and subject shell — no student names needed upfront. Students in the room will join via QR code.</p>
        <input type="text" id="new-roster-name" placeholder="Class / Group Name (e.g. Group A, 12B)" />
        <input type="text" id="new-roster-dept" placeholder="Subject / Course Name (e.g. BTEC Computing, Music Production)" />
        <select id="new-roster-level">
          ${levels.map((lv) => `<option value="${lv}" ${lv === 'Level 3 / BTEC' ? 'selected' : ''}>${lv}</option>`).join('')}
        </select>
        <button class="btn-primary" id="create-roster-btn">Save Class / Subject</button>
      </div>
    </div>
  `;
}

function render() {
  if (activeTab === 'live') app.innerHTML = renderLiveTab();
  else if (activeTab === 'library') app.innerHTML = renderLibraryTab();
  else app.innerHTML = renderRostersTab();

  wireEvents();
}

let micRec = null;

function wireEvents() {
  const emptyGoRosters = document.getElementById('empty-go-rosters');
  if (emptyGoRosters) {
    emptyGoRosters.onclick = () => {
      activeTab = 'rosters';
      updateTabsUI();
      render();
    };
  }
  const emptyGoLibrary = document.getElementById('empty-go-library');
  if (emptyGoLibrary) {
    emptyGoLibrary.onclick = () => {
      activeTab = 'library';
      updateTabsUI();
      render();
    };
  }

  // Live tab events
  const sessSwitch = document.getElementById('session-switcher');
  if (sessSwitch) {
    sessSwitch.onchange = () => connectSession(sessSwitch.value);
  }

  const endSessionBtn = document.getElementById('end-session-btn');
  if (endSessionBtn && sessionState) {
    endSessionBtn.onclick = async () => {
      if (!confirm('End this session and permanently wipe all student names and responses from the system?')) return;
      const code = sessionState.code;
      const res = await fetch(`/api/sessions/${encodeURIComponent(code)}/end`, { method: 'POST' });
      if (res.ok) {
        if (es) es.close();
        sessionState = null;
        activeSessionCode = '';
        await loadBootstrap();
        activeTab = 'library';
        setTabUI();
        render();
      }
    };
  }

  app.querySelectorAll('[data-select-q]').forEach((btn) => {
    btn.onclick = () => controlSession({ active_question_id: btn.dataset.selectQ });
  });

  const stretchBtn = document.getElementById('toggle-stretch-btn');
  if (stretchBtn) {
    stretchBtn.onclick = () => controlSession({ stretch_enabled: !sessionState.stretch_enabled });
  }

  app.querySelectorAll('[data-assign-stretch]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.assignStretch;
      const is_stretch = btn.dataset.val === 'true';
      const res = await fetch(`/api/students/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_stretch }),
      });
      if (res.ok && sessionState) {
        const st = sessionState.roster.students.find((x) => x.id === id);
        if (st) st.is_stretch = is_stretch;
        render();
      }
    };
  });

  app.querySelectorAll('[data-direct-student]').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.directStudent;
      const cur = new Set(sessionState.directed_student_ids || []);
      if (cur.has(id)) cur.delete(id);
      else cur.add(id);
      controlSession({ directed_student_ids: [...cur] });
    };
  });

  const timerToggle = document.getElementById('timer-toggle-btn');
  if (timerToggle) {
    timerToggle.onclick = () => controlSession({ timer_action: sessionState.timer_running ? 'pause' : 'start' });
  }
  const timerAdd = document.getElementById('timer-add-btn');
  if (timerAdd) timerAdd.onclick = () => controlSession({ timer_action: 'add60' });
  const timerReset = document.getElementById('timer-reset-btn');
  if (timerReset) timerReset.onclick = () => controlSession({ timer_action: 'reset' });

  app.querySelectorAll('[data-board-theme]').forEach((btn) => {
    btn.onclick = () => controlSession({ board_theme: btn.dataset.boardTheme });
  });

  app.querySelectorAll('[data-reveal-mode]').forEach((btn) => {
    btn.onclick = () => controlSession({ reveal_mode: btn.dataset.revealMode });
  });

  const anonBtn = document.getElementById('toggle-anon-btn');
  if (anonBtn) anonBtn.onclick = () => controlSession({ anonymise_board: !sessionState.anonymise_board });

  const copyJoinLinkBtn = document.getElementById('copy-join-link-btn');
  if (copyJoinLinkBtn) {
    copyJoinLinkBtn.onclick = async () => {
      const url = copyJoinLinkBtn.dataset.joinUrl || '';
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        copyJoinLinkBtn.textContent = 'Copied!';
        setTimeout(() => { copyJoinLinkBtn.textContent = 'Copy PC Join Link'; }, 1800);
      } catch {
        window.prompt('Copy this join link for Teams / Google Classroom:', url);
      }
    };
  }

  const largeQrBtn = document.getElementById('toggle-large-qr-btn');
  if (largeQrBtn) largeQrBtn.onclick = () => controlSession({ qr_expanded: !sessionState.qr_expanded });

  const editJoinUrlBtn = document.getElementById('edit-join-url-btn');
  if (editJoinUrlBtn) {
    editJoinUrlBtn.onclick = () => {
      const next = window.prompt(
        'Enter custom base URL for student QR codes (e.g. https://your-tunnel.trycloudflare.com), or leave blank to use auto-detected LAN IP:',
        sessionState.custom_join_url || ''
      );
      if (next !== null) controlSession({ custom_join_url: next.trim() });
    };
  }

  const correctBtn = document.getElementById('toggle-correct-btn');
  if (correctBtn) correctBtn.onclick = () => controlSession({ show_correct_mcq: !sessionState.show_correct_mcq });

  app.querySelectorAll('[data-mod-reveal]').forEach((btn) => {
    btn.onclick = () => moderateResponse(btn.dataset.modReveal, { is_revealed: btn.dataset.val === 'true' });
  });
  app.querySelectorAll('[data-mod-hl]').forEach((btn) => {
    btn.onclick = () => moderateResponse(btn.dataset.modHl, { is_highlighted: btn.dataset.val === 'true' });
  });
  app.querySelectorAll('[data-mod-hide]').forEach((btn) => {
    btn.onclick = () => moderateResponse(btn.dataset.modHide, { is_hidden: btn.dataset.val === 'true' });
  });

  app.querySelectorAll('[data-release-seat]').forEach((btn) => {
    btn.onclick = async () => {
      await fetch(`/api/sessions/${encodeURIComponent(sessionState.code)}/release-seat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ student_id: btn.dataset.releaseSeat }),
      });
    };
  });

  // Library tab events
  const launchSel = document.getElementById('launch-roster-select');
  if (launchSel) {
    launchSel.onchange = () => {
      selectedRosterId = launchSel.value;
      const r = bootstrap.rosters.find((item) => item.id === selectedRosterId);
      if (r) {
        geminiState.subject = r.department || geminiState.subject;
        geminiState.level = r.level || geminiState.level;
        render();
      }
    };
  }
  const searchEl = document.getElementById('lib-search');
  if (searchEl) {
    searchEl.oninput = () => {
      librarySearch = searchEl.value;
      const words = librarySearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let shown = 0;
      app.querySelectorAll('[data-act-search]').forEach((card) => {
        const hay = card.dataset.actSearch || '';
        const match = words.every((w) => hay.includes(w));
        card.style.display = match ? '' : 'none';
        if (match) shown += 1;
      });
      const emptyEl = document.getElementById('lib-search-empty');
      if (emptyEl) emptyEl.style.display = shown === 0 ? '' : 'none';
    };
  }
  app.querySelectorAll('[data-launch-act]').forEach((btn) => {
    btn.onclick = () => {
      const rosterId = document.getElementById('launch-roster-select')?.value || bootstrap.rosters[0]?.id;
      if (!rosterId) {
        alert('Create a class / subject first.');
        activeTab = 'rosters';
        updateTabsUI();
        render();
        return;
      }
      launchSession(btn.dataset.launchAct, rosterId);
    };
  });
  app.querySelectorAll('[data-dup-act]').forEach((btn) => {
    btn.onclick = async () => {
      await fetch(`/api/activities/${encodeURIComponent(btn.dataset.dupAct)}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teacher_id: currentTeacherId }),
      });
      await loadBootstrap();
    };
  });
  app.querySelectorAll('[data-delete-act]').forEach((btn) => {
    btn.onclick = async () => {
      await fetch(`/api/activities/${encodeURIComponent(btn.dataset.deleteAct)}`, {
        method: 'DELETE',
      });
      await loadBootstrap();
    };
  });

  // Draft question handlers
  app.querySelectorAll('[data-dq-type]').forEach((sel) => {
    sel.onchange = () => {
      const idx = Number(sel.dataset.dqType);
      draftQuestions[idx].type = sel.value;
      if (sel.value === 'mcq' && draftQuestions[idx].options.length < 2) {
        draftQuestions[idx].options = ['', '', '', ''];
        draftQuestions[idx].correct_option = 0;
      }
      if (sel.value === 'deconstruct' && !draftQuestions[idx].exemplars) {
        draftQuestions[idx].exemplars = { poor: '', good: '', excellent: '' };
      }
      render();
    };
  });
  app.querySelectorAll('[data-dq-prompt]').forEach((inp) => {
    inp.oninput = () => {
      draftQuestions[Number(inp.dataset.dqPrompt)].prompt = inp.value;
    };
  });
  app.querySelectorAll('[data-dq-opt]').forEach((inp) => {
    inp.oninput = () => {
      const [qi, oi] = inp.dataset.dqOpt.split(':').map(Number);
      draftQuestions[qi].options[oi] = inp.value;
    };
    inp.addEventListener('paste', (ev) => {
      const txt = ev.clipboardData?.getData('text') || '';
      if (!txt.includes('\n') && !/(?:^|\s)[Bb][).:]\s+/.test(txt)) return;
      try {
        const parsed = parseImportedText(txt, draftTitle || 'Imported Starter');
        const firstMcq = parsed.questions.find((q) => q.type === 'mcq');
        if (firstMcq) {
          ev.preventDefault();
          const [qi] = inp.dataset.dqOpt.split(':').map(Number);
          if (firstMcq.prompt && !draftQuestions[qi].prompt.trim()) {
            draftQuestions[qi].prompt = firstMcq.prompt;
          }
          draftQuestions[qi].options = [...firstMcq.options];
          draftQuestions[qi].correct_option = firstMcq.correct_option ?? 0;
          docImportState.status = `Populated 4 options into Question ${qi + 1}.`;
          docImportState.statusType = 'success';
          render();
        }
      } catch {
        // Fall back to normal single-input paste
      }
    });
  });

  const applyDocImport = (rawText, sourceName = '') => {
    try {
      const fallback = sourceName ? sourceName.replace(/\.[^.]+$/, '') : (draftTitle || 'Imported Starter');
      const imp = parseImportedText(rawText, fallback);
      docImportState.text = rawText;

      if (imp.mode === 'options_only') {
        const targetIdx = draftQuestions.findIndex((q) => q.type === 'mcq');
        if (targetIdx >= 0) {
          draftQuestions[targetIdx].options = [...imp.options];
          draftQuestions[targetIdx].correct_option = imp.correctOption ?? 0;
          docImportState.status = `Populated 4 options into Question ${targetIdx + 1}${sourceName ? ` from ${sourceName}` : ''}.`;
        } else {
          draftQuestions.unshift({
            type: 'mcq',
            prompt: '',
            options: [...imp.options],
            correct_option: imp.correctOption ?? 0,
          });
          docImportState.status = `Added MCQ with 4 options${sourceName ? ` from ${sourceName}` : ''}.`;
        }
      } else {
        if (!draftTitle.trim() || sourceName) {
          draftTitle = imp.title;
        }
        draftQuestions = imp.questions.map((q) => ({
          type: q.type,
          prompt: q.prompt,
          options: q.type === 'mcq' ? [...q.options] : [],
          correct_option: q.type === 'mcq' ? (q.correct_option ?? 0) : null,
        }));
        const mcqCount = draftQuestions.filter((q) => q.type === 'mcq').length;
        docImportState.status = `Populated ${draftQuestions.length} question${draftQuestions.length === 1 ? '' : 's'}${mcqCount ? ` (${mcqCount} MCQ with 4 options)` : ''}${sourceName ? ` from ${sourceName}` : ''}.`;
      }
      docImportState.statusType = 'success';
      render();
    } catch (err) {
      docImportState.text = rawText;
      docImportState.status = err.message;
      docImportState.statusType = 'error';
      render();
    }
  };

  const readFileBuffer = async (file) => {
    try {
      return await file.arrayBuffer();
    } catch (e) {
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error || e);
        reader.readAsArrayBuffer(file);
      });
    }
  };

  const handleDocFile = async (file) => {
    if (!file) return;
    const name = file.name || 'document';
    if (/\.(gdoc|gsheet|gslides)$/i.test(name)) {
      docImportState.status = `"${name}" is a Google Drive online shortcut — open it in your browser, select all (Cmd+A / Ctrl+A), copy, and paste the text into the box below.`;
      docImportState.statusType = 'error';
      render();
      return;
    }
    try {
      const buf = await readFileBuffer(file);
      const { text, kind } = await extractTextFromFileBuffer(name, buf);
      docImportState.fileName = name;
      docImportState.text = text;
      if (!text) {
        docImportState.status = `Attached ${kind} "${name}", but no selectable text was found (e.g. scanned PDF). You can still drag this file into Gemini directly.`;
        docImportState.statusType = 'info';
      } else {
        docImportState.status = `Attached ${kind} "${name}" (${text.length.toLocaleString()} chars) — ready to include in your Gemini prompt!`;
        docImportState.statusType = 'success';
      }
      render();
    } catch (err) {
      const msg = err?.message || String(err);
      const isReadErr = err?.name === 'NotReadableError' || /could not be read|permission/i.test(msg);
      docImportState.status = isReadErr
        ? `Could not read "${name}" from drag-and-drop (common with iCloud/Google Drive cloud files or macOS permissions). Click "Attach File" to select it, or open it and copy-paste the text below.`
        : msg;
      docImportState.statusType = 'error';
      render();
    }
  };

  const docDropzone = document.getElementById('doc-dropzone');
  if (docDropzone) {
    docDropzone.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      docDropzone.style.borderColor = '#2563eb';
      docDropzone.style.background = '#eff6ff';
    });
    docDropzone.addEventListener('dragleave', () => {
      docDropzone.style.borderColor = '#93c5fd';
      docDropzone.style.background = '#ffffff';
    });
    docDropzone.addEventListener('drop', (ev) => {
      ev.preventDefault();
      docDropzone.style.borderColor = '#93c5fd';
      docDropzone.style.background = '#ffffff';
      const entry = ev.dataTransfer?.items?.[0]?.webkitGetAsEntry?.();
      if (entry?.isDirectory) {
        docImportState.status = 'Folders cannot be dropped here — open the folder and drop a single file, or click "Attach File".';
        docImportState.statusType = 'error';
        render();
        return;
      }
      const file = ev.dataTransfer?.files?.[0];
      if (file) {
        handleDocFile(file);
        return;
      }
      const txt = ev.dataTransfer?.getData('text/plain') || ev.dataTransfer?.getData('text') || '';
      if (txt.trim()) {
        docImportState.fileName = '';
        docImportState.text = txt;
        docImportState.status = `Attached ${txt.trim().length.toLocaleString()} chars — ready to include in your Gemini prompt!`;
        docImportState.statusType = 'success';
        render();
      }
    });
  }

  const docFileInput = document.getElementById('doc-file-input');
  if (docFileInput) {
    docFileInput.onchange = () => {
      if (docFileInput.files?.[0]) handleDocFile(docFileInput.files[0]);
    };
  }

  const docPasteBox = document.getElementById('doc-paste-box');
  if (docPasteBox) {
    docPasteBox.oninput = () => {
      docImportState.text = docPasteBox.value;
      if (!docImportState.text.trim()) docImportState.fileName = '';
    };
  }

  const docClearBtn = document.getElementById('doc-clear-btn');
  if (docClearBtn) {
    docClearBtn.onclick = () => {
      docImportState.text = '';
      docImportState.fileName = '';
      docImportState.status = '';
      render();
    };
  }

  const docApplyBtn = document.getElementById('doc-apply-btn');
  if (docApplyBtn) {
    docApplyBtn.onclick = () => {
      const txt = docPasteBox ? docPasteBox.value : docImportState.text;
      applyDocImport(txt, docImportState.fileName);
    };
  }
  const guideToggleBtn = document.getElementById('toggle-answer-guide-btn');
  if (guideToggleBtn) {
    guideToggleBtn.onclick = () => controlSession({ show_answer_guide: !sessionState.show_answer_guide });
  }
  const modelToggleBtn = document.getElementById('toggle-model-answer-btn');
  if (modelToggleBtn) {
    modelToggleBtn.onclick = () => controlSession({ show_model_answer: !sessionState.show_model_answer });
  }
  const deconstructLabelsBtn = document.getElementById('toggle-deconstruct-labels-btn');
  if (deconstructLabelsBtn) {
    deconstructLabelsBtn.onclick = () => controlSession({ deconstruct_show_labels: !sessionState.deconstruct_show_labels });
  }
  app.querySelectorAll('[data-live-board-tier]').forEach((btn) => {
    btn.onclick = () => {
      const tier = btn.dataset.liveBoardTier;
      const cur = Array.isArray(sessionState.deconstruct_board_tiers) ? sessionState.deconstruct_board_tiers : [];
      const next = cur.includes(tier) ? cur.filter((t) => t !== tier) : [...cur, tier];
      controlSession({ deconstruct_board_tiers: next });
    };
  });
  app.querySelectorAll('[data-live-student-tier]').forEach((btn) => {
    btn.onclick = () => {
      const tier = btn.dataset.liveStudentTier || null;
      controlSession({ deconstruct_student_tier: tier });
    };
  });

  const triggerFileDownload = (content, mime, filename) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const runExport = async (targetQ, fmt, isStretch = false) => {
    if (!sessionState || !targetQ || targetQ.type === 'mcq') return;
    const responses = sessionState.responses
      .filter((r) => r.question_id === targetQ.id && !r.is_hidden)
      .sort((a, b) => String(a.student_name || '').localeCompare(String(b.student_name || '')));
    if (responses.length === 0) {
      exportNotice = 'No student responses to export yet.';
      render();
      return;
    }
    const isDeconstruct = targetQ.type === 'deconstruct';
    const dateStr = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const payload = {
      activityTitle: sessionState.activity.title,
      rosterName: sessionState.roster.name,
      department: sessionState.activity.department,
      questionPrompt: targetQ.prompt,
      answerGuide: targetQ.answer_guide || '',
      modelAnswer: targetQ.model_answer || targetQ.exemplars?.excellent || '',
      responses,
      dateStr,
    };
    const comparison =
      isDeconstruct ||
      (isStretch
        ? responses.some((r) => hasUpdatedResponse(r))
        : Boolean(document.getElementById('export-compare-chk')?.checked));
    const suffix = isStretch ? 'stretch' : isDeconstruct ? 'deconstruct-grid' : comparison ? 'before-after' : 'responses';
    const baseName = `${sanitizeFilename(sessionState.roster.name)}-${sanitizeFilename(sessionState.activity.title)}-${suffix}`;

    if (fmt === 'csv') {
      triggerFileDownload(buildResponsesCsv(payload, { comparison, deconstruct: isDeconstruct }), 'text/csv;charset=utf-8;', `${baseName}.csv`);
      exportNotice = `Downloaded ${responses.length} ${isDeconstruct ? 'deconstruct rewrite' : comparison ? 'before & after comparison' : 'response'}${responses.length === 1 ? '' : 's'} as CSV.`;
      render();
    } else if (fmt === 'word') {
      const html = buildResponsesHtml(payload, { forWord: true, comparison, deconstruct: isDeconstruct });
      triggerFileDownload(html, 'application/msword;charset=utf-8;', `${baseName}.doc`);
      exportNotice = `Downloaded ${responses.length} ${isDeconstruct ? 'deconstruct rewrite' : comparison ? 'before & after comparison' : 'response'}${responses.length === 1 ? '' : 's'} as a Word document (.doc).`;
      render();
    } else if (fmt === 'pdf') {
      const html = buildResponsesHtml(payload, { forPrint: true, comparison, deconstruct: isDeconstruct });
      const win = window.open('', '_blank');
      if (win) {
        win.document.open();
        win.document.write(html);
        win.document.close();
        win.focus();
        setTimeout(() => { try { win.print(); } catch { /* ignore */ } }, 250);
        exportNotice = 'Opened print-ready PDF view — choose "Save as PDF" in the print dialog.';
      } else {
        exportNotice = 'Pop-up blocked — allow pop-ups for this site to export PDF.';
      }
      render();
    } else if (fmt === 'gdoc') {
      const html = buildResponsesHtml(payload, { comparison, deconstruct: isDeconstruct });
      const plain = buildResponsesPlainText(payload, { comparison, deconstruct: isDeconstruct });
      let copied = false;
      try {
        if (navigator.clipboard && window.ClipboardItem) {
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/html': new Blob([html], { type: 'text/html' }),
              'text/plain': new Blob([plain], { type: 'text/plain' }),
            }),
          ]);
          copied = true;
        } else if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(plain);
          copied = true;
        }
      } catch {
        try {
          await navigator.clipboard.writeText(plain);
          copied = true;
        } catch { /* ignore */ }
      }
      window.open('https://docs.new', '_blank', 'noopener,noreferrer');
      exportNotice = copied
        ? 'Formatted responses copied & opening a new Google Doc — press Cmd+V / Ctrl+V to paste!'
        : 'Opening a new Google Doc — if clipboard was blocked, download Word (.doc) and upload to Google Drive.';
      render();
    }
  };

  app.querySelectorAll('[data-export-resp]').forEach((btn) => {
    btn.onclick = () => {
      if (!sessionState) return;
      const activeQ =
        sessionState.activity.questions.find((q) => q.id === sessionState.active_question_id) ||
        sessionState.activity.questions[0];
      runExport(activeQ, btn.dataset.exportResp, false);
    };
  });

  app.querySelectorAll('[data-export-stretch]').forEach((btn) => {
    btn.onclick = () => {
      if (!sessionState) return;
      const stretchQ = sessionState.activity.questions.find((q) => q.type === 'stretch');
      runExport(stretchQ, btn.dataset.exportStretch, true);
    };
  });

  const getScopeData = (scope) => {
    if (!sessionState) return { q: null, responses: [] };
    const q =
      scope === 'stretch'
        ? sessionState.activity.questions.find((item) => item.type === 'stretch')
        : sessionState.activity.questions.find((item) => item.id === sessionState.active_question_id) ||
          sessionState.activity.questions[0];
    const responses = q
      ? sessionState.responses
          .filter((r) => r.question_id === q.id && !r.is_hidden)
          .sort((a, b) => String(a.student_name || '').localeCompare(String(b.student_name || '')))
      : [];
    return { q, responses };
  };

  const saveTranscriptUpdates = async (updates) => {
    if (!sessionState || !updates.length) return;
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionState.code)}/responses/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updates }),
    });
    if (res.ok) {
      sessionState = await res.json();
    }
  };

  app.querySelectorAll('[data-hw-tidy-chk]').forEach((chk) => {
    chk.onchange = () => {
      handwritingState.tidyEverydayWords = chk.checked;
      app.querySelectorAll('[data-hw-tidy-chk]').forEach((other) => {
        other.checked = chk.checked;
      });
    };
  });

  app.querySelectorAll('[data-hw-launch]').forEach((btn) => {
    btn.onclick = async () => {
      const scope = btn.dataset.hwLaunch;
      const { q, responses } = getScopeData(scope);
      if (!q) return;
      let items = collectPhotoItems(responses, { onlyUntranscribed: true });
      if (items.length === 0) items = collectPhotoItems(responses, { onlyUntranscribed: false });
      if (items.length === 0) {
        handwritingState.status = 'No handwritten photos found to transcribe.';
        handwritingState.statusType = 'error';
        render();
        return;
      }
      try {
        const batches = splitPhotoBatches(items, { maxItems: 25 });
        const prefix = sanitizeFilename(sessionState.roster.name);
        batches.forEach((batch, bi) => {
          const pdfBytes = buildPhotoBatchPdf(batch);
          const fileName =
            batches.length === 1
              ? `${prefix}-handwritten-photos.pdf`
              : `${prefix}-handwritten-photos-part-${bi + 1}-of-${batches.length}.pdf`;
          setTimeout(() => triggerFileDownload(pdfBytes, 'application/pdf', fileName), bi * 250);
        });
        const prompt = buildHandwritingPrompt(items, {
          questionPrompt: q.prompt,
          subject: sessionState.activity.department,
          tidyEverydayWords: handwritingState.tidyEverydayWords,
        });
        try {
          await navigator.clipboard.writeText(prompt);
        } catch { /* ignore */ }
        handwritingState.pendingItemsByScope[scope] = items;
        const modeLabel = handwritingState.tidyEverydayWords ? 'tidy everyday words (key terminology preserved)' : 'strict verbatim';
        const pdfDesc =
          batches.length === 1
            ? `${prefix}-handwritten-photos.pdf (${items.length} photo${items.length === 1 ? '' : 's'})`
            : `${batches.length} PDF batches (${items.length} photos total, split at 25/PDF)`;
        handwritingState.status = `Downloaded ${pdfDesc} & copied ${modeLabel} prompt. Drag the PDF${batches.length > 1 ? 's' : ''} into Gemini, paste prompt, then paste Gemini's reply below!`;
        handwritingState.statusType = 'success';
        window.open('https://gemini.google.com/app', '_blank', 'noopener,noreferrer');
        render();
      } catch (err) {
        handwritingState.status = err?.message || 'Could not build photo batch PDF.';
        handwritingState.statusType = 'error';
        render();
      }
    };
  });

  app.querySelectorAll('[data-hw-paste]').forEach((box) => {
    const scope = box.dataset.hwPaste;
    const applyPaste = async (rawText) => {
      const { responses } = getScopeData(scope);
      const items =
        handwritingState.pendingItemsByScope[scope]?.length
          ? handwritingState.pendingItemsByScope[scope]
          : collectPhotoItems(responses, { onlyUntranscribed: false });
      if (!items.length) return;
      try {
        const matched = parseHandwritingOutput(rawText, items);
        const byResp = new Map();
        for (const m of matched) {
          const entry = byResp.get(m.responseId) || { response_id: m.responseId };
          if (m.slot === 'initial') {
            entry.initial_photo_transcript = m.text;
          } else if (m.slot === 'current') {
            entry.photo_transcript = m.text;
          } else {
            entry.initial_photo_transcript = m.text;
            entry.photo_transcript = m.text;
          }
          byResp.set(m.responseId, entry);
        }
        await saveTranscriptUpdates(Array.from(byResp.values()));
        handwritingState.status = `Imported ${matched.length} handwriting transcription${matched.length === 1 ? '' : 's'}! Review or edit any word below before exporting.`;
        handwritingState.statusType = 'success';
        render();
      } catch (err) {
        handwritingState.status = err?.message || 'Could not parse Gemini transcription reply.';
        handwritingState.statusType = 'error';
        render();
      }
    };
    box.addEventListener('paste', (ev) => {
      const pasted = ev.clipboardData?.getData('text') || '';
      if (pasted.trim()) {
        ev.preventDefault();
        applyPaste(pasted);
      }
    });
    box.addEventListener('change', () => {
      if (box.value.trim()) applyPaste(box.value);
    });
  });

  app.querySelectorAll('[data-save-transcript]').forEach((btn) => {
    btn.onclick = async () => {
      const respId = btn.dataset.saveTranscript;
      const singleEl = app.querySelector(`[data-edit-transcript="${CSS.escape(respId)}:single"]`);
      const initEl = app.querySelector(`[data-edit-transcript="${CSS.escape(respId)}:initial"]`);
      const curEl = app.querySelector(`[data-edit-transcript="${CSS.escape(respId)}:current"]`);
      const update = { response_id: respId };
      if (singleEl) {
        update.initial_photo_transcript = singleEl.value.trim();
        update.photo_transcript = singleEl.value.trim();
      } else {
        if (initEl) update.initial_photo_transcript = initEl.value.trim();
        if (curEl) update.photo_transcript = curEl.value.trim();
      }
      await saveTranscriptUpdates([update]);
      handwritingState.status = 'Saved handwriting transcription edit.';
      handwritingState.statusType = 'success';
      render();
    };
  });

  app.querySelectorAll('[data-dq-guide]').forEach((el) => {
    el.oninput = () => {
      draftQuestions[Number(el.dataset.dqGuide)].answer_guide = el.value;
    };
  });
  app.querySelectorAll('[data-dq-model]').forEach((el) => {
    el.oninput = () => {
      draftQuestions[Number(el.dataset.dqModel)].model_answer = el.value;
    };
  });
  app.querySelectorAll('[data-dq-ex]').forEach((el) => {
    el.oninput = () => {
      const [qiStr, tier] = el.dataset.dqEx.split(':');
      const qi = Number(qiStr);
      if (!draftQuestions[qi].exemplars) draftQuestions[qi].exemplars = { poor: '', good: '', excellent: '' };
      draftQuestions[qi].exemplars[tier] = el.value;
    };
  });
  app.querySelectorAll('[data-dq-correct]').forEach((rad) => {
    rad.onchange = () => {
      draftQuestions[Number(rad.dataset.dqCorrect)].correct_option = Number(rad.value);
    };
  });
  app.querySelectorAll('[data-dq-remove]').forEach((btn) => {
    btn.onclick = () => {
      draftQuestions.splice(Number(btn.dataset.dqRemove), 1);
      render();
    };
  });
  app.querySelectorAll('[data-add-q]').forEach((btn) => {
    btn.onclick = () => {
      const type = btn.dataset.addQ;
      draftQuestions.push({
        type,
        prompt: '',
        options: type === 'mcq' ? ['', '', '', ''] : [],
        correct_option: type === 'mcq' ? 0 : null,
        ...(type === 'deconstruct' ? { exemplars: { poor: '', good: '', excellent: '' } } : {}),
      });
      render();
    };
  });

  const saveActBtn = document.getElementById('save-act-btn');
  const saveActTopBtn = document.getElementById('save-act-top-btn');
  if (saveActTopBtn && saveActBtn) {
    saveActTopBtn.onclick = () => saveActBtn.click();
  }
  if (saveActBtn) {
    saveActBtn.onclick = async () => {
      const title = document.getElementById('new-act-title').value.trim();
      const department = document.getElementById('new-act-dept').value.trim() || 'General';
      const timer_seconds = Number(document.getElementById('new-act-timer').value || 300);
      const is_shared = true;
      const validQs = draftQuestions.filter((q) => q.prompt.trim());
      if (!title || validQs.length === 0) {
        alert('Please enter a title and at least one question prompt.');
        return;
      }
      const res = await fetch('/api/activities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          department,
          teacher_id: currentTeacherId,
          is_shared,
          timer_seconds,
          questions: validQs,
        }),
      });
      if (res.ok) {
        draftTitle = '';
        draftQuestions = [{ type: 'mcq', prompt: '', options: ['', '', '', ''], correct_option: 0 }];
        await loadBootstrap();
      }
    };
  }

  // College Gemini handlers
  const applyGemini = (imported) => {
    draftTitle = imported.title;
    draftQuestions = imported.questions;
    geminiState.status = `Imported ${imported.questions.length} questions! Review below and click Save Starter Activity.`;
    geminiState.statusType = 'success';
    geminiState.showPromptBox = false;
    render();
  };

  const titleEl = document.getElementById('new-act-title');
  if (titleEl) titleEl.oninput = () => { draftTitle = titleEl.value; };
  const gSub = document.getElementById('g-subject');
  if (gSub) gSub.oninput = () => { geminiState.subject = gSub.value; };
  const gLev = document.getElementById('g-level');
  if (gLev) gLev.onchange = () => { geminiState.level = gLev.value; };
  const gCnt = document.getElementById('g-count');
  if (gCnt) gCnt.onchange = () => { geminiState.count = Number(gCnt.value); render(); };
  app.querySelectorAll('[data-g-qtype]').forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.gQtype);
      const cur = geminiState.customTypes[idx];
      geminiState.customTypes[idx] =
        cur === 'mcq' ? 'open' : cur === 'open' ? 'deconstruct' : cur === 'deconstruct' ? 'stretch' : 'mcq';
      render();
    };
  });
  const gAllMcqBtn = document.getElementById('g-all-mcq-btn');
  if (gAllMcqBtn) gAllMcqBtn.onclick = () => {
    geminiState.customTypes = Array.from({ length: 10 }, () => 'mcq');
    render();
  };
  const gAllOpenBtn = document.getElementById('g-all-open-btn');
  if (gAllOpenBtn) gAllOpenBtn.onclick = () => {
    geminiState.customTypes = Array.from({ length: 10 }, () => 'open');
    render();
  };
  const gTop = document.getElementById('g-topic');
  if (gTop) gTop.oninput = () => { geminiState.topic = gTop.value; };

  const micBtn = document.getElementById('g-mic-btn');
  const paintMic = (msg) => {
    const b = document.getElementById('g-mic-btn');
    const s = document.getElementById('g-mic-status');
    if (b) b.textContent = micRec ? '⏹ Stop' : '🎤 Speak';
    if (s) s.textContent = msg || (micRec ? '🔴 Listening… speak now, click Stop when done' : '');
  };
  if (micRec) paintMic();
  const micSel = document.getElementById('g-mic-device');
  const fillDevices = async () => {
    if (!micSel || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
      const saved = localStorage.getItem('micDeviceId') || '';
      micSel.innerHTML = '<option value="">Microphone: system default</option>' + devs.map((d, i) => `<option value="${escapeHtml(d.deviceId)}" ${d.deviceId === saved ? 'selected' : ''}>${escapeHtml(d.label || 'Microphone ' + (i + 1))}</option>`).join('');
    } catch (e) { /* ignore */ }
  };
  if (micSel) {
    fillDevices();
    micSel.onfocus = fillDevices;
    micSel.onchange = () => { localStorage.setItem('micDeviceId', micSel.value); };
  }
  if (micBtn) micBtn.onclick = () => {
    if (micRec) { micRec.stop(); return; }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { paintMic('Voice input needs Chrome or Edge.'); return; }
    const rec = new SR();
    rec.lang = 'en-GB';
    rec.continuous = true;
    rec.interimResults = true;
    const base = geminiState.topic ? geminiState.topic.replace(/\s+$/, '') + ' ' : '';
    let finalText = '';
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) finalText += t; else interim += t;
      }
      geminiState.topic = (base + finalText + interim).trim();
      const el = document.getElementById('g-topic');
      if (el) el.value = geminiState.topic;
    };
    rec.onerror = (e) => {
      const denied = e.error === 'not-allowed' || e.error === 'service-not-allowed';
      micRec = null;
      paintMic(denied ? 'Microphone blocked — allow it in the browser address bar and try again.' : 'Voice input error: ' + e.error);
    };
    rec.onend = () => { if (micRec === rec) { micRec = null; paintMic(); } };
    micRec = rec;
    (async () => {
      const devId = localStorage.getItem('micDeviceId') || '';
      let note = '';
      try {
        if (devId && navigator.mediaDevices?.getUserMedia) {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: devId } } });
          const track = stream.getAudioTracks()[0];
          try { rec.start(track); fillDevices(); paintMic(); return; }
          catch (e) { stream.getTracks().forEach((t) => t.stop()); note = 'This browser can only use the system default mic — set your interface as the default input in Windows/Mac sound settings. '; }
        }
        rec.start(); fillDevices(); paintMic(note ? note + '🔴 Listening…' : undefined);
      } catch (err) { micRec = null; paintMic('Could not start microphone.'); }
    })();
  };

  const handleGeminiCopy = async (openedTab) => {
    const topic = geminiState.topic.trim();
    const sourceText = docImportState.text.trim();
    const sourceName = docImportState.fileName;
    if (!topic && !sourceText && !sourceName) {
      geminiState.status = 'Enter a lesson topic or attach/paste lesson material first.';
      geminiState.statusType = 'error';
      render();
      return;
    }
    const { prompt, copied } = await launchGemini(
      {
        subject: geminiState.subject || 'General',
        topic,
        level: geminiState.level,
        count: geminiState.count,
        mix: geminiState.mix,
        questionTypes: geminiState.customTypes.slice(0, Number(geminiState.count) || 3),
        sourceText,
        sourceName,
      },
      false
    );
    geminiState.lastPrompt = prompt;
    geminiState.showPromptBox = !copied;
    geminiState.status = copied
      ? (openedTab
          ? 'Prompt copied (with attached material) & opening Gemini! Paste into Gemini, copy its JSON reply, then press Cmd+V / Ctrl+V below.'
          : 'Prompt copied (with attached material)! Switch to your Gemini tab, paste it, copy the JSON reply, then press Cmd+V / Ctrl+V below.')
      : 'Clipboard blocked on this connection — copy the prompt from the box below manually.';
    geminiState.statusType = copied ? 'info' : 'error';
    render();
  };

  const gLaunchBtn = document.getElementById('g-launch-btn');
  if (gLaunchBtn) {
    gLaunchBtn.addEventListener('click', (ev) => {
      if (!geminiState.topic.trim() && !docImportState.text.trim() && !docImportState.fileName) ev.preventDefault();
      handleGeminiCopy(true);
    });
  }

  const gCopyOnlyBtn = document.getElementById('g-copy-only-btn');
  if (gCopyOnlyBtn) {
    gCopyOnlyBtn.onclick = () => handleGeminiCopy(false);
  }

  const gImportBtn = document.getElementById('g-import-clip-btn');
  if (gImportBtn) {
    gImportBtn.onclick = async () => {
      try {
        const imported = await importFromClipboard(geminiState.topic || 'Gemini');
        applyGemini(imported);
      } catch (err) {
        geminiState.status = err.message;
        geminiState.statusType = 'error';
        render();
      }
    };
  }

  const gPaste = document.getElementById('g-paste-box');
  if (gPaste) {
    gPaste.addEventListener('paste', (ev) => {
      const text = ev.clipboardData?.getData('text') || '';
      if (!text.trim()) return;
      ev.preventDefault();
      try {
        applyGemini(parseGeminiOutput(text, geminiState.topic || 'Gemini'));
      } catch (err) {
        geminiState.status = err.message;
        geminiState.statusType = 'error';
        render();
      }
    });
  }

  // Create a Class / Subject tab events
  app.querySelectorAll('[data-select-roster]').forEach((btn) => {
    btn.onclick = () => {
      const r = bootstrap.rosters.find((item) => item.id === btn.dataset.selectRoster);
      if (!r) return;
      selectedRosterId = r.id;
      geminiState.subject = r.department || 'General';
      geminiState.level = r.level || 'Level 3 / BTEC';
      activeTab = 'library';
      updateTabsUI();
      render();
    };
  });

  app.querySelectorAll('[data-delete-roster]').forEach((btn) => {
    btn.onclick = async () => {
      await fetch(`/api/rosters/${encodeURIComponent(btn.dataset.deleteRoster)}`, {
        method: 'DELETE',
      });
      await loadBootstrap();
    };
  });

  app.querySelectorAll('[data-delete-student]').forEach((btn) => {
    btn.onclick = async () => {
      await fetch(`/api/students/${encodeURIComponent(btn.dataset.deleteStudent)}`, {
        method: 'DELETE',
      });
      await loadBootstrap();
    };
  });

  app.querySelectorAll('[data-toggle-student-stretch]').forEach((btn) => {
    btn.onclick = async () => {
      await fetch(`/api/students/${encodeURIComponent(btn.dataset.toggleStudentStretch)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_stretch: btn.dataset.val === 'true' }),
      });
      await loadBootstrap();
    };
  });

  const createRosterBtn = document.getElementById('create-roster-btn');
  if (createRosterBtn) {
    createRosterBtn.onclick = async () => {
      const name = document.getElementById('new-roster-name').value.trim();
      const department = document.getElementById('new-roster-dept').value.trim() || 'General';
      const level = document.getElementById('new-roster-level')?.value || 'Level 3 / BTEC';
      if (!name) {
        alert('Please enter a class / group name.');
        return;
      }
      const res = await fetch('/api/rosters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, department, level, teacher_id: currentTeacherId, students: [] }),
      });
      if (res.ok) {
        const created = await res.json();
        selectedRosterId = created.id;
        geminiState.subject = created.department || department;
        geminiState.level = created.level || level;
        await loadBootstrap();
      }
    };
  }
}

navTabs.querySelectorAll('.nav-tab').forEach((btn) => {
  btn.onclick = () => {
    activeTab = btn.dataset.tab;
    updateTabsUI();
    render();
  };
});

teacherPicker.onchange = () => {
  currentTeacherId = teacherPicker.value;
  render();
};

async function loadNetworkInfo() {
  try {
    const res = await fetch('/api/network-info');
    if (res.ok) {
      networkInfo = await res.json();
      render();
    }
  } catch { /* ignore */ }
}

loadNetworkInfo();
loadBootstrap();
