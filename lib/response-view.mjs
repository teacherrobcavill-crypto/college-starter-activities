/**
 * Pure, zero-DOM, isomorphic Student Response presentation & Handwriting Transcription
 * resolution module. Single source of truth for Board, Student, Teacher Console,
 * Response Exporter, and Handwriting Batch callers.
 */

export const PHOTO_SENTINEL = '[Handwritten work photo]';

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function cleanResponseText(val) {
  const s = String(val ?? '').trim();
  return s === PHOTO_SENTINEL ? '' : s;
}

export function resolvePhotoSlots(r) {
  const firstPhoto = String(r?.initial_photo_data_url || r?.photo_data_url || '');
  const currentPhoto = String(r?.photo_data_url || '');
  const hasTwoPhotos = Boolean(firstPhoto && currentPhoto && firstPhoto !== currentPhoto);
  return {
    firstPhoto,
    secondPhoto: hasTwoPhotos ? currentPhoto : '',
    currentPhoto,
    hasFirstPhoto: Boolean(firstPhoto),
    hasTwoPhotos,
  };
}

export function hasUpdatedPhoto(r) {
  return resolvePhotoSlots(r).hasTwoPhotos;
}

export function hasUpdatedResponse(r) {
  if (!r) return false;
  if (hasUpdatedPhoto(r)) return true;
  if (r.initial_answer_text == null) return false;
  return String(r.initial_answer_text).trim() !== String(r.answer_text ?? '').trim();
}

/**
 * Word-level LCS diff returning HTML strings with <del> (removed) and <ins> (added/improved).
 */
export function renderWordDiffHtml(v1, v2) {
  const aText = String(v1 ?? '');
  const bText = String(v2 ?? '');
  if (!aText.trim() || !bText.trim() || aText.trim() === bText.trim()) {
    return { beforeHtml: escapeHtml(aText), afterHtml: escapeHtml(bText) };
  }

  const tokenize = (s) => s.split(/(\s+)/).filter((t) => t.length > 0);
  const aTokens = tokenize(aText);
  const bTokens = tokenize(bText);

  if (aTokens.length * bTokens.length > 120000) {
    return { beforeHtml: escapeHtml(aText), afterHtml: escapeHtml(bText) };
  }

  const m = aTokens.length;
  const n = bTokens.length;
  const norm = (t) => (/^\s+$/.test(t) ? ' ' : t.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '') || t.toLowerCase());
  const aNorm = aTokens.map(norm);
  const bNorm = bTokens.map(norm);

  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (aNorm[i] === bNorm[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }

  const aKeep = new Uint8Array(m);
  const bKeep = new Uint8Array(n);
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (aNorm[i] === bNorm[j]) {
      aKeep[i] = 1;
      bKeep[j] = 1;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }

  const renderSide = (tokens, keep, tag, style) => {
    let out = '';
    let idx = 0;
    while (idx < tokens.length) {
      if (keep[idx] || /^\s+$/.test(tokens[idx])) {
        out += escapeHtml(tokens[idx]);
        idx++;
      } else {
        let chunk = '';
        while (idx < tokens.length && !keep[idx]) {
          chunk += tokens[idx];
          idx++;
        }
        const trimmed = chunk.trim();
        if (!trimmed) {
          out += escapeHtml(chunk);
        } else {
          const lead = chunk.match(/^\s*/)[0];
          const trail = chunk.match(/\s*$/)[0];
          out += `${escapeHtml(lead)}<${tag} style="${style}">${escapeHtml(trimmed)}</${tag}>${escapeHtml(trail)}`;
        }
      }
    }
    return out;
  };

  return {
    beforeHtml: renderSide(
      aTokens,
      aKeep,
      'del',
      'background:#fee2e2;color:#991b1b;text-decoration:line-through;padding:0 2px;border-radius:3px;'
    ),
    afterHtml: renderSide(
      bTokens,
      bKeep,
      'ins',
      'background:#bbf7d0;color:#14532d;text-decoration:none;font-weight:700;padding:0 2px;border-radius:3px;'
    ),
  };
}

