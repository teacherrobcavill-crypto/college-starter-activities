import { renderJoinQrSvg } from '/qr.js';
import { resolveResponseView } from '/lib/response-view.mjs';
import { computePhotoPlacement, readPhotoView, selectSpotlight, visibleAspect } from '/lib/photo-spotlight.mjs';

const app = document.getElementById('app');

function getSessionCode() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  if (parts[0] === 'board' && parts[1]) return parts[1].toUpperCase();
  const q = new URLSearchParams(window.location.search).get('code');
  return q ? q.toUpperCase() : '';
}

const CODE = getSessionCode();
let state = null;
let localThemeOverride = null;
let connected = false;
let timerInterval = null;
let displaySeconds = 0;
let networkInfo = { join_origin: window.location.origin };
let boardAnonExplicitlyOff = false;

async function loadNetworkInfo() {
  try {
    const res = await fetch('/api/network-info');
    if (res.ok) {
      networkInfo = await res.json();
      if (state) render();
    }
  } catch { /* ignore */ }
}

async function refreshBoardState() {
  if (!CODE) return;
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(CODE)}?role=board`);
    if (res.ok) {
      state = await res.json();
      syncTimer();
      render();
    }
  } catch { /* ignore */ }
}

async function controlBoard(patch) {
  if (!state) return;
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(CODE)}/control`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) return;
    await refreshBoardState();
  } catch { /* ignore */ }
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightKeywordsHtml(text, keywords, enabled) {
  const safe = escapeHtml(text || '');
  if (!enabled || !Array.isArray(keywords) || keywords.length === 0) return safe;
  const cleanKws = keywords.map((k) => String(k || '').trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  if (cleanKws.length === 0) return safe;
  const pattern = new RegExp(`(${cleanKws.map((k) => escapeRegex(escapeHtml(k))).join('|')})`, 'gi');
  return safe.replace(pattern, '<mark class="scaffold-kw">$1</mark>');
}

function highlightAnnotationsHtml(text, annotations) {
  const safe = escapeHtml(text || '');
  if (!Array.isArray(annotations) || annotations.length === 0) return safe;
  let out = safe;
  for (const ann of annotations) {
    const q = escapeHtml(ann.quote || '');
    if (!q) continue;
    const status = ['met', 'missed', 'error'].includes(ann.status) ? ann.status : 'missed';
    const regex = new RegExp(escapeRegex(q), 'i');
    out = out.replace(regex, (match) => `<mark class="crit-mark crit-${status}">${match}</mark>`);
  }
  return out;
}

function renderBoardScaffold(q, s) {
  const hta = q?.how_to_answer;
  if (!hta) return '';

  const showSuccessCrit = Boolean(s.scaffold_show_criteria);
  const criteria = hta.successCriteria || [];
  const criteriaToggleBtn = `
    <button class="btn-sm ${showSuccessCrit ? 'btn-success' : 'btn-secondary'}" id="board-scaffold-show-criteria-btn">
      Success Criteria: ${showSuccessCrit ? 'On' : 'Off'}
    </button>
  `;
  const criteriaBarHtml =
    showSuccessCrit && criteria.length > 0
      ? `<div class="scaffold-criteria-bar" data-fit="2.6" data-fit-floor="11">
          <strong class="scaffold-criteria-title">Success Criteria:</strong>
          <div class="scaffold-criteria-list">
            ${criteria.map((c, idx) => `<span class="scaffold-criterion-chip">${idx + 1}. ${escapeHtml(c)}</span>`).join('')}
          </div>
        </div>`
      : '';

  if (hta.mode === 'l0') {
    if (!showSuccessCrit || criteria.length === 0) return '';
    return `
      <section class="scaffold-panel scaffold-l0">
        <div class="scaffold-header">
          <span class="scaffold-mode-pill">Success Criteria</span>
          <div class="scaffold-actions">${criteriaToggleBtn}</div>
        </div>
        ${criteriaBarHtml}
      </section>
    `;
  }

  if (hta.mode === 'compare' && hta.comparison) {
    const comp = hta.comparison;
    const showCrit = Boolean(s.scaffold_highlight_criteria);
    const swap = Boolean(s.scaffold_swap_ab);
    const modelAnns = (comp.annotations || []).filter((a) => a.target === 'model');
    const altAnns = (comp.annotations || []).filter((a) => a.target !== 'model');

    const modelSide = {
      key: 'model',
      badge: comp.type === 'spot-the-error' ? 'Accurate Response' : 'Strong Response',
      badgeCls: 'crit-badge-met',
      text: comp.primaryResponse || '',
      anns: modelAnns,
    };
    const altSide = {
      key: 'alt',
      badge: comp.type === 'spot-the-error' ? 'Contains Error' : 'Weak Response',
      badgeCls: comp.type === 'spot-the-error' ? 'crit-badge-error' : 'crit-badge-missed',
      text: comp.altResponse || '',
      anns: altAnns,
    };
    const sides = swap ? [modelSide, altSide] : [altSide, modelSide];

    return `
      <section class="scaffold-panel scaffold-compare-panel">
        <div class="scaffold-header">
          <div>
            <span class="scaffold-mode-pill">Comparative Modelling &bull; ${comp.type === 'spot-the-error' ? 'Spot the Error' : 'Strong vs. Weak'}</span>
          </div>
          <div class="scaffold-actions">
            ${criteriaToggleBtn}
            <button class="btn-sm ${showCrit ? 'btn-success' : 'btn-secondary'}" id="board-scaffold-criteria-btn">
              Highlight Criteria: ${showCrit ? 'On' : 'Off'}
            </button>
            <button class="btn-sm btn-secondary" id="board-scaffold-swap-btn">Swap A / B</button>
          </div>
        </div>
        ${criteriaBarHtml}
        <div class="scaffold-compare-grid" data-fit="3.8" data-fit-floor="11">
          ${sides
            .map((side, idx) => {
              const letter = idx === 0 ? 'A' : 'B';
              const bodyHtml = showCrit ? highlightAnnotationsHtml(side.text, side.anns) : escapeHtml(side.text);
              return `
                <div class="scaffold-compare-card" data-cell>
                  <div class="scaffold-compare-card-head">
                    <span class="scaffold-resp-label">Response ${letter}</span>
                    ${showCrit ? `<span class="crit-badge ${side.badgeCls}">${side.badge}</span>` : ''}
                  </div>
                  <div class="scaffold-compare-body">${bodyHtml}</div>
                  ${
                    showCrit && side.anns.length > 0
                      ? `<ul class="scaffold-critique-list">
                          ${side.anns
                            .map(
                              (a) =>
                                `<li class="crit-item crit-${a.status}"><strong>${escapeHtml(a.quote || 'Note')}:</strong> ${escapeHtml(a.critique)}</li>`
                            )
                            .join('')}
                        </ul>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>
      </section>
    `;
  }

  const steps = hta.steps || [];
  const kwOn = Boolean(s.scaffold_highlight_keywords);
  const modeLabel =
    hta.mode === 'l3'
      ? 'Level 3 — Full Worked Example'
      : hta.mode === 'l2'
        ? 'Level 2 — Completion Task (Click masked step to reveal)'
        : 'Level 1 — Structural Skeleton (Click step to reveal)';

  return `
    <section class="scaffold-panel">
      <div class="scaffold-header">
        <span class="scaffold-mode-pill">${modeLabel}</span>
        <div class="scaffold-actions">
          ${criteriaToggleBtn}
          <button class="btn-sm ${kwOn ? 'btn-success' : 'btn-secondary'}" id="board-scaffold-kw-btn">
            Highlight Keywords: ${kwOn ? 'On' : 'Off'}
          </button>
        </div>
      </div>
      ${criteriaBarHtml}
      <div class="scaffold-steps-grid" data-fit="4" data-fit-floor="11">
        ${steps
          .map((st) => {
            const isInteractive = hta.mode === 'l1' || hta.mode === 'l2';
            const kwChips =
              st.keywords?.length && (st.masked || kwOn)
                ? `<div class="scaffold-kw-chips">${st.keywords.map((k) => `<span class="scaffold-kw-chip">${escapeHtml(k)}</span>`).join('')}</div>`
                : '';
            if (st.masked) {
              return `
                <button type="button" class="scaffold-step-card masked" data-cell data-board-scaffold-step="${st.index}">
                  <div class="scaffold-step-head">
                    <span class="scaffold-step-num">${st.index + 1}. ${escapeHtml(st.label || 'Step')}</span>
                    <span class="scaffold-reveal-hint">Click to reveal</span>
                  </div>
                  <div class="scaffold-step-blank">${hta.mode === 'l1' ? 'Recall this step using the key terms below…' : 'Complete this step from memory…'}</div>
                  ${kwChips}
                </button>
              `;
            }
            return `
              <div class="scaffold-step-card${isInteractive ? ' interactive' : ''}" data-cell ${isInteractive ? `data-board-scaffold-step="${st.index}" title="Click to toggle step"` : ''}>
                <div class="scaffold-step-head">
                  <span class="scaffold-step-num">${st.index + 1}. ${escapeHtml(st.label || 'Step')}</span>
                </div>
                <div class="scaffold-step-text">${highlightKeywordsHtml(st.text, st.keywords, kwOn)}</div>
                ${kwChips}
              </div>
            `;
          })
          .join('')}
      </div>
    </section>
  `;
}

// Board Theme id -> shared theme (themes.css) so shared components follow the Board Theme.
const BOARD_THEME_MAP = { classic: 'classic', light: 'hc', dark: 'dark', cream: 'calm', brand: 'brand' };
const BOARD_THEME_LABELS = { classic: 'Classic', light: 'High-Contrast', dark: 'Dark', cream: 'Calm', brand: 'College Brand' };

function applyTheme(theme) {
  if (!BOARD_THEME_MAP[theme]) theme = 'light';
  document.body.classList.remove('theme-classic', 'theme-dark', 'theme-cream', 'theme-brand');
  if (theme !== 'light') document.body.classList.add('theme-' + theme);
  document.documentElement.setAttribute('data-theme', BOARD_THEME_MAP[theme]);
}

function syncTimer() {
  if (timerInterval) clearInterval(timerInterval);
  if (!state) return;
  displaySeconds = state.timer_remaining;
  if (state.timer_running) {
    timerInterval = setInterval(() => {
      if (displaySeconds > 0) {
        displaySeconds -= 1;
        const el = document.getElementById('board-timer');
        if (el) {
          el.textContent = formatTime(displaySeconds);
          el.classList.toggle('warn', displaySeconds <= 60 && displaySeconds > 15);
          el.classList.toggle('danger', displaySeconds <= 15);
        }
      }
    }, 1000);
  }
}

const THEMES = ['classic', 'light', 'dark', 'cream', 'brand'];
const REVEAL_MODES = ['hidden', 'selected', 'all'];

function currentTheme() {
  return localThemeOverride || state?.board_theme || 'light';
}

function setReveal(mode) {
  if (mode === 'all') {
    controlBoard({
      reveal_mode: 'all',
      ...(boardAnonExplicitlyOff ? {} : { anonymise_board: true }),
    });
  } else {
    controlBoard({ reveal_mode: mode });
  }
}

function cycleReveal() {
  const idx = REVEAL_MODES.indexOf(state.reveal_mode);
  setReveal(REVEAL_MODES[(idx + 1) % REVEAL_MODES.length]);
}

function toggleNames() {
  const next = !state.anonymise_board;
  boardAnonExplicitlyOff = !next;
  controlBoard({ anonymise_board: next });
}

function toggleAnswerReveal() {
  const q = state.active_question;
  if (!q) return;
  if (q.type === 'mcq') {
    controlBoard({ show_correct_mcq: !state.show_correct_mcq });
  } else if (q.type !== 'deconstruct' && state.has_model_answer) {
    controlBoard({ show_model_answer: !state.show_model_answer });
  }
}

function cycleTheme() {
  localThemeOverride = THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length];
  render();
}

function toggleQr() {
  controlBoard({ qr_expanded: !state.qr_expanded });
}

function toggleTimer() {
  controlBoard({ timer_action: state.timer_running ? 'pause' : 'start' });
}

function stepQuestion(delta) {
  const ids = state?.question_ids || [];
  const curIdx = ids.indexOf(state?.active_question?.id);
  if (curIdx < 0) return;
  const nextIdx = curIdx + delta;
  if (nextIdx >= 0 && nextIdx < ids.length) {
    controlBoard({ active_question_id: ids[nextIdx] });
  }
}

/**
 * Fit text: for every [data-fit] region, choose the largest font size (up to data-fit vh)
 * at which neither the region nor any [data-cell] inside it overflows. Falls back to the
 * floor size, where the region scrolls internally (never the page).
 */
function fitText() {
  const vh = window.innerHeight;
  const defaultFloor = Math.max(20, Math.min(30, vh * 0.026));
  document.querySelectorAll('[data-fit]').forEach((el) => {
    const customFloor = parseFloat(el.dataset.fitFloor);
    const floor = Number.isFinite(customFloor) ? customFloor : defaultFloor;
    const max = Math.max(floor, (vh * parseFloat(el.dataset.fit)) / 100);
    const cells = [...el.querySelectorAll('[data-cell]')];
    const overflows = () =>
      el.scrollHeight > el.clientHeight + 1 ||
      cells.some((c) => c.scrollHeight > c.clientHeight + 1 || c.scrollWidth > c.clientWidth + 1);
    el.style.fontSize = `${max}px`;
    if (!overflows()) return;
    let lo = floor;
    let hi = max;
    for (let i = 0; i < 10 && hi - lo > 0.4; i += 1) {
      const mid = (lo + hi) / 2;
      el.style.fontSize = `${mid}px`;
      if (overflows()) hi = mid;
      else lo = mid;
    }
    el.style.fontSize = `${lo}px`;
  });
}

let fitRaf = 0;
function scheduleFit() {
  cancelAnimationFrame(fitRaf);
  fitRaf = requestAnimationFrame(fitText);
}
window.addEventListener('resize', () => {
  cancelAnimationFrame(fitRaf);
  fitRaf = requestAnimationFrame(() => {
    layoutSpotlight();
    fitText();
  });
});

const ZOOM_LABELS = { full: 'Whole page', top: 'Top half', bottom: 'Bottom half' };
// Natural image sizes by src, so re-renders place photos immediately without a flash
const photoSizeCache = new Map();

function closeSpotlight() {
  controlBoard({ spotlight_response_id: '' });
}

function renderSpotlight(spotlight) {
  const hasText = Boolean(spotlight.text);
  const items = spotlight.items
    .map(({ response, photos }) => {
      const id = escapeHtml(response.id);
      const pv = readPhotoView(state.photo_views, response.id);
      const figures = photos
        .map(
          (p) => `
          <figure class="spot-fig">
            ${p.label ? `<figcaption class="spot-label">${escapeHtml(p.label)}</figcaption>` : ''}
            <div class="spot-frame ${pv.zoom !== 'full' ? 'zoomed' : ''}" data-spotlight-zoom="${id}" data-rot="${pv.rot}" data-zoom="${pv.zoom}"
                 role="button" tabindex="0" title="Click to zoom: top half, bottom half, whole page">
              <img class="spot-img" src="${p.src}" alt="${p.label ? `${escapeHtml(p.label)} – ` : ''}Student handwritten work" draggable="false" />
            </div>
          </figure>`
        )
        .join('');
      return `
        <div class="spot-item">
          <div class="spot-photos">${figures}</div>
          <div class="spot-meta">
            ${response.student_name ? `<span class="spot-name">${escapeHtml(response.student_name)}</span>` : ''}
            <span class="spot-zoom-state">${ZOOM_LABELS[pv.zoom]}</span>
            <button class="bb" data-spotlight-rotate="${id}" title="Rotate 90°">Rotate ↻</button>
            ${spotlight.manual ? '<button class="bb" id="spotlight-close-btn" title="Close (Esc)">Close ×</button>' : ''}
          </div>
        </div>`;
    })
    .join('');
  return `
    <div class="spot-stage ${hasText ? 'has-text' : ''}">
      ${items}
      ${hasText ? `<div class="spot-text" data-fit="4.6">${escapeHtml(spotlight.text)}</div>` : ''}
    </div>
  `;
}

/** Size and place Photo Spotlight images for their rotation and zoom. Runs after every render and resize. */
function layoutSpotlight() {
  const stage = app.querySelector('.spot-stage');
  if (!stage) return;
  const frames = [...stage.querySelectorAll('.spot-frame')];
  let pending = false;

  const sizeOf = (img) => {
    if (img.naturalWidth) photoSizeCache.set(img.src, { w: img.naturalWidth, h: img.naturalHeight });
    return photoSizeCache.get(img.src) || null;
  };

  // With side text, the photo column is only as wide as the photo needs at full height
  if (stage.classList.contains('has-text')) {
    const item = stage.querySelector('.spot-item');
    const frame = frames[0];
    const size = frame && sizeOf(frame.querySelector('img'));
    if (item && size) {
      const aspect = visibleAspect({
        naturalW: size.w,
        naturalH: size.h,
        rotation: Number(frame.dataset.rot),
        zoom: frame.dataset.zoom,
      });
      const border = frame.offsetWidth - frame.clientWidth;
      item.style.width = `${Math.round(frame.clientHeight * aspect + border)}px`;
    }
  }

  for (const frame of frames) {
    const img = frame.querySelector('img');
    const size = sizeOf(img);
    if (!size) {
      pending = true;
      continue;
    }
    const p = computePhotoPlacement({
      naturalW: size.w,
      naturalH: size.h,
      rotation: Number(frame.dataset.rot),
      zoom: frame.dataset.zoom,
      frameW: frame.clientWidth,
      frameH: frame.clientHeight,
    });
    Object.assign(img.style, {
      left: `${p.left}px`,
      top: `${p.top}px`,
      width: `${p.width}px`,
      height: `${p.height}px`,
      transform: p.rotation ? `rotate(${p.rotation}deg)` : '',
    });
    img.classList.add('placed');
  }

  if (pending) {
    frames.forEach((frame) => {
      const img = frame.querySelector('img');
      if (!img.naturalWidth) {
        img.addEventListener(
          'load',
          () => {
            layoutSpotlight();
            fitText();
          },
          { once: true }
        );
      }
    });
  }
}

function render() {
  if (!state) return;
  const activeTheme = currentTheme();
  applyTheme(activeTheme);
  document.body.classList.toggle('is-fs', Boolean(document.fullscreenElement));

  const q = state.active_question;
  const joinOrigin = (state.custom_join_url || networkInfo.join_origin || window.location.origin).replace(/\/+$/, '');
  const joinUrl = `${joinOrigin}/join/${state.code}`;
  const timerCls = displaySeconds <= 15 ? 'danger' : displaySeconds <= 60 ? 'warn' : '';
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  const qIds = state.question_ids || [];
  const qIdx = qIds.indexOf(q?.id);
  const spotlight =
    q && q.type !== 'mcq' && state.reveal_mode !== 'hidden'
      ? selectSpotlight(state.revealed_responses, {
          spotlightId: state.spotlight_response_id,
          deconstruct: q.type === 'deconstruct',
          resolve: (r) => resolveResponseView(r, { deconstruct: q.type === 'deconstruct' }),
        })
      : null;
  // Photo Spotlight hides model answers and scaffolding so the photo gets the stage
  const scaffoldHtml = q && !spotlight ? renderBoardScaffold(q, state) : '';

  let mainContent = '';
  if (!q) {
    mainContent = `<div class="waiting-panel"><div class="waiting-big">No active question selected</div></div>`;
  } else if (q.type === 'mcq') {
    const totalVotes = (state.mcq_counts || []).reduce((a, b) => a + b, 0);
    const rows = Math.ceil(q.options.length / 2);
    mainContent = `
      <div class="mcq-grid" data-fit="5.5" style="grid-template-rows:repeat(${rows},minmax(0,1fr))">
        ${q.options
          .map((opt, idx) => {
            const count = state.mcq_counts ? state.mcq_counts[idx] || 0 : null;
            const pct = count !== null && totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
            const isCorrect = state.show_correct_mcq && q.correct_option === idx;
            const optNames = !state.anonymise_board && state.mcq_names_by_option ? state.mcq_names_by_option[idx] || [] : [];
            return `
              <div class="mcq-card ${isCorrect ? 'correct' : ''}" data-cell>
                <div class="mcq-option-row">
                  <div class="mcq-letter">${letters[idx] || idx + 1}</div>
                  <div class="mcq-label">${escapeHtml(opt)}</div>
                </div>
                ${
                  state.reveal_mode !== 'hidden' && count !== null
                    ? `
                  <div class="mcq-bar-wrap">
                    <div class="mcq-bar-track"><div class="mcq-bar-fill" style="width:${pct}%"></div></div>
                    <div class="mcq-count">${count} (${pct}%)</div>
                  </div>
                  ${optNames.length > 0 ? `<div class="mcq-names">${escapeHtml(optNames.join(', '))}</div>` : ''}
                `
                    : ''
                }
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  } else {
    // Open, Directed, or Deconstruct
    const shownExemplars =
      (q.type === 'deconstruct' || q.type === 'open') && q.exemplars
        ? ['poor', 'good', 'excellent'].filter((t) => q.exemplars[t])
        : [];
    const showingTeacherHelp = Boolean(
      (state.show_model_answer && q.model_answer) ||
      shownExemplars.length > 0 ||
      scaffoldHtml
    );
    const stageCls = showingTeacherHelp ? 'responses-stage compact' : 'responses-stage';
    if (state.reveal_mode === 'hidden') {
      mainContent = showingTeacherHelp
        ? ''
        : `
        <div class="responses-stage">
          <div class="waiting-panel">
            <div class="waiting-big">${state.stats.responded_count} / ${state.stats.total_roster} responses received</div>
            <div class="waiting-sub">
              Scan the QR code or enter room code <strong>${escapeHtml(state.code)}</strong> on your device to join class.
              Your teacher will share selected responses on the Board shortly.
            </div>
          </div>
        </div>
      `;
    } else if (spotlight) {
      mainContent = renderSpotlight(spotlight);
    } else if (state.revealed_responses.length === 0) {
      mainContent = `
        <div class="${stageCls}">
          <div class="waiting-panel">
            <div class="waiting-big">No responses selected to display yet</div>
            <div class="waiting-sub">Select responses on the Teacher Console to project them here.</div>
          </div>
        </div>
      `;
    } else {
      mainContent = `
        <div class="responses-stage">
          <div class="response-grid" data-fit="4.2">
            ${state.revealed_responses
              .map((r) => {
                const view = resolveResponseView(r, { deconstruct: q.type === 'deconstruct' });
                const bodyHtml =
                  q.type === 'deconstruct' && view.textUpdated ? view.diff.afterHtml : escapeHtml(view.boardText);
                return `
              <div class="resp-card ${r.is_highlighted ? 'highlighted' : ''}">
                ${view.boardText ? `<div class="resp-text">${bodyHtml}</div>` : ''}
                ${view.boardExtraTranscript ? `<div class="resp-text">${escapeHtml(view.boardExtraTranscript)}</div>` : ''}
                ${view.boardPhoto ? `<img class="resp-photo" src="${view.boardPhoto}" alt="Student handwritten work" data-spotlight-open="${escapeHtml(r.id)}" title="Click to enlarge" />` : ''}
                <div class="resp-author">${r.student_name ? escapeHtml(r.student_name) : 'Anonymous student'}</div>
              </div>
            `;
              })
              .join('')}
          </div>
        </div>
      `;
    }
  }

  const tierHtml = (() => {
    if (!q || spotlight) return '';
    const cards = [];
    if ((q.type === 'deconstruct' || q.type === 'open') && q.exemplars) {
      const tierMeta = [
        ['poor', 'Poor Example', ''],
        ['good', 'Good Example', ''],
        ['excellent', 'Excellent Example', 'model'],
      ];
      const visibleCount = tierMeta.filter(([k]) => q.exemplars[k]).length;
      let sampleNum = 0;
      tierMeta.forEach(([key, fullLabel, extraCls], tierIdx) => {
        if (!q.exemplars[key]) return;
        sampleNum += 1;
        const labelled = state.deconstruct_show_labels;
        const marker = labelled ? String(tierIdx + 1) : visibleCount > 1 ? String.fromCharCode(64 + sampleNum) : '';
        const title = labelled ? fullLabel : 'Sample Answer';
        cards.push(`
          <div class="tier ${labelled ? extraCls : ''}" data-cell>
            <div class="tier-head">${marker ? `<span class="tier-num">${marker}</span>` : ''}<span>${title}</span></div>
            <div class="tier-body">${escapeHtml(q.exemplars[key])}</div>
          </div>
        `);
      });
    } else if (state.show_model_answer && q.model_answer) {
      cards.push(`
        <div class="tier model" data-cell>
          <div class="tier-head"><span>Model Answer</span></div>
          <div class="tier-body">${escapeHtml(q.model_answer)}</div>
        </div>
      `);
    }
    return cards.length ? `<section class="tier-row" data-fit="4" style="--n:${cards.length}">${cards.join('')}</section>` : '';
  })();

  const isMcq = q?.type === 'mcq';
  const canModel = q && (q.type !== 'deconstruct' && state.has_model_answer);
  const modelOn = isMcq ? state.show_correct_mcq : state.show_model_answer;
  const prevDisabled = qIdx <= 0;
  const nextDisabled = qIdx < 0 || qIdx >= qIds.length - 1;

  app.innerHTML = `
    <header class="board-bar">
      <div class="bar-info">
        <span class="bar-title">${escapeHtml(state.activity_title)}</span>
        <span>Q${state.question_number}/${state.question_total}</span>
        <span>${state.stats.responded_count}/${state.stats.total_roster} responded</span>
        ${connected ? '' : '<span class="bar-offline">Reconnecting…</span>'}
      </div>
      <div class="bar-ctrls">
        <button class="bb" id="board-prev-q-btn" title="Previous question (Left Arrow)" ${prevDisabled ? 'disabled' : ''}>Prev</button>
        <button class="bb" id="board-next-q-btn" title="Next question (Right Arrow)" ${nextDisabled ? 'disabled' : ''}>Next</button>
        <span class="bar-sep"></span>
        <span class="bar-timer ${timerCls}" id="board-timer">${formatTime(displaySeconds)}</span>
        <button class="bb ${state.timer_running ? 'on' : ''}" id="board-timer-btn" title="Start / pause timer (Space)">${state.timer_running ? 'Pause' : 'Start'}</button>
        <button class="bb" id="board-timer-reset-btn" title="Reset timer (R)">Reset</button>
        <span class="bar-sep"></span>
        <button class="bb ${state.reveal_mode === 'hidden' ? 'on' : ''}" data-board-reveal="hidden" title="Cycle reveal mode (H)">Hide</button>
        <button class="bb ${state.reveal_mode === 'selected' ? 'on' : ''}" data-board-reveal="selected" title="Cycle reveal mode (H)">Selected</button>
        <button class="bb ${state.reveal_mode === 'all' ? 'on' : ''}" data-board-reveal="all" title="Cycle reveal mode (H)">All</button>
        <button class="bb ${!state.anonymise_board ? 'on' : ''}" id="board-anon-btn" title="Show / hide student names (N)">Names</button>
        ${!isMcq && canModel ? `<button class="bb ${modelOn ? 'on' : ''}" id="board-answer-btn" title="Show / hide model answer (M)">Model</button>` : ''}
        <span class="bar-sep"></span>
        ${
          isMcq
            ? `<button class="bb ${modelOn ? 'on' : ''}" id="board-answer-btn" title="Show / hide correct answer (M)">${modelOn ? 'Answer Shown' : 'Reveal Answer'}</button>`
            : `<button class="bb" id="board-theme-btn" title="Cycle theme (T)">Theme: ${BOARD_THEME_LABELS[activeTheme] || activeTheme}</button>`
        }
        <button class="bb ${document.fullscreenElement ? 'on' : ''}" id="board-fullscreen-btn" title="Toggle fullscreen (F)">Full</button>
        <button class="bb bb-end" id="board-end-session-btn" title="End session and wipe all student names">End Session</button>
        <div class="bar-join" id="join-box-btn" role="button" tabindex="0" title="Click to enlarge QR code (Q)">
          <div class="join-qr">${renderJoinQrSvg(joinUrl, 36)}</div>
          <span>${escapeHtml(state.code)}</span>
        </div>
      </div>
    </header>

    <main class="board-stage">
      ${
        q
          ? `
        <section class="prompt-panel${spotlight ? ' spot-compact' : ''}" ${spotlight ? '' : `data-fit="${tierHtml || scaffoldHtml ? 5.2 : 7}"`}>
          <p class="prompt-text" ${spotlight ? `title="${escapeHtml(q.prompt)}"` : ''}>${escapeHtml(q.prompt)}</p>
          ${
            q.type === 'directed' && state.directed_names.length > 0
              ? `<div class="directed-banner">Directed to: ${escapeHtml(state.directed_names.join(', '))}</div>`
              : ''
          }
        </section>
      `
          : ''
      }
      ${tierHtml}
      ${scaffoldHtml}
      ${mainContent}
    </main>

    ${
      state.qr_expanded
        ? `
      <div class="qr-overlay" id="qr-overlay" role="dialog" aria-modal="true" aria-label="Large Join QR Code">
        <div class="qr-overlay-card">
          <div class="qr-overlay-label">Scan with your device to join class</div>
          <div class="qr-overlay-svg">${renderJoinQrSvg(joinUrl, 340)}</div>
          <div class="qr-overlay-code">${escapeHtml(state.code)}</div>
          <div class="qr-overlay-stats">${state.stats.joined_count} joined</div>
          <div class="qr-overlay-hint">Click anywhere or press Esc to close</div>
        </div>
      </div>
    `
        : ''
    }
  `;

  document.getElementById('board-theme-btn')?.addEventListener('click', cycleTheme);

  const joinBox = document.getElementById('join-box-btn');
  if (joinBox) {
    joinBox.addEventListener('click', toggleQr);
    joinBox.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleQr();
      }
    });
  }

  document.getElementById('qr-overlay')?.addEventListener('click', () => controlBoard({ qr_expanded: false }));

  app.querySelectorAll('[data-board-reveal]').forEach((btn) => {
    btn.addEventListener('click', () => setReveal(btn.dataset.boardReveal));
  });
  document.getElementById('board-anon-btn')?.addEventListener('click', toggleNames);
  document.getElementById('board-answer-btn')?.addEventListener('click', toggleAnswerReveal);

  const toggles = [
    ['board-scaffold-show-criteria-btn', 'scaffold_show_criteria'],
    ['board-scaffold-kw-btn', 'scaffold_highlight_keywords'],
    ['board-scaffold-criteria-btn', 'scaffold_highlight_criteria'],
    ['board-scaffold-swap-btn', 'scaffold_swap_ab'],
  ];
  for (const [id, key] of toggles) {
    document.getElementById(id)?.addEventListener('click', () => controlBoard({ [key]: !state[key] }));
  }
  app.querySelectorAll('[data-board-scaffold-step]').forEach((el) => {
    el.addEventListener('click', () => {
      controlBoard({ toggle_scaffold_step: Number(el.dataset.boardScaffoldStep) });
    });
  });

  app.querySelectorAll('[data-spotlight-open]').forEach((el) => {
    el.addEventListener('click', () => controlBoard({ spotlight_response_id: el.dataset.spotlightOpen }));
  });
  app.querySelectorAll('[data-spotlight-zoom]').forEach((el) => {
    el.addEventListener('click', () => controlBoard({ photo_cycle_zoom: el.dataset.spotlightZoom }));
  });
  app.querySelectorAll('[data-spotlight-rotate]').forEach((el) => {
    el.addEventListener('click', () => controlBoard({ photo_rotate: el.dataset.spotlightRotate }));
  });
  document.getElementById('spotlight-close-btn')?.addEventListener('click', closeSpotlight);

  document.getElementById('board-timer-btn')?.addEventListener('click', toggleTimer);
  document.getElementById('board-timer-reset-btn')?.addEventListener('click', () => controlBoard({ timer_action: 'reset' }));
  document.getElementById('board-fullscreen-btn')?.addEventListener('click', toggleFullscreen);
  document.getElementById('board-end-session-btn')?.addEventListener('click', async () => {
    if (!confirm('End this session and permanently wipe all student names and responses?')) return;
    await fetch(`/api/sessions/${encodeURIComponent(CODE)}/end`, { method: 'POST' });
  });
  document.getElementById('board-prev-q-btn')?.addEventListener('click', () => stepQuestion(-1));
  document.getElementById('board-next-q-btn')?.addEventListener('click', () => stepQuestion(1));

  layoutSpotlight();
  fitText();
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

