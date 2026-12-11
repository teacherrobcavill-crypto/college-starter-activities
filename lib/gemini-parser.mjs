// Pure, isomorphic Gemini prompt builder & JSON parser (zero DOM/Node dependencies)

export function buildGeminiPrompt({
  subject,
  topic,
  level,
  count = 3,
  mix = 'balanced',
  questionTypes = [],
  sourceText = '',
  sourceName = '',
}) {
  const n = Math.max(1, Number(count) || 3);
  const rawList = Array.from({ length: n }, (_, i) => {
    const t = questionTypes[i];
    return t === 'open' || t === 'deconstruct' || t === 'stretch' ? t : 'mcq';
  });
  const mainList = rawList.filter((t) => t !== 'stretch');
  const stretchList = rawList.filter((t) => t === 'stretch');
  const orderedList = [...mainList, ...stretchList];

  const openGuidanceNote =
    `For EVERY "open", "directed", "stretch", and "deconstruct" question, include:\n` +
    `- "howToAnswer": a structured scaffolding object with:\n` +
    `  * "successCriteria": 2–3 concise criteria a strong ${level} answer must meet.\n` +
    `  * "steps": 3 ordered worked-example steps ({ "label", "text", "keywords": [...] }) that combine into a full-marks answer.\n` +
    `  * "comparison": { "enabled": true, "type": "strong-vs-weak" (or "spot-the-error"), "altResponse": "contrasting weak/flawed answer", "annotations": [{ "target": "alt"|"model", "quote": "exact substring", "critique": "brief explanation", "status": "met"|"missed"|"error", "criterionIndex": 0 }] }.\n` +
    `- "answerGuide": brief summary note referring to relevant ${level} texts/resources.\n` +
    `- "modelAnswer": an appropriate full model answer at ${level} standard.\n` +
    `- "exemplars" (for "open" and "deconstruct"): { "poor", "good", "excellent" }.`;

  const hasDeconstruct = orderedList.includes('deconstruct');
  const deconstructNote = hasDeconstruct
    ? `\nFor EVERY "deconstruct" question, include "howToAnswer", "answerGuide", AND an "exemplars" object with THREE graded answers:\n` +
      `- "poor": an answer with obvious errors, misconceptions, and misunderstandings that students can spot and fix.\n` +
      `- "good": a mostly accurate answer that still contains a few identifiable errors or omissions most students can spot.\n` +
      `- "excellent": a full-marks A-Level exam standard answer in ${subject}.`
    : '';

  const mixInstruction =
    mix === 'custom'
      ? `Follow this exact question type order for the ${n} questions (all "stretch" questions MUST be placed AFTER any "mcq", "open", and "deconstruct" questions): ${orderedList
          .map((t, i) =>
            t === 'stretch'
              ? `Q${i + 1}: "stretch" (higher-order extension challenge with "modelAnswer" and "howToAnswer")`
              : t === 'deconstruct'
                ? `Q${i + 1}: "deconstruct" (with "howToAnswer", "answerGuide", AND "exemplars": { "poor", "good", "excellent" })`
                : t === 'open'
                  ? `Q${i + 1}: "open" (with "howToAnswer", "answerGuide", "modelAnswer", AND "exemplars": { "poor", "good", "excellent" })`
                  : `Q${i + 1}: "mcq" (4 plausible options, 0-based "correct" index)`
          )
          .join('; ')}.`
      : mix === 'mcq'
        ? `Make all ${n} questions type "mcq" (4 plausible options, 0-based "correct" index).`
        : mix === 'open'
          ? `Make all ${n} questions type "open" with "howToAnswer", "answerGuide", "modelAnswer", AND "exemplars": { "poor", "good", "excellent" }.`
          : n === 1
            ? `Make the 1 starter question type "mcq" (4 plausible options, 0-based "correct" index) or "open".`
            : `Include a classroom-ready mix: at least 1 "mcq" (4 options + 0-based "correct" index), at least 1 "open" question, and 1 "directed" question for cold-calling.`;

  const cleanSource = String(sourceText || '').trim().slice(0, 14000);
  const effectiveTopic = String(topic || '').trim() || sourceName || 'Attached Lesson Material';
  const sourceBlock = cleanSource
    ? `\nSource material${sourceName ? ` (${sourceName})` : ''}:\n"""\n${cleanSource}\n"""\n`
    : '';

  const countLine =
    mix === 'custom'
      ? stretchList.length > 0
        ? `Generate ${n} questions (${mainList.length} starter + ${stretchList.length} "stretch" extension${stretchList.length === 1 ? '' : 's'}). Place all "stretch" questions AFTER all "mcq", "open", and "deconstruct" questions.`
        : `Generate ${n} starter questions.`
      : `Generate ${n} starter questions PLUS 1 optional discreet "stretch" question for more-able learners.`;

  const deconstructExample = hasDeconstruct
    ? `\n    { "type": "deconstruct", "prompt": "Exam-style question for students to deconstruct and rewrite", "answerGuide": "Key knowledge and resources.", "howToAnswer": { "successCriteria": ["Criterion 1", "Criterion 2"], "steps": [{ "label": "Identify", "text": "Step 1 sentence.", "keywords": ["term1"] }, { "label": "Explain", "text": "Step 2 sentence.", "keywords": ["term2"] }], "comparison": { "enabled": true, "type": "strong-vs-weak", "altResponse": "Weak sample answer.", "annotations": [{ "target": "alt", "quote": "Weak sample", "critique": "Lacks technical precision.", "status": "missed", "criterionIndex": 0 }] } }, "exemplars": { "poor": "Answer with obvious errors and misunderstandings.", "good": "Mostly accurate answer with some identifiable errors/omissions.", "excellent": "Full-marks A-Level standard answer." } },`
    : '';

  return `You are helping a UK FE / sixth-form college teacher create a 5-minute lesson starter activity.
Subject: ${subject}
Level: ${level}
Topic: "${effectiveTopic}"
${sourceBlock}
${countLine}
${mixInstruction}
${openGuidanceNote}${deconstructNote}

Return ONLY valid JSON inside a single \`\`\`json code block with no commentary before or after:
\`\`\`json
{
  "title": "${effectiveTopic} — Quick Recall",
  "questions": [
    { "type": "mcq", "prompt": "Clear short question for a 1024x768 board", "options": ["Option A", "Option B", "Option C", "Option D"], "correct": 1, "modelAnswer": "Why B is correct" },
    { "type": "open", "prompt": "One-sentence open prompt", "answerGuide": "Key knowledge and resources.", "howToAnswer": { "successCriteria": ["Names key concept", "Links to context"], "steps": [{ "label": "Identify", "text": "Opening step.", "keywords": ["concept"] }, { "label": "Explain Mechanism", "text": "Mechanism step.", "keywords": ["process"] }, { "label": "Link to Context", "text": "Context step.", "keywords": ["outcome"] }], "comparison": { "enabled": true, "type": "strong-vs-weak", "altResponse": "Vague answer missing mechanism.", "annotations": [{ "target": "alt", "quote": "Vague answer", "critique": "Does not explain the mechanism.", "status": "missed", "criterionIndex": 1 }] } }, "modelAnswer": "Full A-Level standard model answer.", "exemplars": { "poor": "Answer with obvious errors and misunderstandings.", "good": "Mostly accurate answer with some identifiable errors/omissions.", "excellent": "Full-marks A-Level standard answer." } },${deconstructExample}
    { "type": "stretch", "prompt": "Higher-order extension challenge", "modelAnswer": "Deep explanation" }
  ]
}
\`\`\``;
}