function resolveFirstOpenText(r) {
  const typed = cleanResponseText(r.initial_answer_text ?? r.answer_text ?? '');
  const transcript = String(r.initial_photo_transcript || r.photo_transcript || '').trim();
  if (typed && transcript && typed !== transcript) return { text: `${typed}\n\n${transcript}`, fromPhoto: true };
  if (transcript) return { text: transcript, fromPhoto: true };
  return { text: typed, fromPhoto: false };
}

function resolveSecondOpenText(r) {
  const typed = cleanResponseText(r.answer_text ?? '');
  const transcript = String(r.photo_transcript || r.initial_photo_transcript || '').trim();
  if (typed && transcript && typed !== transcript) return { text: `${typed}\n\n${transcript}`, fromPhoto: true };
  if (transcript) return { text: transcript, fromPhoto: true };
  return { text: typed, fromPhoto: false };
}

function resolveDeconstructRewrite(r) {
  const originalSample = cleanResponseText(r.initial_answer_text ?? '');
  const typed = cleanResponseText(r.answer_text ?? '');
  const transcript = String(r.photo_transcript || r.initial_photo_transcript || '').trim();
  const typedIsUneditedSample = Boolean(originalSample && typed && typed === originalSample);
  if (transcript) {
    if (typed && !typedIsUneditedSample && typed !== transcript) {
      return { text: `${typed}\n\n${transcript}`, fromPhoto: true };
    }
    return { text: transcript, fromPhoto: true };
  }
  return { text: typed, fromPhoto: false };
}

/**
 * Resolves any student response into a normalised view model for Board, Teacher Console,
 * Student view, and Export builders.
 */
export function resolveResponseView(r, { deconstruct = false } = {}) {
  const photos = resolvePhotoSlots(r);
  const updated = hasUpdatedResponse(r);
  const reflection = String(r?.reflection_text || '').trim();

  const col1 = deconstruct
    ? { text: cleanResponseText(r?.initial_answer_text ?? ''), fromPhoto: false }
    : resolveFirstOpenText(r || {});
  const col2 = deconstruct ? resolveDeconstructRewrite(r || {}) : resolveSecondOpenText(r || {});

  const textUpdated = Boolean(col1.text.trim() && col2.text.trim() && col1.text.trim() !== col2.text.trim());
  const diff = textUpdated
    ? renderWordDiffHtml(col1.text, col2.text)
    : { beforeHtml: escapeHtml(col1.text), afterHtml: deconstruct ? escapeHtml(col2.text) : '' };

  const col1Photos = deconstruct ? [] : photos.firstPhoto ? [photos.firstPhoto] : [];
  const col2Photos = deconstruct
    ? [photos.firstPhoto, photos.secondPhoto].filter((p, idx, arr) => Boolean(p) && arr.indexOf(p) === idx)
    : photos.secondPhoto
      ? [photos.secondPhoto]
      : [];

  // Board display projection (prefers typed text + transcript fallback)
  const rawTyped = cleanResponseText(r?.answer_text ?? '');
  const latestTranscript = String(r?.photo_transcript || r?.initial_photo_transcript || '').trim();
  const boardText = deconstruct ? col2.text : rawTyped || latestTranscript;
  const boardExtraTranscript =
    !deconstruct && rawTyped && latestTranscript && rawTyped !== latestTranscript ? latestTranscript : '';

  return {
    col1Text: col1.text,
    col1FromPhoto: col1.fromPhoto,
    col1Photos,
    col2Text: col2.text,
    col2FromPhoto: col2.fromPhoto,
    col2Photos,
    textUpdated,
    diff,
    isUpdated: updated,
    firstPhoto: photos.firstPhoto,
    secondPhoto: photos.secondPhoto,
    hasTwoPhotos: photos.hasTwoPhotos,
    reflection,
    boardText,
    boardExtraTranscript,
    boardPhoto: photos.currentPhoto || photos.firstPhoto,
  };
}