document.addEventListener('fullscreenchange', () => {
  if (state) render();
});

// Keyboard shortcuts. Never hijack modified keys (Ctrl/Alt/Cmd), form fields, or Space on a focused button.
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
  const t = e.target;
  if (t?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
  if (e.key === 'Escape' && state?.qr_expanded) {
    controlBoard({ qr_expanded: false });
    return;
  }
  if (e.key === 'Escape' && state?.spotlight_response_id) {
    closeSpotlight();
    return;
  }
  if (!state) return;
  const onButton = Boolean(t?.closest?.('button,a,[role="button"]'));
  switch (e.key) {
    case ' ':
      if (onButton) return;
      e.preventDefault();
      toggleTimer();
      break;
    case 'ArrowLeft':
      stepQuestion(-1);
      break;
    case 'ArrowRight':
      stepQuestion(1);
      break;
    case 'f': case 'F': toggleFullscreen(); break;
    case 'r': case 'R': controlBoard({ timer_action: 'reset' }); break;
    case 'h': case 'H': cycleReveal(); break;
    case 'm': case 'M': toggleAnswerReveal(); break;
    case 'n': case 'N': toggleNames(); break;
    case 'q': case 'Q': toggleQr(); break;
    case 't': case 'T': cycleTheme(); break;
    default:
  }
});

