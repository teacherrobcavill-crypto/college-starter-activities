import { nextZoom, normaliseRotation, readPhotoView } from './photo-spotlight.mjs';

// Board Themes the teacher can choose (see docs/themes.md). 'light' = High-Contrast Light (the default),
// 'cream' = Calm; ids are kept for compatibility with stored sessions.
export const BOARD_THEMES = ['classic', 'light', 'dark', 'cream', 'brand'];

// Deep Starter Session module: owns all classroom privacy invariants,
// timer math, MCQ aggregation, Directed/Stretch routing, and role projection.

export function computeTimerRemaining(session, now = Date.now()) {
  if (!session.timer_running) return Math.max(0, session.timer_remaining);
  const elapsed = Math.floor((now - session.timer_updated_at) / 1000);
  return Math.max(0, session.timer_remaining - elapsed);
}

export function projectForRole(fullState, role, studentId = null) {
  if (!fullState) return null;
  if (role === 'teacher') return fullState;

  const activeQ =
    fullState.activity.questions.find((q) => q.id === fullState.active_question_id) ||
    fullState.activity.questions[0] ||
    null;

  const stretchQ = fullState.activity.questions.find((q) => q.type === 'stretch') || null;
  const nonStretchQuestions = fullState.activity.questions.filter((q) => q.type !== 'stretch');
  const activeIndex = activeQ ? nonStretchQuestions.findIndex((q) => q.id === activeQ.id) : -1;

  if (role === 'board') {
    const activeResponses = activeQ
      ? fullState.responses.filter((r) => r.question_id === activeQ.id && !r.is_hidden)
      : [];

    const totalRoster = fullState.roster.students.length;
    const joinedCount = fullState.joined_student_ids.length;
    const respondedCount = activeResponses.length;

    let revealedResponses = [];
    let mcqCounts = null;
    let mcqNamesByOption = null;

    if (activeQ && fullState.reveal_mode !== 'hidden') {
      if (activeQ.type === 'mcq') {
        mcqCounts = activeQ.options.map((_, idx) =>
          activeResponses.filter((r) => r.selected_option === idx).length
        );
        if (!fullState.anonymise_board) {
          mcqNamesByOption = activeQ.options.map((_, idx) =>
            activeResponses
              .filter((r) => r.selected_option === idx)
              .map((r) => r.student_name)
          );
        }
      } else {
        const list =
          fullState.reveal_mode === 'all'
            ? activeResponses
            : activeResponses.filter((r) => r.is_revealed);
        revealedResponses = list.map((r) => ({
          id: r.id,
          answer_text: r.answer_text,
          initial_answer_text: r.initial_answer_text || '',
          reflection_text: r.reflection_text || '',
          photo_data_url: r.photo_data_url || '',
          initial_photo_data_url: r.initial_photo_data_url || '',
          photo_transcript: r.photo_transcript || '',
          initial_photo_transcript: r.initial_photo_transcript || '',
          student_name: fullState.anonymise_board ? null : r.student_name,
          is_highlighted: r.is_highlighted,
        }));
      }
    }

    const directedNames =
      activeQ && activeQ.type === 'directed'
        ? fullState.roster.students
            .filter((s) => fullState.directed_student_ids.includes(s.id))
            .map((s) => s.name)
        : [];

    const boardTiers = Array.isArray(fullState.deconstruct_board_tiers) ? fullState.deconstruct_board_tiers : [];
    const showLabels = Boolean(fullState.deconstruct_show_labels);
    const activeExemplars = activeQ?.exemplars || { poor: '', good: '', excellent: '' };
    const supportsExemplars = activeQ?.type === 'deconstruct' || activeQ?.type === 'open';
    const projectedExemplars = supportsExemplars
      ? {
          poor: boardTiers.includes('poor') ? activeExemplars.poor || '' : null,
          good: boardTiers.includes('good') ? activeExemplars.good || '' : null,
          excellent: boardTiers.includes('excellent') ? activeExemplars.excellent || '' : null,
        }
      : null;

    const scaffoldMode = ['l0', 'l1', 'l2', 'l3', 'compare'].includes(fullState.scaffold_mode)
      ? fullState.scaffold_mode
      : 'l0';
    const revealedSteps = Array.isArray(fullState.scaffold_revealed_steps) ? fullState.scaffold_revealed_steps : [];
    const highlightKeywords = Boolean(fullState.scaffold_highlight_keywords);
    const highlightCriteria = Boolean(fullState.scaffold_highlight_criteria);
    const showSuccessCriteria = Boolean(fullState.scaffold_show_criteria);
    const swapAb = Boolean(fullState.scaffold_swap_ab);

    let projectedHowToAnswer = null;
    const rawHta = activeQ?.how_to_answer || null;
    if (rawHta && (scaffoldMode !== 'l0' || showSuccessCriteria)) {
      const visibleCriteria = showSuccessCriteria ? rawHta.successCriteria || [] : [];
      if (scaffoldMode === 'l0') {
        projectedHowToAnswer = {
          mode: 'l0',
          successCriteria: visibleCriteria,
          steps: [],
        };
      } else if (scaffoldMode === 'compare') {
        const primaryResponse =
          (rawHta.steps || []).map((s) => s.text).filter(Boolean).join(' ') || activeQ?.model_answer || '';
        projectedHowToAnswer = {
          mode: 'compare',
          successCriteria: visibleCriteria,
          comparison: {
            enabled: Boolean(rawHta.comparison?.enabled && rawHta.comparison?.altResponse),
            type: rawHta.comparison?.type || 'strong-vs-weak',
            primaryResponse,
            altResponse: rawHta.comparison?.altResponse || '',
            swapAb,
            annotations: highlightCriteria ? rawHta.comparison?.annotations || [] : [],
          },
        };
      } else {
        const steps = rawHta.steps || [];
        const maskCount = scaffoldMode === 'l2' ? (steps.length >= 4 ? 2 : steps.length > 0 ? 1 : 0) : 0;
        const firstMaskedIdx = steps.length - maskCount;
        projectedHowToAnswer = {
          mode: scaffoldMode,
          successCriteria: visibleCriteria,
          steps: steps.map((s, idx) => {
            const isRevealed = revealedSteps.includes(idx);
            const isMasked =
              scaffoldMode === 'l1'
                ? !isRevealed
                : scaffoldMode === 'l2'
                  ? idx >= firstMaskedIdx && !isRevealed
                  : false;
            return {
              index: idx,
              label: s.label,
              keywords: s.keywords || [],
              masked: isMasked,
              text: isMasked ? '' : s.text,
            };
          }),
        };
      }
    }

    return {
      code: fullState.code,
      status: fullState.status,
      activity_title: fullState.activity.title,
      department: fullState.activity.department,
      roster_name: fullState.roster.name,
      question_number: activeIndex >= 0 ? activeIndex + 1 : 1,
      question_total: nonStretchQuestions.length || 1,
      question_ids: nonStretchQuestions.map((q) => q.id),
      active_question: activeQ
        ? {
            id: activeQ.id,
            type: activeQ.type,
            prompt: activeQ.prompt,
            options: activeQ.options,
            correct_option: fullState.show_correct_mcq ? activeQ.correct_option : null,
            answer_guide: fullState.show_answer_guide ? (activeQ.answer_guide || '') : null,
            model_answer: fullState.show_model_answer ? (activeQ.model_answer || '') : null,
            exemplars: projectedExemplars,
            how_to_answer: projectedHowToAnswer,
          }
        : null,
      has_answer_guide: Boolean(activeQ?.answer_guide),
      has_how_to_answer: Boolean(rawHta && (rawHta.steps.length > 0 || rawHta.successCriteria.length > 0)),
      has_comparison: Boolean(rawHta?.comparison?.enabled && rawHta?.comparison?.altResponse),
      has_model_answer: Boolean(activeQ?.model_answer),
      has_exemplars: {
        poor: Boolean(supportsExemplars && activeExemplars.poor),
        good: Boolean(supportsExemplars && activeExemplars.good),
        excellent: Boolean(supportsExemplars && activeExemplars.excellent),
      },
      deconstruct_board_tiers: boardTiers,
      deconstruct_show_labels: showLabels,
      scaffold_mode: scaffoldMode,
      scaffold_revealed_steps: revealedSteps,
      scaffold_highlight_keywords: highlightKeywords,
      scaffold_highlight_criteria: highlightCriteria,
      scaffold_show_criteria: showSuccessCriteria,
      scaffold_swap_ab: swapAb,
      directed_names: directedNames,
      reveal_mode: fullState.reveal_mode,
      anonymise_board: fullState.anonymise_board,
      show_correct_mcq: fullState.show_correct_mcq,
      show_answer_guide: Boolean(fullState.show_answer_guide),
      show_model_answer: Boolean(fullState.show_model_answer),
      board_theme: fullState.board_theme,
      qr_expanded: Boolean(fullState.qr_expanded),
      custom_join_url: fullState.custom_join_url || '',
      spotlight_response_id: revealedResponses.some((r) => r.id === fullState.spotlight_response_id)
        ? fullState.spotlight_response_id
        : '',
      photo_views: Object.fromEntries(
        revealedResponses.map((r) => [r.id, readPhotoView(fullState.photo_views, r.id)])
      ),
      timer_remaining: fullState.timer_remaining,
      timer_running: fullState.timer_running,
      stats: {
        total_roster: totalRoster,
        joined_count: joinedCount,
        responded_count: respondedCount,
      },
      mcq_counts: mcqCounts,
      mcq_names_by_option: mcqNamesByOption,
      revealed_responses: revealedResponses,
    };
  }

  // student role
  const me = studentId
    ? fullState.roster.students.find((s) => s.id === studentId) || null
    : null;

  const myResponses = {};
  if (me) {
    for (const r of fullState.responses) {
      if (r.student_id === me.id) {
        myResponses[r.question_id] = {
          answer_text: r.answer_text,
          initial_answer_text: r.initial_answer_text ?? r.answer_text,
          reflection_text: r.reflection_text || '',
          photo_data_url: r.photo_data_url || '',
          initial_photo_data_url: r.initial_photo_data_url || r.photo_data_url || '',
          selected_option: r.selected_option,
          updated_at: r.updated_at,
        };
      }
    }
  }

  const isDirectedToMe = Boolean(
    me && activeQ && activeQ.type === 'directed' && fullState.directed_student_ids.includes(me.id)
  );

  // Discreetly deliver Stretch Question(s) ONLY to flagged students when enabled
  const stretchQs = fullState.activity.questions.filter((q) => q.type === 'stretch');
  const myStretchQuestions =
    me && me.is_stretch && fullState.stretch_enabled
      ? stretchQs.map((q) => ({ id: q.id, type: q.type, prompt: q.prompt }))
      : [];
  const myStretchQuestion = myStretchQuestions[0] || null;

  const studentTier = fullState.deconstruct_student_tier || '';
  const tierLabels = { poor: 'Poor Example', good: 'Good Example', excellent: 'Excellent Example' };
  const supportsStudentExemplar = activeQ?.type === 'deconstruct' || activeQ?.type === 'open';
  const deconstructExemplar =
    supportsStudentExemplar && ['poor', 'good', 'excellent'].includes(studentTier) && activeQ.exemplars?.[studentTier]
      ? {
          tier_key: studentTier,
          tier_label: fullState.deconstruct_show_labels ? tierLabels[studentTier] : null,
          text: activeQ.exemplars[studentTier],
        }
      : null;

  return {
    code: fullState.code,
    status: fullState.status,
    activity_title: fullState.activity.title,
    roster_name: fullState.roster.name,
    roster_students: fullState.roster.students.map((s) => ({
      id: s.id,
      name: s.name,
      claimed: fullState.joined_student_ids.includes(s.id),
    })),
    me: me ? { id: me.id, name: me.name } : null,
    active_question: activeQ
      ? {
          id: activeQ.id,
          type: activeQ.type,
          prompt: activeQ.prompt,
          options: activeQ.options,
        }
      : null,
    deconstruct_exemplar: deconstructExemplar,
    is_directed_to_me: isDirectedToMe,
    stretch_question: myStretchQuestion,
    stretch_questions: myStretchQuestions,
    my_responses: myResponses,
    timer_remaining: fullState.timer_remaining,
    timer_running: fullState.timer_running,
  };
}

