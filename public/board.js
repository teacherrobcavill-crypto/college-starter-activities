import { renderJoinQrSvg } from '/qr.js';
import { resolveResponseView } from '/lib/response-view.mjs';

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

function typeBadge(type) {
  const map = {
    mcq: ['Multiple Choice', 'badge-mcq'],
    open: ['Open Question', 'badge-open'],
    directed: ['Directed Question', 'badge-directed'],
    stretch: ['Stretch Question', 'badge-stretch'],
    deconstruct: ['Deconstruct Question', 'badge-deconstruct'],
  };
  const [label, cls] = map[type] || ['Question', 'badge-neutral'];
  return `<span class="badge ${cls}">${label}</span>`;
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

  if (hta.mode === 'compare' && hta.comparison) {
    const comp = hta.comparison;
    const criteria = hta.successCriteria || [];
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
            <button class="btn-sm ${showCrit ? 'btn-success' : 'btn-secondary'}" id="board-scaffold-criteria-btn">
              Highlight Criteria: ${showCrit ? 'On' : 'Off'}
            </button>
            <button class="btn-sm btn-secondary" id="board-scaffold-swap-btn">Swap A / B</button>
          </div>
        </div>
        ${
          criteria.length > 0
            ? `<div class="scaffold-criteria-bar">
                <strong class="scaffold-criteria-title">Success Criteria:</strong>
                <div class="scaffold-criteria-list">
                  ${criteria.map((c, idx) => `<span class="scaffold-criterion-chip">${idx + 1}. ${escapeHtml(c)}</span>`).join('')}
                </div>
              </div>`
            : ''
        }
        <div class="scaffold-compare-grid">
          ${sides
            .map((side, idx) => {
              const letter = idx === 0 ? 'A' : 'B';
              const bodyHtml = showCrit ? highlightAnnotationsHtml(side.text, side.anns) : escapeHtml(side.text);
              return `
                <div class="scaffold-compare-card">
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
  const criteria = hta.successCriteria || [];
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
        <span class="scaffold-mode-pill">How to Answer &bull; ${modeLabel}</span>
        <div class="scaffold-actions">
          <button class="btn-sm ${kwOn ? 'btn-success' : 'btn-secondary'}" id="board-scaffold-kw-btn">
            Highlight Keywords: ${kwOn ? 'On' : 'Off'}
          </button>
        </div>
      </div>
      ${
        criteria.length > 0
          ? `<div class="scaffold-criteria-bar">
              <strong class="scaffold-criteria-title">Success Criteria:</strong>
              <div class="scaffold-criteria-list">
                ${criteria.map((c) => `<span class="scaffold-criterion-chip">✓ ${escapeHtml(c)}</span>`).join('')}
              </div>
            </div>`
          : ''
      }
      <div class="scaffold-steps-grid">
        ${steps
          .map((st) => {
            const isInteractive = hta.mode === 'l1' || hta.mode === 'l2';
            const kwChips =
              st.keywords?.length && (st.masked || kwOn)
                ? `<div class="scaffold-kw-chips">${st.keywords.map((k) => `<span class="scaffold-kw-chip">${escapeHtml(k)}</span>`).join('')}</div>`
                : '';
            if (st.masked) {
              return `
                <button type="button" class="scaffold-step-card masked" data-board-scaffold-step="${st.index}">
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
              <div class="scaffold-step-card${isInteractive ? ' interactive' : ''}" ${isInteractive ? `data-board-scaffold-step="${st.index}" title="Click to toggle step"` : ''}>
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

function applyTheme(theme) {
  document.body.classList.remove('theme-dark', 'theme-cream');
  if (theme === 'dark') document.body.classList.add('theme-dark');
  if (theme === 'cream') document.body.classList.add('theme-cream');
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

function render() {
  if (!state) return;
  const activeTheme = localThemeOverride || state.board_theme || 'light';
  applyTheme(activeTheme);

  const q = state.active_question;
  const joinOrigin = (state.custom_join_url || networkInfo.join_origin || window.location.origin).replace(/\/+$/, '');
  const joinUrl = `${joinOrigin}/join/${state.code}`;
  const joinDisplayHost = joinOrigin.replace(/^https?:\/\//, '');
  const timerCls = displaySeconds <= 15 ? 'danger' : displaySeconds <= 60 ? 'warn' : '';
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

  let mainContent = '';
  if (!q) {
    mainContent = `<div class="waiting-panel"><div class="waiting-big">No active question selected</div></div>`;
  } else if (q.type === 'mcq') {
    const totalVotes = (state.mcq_counts || []).reduce((a, b) => a + b, 0);
    mainContent = `
      <div class="mcq-grid">
        ${q.options
          .map((opt, idx) => {
            const count = state.mcq_counts ? state.mcq_counts[idx] || 0 : null;
            const pct = count !== null && totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
            const isCorrect = state.show_correct_mcq && q.correct_option === idx;
            const optNames = !state.anonymise_board && state.mcq_names_by_option ? state.mcq_names_by_option[idx] || [] : [];
            return `
              <div class="mcq-card ${isCorrect ? 'correct' : ''}">
                <div class="mcq-option-row">
                  <div class="mcq-letter">${letters[idx] || idx + 1}</div>
                  <div class="mcq-label">${escapeHtml(opt)}</div>
                </div>
                ${
                  state.reveal_mode !== 'hidden' && count !== null
                    ? `
                  <div class="mcq-bar-wrap">
                    <div class="mcq-bar-track">
                      <div class="mcq-bar-fill" style="width:${pct}%"></div>
                    </div>
                    <div class="mcq-count">${count} (${pct}%)</div>
                  </div>
                  ${
                    optNames.length > 0
                      ? `<div style="font-size:0.88rem;font-weight:600;color:var(--b-muted);margin-top:0.35rem;">${escapeHtml(optNames.join(', '))}</div>`
                      : ''
                  }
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
      (state.show_answer_guide && q.answer_guide) ||
      (state.show_model_answer && q.model_answer) ||
      shownExemplars.length > 0
    );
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
    } else if (state.revealed_responses.length === 0) {
      mainContent = `
        <div class="responses-stage">
          <div class="waiting-panel">
            <div class="waiting-big">No responses selected to display yet</div>
            <div class="waiting-sub">Select responses on the Teacher Console to project them here.</div>
          </div>
        </div>
      `;
    } else {
      mainContent = `
        <div class="responses-stage">
          <div class="response-grid">
            ${state.revealed_responses
              .map((r) => {
                const view = resolveResponseView(r, { deconstruct: q.type === 'deconstruct' });
                const bodyHtml =
                  q.type === 'deconstruct' && view.textUpdated ? view.diff.afterHtml : escapeHtml(view.boardText);
                return `
              <div class="resp-card ${r.is_highlighted ? 'highlighted' : ''}">
                ${view.boardText ? `<div class="resp-text">${bodyHtml}</div>` : ''}
                ${view.boardExtraTranscript ? `<div class="resp-text" style="margin-top:0.35rem;">${escapeHtml(view.boardExtraTranscript)}</div>` : ''}
                ${view.boardPhoto ? `<img src="${view.boardPhoto}" alt="Student handwritten work" style="width:100%;max-height:40vh;object-fit:contain;border-radius:8px;background:#fff;border:1px solid var(--b-border);${view.boardText ? 'margin-top:0.4rem;' : ''}" />` : ''}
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

  app.innerHTML = `
    <header class="board-header">
      <div class="header-left">
        <h1 class="activity-title">${escapeHtml(state.activity_title)}</h1>
        <div class="meta-row">
          <span>${escapeHtml(state.department)}</span>
          <span>•</span>
          <span>${escapeHtml(state.roster_name)}</span>
          <span>•</span>
          <span>Question ${state.question_number} of ${state.question_total}</span>
        </div>
      </div>
      <div class="header-right">
        <div class="stat-pill timer-pill" id="board-timer-pill" role="button" tabindex="0" title="${state.timer_running ? 'Click to pause timer' : 'Click to start timer'}">
          <div>
            <div class="stat-label">Timer</div>
            <div class="stat-value ${timerCls}" id="board-timer">${formatTime(displaySeconds)}</div>
          </div>
          <button type="button" class="timer-pill-btn ${state.timer_running ? 'running' : ''}" id="board-timer-btn">
            ${state.timer_running ? '⏸ Pause' : '▶ Start'}
          </button>
          <button type="button" class="timer-reset-btn" id="board-timer-reset-btn" title="Reset timer">↺</button>
        </div>
        <div class="stat-pill">
          <div class="stat-label">Responded</div>
          <div class="stat-value">${state.stats.responded_count}/${state.stats.total_roster}</div>
        </div>
        <div class="join-box" id="join-box-btn" role="button" tabindex="0" title="Click to enlarge QR code">
          <div class="join-qr">${renderJoinQrSvg(joinUrl, 68)}</div>
          <div>
            <div class="stat-label">Join Class (Click to enlarge)</div>
            <div class="join-code-val">${escapeHtml(state.code)}</div>
            <div class="join-url">Scan QR to join</div>
          </div>
        </div>
      </div>
    </header>

    <main class="board-stage">
      ${
        q
          ? `
        <section class="prompt-panel">
          <div class="prompt-top">
            ${typeBadge(q.type)}
            <span style="font-size:0.85rem;font-weight:700;color:var(--b-muted)">
              ${state.stats.joined_count} joined
            </span>
          </div>
          <p class="prompt-text">${escapeHtml(q.prompt)}</p>
          ${
            q.type === 'directed' && state.directed_names.length > 0
              ? `<div class="directed-banner">Directed to: ${escapeHtml(state.directed_names.join(', '))}</div>`
              : ''
          }
        </section>
      `
          : ''
      }
      ${
        (() => {
          if (!q) return '';
          const cards = [];
          if (state.show_answer_guide && q.answer_guide) {
            cards.push(`
              <div class="teacher-reveal-card guide">
                <div class="teacher-reveal-title">How to Answer — Structure, Knowledge &amp; A-Level Resources</div>
                <div class="teacher-reveal-body">${escapeHtml(q.answer_guide)}</div>
              </div>
            `);
          }
          if ((q.type === 'deconstruct' || q.type === 'open') && q.exemplars) {
            const tierMeta = [
              ['poor', '1. Poor Exemplar', ''],
              ['good', '2. Good Exemplar', ''],
              ['excellent', '3. Excellent Exemplar (Full-Marks A-Level)', 'model'],
            ];
            let sampleNum = 0;
            const visibleCount = tierMeta.filter(([k]) => q.exemplars[k]).length;
            for (const [key, fullLabel, extraCls] of tierMeta) {
              if (!q.exemplars[key]) continue;
              sampleNum += 1;
              const title = state.deconstruct_show_labels
                ? fullLabel
                : visibleCount > 1
                  ? `Sample Answer ${String.fromCharCode(64 + sampleNum)}`
                  : 'Sample Answer';
              cards.push(`
                <div class="teacher-reveal-card ${state.deconstruct_show_labels ? extraCls : ''}">
                  <div class="teacher-reveal-title">${title}</div>
                  <div class="teacher-reveal-body">${escapeHtml(q.exemplars[key])}</div>
                </div>
              `);
            }
          } else if (state.show_model_answer && q.model_answer) {
            cards.push(`
              <div class="teacher-reveal-card model">
                <div class="teacher-reveal-title">Model Answer (A-Level Standard)</div>
                <div class="teacher-reveal-body">${escapeHtml(q.model_answer)}</div>
              </div>
            `);
          }
          return cards.length ? `<section class="teacher-reveal-grid">${cards.join('')}</section>` : '';
        })()
      }
      ${q ? renderBoardScaffold(q, state) : ''}
      ${mainContent}
    </main>

    <footer class="board-footer">
      <div class="board-controls">
        <span class="live-dot ${connected ? '' : 'offline'}" title="${connected ? 'Live Board Sync' : 'Reconnecting...'}"></span>
        <button class="board-ctrl-btn" id="board-prev-q-btn" title="Previous question (Left Arrow)" ${(state.question_ids?.indexOf(q?.id) ?? 0) <= 0 ? 'disabled style="opacity:0.45;cursor:default;"' : ''}>◀ Prev</button>
        <button class="board-ctrl-btn" id="board-next-q-btn" title="Next question (Right Arrow)" ${!state.question_ids || state.question_ids.indexOf(q?.id) >= state.question_ids.length - 1 ? 'disabled style="opacity:0.45;cursor:default;"' : ''}>Next ▶</button>
        <span class="ctrl-sep"></span>
        <button class="board-ctrl-btn ${state.reveal_mode === 'hidden' ? 'active' : ''}" data-board-reveal="hidden">Hide</button>
        <button class="board-ctrl-btn ${state.reveal_mode === 'selected' ? 'active' : ''}" data-board-reveal="selected">Selected</button>
        <button class="board-ctrl-btn ${state.reveal_mode === 'all' ? 'active-success' : ''}" data-board-reveal="all">Reveal All</button>
        <button class="board-ctrl-btn ${!state.anonymise_board ? 'active-success' : ''}" id="board-anon-btn">
          ${state.anonymise_board ? 'Show Names' : 'Names: Shown'}
        </button>
        ${
          q && q.type === 'mcq'
            ? `<button class="board-ctrl-btn ${state.show_correct_mcq ? 'active-success' : ''}" id="board-mcq-correct-btn">
                ${state.show_correct_mcq ? 'Correct: Shown' : 'Show Correct'}
              </button>`
            : ''
        }
        ${
          q && q.type !== 'mcq' && state.has_answer_guide
            ? `<button class="board-ctrl-btn ${state.show_answer_guide ? 'active-success' : ''}" id="board-guide-btn">
                ${state.show_answer_guide ? 'Guide: Shown' : 'Guide'}
              </button>`
            : ''
        }
        ${
          q && q.type !== 'mcq' && q.type !== 'deconstruct' && state.has_model_answer
            ? `<button class="board-ctrl-btn ${state.show_model_answer ? 'active-success' : ''}" id="board-model-btn">
                ${state.show_model_answer ? 'Model Answer: Shown' : 'Show Model Answer'}
              </button>`
            : ''
        }
      </div>
      <div class="board-controls">
        <div class="theme-pills">
          <button class="theme-pill ${activeTheme === 'light' ? 'active' : ''}" data-theme="light">Light</button>
          <button class="theme-pill ${activeTheme === 'dark' ? 'active' : ''}" data-theme="dark">Dark</button>
          <button class="theme-pill ${activeTheme === 'cream' ? 'active' : ''}" data-theme="cream">Cream</button>
        </div>
        <span class="ctrl-sep"></span>
        <button class="board-ctrl-btn ${document.fullscreenElement ? 'active' : ''}" id="board-fullscreen-btn" title="Toggle Fullscreen (F)">
          ${document.fullscreenElement ? '⤢ Exit Fullscreen' : '⛶ Fullscreen'}
        </button>
        <button class="board-ctrl-btn danger-btn" id="board-end-session-btn" title="End session and wipe all student names">
          End Session
        </button>
      </div>
    </footer>

    ${
      state.qr_expanded
        ? `
      <div class="qr-overlay" id="qr-overlay" role="dialog" aria-modal="true" aria-label="Large Join QR Code">
        <div class="qr-overlay-card">
          <div class="stat-label" style="font-size:1rem;">Scan with your device to join class</div>
          <div class="qr-overlay-svg">${renderJoinQrSvg(joinUrl, 340)}</div>
          <div class="qr-overlay-code">${escapeHtml(state.code)}</div>
          <div class="qr-overlay-url">Join Class</div>
          <div class="qr-overlay-stats">${state.stats.joined_count} joined</div>
          <div class="qr-overlay-hint">Click anywhere or press Esc to close</div>
        </div>
      </div>
    `
        : ''
    }
  `;

  app.querySelectorAll('[data-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      localThemeOverride = btn.dataset.theme;
      render();
    });
  });

  const joinBox = document.getElementById('join-box-btn');
  if (joinBox) {
    joinBox.addEventListener('click', () => controlBoard({ qr_expanded: !state.qr_expanded }));
    joinBox.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        controlBoard({ qr_expanded: !state.qr_expanded });
      }
    });
  }

  const overlay = document.getElementById('qr-overlay');
  if (overlay) {
    overlay.addEventListener('click', () => controlBoard({ qr_expanded: false }));
  }

  app.querySelectorAll('[data-board-reveal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.boardReveal;
      if (mode === 'all') {
        controlBoard({
          reveal_mode: 'all',
          ...(boardAnonExplicitlyOff ? {} : { anonymise_board: true }),
        });
      } else {
        controlBoard({ reveal_mode: mode });
      }
    });
  });

  const anonBtn = document.getElementById('board-anon-btn');
  if (anonBtn) {
    anonBtn.addEventListener('click', () => {
      const next = !state.anonymise_board;
      boardAnonExplicitlyOff = !next;
      controlBoard({ anonymise_board: next });
    });
  }

  const mcqBtn = document.getElementById('board-mcq-correct-btn');
  if (mcqBtn) {
    mcqBtn.addEventListener('click', () => {
      controlBoard({ show_correct_mcq: !state.show_correct_mcq });
    });
  }
  const guideBtn = document.getElementById('board-guide-btn');
  if (guideBtn) {
    guideBtn.addEventListener('click', () => {
      controlBoard({ show_answer_guide: !state.show_answer_guide });
    });
  }
  const modelBtn = document.getElementById('board-model-btn');
  if (modelBtn) {
    modelBtn.addEventListener('click', () => {
      controlBoard({ show_model_answer: !state.show_model_answer });
    });
  }
  const boardKwBtn = document.getElementById('board-scaffold-kw-btn');
  if (boardKwBtn) {
    boardKwBtn.addEventListener('click', () => {
      controlBoard({ scaffold_highlight_keywords: !state.scaffold_highlight_keywords });
    });
  }
  const boardCritBtn = document.getElementById('board-scaffold-criteria-btn');
  if (boardCritBtn) {
    boardCritBtn.addEventListener('click', () => {
      controlBoard({ scaffold_highlight_criteria: !state.scaffold_highlight_criteria });
    });
  }
  const boardSwapBtn = document.getElementById('board-scaffold-swap-btn');
  if (boardSwapBtn) {
    boardSwapBtn.addEventListener('click', () => {
      controlBoard({ scaffold_swap_ab: !state.scaffold_swap_ab });
    });
  }
  app.querySelectorAll('[data-board-scaffold-step]').forEach((el) => {
    el.addEventListener('click', () => {
      controlBoard({ toggle_scaffold_step: Number(el.dataset.boardScaffoldStep) });
    });
  });

  const toggleTimer = () => controlBoard({ timer_action: state.timer_running ? 'pause' : 'start' });
  const timerPill = document.getElementById('board-timer-pill');
  if (timerPill) {
    timerPill.addEventListener('click', toggleTimer);
    timerPill.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleTimer();
      }
    });
  }
  const resetTimerBtn = document.getElementById('board-timer-reset-btn');
  if (resetTimerBtn) {
    resetTimerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      controlBoard({ timer_action: 'reset' });
    });
  }
  const fsBtn = document.getElementById('board-fullscreen-btn');
  if (fsBtn) {
    fsBtn.addEventListener('click', toggleFullscreen);
  }
  const endSessionBtn = document.getElementById('board-end-session-btn');
  if (endSessionBtn) {
    endSessionBtn.addEventListener('click', async () => {
      if (!confirm('End this session and permanently wipe all student names and responses?')) return;
      await fetch(`/api/sessions/${encodeURIComponent(CODE)}/end`, { method: 'POST' });
    });
  }
  const stepQuestion = (delta) => {
    const ids = state?.question_ids || [];
    const curIdx = ids.indexOf(state?.active_question?.id);
    if (curIdx < 0) return;
    const nextIdx = curIdx + delta;
    if (nextIdx >= 0 && nextIdx < ids.length) {
      controlBoard({ active_question_id: ids[nextIdx] });
    }
  };
  const prevQBtn = document.getElementById('board-prev-q-btn');
  if (prevQBtn) prevQBtn.addEventListener('click', () => stepQuestion(-1));
  const nextQBtn = document.getElementById('board-next-q-btn');
  if (nextQBtn) nextQBtn.addEventListener('click', () => stepQuestion(1));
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

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state?.qr_expanded) {
    controlBoard({ qr_expanded: false });
  } else if ((e.key === 'f' || e.key === 'F') && !e.target.matches('input,textarea,select') && !e.metaKey && !e.ctrlKey) {
    toggleFullscreen();
  } else if (e.key === 'ArrowLeft' && !e.target.matches('input,textarea,select')) {
    const ids = state?.question_ids || [];
    const curIdx = ids.indexOf(state?.active_question?.id);
    if (curIdx > 0) controlBoard({ active_question_id: ids[curIdx - 1] });
  } else if (e.key === 'ArrowRight' && !e.target.matches('input,textarea,select')) {
    const ids = state?.question_ids || [];
    const curIdx = ids.indexOf(state?.active_question?.id);
    if (curIdx >= 0 && curIdx < ids.length - 1) controlBoard({ active_question_id: ids[curIdx + 1] });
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