export function cleanJsonText(str) {
  return str
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,\s*([}\]])/g, '$1')
    .trim();
}

function tryParseCandidate(text) {
  try {
    return JSON.parse(cleanJsonText(text));
  } catch {
    return null;
  }
}

export function extractBalancedJson(raw) {
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fenceRe.exec(raw)) !== null) {
    const parsed = tryParseCandidate(m[1]);
    if (parsed) return parsed;
  }

  const direct = tryParseCandidate(raw);
  if (direct) return direct;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '{' && ch !== '[') continue;
    const close = ch === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let escape = false;
    for (let j = i; j < raw.length; j++) {
      const c = raw[j];
      if (escape) { escape = false; continue; }
      if (c === '\\' && inStr) { escape = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === ch) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) {
          const parsed = tryParseCandidate(raw.slice(i, j + 1));
          if (parsed) return parsed;
          break;
        }
      }
    }
  }
  return null;
}

export function parseGeminiOutput(raw, fallbackTopic = 'Gemini Starter') {
  const parsed = extractBalancedJson(String(raw || ''));
  if (!parsed) {
    throw new Error('No valid JSON found. Copy Gemini’s JSON code block and paste it again.');
  }

  const title =
    !Array.isArray(parsed) && typeof parsed.title === 'string' && parsed.title.trim()
      ? parsed.title.trim()
      : `${fallbackTopic} Starter`;

  const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed.questions) ? parsed.questions : [];
  if (items.length === 0) throw new Error('JSON parsed, but no questions were found.');

  const normalized = [];
  const extraStretches = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const prompt = String(item.prompt || item.q || item.question || '').trim();
    if (!prompt) continue;

    const rawType = String(item.type || '').toLowerCase();
    const opts = Array.isArray(item.options) ? item.options.map((o) => String(o).trim()).filter(Boolean) : [];
    const rawEx = item.exemplars && typeof item.exemplars === 'object' ? item.exemplars : {};
    const exemplars = {
      poor: String(rawEx.poor || item.poorAnswer || item.poor || '').trim(),
      good: String(rawEx.good || item.goodAnswer || item.good || '').trim(),
      excellent: String(rawEx.excellent || item.excellentAnswer || item.excellent || '').trim(),
    };
    const hasExemplars = Boolean(exemplars.poor || exemplars.good || exemplars.excellent);
    const type = ['mcq', 'open', 'directed', 'stretch', 'deconstruct'].includes(rawType)
      ? rawType
      : hasExemplars
        ? 'deconstruct'
        : opts.length >= 2
          ? 'mcq'
          : 'open';

    let correct_option = null;
    if (type === 'mcq') {
      const cIdx = Number(item.correct ?? item.correct_option ?? item.correctOption ?? 0);
      correct_option = Number.isInteger(cIdx) && cIdx >= 0 && cIdx < opts.length ? cIdx : 0;
    }

    const rawHta =
      item.howToAnswer && typeof item.howToAnswer === 'object'
        ? item.howToAnswer
        : item.how_to_answer && typeof item.how_to_answer === 'object'
          ? item.how_to_answer
          : null;

    let how_to_answer = null;
    if (rawHta && type !== 'mcq') {
      const successCriteria = Array.isArray(rawHta.successCriteria)
        ? rawHta.successCriteria.map((s) => String(s || '').trim()).filter(Boolean)
        : [];
      const steps = Array.isArray(rawHta.steps)
        ? rawHta.steps
            .map((s) => {
              if (!s || typeof s !== 'object') return null;
              const label = String(s.label || '').trim();
              const text = String(s.text || '').trim();
              const keywords = Array.isArray(s.keywords)
                ? s.keywords.map((k) => String(k || '').trim()).filter(Boolean)
                : typeof s.keywords === 'string'
                  ? s.keywords.split(',').map((k) => k.trim()).filter(Boolean)
                  : [];
              if (!label && !text && keywords.length === 0) return null;
              return { label, text, keywords };
            })
            .filter(Boolean)
        : [];
      const rawComp = rawHta.comparison && typeof rawHta.comparison === 'object' ? rawHta.comparison : {};
      const altResponse = String(rawComp.altResponse || '').trim();
      const compType = rawComp.type === 'spot-the-error' ? 'spot-the-error' : 'strong-vs-weak';
      const annotations = Array.isArray(rawComp.annotations)
        ? rawComp.annotations
            .map((a) => {
              if (!a || typeof a !== 'object') return null;
              const quote = String(a.quote || '').trim();
              const critique = String(a.critique || '').trim();
              if (!quote && !critique) return null;
              const target = a.target === 'model' ? 'model' : 'alt';
              const status = ['met', 'missed', 'error'].includes(a.status)
                ? a.status
                : target === 'model'
                  ? 'met'
                  : compType === 'spot-the-error'
                    ? 'error'
                    : 'missed';
              const criterionIndex =
                Number.isInteger(a.criterionIndex) && a.criterionIndex >= 0 ? a.criterionIndex : null;
              return { target, quote, critique, status, criterionIndex };
            })
            .filter(Boolean)
        : [];
      const enabled = Boolean(rawComp.enabled && altResponse);
      if (successCriteria.length > 0 || steps.length > 0 || enabled) {
        how_to_answer = {
          successCriteria,
          steps,
          comparison: { enabled, type: compType, altResponse, annotations },
        };
      }
    }

    const answer_guide = String(
      item.answerGuide ||
        item.answer_guide ||
        item.guidance ||
        (typeof item.howToAnswer === 'string' ? item.howToAnswer : '') ||
        (typeof item.how_to_answer === 'string' ? item.how_to_answer : '') ||
        ''
    ).trim();
    const stepsFallbackModel =
      how_to_answer && how_to_answer.steps.length > 0
        ? how_to_answer.steps.map((s) => s.text).filter(Boolean).join(' ')
        : '';
    const model_answer = String(
      item.modelAnswer || item.model_answer || item.a || item.answer || exemplars.excellent || stepsFallbackModel || ''
    ).trim();

    normalized.push({
      type,
      prompt,
      options: type === 'mcq' ? (opts.length >= 2 ? opts : ['Option A', 'Option B', 'Option C', 'Option D']) : [],
      correct_option,
      answer_guide,
      how_to_answer,
      howToAnswer: how_to_answer,
      model_answer,
      modelAnswer: model_answer,
      exemplars: type === 'deconstruct' || type === 'open' ? exemplars : { poor: '', good: '', excellent: '' },
    });

    if (typeof item.stretch === 'string' && item.stretch.trim() && type !== 'stretch') {
      extraStretches.push(item.stretch.trim());
    }
  }

  if (extraStretches.length > 0 && !normalized.some((q) => q.type === 'stretch')) {
    normalized.push({
      type: 'stretch',
      prompt: extraStretches[0],
      options: [],
      correct_option: null,
      modelAnswer: '',
    });
  }

  if (normalized.length === 0) throw new Error('No usable question prompts found in the JSON.');
  return { title, questions: normalized };
}
