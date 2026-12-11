import { launchGemini, importFromClipboard, parseGeminiOutput } from '/gemini.js';
import { extractTextFromFileBuffer, parseImportedText } from '/lib/text-importer.mjs';
import { hasUpdatedResponse, renderWordDiffHtml } from '/lib/response-view.mjs';
import { collectPhotoItems } from '/lib/handwriting-batch.mjs';
import { createTeacherApi } from '/teacher/api.js';
import {
  executeExport,
  launchHandwritingBatch,
  mapHandwritingReplyToUpdates,
} from '/teacher/export-handwriting.js';

const teacherApi = createTeacherApi();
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
let reviewOpen = true;
let libraryFilter = 'all';
let librarySearch = '';

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function ensureDraftHta(qi) {
  const q = draftQuestions[qi];
  if (!q) return null;
  if (!q.how_to_answer || typeof q.how_to_answer !== 'object') {
    q.how_to_answer = {
      successCriteria: [],
      steps: [],
      comparison: { enabled: false, type: 'strong-vs-weak', altResponse: '', annotations: [] },
    };
  }
  if (!Array.isArray(q.how_to_answer.successCriteria)) q.how_to_answer.successCriteria = [];
  if (!Array.isArray(q.how_to_answer.steps)) q.how_to_answer.steps = [];
  if (!q.how_to_answer.comparison || typeof q.how_to_answer.comparison !== 'object') {
    q.how_to_answer.comparison = { enabled: false, type: 'strong-vs-weak', altResponse: '', annotations: [] };
  }
  if (!Array.isArray(q.how_to_answer.comparison.annotations)) q.how_to_answer.comparison.annotations = [];
  return q.how_to_answer;
}