function showBoardEnded() {
  if (timerInterval) clearInterval(timerInterval);
  state = null;
  app.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:center;min-height:100dvh;padding:2rem;text-align:center;">
      <div class="waiting-panel" style="max-width:600px;">
        <div class="waiting-big">Session Ended</div>
        <div class="waiting-sub">All student names and responses have been wiped from the system.</div>
      </div>
    </div>
  `;
}

function connect() {
  if (!CODE) {
    app.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:center;min-height:100vh;padding:2rem;text-align:center;">
        <div>
          <h1 style="margin:0 0 0.5rem;">No room code selected</h1>
          <p class="muted" style="margin:0;">Open the Board from your <a href="/teacher">Teacher Console</a> or visit <code>/board/ROOMCODE</code>.</p>
        </div>
      </div>
    `;
    return;
  }
  const es = new EventSource(`/api/sessions/${encodeURIComponent(CODE)}/events?role=board`);
  es.addEventListener('open', () => {
    connected = true;
    render();
  });
  es.addEventListener('state', (ev) => {
    connected = true;
    state = JSON.parse(ev.data);
    syncTimer();
    render();
  });
  es.addEventListener('ended', () => {
    es.close();
    showBoardEnded();
  });
  es.addEventListener('error', () => {
    connected = false;
    render();
  });
}

loadNetworkInfo();
connect();