export class SessionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createStarterSession(store, clock = () => Date.now()) {
  return {
    getState(code, role = 'teacher', studentId = null) {
      const full = store.getFullSessionState(code.toUpperCase(), clock());
      if (!full) return null;
      return projectForRole(full, role, studentId);
    },

    createSession({ activity_id, roster_id, teacher_id }) {
      const activity = store.getActivityWithQuestions(activity_id);
      const roster = store.getRosterWithStudents(roster_id);
      if (!activity || !roster) {
        throw new SessionError(400, 'Valid activity_id and roster_id required');
      }
      const firstQ = activity.questions.find((q) => q.type !== 'stretch') || activity.questions[0];
      const code = store.insertSession({
        activity_id: activity.id,
        roster_id: roster.id,
        teacher_id: String(teacher_id || activity.teacher_id),
        active_question_id: firstQ ? firstQ.id : null,
        timer_remaining: activity.timer_seconds || 300,
        now: clock(),
      });
      return store.getFullSessionState(code, clock());
    },

    applyControl(code, patch) {
      const upper = code.toUpperCase();
      const session = store.getRawSession(upper);
      if (!session) throw new SessionError(404, 'Session not found');

      const now = clock();
      const active_question_id = patch.active_question_id ?? session.active_question_id;
      let reveal_mode = patch.reveal_mode ?? session.reveal_mode;
      let show_correct_mcq =
        typeof patch.show_correct_mcq === 'boolean'
          ? (patch.show_correct_mcq ? 1 : 0)
          : session.show_correct_mcq;
      let show_answer_guide =
        typeof patch.show_answer_guide === 'boolean'
          ? (patch.show_answer_guide ? 1 : 0)
          : (session.show_answer_guide ? 1 : 0);
      let show_model_answer =
        typeof patch.show_model_answer === 'boolean'
          ? (patch.show_model_answer ? 1 : 0)
          : (session.show_model_answer ? 1 : 0);

      const validTiers = ['poor', 'good', 'excellent'];
      let deconstruct_board_tiers_json = Array.isArray(patch.deconstruct_board_tiers)
        ? JSON.stringify(patch.deconstruct_board_tiers.filter((t) => validTiers.includes(t)))
        : (session.deconstruct_board_tiers_json || '[]');
      let deconstruct_student_tier =
        patch.deconstruct_student_tier === null
          ? ''
          : typeof patch.deconstruct_student_tier === 'string'
            ? (validTiers.includes(patch.deconstruct_student_tier) ? patch.deconstruct_student_tier : '')
            : (session.deconstruct_student_tier || '');
      let deconstruct_show_labels =
        typeof patch.deconstruct_show_labels === 'boolean'
          ? (patch.deconstruct_show_labels ? 1 : 0)
          : (session.deconstruct_show_labels ? 1 : 0);

      const validScaffoldModes = ['l0', 'l1', 'l2', 'l3', 'compare'];
      let scaffold_mode = validScaffoldModes.includes(patch.scaffold_mode)
        ? patch.scaffold_mode
        : (session.scaffold_mode || 'l0');
      let currentRevealedSteps = [];
      try {
        currentRevealedSteps = JSON.parse(session.scaffold_revealed_steps_json || '[]');
      } catch {
        currentRevealedSteps = [];
      }
      if (!Array.isArray(currentRevealedSteps)) currentRevealedSteps = [];
      if (patch.scaffold_mode && patch.scaffold_mode !== session.scaffold_mode && patch.scaffold_revealed_steps === undefined) {
        currentRevealedSteps = [];
      }
      if (Array.isArray(patch.scaffold_revealed_steps)) {
        currentRevealedSteps = [...new Set(patch.scaffold_revealed_steps.filter((n) => Number.isInteger(n) && n >= 0))];
      } else if (Number.isInteger(patch.toggle_scaffold_step) && patch.toggle_scaffold_step >= 0) {
        const idx = patch.toggle_scaffold_step;
        currentRevealedSteps = currentRevealedSteps.includes(idx)
          ? currentRevealedSteps.filter((n) => n !== idx)
          : [...currentRevealedSteps, idx];
      }
      let scaffold_revealed_steps_json = JSON.stringify(currentRevealedSteps);
      let scaffold_highlight_keywords =
        typeof patch.scaffold_highlight_keywords === 'boolean'
          ? (patch.scaffold_highlight_keywords ? 1 : 0)
          : (session.scaffold_highlight_keywords ? 1 : 0);
      let scaffold_highlight_criteria =
        typeof patch.scaffold_highlight_criteria === 'boolean'
          ? (patch.scaffold_highlight_criteria ? 1 : 0)
          : (session.scaffold_highlight_criteria ? 1 : 0);
      let scaffold_show_criteria =
        typeof patch.scaffold_show_criteria === 'boolean'
          ? (patch.scaffold_show_criteria ? 1 : 0)
          : (session.scaffold_show_criteria ? 1 : 0);
      let scaffold_swap_ab =
        typeof patch.scaffold_swap_ab === 'boolean'
          ? (patch.scaffold_swap_ab ? 1 : 0)
          : (session.scaffold_swap_ab ? 1 : 0);

      // Photo Spotlight: which response is spotlighted, plus per-response rotation and zoom
      let spotlight_response_id =
        typeof patch.spotlight_response_id === 'string'
          ? patch.spotlight_response_id
          : (session.spotlight_response_id || '');
      let photoViews = {};
      try {
        photoViews = JSON.parse(session.photo_view_json || '{}') || {};
      } catch {
        photoViews = {};
      }
      if (typeof patch.photo_rotate === 'string' && patch.photo_rotate) {
        const cur = readPhotoView(photoViews, patch.photo_rotate);
        photoViews[patch.photo_rotate] = { ...cur, rot: normaliseRotation(cur.rot + 90) };
      }
      if (typeof patch.photo_cycle_zoom === 'string' && patch.photo_cycle_zoom) {
        const cur = readPhotoView(photoViews, patch.photo_cycle_zoom);
        photoViews[patch.photo_cycle_zoom] = { ...cur, zoom: nextZoom(cur.zoom) };
      }
      if (typeof patch.spotlight_response_id === 'string' && patch.spotlight_response_id !== session.spotlight_response_id) {
        // Opening or closing a manual spotlight always starts from the whole page
        const target = patch.spotlight_response_id || session.spotlight_response_id;
        if (target && photoViews[target]) photoViews[target] = { ...photoViews[target], zoom: 'full' };
      }

      // Invariant: switching questions always resets Board reveal to hidden
      if (patch.active_question_id && patch.active_question_id !== session.active_question_id) {
        spotlight_response_id = '';
        // Rotation is remembered for the session; zoom always starts from the whole page
        for (const id of Object.keys(photoViews)) photoViews[id] = { ...photoViews[id], zoom: 'full' };
        reveal_mode = 'hidden';
        show_correct_mcq = 0;
        show_answer_guide = 0;
        show_model_answer = 0;
        deconstruct_board_tiers_json = '[]';
        deconstruct_student_tier = '';
        deconstruct_show_labels = 0;
        scaffold_mode = 'l0';
        scaffold_revealed_steps_json = '[]';
        scaffold_highlight_keywords = 0;
        scaffold_highlight_criteria = 0;
        scaffold_show_criteria = 0;
        scaffold_swap_ab = 0;
      }

      const stretch_enabled =
        typeof patch.stretch_enabled === 'boolean'
          ? (patch.stretch_enabled ? 1 : 0)
          : session.stretch_enabled;
      const anonymise_board =
        typeof patch.anonymise_board === 'boolean'
          ? (patch.anonymise_board ? 1 : 0)
          : session.anonymise_board;
      const directed_student_ids_json = Array.isArray(patch.directed_student_ids)
        ? JSON.stringify(patch.directed_student_ids)
        : session.directed_student_ids_json;
      const board_theme = BOARD_THEMES.includes(patch.board_theme)
        ? patch.board_theme
        : session.board_theme;
      const qr_expanded =
        typeof patch.qr_expanded === 'boolean'
          ? (patch.qr_expanded ? 1 : 0)
          : (session.qr_expanded ? 1 : 0);
      const custom_join_url =
        typeof patch.custom_join_url === 'string'
          ? patch.custom_join_url.trim().replace(/\/+$/, '')
          : (session.custom_join_url || '');

      let timer_remaining = computeTimerRemaining(session, now);
      let timer_running = session.timer_running;

      if (typeof patch.timer_remaining === 'number' && Number.isFinite(patch.timer_remaining)) {
        timer_remaining = Math.max(0, Math.min(36000, Math.round(patch.timer_remaining)));
      }
      if (patch.timer_action === 'start') timer_running = 1;
      else if (patch.timer_action === 'pause') timer_running = 0;
      else if (patch.timer_action === 'reset') {
        timer_remaining = store.getActivityTimerSeconds(session.activity_id) || 300;
        timer_running = 0;
      } else if (patch.timer_action === 'add60') {
        timer_remaining += 60;
      }

      store.updateSessionControl(upper, {
        active_question_id,
        stretch_enabled,
        directed_student_ids_json,
        reveal_mode,
        anonymise_board,
        show_correct_mcq,
        show_answer_guide,
        show_model_answer,
        deconstruct_board_tiers_json,
        deconstruct_student_tier,
        deconstruct_show_labels,
        scaffold_mode,
        scaffold_revealed_steps_json,
        scaffold_highlight_keywords,
        scaffold_highlight_criteria,
        scaffold_show_criteria,
        scaffold_swap_ab,
        board_theme,
        qr_expanded,
        custom_join_url,
        spotlight_response_id,
        photo_view_json: JSON.stringify(photoViews),
        timer_remaining,
        timer_running,
        timer_updated_at: now,
      });

      return store.getFullSessionState(upper, now);
    },

    moderateResponse(code, respId, patch) {
      const upper = code.toUpperCase();
      const updated = store.updateResponseModeration(upper, respId, patch);
      if (!updated) throw new SessionError(404, 'Response not found');

      // Invariant: revealing a single card promotes Board from 'hidden' to 'selected'
      if (patch.is_revealed === true) {
        const s = store.getRawSession(upper);
        if (s && s.reveal_mode === 'hidden') {
          store.setSessionRevealMode(upper, 'selected');
        }
      }
      return store.getFullSessionState(upper, clock());
    },

    claimSeat(code, { student_id, student_name, client_token, force = false }) {
      const upper = code.toUpperCase();
      const session = store.getRawSession(upper);
      if (!session) throw new SessionError(404, 'Session not found');

      let student = student_id
        ? store.getStudentInRoster(student_id, session.roster_id)
        : null;

      if (!student && student_name && String(student_name).trim()) {
        student = store.findOrCreateStudentInRoster(session.roster_id, String(student_name).trim());
      }

      if (!student) {
        throw new SessionError(404, student_id ? 'Student not in this class roster' : 'Please enter your name');
      }

      const existing = store.getParticipant(upper, student.id);
      if (existing && existing.client_token !== client_token && !force) {
        throw new SessionError(
          409,
          'This name is already signed in on another device. Ask your teacher if you need it released.'
        );
      }

      const token = store.upsertParticipant(upper, student.id, client_token, force);
      const full = store.getFullSessionState(upper, clock());
      return {
        client_token: token,
        state: projectForRole(full, 'student', student.id),
      };
    },

    releaseSeat(code, student_id) {
      const upper = code.toUpperCase();
      store.deleteParticipant(upper, String(student_id || ''));
      return store.getFullSessionState(upper, clock());
    },

    submitResponse(code, { student_id, question_id, answer_text, initial_answer_text, selected_option, reflection_text, photo_data_url }) {
      const upper = code.toUpperCase();
      if (!student_id || !question_id) {
        throw new SessionError(400, 'student_id and question_id required');
      }
      const cleanText =
        answer_text === undefined ? undefined : answer_text === null ? null : String(answer_text).trim();
      const cleanBaseline =
        initial_answer_text === undefined ? undefined : String(initial_answer_text || '').trim();
      const cleanOpt =
        selected_option === undefined ? undefined : selected_option === null ? null : Number(selected_option);
      const cleanReflection =
        reflection_text === undefined ? undefined : String(reflection_text || '').trim();
      let cleanPhoto = undefined;
      if (photo_data_url !== undefined) {
        const raw = String(photo_data_url || '').trim();
        if (raw && !raw.startsWith('data:image/')) {
          throw new SessionError(400, 'Invalid photo format');
        }
        if (raw.length > 650000) {
          throw new SessionError(413, 'Photo is too large — please try again');
        }
        cleanPhoto = raw;
      }

      const existing = store.getResponse(upper, student_id, question_id);
      if (existing) {
        const initialAnswer =
          cleanBaseline
            ? cleanBaseline
            : existing.initial_answer_text !== null && existing.initial_answer_text !== undefined
              ? existing.initial_answer_text
              : existing.answer_text;
        const nextAnswer = cleanText !== undefined ? cleanText : existing.answer_text;
        const nextOpt = cleanOpt !== undefined ? cleanOpt : existing.selected_option;
        const nextReflection = cleanReflection !== undefined ? cleanReflection : (existing.reflection_text || '');
        const existingFirstPhoto = existing.initial_photo_data_url || existing.photo_data_url || '';
        let nextInitialPhoto = existingFirstPhoto;
        let nextPhoto = existing.photo_data_url || '';
        if (cleanPhoto !== undefined) {
          if (cleanPhoto) {
            nextInitialPhoto = existingFirstPhoto || cleanPhoto;
            nextPhoto = cleanPhoto;
          } else if (existingFirstPhoto && existing.photo_data_url && existing.photo_data_url !== existingFirstPhoto) {
            // Removing the 2nd photo reverts to keeping the 1st photo intact
            nextInitialPhoto = existingFirstPhoto;
            nextPhoto = existingFirstPhoto;
          } else {
            nextInitialPhoto = '';
            nextPhoto = '';
          }
        }
        store.saveResponse({
          id: existing.id,
          session_code: upper,
          question_id,
          student_id,
          answer_text: nextAnswer,
          initial_answer_text: initialAnswer,
          selected_option: nextOpt,
          reflection_text: nextReflection,
          photo_data_url: nextPhoto,
          initial_photo_data_url: nextInitialPhoto,
        });
      } else {
        const initialAnswer = cleanText !== undefined ? cleanText : null;
        const baselineAnswer = cleanBaseline || initialAnswer;
        const initialOpt = cleanOpt !== undefined ? cleanOpt : null;
        const initialReflection = cleanReflection !== undefined ? cleanReflection : '';
        const initialPhoto = cleanPhoto !== undefined ? cleanPhoto : '';
        store.saveResponse({
          id: null,
          session_code: upper,
          question_id,
          student_id,
          answer_text: initialAnswer,
          initial_answer_text: baselineAnswer,
          selected_option: initialOpt,
          reflection_text: initialReflection,
          photo_data_url: initialPhoto,
          initial_photo_data_url: initialPhoto,
        });
      }

      const full = store.getFullSessionState(upper, clock());
      return projectForRole(full, 'student', student_id);
    },

    transcribeResponses(code, updates) {
      const upper = code.toUpperCase();
      const s = store.getRawSession(upper);
      if (!s) throw new SessionError(404, 'Session not found');
      const list = Array.isArray(updates) ? updates : [];
      for (const item of list) {
        if (!item || !item.response_id) continue;
        const patch = {};
        if (item.initial_photo_transcript !== undefined) {
          patch.initial_photo_transcript = String(item.initial_photo_transcript || '');
        }
        if (item.photo_transcript !== undefined) {
          patch.photo_transcript = String(item.photo_transcript || '');
        }
        if (Object.keys(patch).length > 0) {
          store.updateResponseTranscript(upper, item.response_id, patch);
        }
      }
      return store.getFullSessionState(upper, clock());
    },

    endSession(code) {
      const upper = code.toUpperCase();
      const ok = store.endSession(upper);
      if (!ok) throw new SessionError(404, 'Session not found');
      return { ok: true, code: upper };
    },
  };
}