function renderLiveScaffoldPanel(s, activeQ) {
  const hta = activeQ?.how_to_answer || null;
  if (!hta) return '';
  const mode = ['l0', 'l1', 'l2', 'l3', 'compare'].includes(s.scaffold_mode) ? s.scaffold_mode : 'l0';
  const revealedSteps = Array.isArray(s.scaffold_revealed_steps) ? s.scaffold_revealed_steps : [];
  const steps = hta.steps || [];
  const hasComp = Boolean(hta.comparison?.enabled && hta.comparison?.altResponse);
  const hasCriteria = Boolean(hta.successCriteria?.length);
  const showCriteria = Boolean(s.scaffold_show_criteria);
  const maskCount = mode === 'l2' ? (steps.length >= 4 ? 2 : steps.length > 0 ? 1 : 0) : 0;
  const firstMaskedIdx = steps.length - maskCount;

  const modes = [
    ['l0', 'L0: Independent'],
    ['l1', 'L1: Skeleton'],
    ['l2', 'L2: Completion'],
    ['l3', 'L3: Worked Example'],
    ...(hasComp ? [['compare', 'Comparative']] : []),
  ];

  return `
    <div class="card flex-col gap-2" style="border:2px solid var(--primary-border);background:var(--primary-soft);">
      <div class="flex items-center justify-between wrap gap-2">
        <div>
          <strong style="font-size:0.92rem;color:var(--primary-ink);">Scaffolding Switcher (Board Visualiser)</strong>
          <div class="muted" style="font-size:0.76rem;">Adjust support live on the Board: Backward Fading (L0–L3) or Comparative Modelling.</div>
        </div>
        <div class="flex gap-1 wrap">
          ${
            hasCriteria
              ? `<button class="btn-sm ${showCriteria ? 'btn-success' : 'btn-secondary'}" id="toggle-scaffold-show-criteria-btn" title="Show or hide Success Criteria on the Board (off by default)">
                  Success Criteria: ${showCriteria ? 'On' : 'Off'}
                </button>`
              : ''
          }
          ${modes
            .map(
              ([mKey, mLabel]) => `
            <button class="btn-sm ${mode === mKey ? 'btn-primary' : 'btn-secondary'}" data-scaffold-mode="${mKey}">${mLabel}</button>
          `
            )
            .join('')}
        </div>
      </div>

      ${
        mode === 'l1' || mode === 'l2' || mode === 'l3'
          ? `
        <div class="flex items-center justify-between wrap gap-2" style="background:var(--surface);border:1px solid var(--primary-border);border-radius:10px;padding:0.55rem;">
          <div class="flex items-center gap-1 wrap">
            <strong style="font-size:0.78rem;color:var(--primary-ink);">Visualiser:</strong>
            <button class="btn-sm ${s.scaffold_highlight_keywords ? 'btn-success' : 'btn-secondary'}" id="toggle-scaffold-keywords-btn">
              Highlight Keywords: ${s.scaffold_highlight_keywords ? 'On' : 'Off'}
            </button>
          </div>
          ${
            (mode === 'l1' || mode === 'l2') && steps.length > 0
              ? `<div class="flex items-center gap-1 wrap">
                  <span class="muted" style="font-size:0.75rem;">Click step to reveal on Board:</span>
                  ${steps
                    .map((st, idx) => {
                      const isMaskedByDefault = mode === 'l1' || (mode === 'l2' && idx >= firstMaskedIdx);
                      if (!isMaskedByDefault) return '';
                      const isRev = revealedSteps.includes(idx);
                      return `<button class="btn-sm ${isRev ? 'btn-success' : 'btn-secondary'}" data-toggle-scaffold-step="${idx}">${idx + 1}. ${escapeHtml(st.label || 'Step')} ${isRev ? '✓' : '🔒'}</button>`;
                    })
                    .join('')}
                </div>`
              : ''
          }
        </div>
      `
          : ''
      }

      ${
        mode === 'compare' && hasComp
          ? `
        <div class="flex items-center justify-between wrap gap-2" style="background:var(--surface);border:1px solid var(--primary-border);border-radius:10px;padding:0.55rem;">
          <div class="flex items-center gap-1 wrap">
            <strong style="font-size:0.78rem;color:var(--primary-ink);">Comparative (${hta.comparison.type === 'spot-the-error' ? 'Spot the Error' : 'Strong vs. Weak'}):</strong>
            <button class="btn-sm ${s.scaffold_highlight_criteria ? 'btn-success' : 'btn-secondary'}" id="toggle-scaffold-criteria-btn">
              Highlight Criteria: ${s.scaffold_highlight_criteria ? 'On' : 'Off'}
            </button>
            <button class="btn-sm btn-secondary" id="toggle-scaffold-swap-btn">
              Swap A / B ${s.scaffold_swap_ab ? '(Swapped)' : ''}
            </button>
          </div>
        </div>
      `
          : ''
      }

      ${
        hta.successCriteria?.length
          ? `<div style="background:var(--surface);border:1px solid var(--primary-soft);border-radius:8px;padding:0.5rem 0.65rem;font-size:0.8rem;">
              <strong style="color:var(--primary-ink);">Success Criteria:</strong>
              ${hta.successCriteria.map((c) => `<span class="badge" style="margin-left:0.35rem;background:var(--primary-soft);color:var(--primary-ink);">✓ ${escapeHtml(c)}</span>`).join('')}
            </div>`
          : ''
      }
      ${
        steps.length > 0
          ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0.45rem;">
              ${steps
                .map(
                  (st, idx) => `
                <div style="background:var(--surface);border:1px solid var(--primary-border);border-radius:8px;padding:0.5rem;font-size:0.82rem;">
                  <div style="font-weight:700;color:var(--primary-ink);margin-bottom:0.2rem;">${idx + 1}. ${escapeHtml(st.label || 'Step')}</div>
                  <div style="line-height:1.4;">${escapeHtml(st.text)}</div>
                  ${
                    st.keywords?.length
                      ? `<div class="muted" style="font-size:0.74rem;margin-top:0.25rem;">Keywords: ${st.keywords.map(escapeHtml).join(', ')}</div>`
                      : ''
                  }
                </div>
              `
                )
                .join('')}
            </div>`
          : ''
      }
    </div>
  `;
}

function renderDraftHowToAnswerEditor(dq, idx) {
  const hta = dq.how_to_answer && typeof dq.how_to_answer === 'object' ? dq.how_to_answer : null;
  const criteriaText = (hta?.successCriteria || []).join('\n');
  const steps = hta?.steps || [];
  const comp = hta?.comparison || { enabled: false, type: 'strong-vs-weak', altResponse: '', annotations: [] };
  const hasAnyHta = Boolean(criteriaText || steps.length > 0 || comp.enabled || comp.altResponse);

  return `
    <details ${hasAnyHta ? 'open' : ''} style="background:var(--surface-alt);border:1px solid var(--border-strong);border-radius:8px;padding:0.55rem 0.7rem;">
      <summary style="font-size:0.8rem;font-weight:700;color:var(--primary-ink);cursor:pointer;">
        Scaffolding &amp; How to Answer — ${(hta?.successCriteria || []).length} criteria · ${steps.length} steps · comparison ${comp.enabled ? 'on' : 'off'}
      </summary>
      <div class="flex-col gap-2" style="margin-top:0.55rem;">
        <div>
          <label style="font-size:0.74rem;font-weight:700;">Success Criteria (one per line)</label>
          <textarea rows="2" style="font-size:0.8rem;" data-dq-hta-criteria="${idx}" placeholder="Names the specific process/parameter&#10;Links setting to measurable outcome">${escapeHtml(criteriaText)}</textarea>
        </div>

        <div class="flex-col gap-1">
          <div class="flex items-center justify-between">
            <label style="font-size:0.74rem;font-weight:700;">Worked Example Steps (drives Levels 1–3 automatically)</label>
            <button type="button" class="btn-sm btn-secondary" data-dq-hta-add-step="${idx}">+ Add Step</button>
          </div>
          ${steps
            .map(
              (st, si) => `
            <div style="background:var(--surface);border:1px solid var(--border-strong);border-radius:6px;padding:0.45rem;" class="flex-col gap-1">
              <div class="flex gap-1 items-center">
                <input type="text" style="font-size:0.8rem;flex:1;" data-dq-hta-step-label="${idx}:${si}" placeholder="Step Label (e.g. Identify)" value="${escapeHtml(st.label || '')}" />
                <input type="text" style="font-size:0.8rem;flex:1;" data-dq-hta-step-kw="${idx}:${si}" placeholder="Keywords (comma-separated)" value="${escapeHtml(Array.isArray(st.keywords) ? st.keywords.join(', ') : st.keywords || '')}" />
                <button type="button" class="btn-sm btn-secondary" data-dq-hta-remove-step="${idx}:${si}" title="Remove step">✕</button>
              </div>
              <textarea rows="2" style="font-size:0.8rem;" data-dq-hta-step-text="${idx}:${si}" placeholder="Pre-solved step text...">${escapeHtml(st.text || '')}</textarea>
            </div>
          `
            )
            .join('')}
        </div>

        <div style="border-top:1px solid var(--border);padding-top:0.45rem;" class="flex-col gap-1">
          <div class="flex items-center justify-between wrap gap-2">
            <label class="flex items-center gap-1" style="font-size:0.76rem;font-weight:700;cursor:pointer;">
              <input type="checkbox" style="width:auto;" data-dq-hta-comp-enabled="${idx}" ${comp.enabled ? 'checked' : ''} />
              Enable Comparative Modelling (Side-by-Side A vs B)
            </label>
            ${
              comp.enabled
                ? `<select style="font-size:0.78rem;width:auto;" data-dq-hta-comp-type="${idx}">
                    <option value="strong-vs-weak" ${comp.type !== 'spot-the-error' ? 'selected' : ''}>Strong vs. Weak</option>
                    <option value="spot-the-error" ${comp.type === 'spot-the-error' ? 'selected' : ''}>Spot the Error</option>
                  </select>`
                : ''
            }
          </div>
          ${
            comp.enabled
              ? `
            <textarea rows="2" style="font-size:0.8rem;" data-dq-hta-comp-alt="${idx}" placeholder="Contrasting weak or flawed response (paired against the full Worked Example)...">${escapeHtml(comp.altResponse || '')}</textarea>
            <div class="flex items-center justify-between">
              <span class="muted" style="font-size:0.74rem;">Highlight Criteria Annotations</span>
              <button type="button" class="btn-sm btn-secondary" data-dq-hta-add-ann="${idx}">+ Add Annotation</button>
            </div>
            ${(comp.annotations || [])
              .map(
                (ann, ai) => `
              <div class="flex gap-1 items-center wrap" style="background:var(--surface);border:1px solid var(--border-strong);border-radius:6px;padding:0.35rem;">
                <select style="font-size:0.76rem;width:auto;" data-dq-hta-ann-target="${idx}:${ai}">
                  <option value="alt" ${ann.target !== 'model' ? 'selected' : ''}>Alt</option>
                  <option value="model" ${ann.target === 'model' ? 'selected' : ''}>Model</option>
                </select>
                <select style="font-size:0.76rem;width:auto;" data-dq-hta-ann-status="${idx}:${ai}">
                  <option value="missed" ${ann.status === 'missed' ? 'selected' : ''}>Missed</option>
                  <option value="error" ${ann.status === 'error' ? 'selected' : ''}>Error</option>
                  <option value="met" ${ann.status === 'met' ? 'selected' : ''}>Met</option>
                </select>
                <input type="text" style="font-size:0.78rem;flex:1;" data-dq-hta-ann-quote="${idx}:${ai}" placeholder="Exact quote to highlight" value="${escapeHtml(ann.quote || '')}" />
                <input type="text" style="font-size:0.78rem;flex:1;" data-dq-hta-ann-critique="${idx}:${ai}" placeholder="Critique note" value="${escapeHtml(ann.critique || '')}" />
                <button type="button" class="btn-sm btn-secondary" data-dq-hta-remove-ann="${idx}:${ai}">✕</button>
              </div>
            `
              )
              .join('')}
          `
              : ''
          }
        </div>
      </div>
    </details>
  `;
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
  const { data } = await teacherApi.fetchBootstrap();
  if (data) bootstrap = data;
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
  es = teacherApi.connectSessionStream(activeSessionCode, {
    onState: (nextState) => {
      sessionState = nextState;
      if (activeTab === 'live' && !document.activeElement?.classList?.contains('live-timer-input')) render();
    },
    onEnded: async () => {
      es.close();
      sessionState = null;
      activeSessionCode = '';
      await loadBootstrap();
      if (activeTab === 'live') activeTab = 'library';
      updateTabsUI();
      render();
    },
  });
}

const liveFold = {};
let blurNames = false;
try { blurNames = localStorage.getItem('live_blur_names') === '1'; } catch {}

async function controlSession(patch) {
  if (!sessionState) return;
  const res = await teacherApi.controlSession(sessionState.code, patch);
  if (res.ok && res.data) {
    sessionState = res.data;
    render();
  }
}

async function moderateResponse(respId, patch) {
  const res = await teacherApi.moderateResponse(sessionState.code, respId, patch);
  if (res.ok && res.data) {
    sessionState = res.data;
    render();
  }
}

async function launchSession(activityId, rosterId) {
  const res = await teacherApi.createSession({
    activity_id: activityId,
    roster_id: rosterId,
    teacher_id: currentTeacherId,
  });
  if (res.ok && res.data) {
    sessionState = res.data;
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
  const alias = (name) => {
    if (!blurNames) return name;
    const i = s.roster.students.findIndex((st) => st.name === name);
    return i >= 0 ? `Student ${i + 1}` : 'Student';
  };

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
    <div class="live-root">
      <div class="live-bar">
        <span class="live-code mono">${escapeHtml(s.code)}</span>
        <span class="live-title"><strong>${escapeHtml(s.activity.title)}</strong> <span class="muted">${escapeHtml(s.roster.name)}</span></span>
        <span class="live-count mono" title="Students joined">${s.joined_student_ids.length}${s.roster.students.length ? ` / ${s.roster.students.length}` : ''} joined</span>
        ${(() => {
          const spot = s.spotlight_response_id && s.responses.find((r) => r.id === s.spotlight_response_id);
          const onBoard = spot && !spot.is_hidden && spot.question_id === s.active_question_id && (s.reveal_mode === 'all' || (s.reveal_mode === 'selected' && spot.is_revealed));
          return onBoard
            ? `<button class="btn-sm btn-primary" id="close-photo-spotlight-btn" title="The Board is showing one photo enlarged">Close Photo Spotlight${spot.student_name ? ` (${escapeHtml(spot.student_name)})` : ''}</button>`
            : '';
        })()}
        <details class="live-join" data-fold="join" ${liveFold.join ? 'open' : ''}>
          <summary>Join info</summary>
          <div class="live-join-panel">
            <div>Code <strong class="mono" style="font-size:1.3rem;letter-spacing:0.1em;">${escapeHtml(s.code)}</strong></div>
            <input type="text" readonly value="${escapeHtml(fullJoinUrl)}" onfocus="this.select()" aria-label="Join URL" />
            <div class="live-row">
              <button class="btn-sm btn-secondary" id="copy-join-link-btn" data-join-url="${escapeHtml(fullJoinUrl)}">Copy Link</button>
              <button class="btn-sm ${s.qr_expanded ? 'btn-primary' : 'btn-secondary'}" id="toggle-large-qr-btn">Large QR on Board: ${s.qr_expanded ? 'On' : 'Off'}</button>
              <button class="btn-sm btn-secondary" id="edit-join-url-btn">Edit base URL</button>
              <a class="btn-secondary btn-sm" style="text-decoration:none;" href="/join/${escapeHtml(s.code)}" target="_blank">Open Student Join</a>
            </div>
          </div>
        </details>
        <span class="live-spacer"></span>
        <select id="session-switcher" style="width:auto;" aria-label="Switch session">
          ${bootstrap.sessions
            .map((sess) => `<option value="${escapeHtml(sess.code)}" ${sess.code === s.code ? 'selected' : ''}>Room ${escapeHtml(sess.code)} — ${escapeHtml(sess.activity_title)}</option>`)
            .join('')}
        </select>
        <a class="btn-secondary btn-sm" style="text-decoration:none;" href="/board/${escapeHtml(s.code)}" target="_blank">Open Board</a>
      </div>

      <div class="live-privacy ${s.anonymise_board ? 'anon' : 'named'}" role="status">
        ${s.anonymise_board ? 'BOARD: ANONYMOUS — student names are hidden on the projector' : 'BOARD: NAMES VISIBLE — student names can appear on the projector'}
      </div>

      <div class="live-strip">
        <div class="live-group"><span class="live-label">Board</span>
          <div class="seg">
            <button class="${s.reveal_mode === 'hidden' ? 'on' : ''}" data-reveal-mode="hidden">Hidden</button>
            <button class="${s.reveal_mode === 'selected' ? 'on' : ''}" data-reveal-mode="selected">Selected</button>
            <button class="${s.reveal_mode === 'all' ? 'on' : ''}" data-reveal-mode="all">All</button>
          </div>
        </div>
        <div class="live-group"><span class="live-label">Names</span>
          <button class="seg-single ${s.anonymise_board ? '' : 'warn'}" id="toggle-anon-btn" title="${s.anonymise_board ? 'Click to show names on the Board (asks to confirm)' : 'Click to hide names on the Board'}">${s.anonymise_board ? 'Anonymous — show names…' : 'Names visible — make anonymous'}</button>
          <button class="seg-single ${blurNames ? 'on' : ''}" id="toggle-blur-btn" title="Mask names on this teacher screen (this screen only)">Mask names here: ${blurNames ? 'On' : 'Off'}</button>
        </div>
        <div class="live-group"><span class="live-label">Timer</span>
          <span class="mono live-timer" id="live-timer-display" title="Double-click to set timer (e.g. 5:00 or 5)">${formatTime(s.timer_remaining)}</span>
          <button class="btn-sm ${s.timer_running ? 'btn-secondary' : 'btn-primary'}" id="timer-toggle-btn">${s.timer_running ? 'Pause' : 'Start'}</button>
          <button class="btn-sm btn-secondary" id="timer-add-btn">+1 min</button>
          <button class="btn-sm btn-secondary" id="timer-reset-btn">Reset</button>
        </div>
        <div class="live-group"><span class="live-label">Theme</span>
          <div class="seg">
            ${[['classic', 'Classic'], ['light', 'High-Contrast'], ['dark', 'Dark'], ['cream', 'Calm'], ['brand', 'College Brand']].map(([th, label]) => `<button class="${s.board_theme === th ? 'on' : ''}" data-board-theme="${th}">${label}</button>`).join('')}
          </div>
        </div>
        <span class="live-spacer"></span>
        <button class="live-end" id="end-session-btn" title="End this session and wipe all student names from the system">End Session &amp; Wipe Names</button>
      </div>

      <div class="live-qtabs" role="tablist">
        ${nonStretch
          .map((q, i) => {
            const n = s.responses.filter((r) => r.question_id === q.id && !r.is_hidden).length;
            return `<button class="live-qtab ${activeQ && activeQ.id === q.id ? 'active' : ''}" data-select-q="${escapeHtml(q.id)}" title="${escapeHtml(q.prompt)}">
              <span>Q${i + 1} · ${escapeHtml(q.type)}</span><span class="mono">${n}/${s.joined_student_ids.length}</span>
            </button>`;
          })
          .join('')}
      </div>
      ${activeQ ? `<div class="live-prompt">${escapeHtml(activeQ.prompt)}</div>` : ''}

    <div class="live-grid">
      <!-- RAIL: stretch, directed targets, roster -->
      <div class="flex-col gap-3 live-rail">
        <div class="card flex-col gap-2">
          ${
            (() => {
              const stretchQs = s.activity.questions.filter((q) => q.type === 'stretch');
              if (stretchQs.length === 0) return '';
              const joinedStudents = s.roster.students.filter((st) => s.joined_student_ids.includes(st.id));
              return `
                <div style="margin-top:0.4rem;padding:0.75rem;background:var(--purple-soft);border-radius:10px;border:1px solid var(--purple-border);" class="flex-col gap-2">
                  <div class="flex items-center justify-between gap-2 wrap">
                    <span class="badge badge-stretch">Discreet Stretch (${stretchQs.length})</span>
                    <button class="btn-sm ${s.stretch_enabled ? 'btn-primary' : 'btn-secondary'}" style="${s.stretch_enabled ? 'background:var(--purple);' : ''}" id="toggle-stretch-btn">
                      ${s.stretch_enabled ? 'Sent to Assigned' : 'Disabled'}
                    </button>
                  </div>
                  ${stretchQs
                    .map(
                      (sq, idx) => `
                    <div class="flex items-center justify-between gap-2" style="background:var(--surface);padding:0.45rem 0.6rem;border-radius:8px;border:1px solid var(--purple-border);">
                      <div style="font-size:0.82rem;color:var(--purple-ink);flex:1;">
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
                    <div style="font-size:0.76rem;font-weight:700;color:var(--purple-ink);margin-bottom:0.35rem;">Assign stretch to joined students (before putting on Board):</div>
                    ${
                      joinedStudents.length > 0
                        ? `<div class="chip-grid">
                            ${joinedStudents
                              .map(
                                (st) => `<button type="button" class="student-chip ${st.is_stretch ? 'directed-on' : ''}" data-assign-stretch="${escapeHtml(st.id)}" data-val="${!st.is_stretch}" title="Click to toggle stretch assignment">
                                  ${escapeHtml(alias(st.name))}${st.is_stretch ? ' [S]' : ''}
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
                  return `<button class="student-chip ${on ? 'directed-on' : ''}" data-direct-student="${escapeHtml(st.id)}">${escapeHtml(alias(st.name))}${on ? ' [on]' : ''}</button>`;
                })
                .join('')}
            </div>
          </div>
        `
            : ''
        }

        <div class="card flex-col gap-2 live-roster">
          <strong style="font-size:0.9rem;">Students</strong>
          <table class="live-table">
            <thead><tr><th>Name</th><th>${activeQ ? 'Q status' : ''}</th><th></th></tr></thead>
            <tbody>
            ${s.roster.students
              .map((st) => {
                const joined = s.joined_student_ids.includes(st.id);
                const done = activeResponses.some((r) => r.student_id === st.id || r.student_name === st.name);
                return `<tr class="${joined ? '' : 'off'}">
                  <td>${escapeHtml(alias(st.name))}${st.is_stretch ? ' [S]' : ''}</td>
                  <td class="mono">${!joined ? 'not joined' : done ? 'done' : 'waiting'}</td>
                  <td>${joined ? `<button class="live-x" data-release-seat="${escapeHtml(st.id)}" title="Release this student's seat (they can rejoin)">release</button>` : ''}</td>
                </tr>`;
              })
              .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <!-- MAIN: private response inbox -->
      <div class="flex-col gap-3 live-main">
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
                  { key: 'poor', label: 'Poor Example', color: 'var(--danger)', border: 'var(--danger-border)', bg: 'var(--danger-soft)', desc: 'Obvious errors & misunderstandings' },
                  { key: 'good', label: 'Good Example', color: 'var(--warning)', border: 'var(--warning-border)', bg: 'var(--warning-soft)', desc: 'Mostly accurate with identifiable errors' },
                  { key: 'excellent', label: 'Excellent Example', color: 'var(--success)', border: 'var(--success-border)', bg: 'var(--success-soft)', desc: 'Full-marks standard' },
                ];
                return `
          <div class="card flex-col gap-2" style="border:2px solid var(--teal);background:var(--teal-soft);">
            <div class="flex items-center justify-between wrap gap-2">
              <div>
                <strong style="font-size:0.95rem;color:var(--teal);">${isOpenScaffold ? 'Sample Examples (Optional Prompts)' : 'Deconstruct Question Controls'}</strong>
                <div class="muted" style="font-size:0.78rem;">${
                  isOpenScaffold
                    ? 'Students start from a blank screen/paper by default, or send an example below to prompt editing &amp; improvement.'
                    : 'Choose independently what to show on the Board and which example students receive to edit.'
                }</div>
              </div>
              <button class="btn-sm ${showLabels ? 'btn-primary' : 'btn-secondary'}" id="toggle-deconstruct-labels-btn" title="Show or hide Poor/Good/Excellent Example labels on the Board and student devices">
                Example Labels: ${showLabels ? 'Shown' : 'Hidden'}
              </button>
            </div>
            <div style="background:var(--surface);border:1px solid var(--teal-border);border-radius:10px;padding:0.65rem;" class="flex-col gap-2">
              <div class="flex items-center justify-between wrap gap-2">
                <strong style="font-size:0.82rem;color:var(--teal);">Show on Board (multi-select):</strong>
                <div class="flex gap-1 wrap">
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
                <strong style="font-size:0.82rem;color:var(--teal);">${isOpenScaffold ? 'Send Example Prompt to Students:' : 'Send to Students to Edit:'}</strong>
                <div class="flex gap-1 wrap">
                  <button class="btn-sm ${!studentTier ? 'btn-primary' : 'btn-secondary'}" data-live-student-tier="">${isOpenScaffold ? 'None (Blank Screen)' : 'None (Hold)'}</button>
                  ${tierMeta
                    .filter((t) => ex[t.key])
                    .map(
                      (t) => `
                    <button class="btn-sm ${studentTier === t.key ? 'btn-primary' : 'btn-secondary'}" style="${studentTier === t.key ? 'background:var(--teal);' : ''}" data-live-student-tier="${t.key}">
                      ${t.label}${studentTier === t.key ? ' ✓' : ''}
                    </button>
                  `
                    )
                    .join('')}
                </div>
              </div>
            </div>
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
            : activeQ && activeQ.model_answer
            ? `
          <div class="card flex-col gap-2" style="border:2px solid var(--border-strong);background:var(--surface-alt);">
            <div class="flex items-center justify-between wrap gap-2">
              <div>
                <strong style="font-size:0.95rem;">Model Answer</strong>
                <div class="muted" style="font-size:0.78rem;">Visible to you only until you click Show on Board.</div>
              </div>
            </div>
            <div style="background:var(--surface);border:1px solid var(--success-border);border-radius:10px;padding:0.7rem;" class="flex-col gap-1">
              <div class="flex items-center justify-between gap-2 wrap">
                <strong style="font-size:0.84rem;color:var(--success);">Model Answer</strong>
                <button class="btn-sm ${s.show_model_answer ? 'btn-success' : 'btn-secondary'}" id="toggle-model-answer-btn">
                  ${s.show_model_answer ? 'Shown on Board' : 'Show on Board'}
                </button>
              </div>
              <div style="font-size:0.88rem;white-space:pre-wrap;line-height:1.45;">${escapeHtml(activeQ.model_answer)}</div>
            </div>
          </div>
        `
            : ''
        }

        ${renderLiveScaffoldPanel(s, activeQ)}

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
            <details class="live-fold" data-fold="export" ${liveFold.export ? 'open' : ''}><summary>Export &amp; transcription</summary>
            <div class="flex-col gap-1" style="background:var(--surface-alt);border:1px solid var(--border);border-radius:8px;padding:0.5rem 0.65rem;">
              <div class="flex items-center justify-between wrap gap-2">
                <span style="font-size:0.8rem;font-weight:700;color:${isDeconstruct ? 'var(--teal)' : 'var(--primary-hover)'};">
                  ${
                    isDeconstruct
                      ? 'Export Deconstruct Response Grid (Original vs Rewritten):'
                      : `Export Written Responses${updatedCount > 0 ? ` (${updatedCount} updated)` : ''}:`
                  }
                </span>
                <div class="flex items-center gap-1 wrap">
                  <button type="button" class="btn-sm btn-secondary" data-export-resp="word">Word (.doc)</button>
                  <button type="button" class="btn-sm btn-secondary" data-export-resp="pdf">PDF</button>
                  <button type="button" class="btn-sm btn-secondary" data-export-resp="gdoc">Google Doc</button>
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
                    <span style="font-size:0.78rem;font-weight:700;color:var(--teal);">
                      Handwriting Recognition (College Gemini) — ${allPhotos.length} photo${allPhotos.length === 1 ? '' : 's'}${pendingPhotos.length > 0 ? `, ${pendingPhotos.length} awaiting transcription` : ', all transcribed'}
                    </span>
                    <button type="button" class="btn-sm btn-primary" style="background:var(--teal);" data-hw-launch="active">
                      1. Download Photo Batch PDF &amp; Open Gemini
                    </button>
                  </div>
                  <label class="flex items-center gap-1" style="font-size:0.76rem;color:var(--muted);cursor:pointer;margin:0;">
                    <input type="checkbox" data-hw-tidy-chk ${handwritingState.tidyEverydayWords ? 'checked' : ''} style="width:auto;" />
                    <span>Tidy everyday words (preserve key terminology — untick for strict verbatim)</span>
                  </label>
                  <textarea rows="2" class="mono" style="font-size:0.78rem;background:var(--surface);border:1px dashed var(--teal);" data-hw-paste="active" placeholder="2. Paste Gemini's JSON transcription reply here (Ctrl+V / Cmd+V) — auto-fills editable text for every student photo..."></textarea>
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
            </details>
          `;
                })()
              : ''
          }
          <div class="live-resp-grid">${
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
                            ${escapeHtml(alias(r.student_name))}
                            ${r.student_is_stretch ? '<span class="badge badge-stretch">Stretch</span>' : ''}
                            ${isUpdated ? `<span class="badge badge-open" style="background:var(--success-soft);color:var(--success);">${isDeconstruct ? 'Rewritten' : 'Updated'}</span>` : ''}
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
                                      <div style="background:var(--primary-soft);border:1px solid var(--primary-border);border-radius:8px;padding:0.45rem 0.6rem;">
                                        <div style="font-size:0.72rem;font-weight:700;color:var(--primary-ink);text-transform:uppercase;">${isDeconstruct ? 'Original Sample' : '1st Response'}</div>
                                        <div style="font-size:0.88rem;line-height:1.45;white-space:pre-wrap;">${diff.beforeHtml}</div>
                                      </div>
                                      <div style="background:var(--success-soft);border:1px solid var(--success-border);border-radius:8px;padding:0.45rem 0.6rem;">
                                        <div style="font-size:0.72rem;font-weight:700;color:var(--success);text-transform:uppercase;">${isDeconstruct ? 'Student Rewrite (Improvements Highlighted)' : '2nd Response (Changes Highlighted)'}</div>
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
                                  <div style="background:var(--primary-soft);border:1px solid var(--primary-border);border-radius:8px;padding:0.45rem;" class="flex-col gap-1">
                                    <div style="font-size:0.72rem;font-weight:700;color:var(--primary-ink);text-transform:uppercase;">1st Photo (Start)</div>
                                    <a href="${firstPhoto}" target="_blank" rel="noopener noreferrer" title="Open full-size 1st photo">
                                      <img src="${firstPhoto}" alt="1st handwritten work by ${escapeHtml(r.student_name)}" style="width:100%;max-height:190px;object-fit:contain;border-radius:6px;background:var(--surface);" />
                                    </a>
                                    <textarea rows="2" style="font-size:0.8rem;" data-edit-transcript="${r.id}:initial" placeholder="Transcribed 1st photo text (editable)...">${escapeHtml(r.initial_photo_transcript || '')}</textarea>
                                  </div>
                                  <div style="background:var(--success-soft);border:1px solid var(--success-border);border-radius:8px;padding:0.45rem;" class="flex-col gap-1">
                                    <div style="font-size:0.72rem;font-weight:700;color:var(--success);text-transform:uppercase;">2nd Photo (Updated)</div>
                                    <a href="${secondPhoto}" target="_blank" rel="noopener noreferrer" title="Open full-size 2nd photo">
                                      <img src="${secondPhoto}" alt="2nd handwritten work by ${escapeHtml(r.student_name)}" style="width:100%;max-height:190px;object-fit:contain;border-radius:6px;background:var(--surface);" />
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
                                    <img src="${firstPhoto}" alt="Handwritten work by ${escapeHtml(r.student_name)}" style="max-width:100%;max-height:200px;object-fit:contain;border-radius:8px;border:1px solid var(--border);background:var(--surface);" />
                                  </a>
                                  <div class="flex gap-1 items-center" style="align-items:flex-start;">
                                    <textarea rows="2" style="flex:1;font-size:0.82rem;" data-edit-transcript="${r.id}:single" placeholder="Transcribed handwriting text (use College Gemini above, or type/edit directly)...">${escapeHtml(r.photo_transcript || r.initial_photo_transcript || '')}</textarea>
                                    <button type="button" class="btn-sm btn-secondary" data-save-transcript="${r.id}">Save</button>
                                  </div>
                                </div>
                              `
                                : '';
                            const reflBlock = refl
                              ? `<div style="background:var(--warning-soft);border:1px solid var(--warning-border);border-radius:8px;padding:0.45rem 0.6rem;margin-top:0.35rem;">
                                  <div style="font-size:0.72rem;font-weight:700;color:var(--warning);text-transform:uppercase;">${isDeconstruct ? 'What I Fixed / Improved' : 'What I Learnt During the Lesson'}</div>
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
          }</div>
        </div>

        ${
          stretchQ
            ? (() => {
                const stretchPhotos = collectPhotoItems(stretchResponses, { onlyUntranscribed: false });
                const stretchPending = collectPhotoItems(stretchResponses, { onlyUntranscribed: true });
                return `
          <div class="card flex-col gap-2" style="border-color:var(--purple-border);">
            <div class="flex items-center justify-between wrap gap-2">
              <strong style="color:var(--purple);">Private Stretch Challenge Responses (${stretchResponses.length})</strong>
              <div class="flex items-center gap-1 wrap">
                <button type="button" class="btn-sm btn-secondary" data-export-stretch="word">Word (.doc)</button>
                <button type="button" class="btn-sm btn-secondary" data-export-stretch="pdf">PDF</button>
                <button type="button" class="btn-sm btn-secondary" data-export-stretch="gdoc">Google Doc</button>
                <button type="button" class="btn-sm btn-secondary" data-export-stretch="csv">CSV</button>
              </div>
            </div>
            ${
              stretchPhotos.length > 0
                ? `
              <div style="background:var(--purple-soft);border:1px solid var(--purple-border);border-radius:8px;padding:0.5rem 0.65rem;" class="flex-col gap-1">
                <div class="flex items-center justify-between wrap gap-2">
                  <span style="font-size:0.78rem;font-weight:700;color:var(--purple);">
                    Stretch Handwriting Recognition — ${stretchPhotos.length} photo${stretchPhotos.length === 1 ? '' : 's'}${stretchPending.length > 0 ? `, ${stretchPending.length} awaiting transcription` : ', all transcribed'}
                  </span>
                  <button type="button" class="btn-sm btn-primary" style="background:var(--purple);" data-hw-launch="stretch">
                    1. Download Stretch Photo PDF &amp; Open Gemini
                  </button>
                </div>
                <label class="flex items-center gap-1" style="font-size:0.76rem;color:var(--muted);cursor:pointer;margin:0;">
                  <input type="checkbox" data-hw-tidy-chk ${handwritingState.tidyEverydayWords ? 'checked' : ''} style="width:auto;" />
                  <span>Tidy everyday words (preserve key terminology — untick for strict verbatim)</span>
                </label>
                <textarea rows="2" class="mono" style="font-size:0.78rem;background:var(--surface);border:1px dashed var(--purple);" data-hw-paste="stretch" placeholder="2. Paste Gemini's JSON transcription reply here (Ctrl+V / Cmd+V)..."></textarea>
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
                    <div class="resp-inbox-card" style="background:var(--purple-soft);border-color:var(--purple-border);">
                      <strong>${escapeHtml(alias(r.student_name))}</strong>
                      ${r.answer_text && r.answer_text !== '[Handwritten work photo]' ? `<div style="font-size:0.92rem;white-space:pre-wrap;">${escapeHtml(r.answer_text)}</div>` : ''}
                      ${
                        sTwo
                          ? `
                        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0.5rem;margin-top:0.35rem;">
                          <div class="flex-col gap-1">
                            <div style="font-size:0.72rem;font-weight:700;color:var(--primary-ink);">1ST PHOTO</div>
                            <a href="${sp1}" target="_blank" rel="noopener noreferrer"><img src="${sp1}" alt="1st stretch photo" style="width:100%;max-height:170px;object-fit:contain;border-radius:6px;background:var(--surface);" /></a>
                            <textarea rows="2" style="font-size:0.8rem;" data-edit-transcript="${r.id}:initial" placeholder="Transcribed 1st photo...">${escapeHtml(r.initial_photo_transcript || '')}</textarea>
                          </div>
                          <div class="flex-col gap-1">
                            <div style="font-size:0.72rem;font-weight:700;color:var(--success);">2ND PHOTO</div>
                            <a href="${sp2}" target="_blank" rel="noopener noreferrer"><img src="${sp2}" alt="2nd stretch photo" style="width:100%;max-height:170px;object-fit:contain;border-radius:6px;background:var(--surface);" /></a>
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
                          <a href="${sp1}" target="_blank" rel="noopener noreferrer"><img src="${sp1}" alt="Stretch handwritten work" style="max-width:100%;max-height:190px;object-fit:contain;border-radius:6px;background:var(--surface);" /></a>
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
        <div class="card flex-col gap-3" id="golden-path">
          <h2 style="margin:0;font-size:1.05rem;">Generate with College Gemini</h2>

          <!-- 1. Configure & copy -->
          <div class="flex-col gap-2">
            <div class="flex gap-2 wrap items-center">
              <input type="text" id="g-subject" style="flex:1;min-width:120px;" placeholder="Subject" value="${escapeHtml(geminiState.subject)}" />
              <select id="g-level" style="flex:1;min-width:130px;">
                ${['Level 2 / GCSE', 'Level 3 / BTEC', 'A-Level Year 1', 'A-Level Year 2', 'T-Level']
                  .map((lv) => `<option value="${lv}" ${geminiState.level === lv ? 'selected' : ''}>${lv}</option>`)
                  .join('')}
              </select>
              <div class="seg" role="group" aria-label="Number of questions">
                ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button type="button" class="${Number(geminiState.count) === n ? 'on' : ''}" data-g-count="${n}" title="${n} question${n === 1 ? '' : 's'}">${n}</button>`).join('')}
              </div>
            </div>
            <div class="flex-col gap-1">
              ${Array.from({ length: Number(geminiState.count) || 3 }, (_, i) => {
                const raw = geminiState.customTypes[i];
                const t = raw === 'open' || raw === 'deconstruct' || raw === 'stretch' ? raw : 'mcq';
                return `<div class="flex items-center gap-2"><span style="font-size:0.8rem;font-weight:700;width:2rem;">Q${i + 1}</span><div class="seg" role="group" aria-label="Question ${i + 1} type">${[['mcq', 'MCQ'], ['open', 'Open'], ['deconstruct', 'Deconstruct'], ['stretch', 'Stretch']]
                  .map(([v, l]) => `<button type="button" class="${t === v ? 'on' : ''}" data-g-qset="${i}:${v}">${l}</button>`)
                  .join('')}</div></div>`;
              }).join('')}
              <div class="flex items-center gap-1" style="margin-top:0.15rem;">
                <span class="muted" style="font-size:0.78rem;">Set all:</span>
                <button type="button" class="btn-sm btn-secondary" id="g-all-mcq-btn">All MCQ</button>
                <button type="button" class="btn-sm btn-secondary" id="g-all-open-btn">All Open</button>
                <button type="button" class="btn-sm btn-secondary" id="g-all-deconstruct-btn">All Deconstruct</button>
              </div>
            </div>
            ${
              geminiState.customTypes.slice(0, Number(geminiState.count) || 3).includes('stretch')
                ? `<div class="muted" style="font-size:0.76rem;">Stretch questions are automatically placed after all MCQ, Open &amp; Deconstruct questions in the Gemini prompt.</div>`
                : ''
            }
          <div class="flex gap-2 items-center" style="align-items:flex-start;">
            <textarea id="g-topic" rows="3" style="flex:1;font-size:0.95rem;padding:0.65rem;" placeholder="Lesson topic or prompt — type, or click 🎤 and speak (optional if dropping a file/notes below)">${escapeHtml(geminiState.topic)}</textarea>
            <button type="button" class="btn btn-secondary" id="g-mic-btn" title="Speak your prompt">🎤 Speak</button>
          </div>
            <details id="g-material-details" ${docImportState.fileName || docImportState.text ? 'open' : ''}>
              <summary style="font-size:0.82rem;font-weight:700;cursor:pointer;">Lesson material &amp; microphone${docImportState.fileName ? ' — ' + escapeHtml(docImportState.fileName) : docImportState.text ? ' — ' + docImportState.text.length.toLocaleString() + ' chars attached' : ' (optional)'}</summary>
              <div class="flex-col gap-2" style="margin-top:0.5rem;">
          <select id="g-mic-device" style="font-size:0.82rem;" title="Microphone / audio input"><option value="">Microphone: system default</option></select>
          <div id="g-mic-status" style="font-size:0.8rem;color:var(--primary-hover);"></div>
          <div id="doc-dropzone" style="border:2px dashed var(--primary-border);border-radius:10px;padding:0.7rem;background:var(--surface);" class="flex-col gap-2">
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
              </div>
            </details>
            <div class="plan-line" id="g-plan-line">Plan: ${Array.from({ length: Number(geminiState.count) || 3 }, (_, i) => {
              const raw = geminiState.customTypes[i];
              const t = raw === 'open' || raw === 'deconstruct' || raw === 'stretch' ? raw : 'mcq';
              return `Q${i + 1} ${t === 'mcq' ? 'MCQ' : t[0].toUpperCase() + t.slice(1)}`;
            }).join(' · ')} — ${escapeHtml(geminiState.subject || 'General')}, ${escapeHtml(geminiState.level)}</div>
            <div class="flex gap-2 wrap items-center">
              <button class="btn-primary" id="g-copy-only-btn">1. Copy Prompt</button>
              <a class="btn-secondary btn-sm" style="text-decoration:none;display:inline-flex;align-items:center;" id="g-launch-btn" href="https://gemini.google.com/app" target="_blank" rel="noopener noreferrer">Copy Prompt &amp; Open Gemini ↗</a>
            </div>
          </div>

          <!-- 2. Paste -->
          <div class="flex-col gap-1 step-band">
            <label for="g-paste-box" style="font-size:0.85rem;font-weight:800;">2. Paste Gemini's reply (Ctrl+V / Cmd+V)</label>
            <div class="flex gap-2 items-start">
              <textarea id="g-paste-box" rows="3" class="mono" style="flex:1;font-size:0.84rem;" placeholder="Click here and press Ctrl+V / Cmd+V — auto-imports Gemini's JSON reply into your starter immediately..."></textarea>
              <button class="btn-secondary" id="g-import-clip-btn">Paste from Clipboard</button>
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

          <!-- 3. Save & launch -->
          <div class="flex-col gap-2 step-band">
            <div style="font-size:0.85rem;font-weight:800;">3. Save &amp; launch${draftQuestions.filter((q) => q.prompt.trim()).length ? ` — ${draftQuestions.filter((q) => q.prompt.trim()).length} question(s) ready` : ''}</div>
            <input type="text" id="new-act-title" value="${escapeHtml(draftTitle)}" placeholder="Activity Title (e.g. Algebra Rearranging Warm-Up)" />
            <div class="flex gap-2 wrap">
              <input type="text" id="new-act-dept" style="flex:1;min-width:120px;" placeholder="Subject / Course" value="${escapeHtml(selectedRoster?.department || geminiState.subject || 'General')}" />
              <select id="g-launch-roster" style="flex:1;min-width:120px;" title="Class to launch with">${rosterOptions}</select>
              <input type="number" id="new-act-timer" style="max-width:110px;" value="300" min="60" step="30" title="Timer seconds" />
            </div>
            <div class="flex gap-2 wrap items-center">
              <button class="btn-primary" id="save-act-open-btn">Save &amp; Open Board</button>
              <button class="btn-secondary" id="save-act-btn">Save</button>
            </div>
          </div>
        </div>

      <div class="card flex-col gap-3">
        <details id="review-details" ${reviewOpen ? 'open' : ''} class="flex-col gap-2">
        <summary style="font-size:1.05rem;font-weight:700;cursor:pointer;">Review / Edit Questions (${draftQuestions.filter((q) => q.prompt.trim()).length} filled of ${draftQuestions.length})</summary>
        <div class="muted" style="margin:0.3rem 0 0.6rem;font-size:0.82rem;">Questions imported from Gemini appear here. Title, class and Save &amp; Open Board are in step 3 above.</div>

        <div class="flex-col gap-2" id="draft-questions-box">
          ${draftQuestions
            .map(
              (dq, idx) => `
            <div style="border:1px solid var(--border);border-radius:10px;padding:0.75rem;background:var(--surface-alt);" class="flex-col gap-2">
              <div class="flex items-center justify-between gap-2">
                <div class="seg" role="group" aria-label="Question type">${[['mcq', 'MCQ', 'Multiple Choice'], ['open', 'Open', 'Open Question (Whole Class)'], ['deconstruct', 'Deconstruct', 'Deconstruct Question (Poor / Good / Excellent Example)'], ['directed', 'Directed', 'Directed Question (Individuals)'], ['stretch', 'Stretch', 'Stretch Question (Discreet)']]
                  .map(([v, l, tip]) => `<button type="button" class="${dq.type === v ? 'on' : ''}" data-dq-typeset="${idx}:${v}" title="${tip}">${l}</button>`)
                  .join('')}</div>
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
                  ${renderDraftHowToAnswerEditor(dq, idx)}
                  ${(() => {
                    const poorTa = `<div><label style="font-size:0.76rem;font-weight:700;color:var(--danger);">Poor Example (Obvious errors &amp; misunderstandings)</label><textarea rows="3" style="font-size:0.82rem;" data-dq-ex="${idx}:poor" placeholder="Weak example with obvious factual/conceptual errors...">${escapeHtml(dq.exemplars?.poor || '')}</textarea></div>`;
                    const goodTa = `<div><label style="font-size:0.76rem;font-weight:700;color:var(--warning);">Good Example (Mostly accurate, identifiable errors)</label><textarea rows="3" style="font-size:0.82rem;" data-dq-ex="${idx}:good" placeholder="Mostly accurate example with subtle errors students can spot...">${escapeHtml(dq.exemplars?.good || '')}</textarea></div>`;
                    const excTa = `<div><label style="font-size:0.76rem;font-weight:700;color:var(--success);">Excellent Example (Full-Marks Standard)</label><textarea rows="3" style="font-size:0.82rem;" data-dq-ex="${idx}:excellent" placeholder="Full-marks exam standard example...">${escapeHtml(dq.exemplars?.excellent || dq.model_answer || dq.modelAnswer || '')}</textarea></div>`;
                    if (dq.type === 'deconstruct') return `<div class="grid3">${poorTa}${goodTa}${excTa}</div>`;
                    const hasPG = Boolean(dq.exemplars?.poor || dq.exemplars?.good);
                    return `${excTa}<details ${hasPG ? 'open' : ''}><summary style="font-size:0.78rem;font-weight:700;cursor:pointer;">Example answers: Poor / Good${hasPG ? ' (filled)' : ''}</summary><div class="grid2" style="margin-top:0.4rem;">${poorTa}${goodTa}</div></details>`;
                  })()}
                </div>
              `
                  : `
                <div class="flex-col gap-1">
                  ${renderDraftHowToAnswerEditor(dq, idx)}
                  <label style="font-size:0.76rem;font-weight:700;color:var(--success);">Model Answer (Teacher view until shown)</label>
                  <textarea rows="2" style="font-size:0.82rem;" data-dq-model="${idx}" placeholder="Full-marks model answer...">${escapeHtml(dq.model_answer || dq.modelAnswer || '')}</textarea>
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
          <button class="btn-secondary" id="save-act-bottom-btn">Save</button>
        </div>
        </details>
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

// Returning from the Gemini tab: put the cursor in the paste box so Ctrl+V works immediately.
window.addEventListener('focus', () => {
  const box = document.getElementById('g-paste-box');
  if (box && geminiState.lastPrompt && !box.value && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) box.focus();
});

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
      const res = await teacherApi.endSession(code);
      if (res.ok) {
        if (es) es.close();
        sessionState = null;
        activeSessionCode = '';
        await loadBootstrap();
        activeTab = 'library';
        updateTabsUI();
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
      const res = await teacherApi.updateStudent(id, { is_stretch });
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

  const timerDisplay = document.getElementById('live-timer-display');
  if (timerDisplay && sessionState) {
    timerDisplay.ondblclick = () => {
      if (timerDisplay.querySelector('input')) return;
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'mono live-timer-input';
      input.value = formatTime(sessionState.timer_remaining);
      input.setAttribute('aria-label', 'Edit timer (mm:ss or minutes)');
      timerDisplay.replaceWith(input);
      input.focus();
      input.select();

      let done = false;
      const parseTimer = (raw) => {
        const v = String(raw || '').trim().toLowerCase();
        if (!v) return null;
        if (v.endsWith('s')) {
          const secs = Number(v.slice(0, -1));
          return Number.isFinite(secs) && secs >= 0 ? Math.round(secs) : null;
        }
        const m = v.match(/^(\d+):(\d{1,2})$/);
        if (m) {
          const mins = Number(m[1]);
          const secs = Number(m[2]);
          return secs < 60 ? mins * 60 + secs : null;
        }
        const mins = Number(v);
        return Number.isFinite(mins) && mins >= 0 ? Math.round(mins * 60) : null;
      };
      const commit = async () => {
        if (done) return;
        done = true;
        const secs = parseTimer(input.value);
        if (secs !== null) await controlSession({ timer_remaining: secs });
        else render();
      };
      input.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          done = true;
          render();
        }
      };
      input.onblur = () => commit();
    };
  }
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
  if (anonBtn) {
    anonBtn.onclick = () => {
      if (sessionState.anonymise_board && !confirm('Show student names on the Board? Check the projector first.')) return;
      controlSession({ anonymise_board: !sessionState.anonymise_board });
    };
  }
  const blurBtn = document.getElementById('toggle-blur-btn');
  if (blurBtn) {
    blurBtn.onclick = () => {
      blurNames = !blurNames;
      try { localStorage.setItem('live_blur_names', blurNames ? '1' : '0'); } catch {}
      render();
    };
  }
  app.querySelectorAll('details[data-fold]').forEach((d) => {
    d.ontoggle = () => { liveFold[d.dataset.fold] = d.open; };
  });

  const copyJoinLinkBtn = document.getElementById('copy-join-link-btn');
  if (copyJoinLinkBtn) {
    copyJoinLinkBtn.onclick = async () => {
      const url = copyJoinLinkBtn.dataset.joinUrl || '';
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        copyJoinLinkBtn.textContent = 'Copied!';
        setTimeout(() => { copyJoinLinkBtn.textContent = 'Copy Link'; }, 1800);
      } catch {
        window.prompt('Copy this join link for Teams / Google Classroom:', url);
      }
    };
  }

  const closeSpotBtn = document.getElementById('close-photo-spotlight-btn');
  if (closeSpotBtn) closeSpotBtn.onclick = () => controlSession({ spotlight_response_id: '' });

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
      if (!confirm('Release this seat? The student will need to rejoin.')) return;
      await teacherApi.releaseSeat(sessionState.code, btn.dataset.releaseSeat);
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
      await teacherApi.duplicateActivity(btn.dataset.dupAct, currentTeacherId);
      await loadBootstrap();
    };
  });
  app.querySelectorAll('[data-delete-act]').forEach((btn) => {
    btn.onclick = async () => {
      await teacherApi.deleteActivity(btn.dataset.deleteAct);
      await loadBootstrap();
    };
  });

  // Draft question handlers
  app.querySelectorAll('[data-dq-typeset]').forEach((btn) => {
    btn.onclick = () => {
      const [idxStr, type] = btn.dataset.dqTypeset.split(':');
      const idx = Number(idxStr);
      draftQuestions[idx].type = type;
      if (type === 'mcq' && draftQuestions[idx].options.length < 2) {
        draftQuestions[idx].options = ['', '', '', ''];
        draftQuestions[idx].correct_option = 0;
      }
      if (type === 'deconstruct' && !draftQuestions[idx].exemplars) {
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
      docDropzone.style.borderColor = 'var(--primary)';
      docDropzone.style.background = 'var(--primary-soft)';
    });
    docDropzone.addEventListener('dragleave', () => {
      docDropzone.style.borderColor = 'var(--primary-border)';
      docDropzone.style.background = 'var(--surface)';
    });
    docDropzone.addEventListener('drop', (ev) => {
      ev.preventDefault();
      docDropzone.style.borderColor = 'var(--primary-border)';
      docDropzone.style.background = 'var(--surface)';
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
  app.querySelectorAll('[data-scaffold-mode]').forEach((btn) => {
    btn.onclick = () => controlSession({ scaffold_mode: btn.dataset.scaffoldMode });
  });
  const scaffoldKwBtn = document.getElementById('toggle-scaffold-keywords-btn');
  if (scaffoldKwBtn) {
    scaffoldKwBtn.onclick = () => controlSession({ scaffold_highlight_keywords: !sessionState.scaffold_highlight_keywords });
  }
  const scaffoldCritBtn = document.getElementById('toggle-scaffold-criteria-btn');
  if (scaffoldCritBtn) {
    scaffoldCritBtn.onclick = () => controlSession({ scaffold_highlight_criteria: !sessionState.scaffold_highlight_criteria });
  }
  const scaffoldShowCritBtn = document.getElementById('toggle-scaffold-show-criteria-btn');
  if (scaffoldShowCritBtn) {
    scaffoldShowCritBtn.onclick = () => controlSession({ scaffold_show_criteria: !sessionState.scaffold_show_criteria });
  }
  const scaffoldSwapBtn = document.getElementById('toggle-scaffold-swap-btn');
  if (scaffoldSwapBtn) {
    scaffoldSwapBtn.onclick = () => controlSession({ scaffold_swap_ab: !sessionState.scaffold_swap_ab });
  }
  app.querySelectorAll('[data-toggle-scaffold-step]').forEach((btn) => {
    btn.onclick = () => controlSession({ toggle_scaffold_step: Number(btn.dataset.toggleScaffoldStep) });
  });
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
      const tier = btn.dataset.liveStudentTier || '';
      controlSession({ deconstruct_student_tier: tier });
    };
  });

  const runExport = async (targetQ, fmt, isStretch = false) => {
    exportNotice = await executeExport({
      sessionState,
      question: targetQ,
      fmt,
      comparisonChecked: Boolean(document.getElementById('export-compare-chk')?.checked),
      isStretch,
    });
    render();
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
    const res = await teacherApi.transcribeResponses(sessionState.code, updates);
    if (res.ok && res.data) {
      sessionState = res.data;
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
      try {
        const result = await launchHandwritingBatch({
          sessionState,
          question: q,
          responses,
          tidyEverydayWords: handwritingState.tidyEverydayWords,
        });
        if (!result.ok) {
          handwritingState.status = result.error;
          handwritingState.statusType = 'error';
        } else {
          handwritingState.pendingItemsByScope[scope] = result.items;
          handwritingState.status = result.statusMessage;
          handwritingState.statusType = 'success';
        }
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
        const { matchedCount, updates } = mapHandwritingReplyToUpdates(rawText, items);
        await saveTranscriptUpdates(updates);
        handwritingState.status = `Imported ${matchedCount} handwriting transcription${matchedCount === 1 ? '' : 's'}! Review or edit any word below before exporting.`;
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
  app.querySelectorAll('[data-dq-hta-criteria]').forEach((el) => {
    el.oninput = () => {
      const hta = ensureDraftHta(Number(el.dataset.dqHtaCriteria));
      if (hta) hta.successCriteria = el.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    };
  });
  app.querySelectorAll('[data-dq-hta-add-step]').forEach((btn) => {
    btn.onclick = () => {
      const hta = ensureDraftHta(Number(btn.dataset.dqHtaAddStep));
      if (hta) hta.steps.push({ label: '', text: '', keywords: [] });
      render();
    };
  });
  app.querySelectorAll('[data-dq-hta-remove-step]').forEach((btn) => {
    btn.onclick = () => {
      const [qiStr, siStr] = btn.dataset.dqHtaRemoveStep.split(':');
      const hta = ensureDraftHta(Number(qiStr));
      if (hta) hta.steps.splice(Number(siStr), 1);
      render();
    };
  });
  app.querySelectorAll('[data-dq-hta-step-label]').forEach((el) => {
    el.oninput = () => {
      const [qiStr, siStr] = el.dataset.dqHtaStepLabel.split(':');
      const hta = ensureDraftHta(Number(qiStr));
      if (hta?.steps[Number(siStr)]) hta.steps[Number(siStr)].label = el.value;
    };
  });
  app.querySelectorAll('[data-dq-hta-step-kw]').forEach((el) => {
    el.oninput = () => {
      const [qiStr, siStr] = el.dataset.dqHtaStepKw.split(':');
      const hta = ensureDraftHta(Number(qiStr));
      if (hta?.steps[Number(siStr)]) {
        hta.steps[Number(siStr)].keywords = el.value.split(',').map((k) => k.trim()).filter(Boolean);
      }
    };
  });
  app.querySelectorAll('[data-dq-hta-step-text]').forEach((el) => {
    el.oninput = () => {
      const [qiStr, siStr] = el.dataset.dqHtaStepText.split(':');
      const hta = ensureDraftHta(Number(qiStr));
      if (hta?.steps[Number(siStr)]) hta.steps[Number(siStr)].text = el.value;
    };
  });
  app.querySelectorAll('[data-dq-hta-comp-enabled]').forEach((el) => {
    el.onchange = () => {
      const hta = ensureDraftHta(Number(el.dataset.dqHtaCompEnabled));
      if (hta) hta.comparison.enabled = el.checked;
      render();
    };
  });
  app.querySelectorAll('[data-dq-hta-comp-type]').forEach((el) => {
    el.onchange = () => {
      const hta = ensureDraftHta(Number(el.dataset.dqHtaCompType));
      if (hta) hta.comparison.type = el.value;
    };
  });
  app.querySelectorAll('[data-dq-hta-comp-alt]').forEach((el) => {
    el.oninput = () => {
      const hta = ensureDraftHta(Number(el.dataset.dqHtaCompAlt));
      if (hta) hta.comparison.altResponse = el.value;
    };
  });
  app.querySelectorAll('[data-dq-hta-add-ann]').forEach((btn) => {
    btn.onclick = () => {
      const hta = ensureDraftHta(Number(btn.dataset.dqHtaAddAnn));
      if (hta) hta.comparison.annotations.push({ target: 'alt', status: 'missed', quote: '', critique: '' });
      render();
    };
  });
  app.querySelectorAll('[data-dq-hta-remove-ann]').forEach((btn) => {
    btn.onclick = () => {
      const [qiStr, aiStr] = btn.dataset.dqHtaRemoveAnn.split(':');
      const hta = ensureDraftHta(Number(qiStr));
      if (hta) hta.comparison.annotations.splice(Number(aiStr), 1);
      render();
    };
  });
  app.querySelectorAll('[data-dq-hta-ann-target]').forEach((el) => {
    el.onchange = () => {
      const [qiStr, aiStr] = el.dataset.dqHtaAnnTarget.split(':');
      const hta = ensureDraftHta(Number(qiStr));
      if (hta?.comparison.annotations[Number(aiStr)]) hta.comparison.annotations[Number(aiStr)].target = el.value;
    };
  });
  app.querySelectorAll('[data-dq-hta-ann-status]').forEach((el) => {
    el.onchange = () => {
      const [qiStr, aiStr] = el.dataset.dqHtaAnnStatus.split(':');
      const hta = ensureDraftHta(Number(qiStr));
      if (hta?.comparison.annotations[Number(aiStr)]) hta.comparison.annotations[Number(aiStr)].status = el.value;
    };
  });
  app.querySelectorAll('[data-dq-hta-ann-quote]').forEach((el) => {
    el.oninput = () => {
      const [qiStr, aiStr] = el.dataset.dqHtaAnnQuote.split(':');
      const hta = ensureDraftHta(Number(qiStr));
      if (hta?.comparison.annotations[Number(aiStr)]) hta.comparison.annotations[Number(aiStr)].quote = el.value;
    };
  });
  app.querySelectorAll('[data-dq-hta-ann-critique]').forEach((el) => {
    el.oninput = () => {
      const [qiStr, aiStr] = el.dataset.dqHtaAnnCritique.split(':');
      const hta = ensureDraftHta(Number(qiStr));
      if (hta?.comparison.annotations[Number(aiStr)]) hta.comparison.annotations[Number(aiStr)].critique = el.value;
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
  const saveOpenBtn = document.getElementById('save-act-open-btn');
  const saveBottomBtn = document.getElementById('save-act-bottom-btn');
  if (saveBottomBtn && saveActBtn) saveBottomBtn.onclick = () => saveActBtn.click();
  const reviewDetails = document.getElementById('review-details');
  if (reviewDetails) reviewDetails.addEventListener('toggle', () => { reviewOpen = reviewDetails.open; });

  // Shared save: returns the created activity (or null). Same createActivity payload as before.
  const saveDraft = async () => {
    const title = document.getElementById('new-act-title').value.trim();
    const department = document.getElementById('new-act-dept').value.trim() || 'General';
    const timer_seconds = Number(document.getElementById('new-act-timer').value || 300);
    const validQs = draftQuestions.filter((q) => q.prompt.trim());
    if (!title || validQs.length === 0) {
      alert('Please enter a title and at least one question prompt.');
      return null;
    }
    const res = await teacherApi.createActivity({
      title,
      department,
      teacher_id: currentTeacherId,
      is_shared: true,
      timer_seconds,
      questions: validQs,
    });
    return res.ok ? res.data : null;
  };
  const resetDraft = () => {
    draftTitle = '';
    draftQuestions = [{ type: 'mcq', prompt: '', options: ['', '', '', ''], correct_option: 0 }];
    reviewOpen = true;
  };
  if (saveActBtn) {
    saveActBtn.onclick = async () => {
      const act = await saveDraft();
      if (act) {
        resetDraft();
        await loadBootstrap();
      }
    };
  }
  if (saveOpenBtn) {
    saveOpenBtn.onclick = async () => {
      const rosterId = document.getElementById('g-launch-roster')?.value || bootstrap.rosters[0]?.id;
      if (!rosterId) {
        alert('Create a class / subject first.');
        activeTab = 'rosters';
        updateTabsUI();
        render();
        return;
      }
      // Open the tab synchronously so the popup blocker allows it, then point it at the board.
      const boardWin = window.open('about:blank', '_blank');
      const act = await saveDraft();
      if (!act) {
        if (boardWin) boardWin.close();
        return;
      }
      resetDraft();
      await launchSession(act.id, rosterId);
      if (sessionState?.code) {
        const url = `/board/${sessionState.code}`;
        if (boardWin) boardWin.location.href = url;
        else window.open(url, '_blank');
      } else if (boardWin) {
        boardWin.close();
      }
    };
  }

  // College Gemini handlers
  const applyGemini = (imported) => {
    draftTitle = imported.title;
    draftQuestions = imported.questions;
    geminiState.status = `Imported ${imported.questions.length} questions! Check the title and class, then click Save & Open Board.`;
    geminiState.statusType = 'success';
    geminiState.showPromptBox = false;
    reviewOpen = false;
    render();
    document.getElementById('save-act-open-btn')?.focus();
  };

  const titleEl = document.getElementById('new-act-title');
  if (titleEl) titleEl.oninput = () => { draftTitle = titleEl.value; };
  const gSub = document.getElementById('g-subject');
  if (gSub) gSub.oninput = () => { geminiState.subject = gSub.value; };
  const gLev = document.getElementById('g-level');
  if (gLev) gLev.onchange = () => { geminiState.level = gLev.value; };
  app.querySelectorAll('[data-g-count]').forEach((btn) => {
    btn.onclick = () => { geminiState.count = Number(btn.dataset.gCount); render(); };
  });
  app.querySelectorAll('[data-g-qset]').forEach((btn) => {
    btn.onclick = () => {
      const [i, t] = btn.dataset.gQset.split(':');
      geminiState.customTypes[Number(i)] = t;
      render();
    };
  });
  const gAllDecBtn = document.getElementById('g-all-deconstruct-btn');
  if (gAllDecBtn) gAllDecBtn.onclick = () => {
    geminiState.customTypes = Array.from({ length: 10 }, () => 'deconstruct');
    render();
  };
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
    document.getElementById('g-paste-box')?.focus();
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
      await teacherApi.deleteRoster(btn.dataset.deleteRoster);
      await loadBootstrap();
    };
  });

  app.querySelectorAll('[data-delete-student]').forEach((btn) => {
    btn.onclick = async () => {
      await teacherApi.deleteStudent(btn.dataset.deleteStudent);
      await loadBootstrap();
    };
  });

  app.querySelectorAll('[data-toggle-student-stretch]').forEach((btn) => {
    btn.onclick = async () => {
      await teacherApi.updateStudent(btn.dataset.toggleStudentStretch, { is_stretch: btn.dataset.val === 'true' });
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
      const res = await teacherApi.createRoster({
        name,
        department,
        level,
        teacher_id: currentTeacherId,
        students: [],
      });
      if (res.ok && res.data) {
        const created = res.data;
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
    const res = await teacherApi.fetchNetworkInfo();
    if (res.ok && res.data) {
      networkInfo = res.data;
      render();
    }
  } catch { /* ignore */ }
}

loadNetworkInfo();
loadBootstrap();
