// Zero-API-key College Gemini helper:
// 1) Builds a schema-aligned starter prompt & safely copies to clipboard (with HTTP/intranet fallback)
// 2) Resiliently extracts & normalises JSON from clipboard or direct Ctrl+V paste (supports both rich schema & simple [{q,a,stretch}] arrays)

export function buildGeminiPrompt({ subject, topic, level, count = 3, mix = 'balanced' }) {
  const mixInstruction =
    mix === 'mcq'
      ? `Make all ${count} questions type "mcq" (4 plausible options, 0-based "correct" index).`
      : mix === 'open'
        ? `Make all ${count} questions type "open" with a concise "modelAnswer".`
        : `Include a classroom-ready mix: at least 1 "mcq" (4 options + 0-based "correct" index), at least 1 "open" question, and 1 "directed" question for cold-calling.`;

  return `You are helping a UK FE / sixth-form college teacher create a 5-minute lesson starter activity.
Subject: ${subject}
Level: ${level}
Topic: "${topic}"

Generate ${count} starter questions PLUS 1 optional discreet "stretch" question for more-able learners.
${mixInstruction}

Return ONLY valid JSON inside a single \`\`\`json code block with no commentary before or after:
\`\`\`json
{
  "title": "${topic} — Quick Recall",
  "questions": [
    { "type": "mcq", "prompt": "Clear short question for a 1024x768 board", "options": ["Option A", "Option B", "Option C", "Option D"], "correct": 1, "modelAnswer": "Why B is correct" },
    { "type": "open", "prompt": "One-sentence open prompt", "modelAnswer": "Key points expected" },
    { "type": "directed", "prompt": "Focused prompt for an individual student", "modelAnswer": "Expected point" },
    { "type": "stretch", "prompt": "Higher-order extension challenge", "modelAnswer": "Deep explanation" }
  ]
}
\`\`\``;
}

export async function copyToClipboardSafe(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to execCommand
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export async function launchGemini(opts, openWindow = true) {
  const prompt = buildGeminiPrompt(opts);
  const copied = await copyToClipboardSafe(prompt);
  let popupOpened = false;
  if (openWindow) {
    const a = document.createElement('a');
    a.href = 'https://gemini.google.com/app';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    popupOpened = true;
  }
  return { prompt, copied, popupOpened };
}

function cleanJsonText(str) {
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

function extractBalancedJson(raw) {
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
    const type = ['mcq', 'open', 'directed', 'stretch'].includes(rawType)
      ? rawType
      : opts.length >= 2
        ? 'mcq'
        : 'open';

    let correct_option = null;
    if (type === 'mcq') {
      const cIdx = Number(item.correct ?? item.correct_option ?? item.correctOption ?? 0);
      correct_option = Number.isInteger(cIdx) && cIdx >= 0 && cIdx < opts.length ? cIdx : 0;
    }

    normalized.push({
      type,
      prompt,
      options: type === 'mcq' ? (opts.length >= 2 ? opts : ['Option A', 'Option B', 'Option C', 'Option D']) : [],
      correct_option,
      modelAnswer: String(item.modelAnswer || item.a || item.answer || '').trim(),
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

export async function importFromClipboard(fallbackTopic) {
  if (!navigator.clipboard || !navigator.clipboard.readText) {
    throw new Error('Browser blocked clipboard read — click the paste box and press Ctrl+V / Cmd+V instead.');
  }
  const raw = await navigator.clipboard.readText();
  return parseGeminiOutput(raw, fallbackTopic);
}
