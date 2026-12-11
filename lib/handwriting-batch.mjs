/**
 * Zero-dependency College Gemini Handwriting Transcription batch helpers.
 * Works in both modern browsers and Node.js 22+.
 *
 * Generates a single multi-page PDF (1 handwritten photo per page with clear
 * ID + student name banner), builds the verbatim JSON transcription prompt,
 * and parses Gemini's reply back into response transcription updates.
 */

function stripDataUrlPrefix(dataUrl) {
  const s = String(dataUrl || '');
  const idx = s.indexOf(',');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function base64ToBytes(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(clean, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function readJpegDimensions(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { width: 1000, height: 1000 };
  }
  let i = 2;
  while (i + 1 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i += 1;
      continue;
    }
    while (i < bytes.length && bytes[i] === 0xff) i += 1;
    if (i >= bytes.length) break;
    const marker = bytes[i];
    i += 1;
    // Standalone markers without length
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      continue;
    }
    if (i + 1 >= bytes.length) break;
    const segLen = (bytes[i] << 8) | bytes[i + 1];
    if (segLen < 2) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && i + 6 < bytes.length) {
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      if (width > 0 && height > 0) return { width, height };
    }
    i += segLen;
  }
  return { width: 1000, height: 1000 };
}

function pdfEscapeText(str) {
  return String(str || '')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function asciiBytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) {
    out[i] = str.charCodeAt(i) & 0x7f;
  }
  return out;
}

/**
 * Collects handwritten photo slots from a list of responses.
 * Each response with 1 photo yields 1 slot (`slot: 'single'`);
 * each response with 2 distinct photos yields 2 slots (`slot: 'initial'` and `slot: 'current'`).
 */
export function collectPhotoItems(responses, { onlyUntranscribed = false } = {}) {
  const items = [];
  let seq = 1;
  for (const r of responses || []) {
    if (r.is_hidden) continue;
    const firstPhoto = r.initial_photo_data_url || r.photo_data_url || '';
    const secondPhoto = r.photo_data_url || '';
    const hasFirst = firstPhoto.startsWith('data:image/jpeg;base64,') || firstPhoto.startsWith('data:image/jpg;base64,');
    const hasSecond =
      Boolean(firstPhoto && secondPhoto && firstPhoto !== secondPhoto) &&
      (secondPhoto.startsWith('data:image/jpeg;base64,') || secondPhoto.startsWith('data:image/jpg;base64,'));
    const studentName = String(r.student_name || 'Student').trim() || 'Student';

    if (hasFirst && hasSecond) {
      if (!onlyUntranscribed || !String(r.initial_photo_transcript || '').trim()) {
        items.push({
          id: `P${seq++}`,
          responseId: r.id,
          studentName,
          slot: 'initial',
          label: '1st Photo (Start)',
          dataUrl: firstPhoto,
        });
      }
      if (!onlyUntranscribed || !String(r.photo_transcript || '').trim()) {
        items.push({
          id: `P${seq++}`,
          responseId: r.id,
          studentName,
          slot: 'current',
          label: '2nd Photo (Updated)',
          dataUrl: secondPhoto,
        });
      }
    } else if (hasFirst) {
      const existing = String(r.photo_transcript || r.initial_photo_transcript || '').trim();
      if (!onlyUntranscribed || !existing) {
        items.push({
          id: `P${seq++}`,
          responseId: r.id,
          studentName,
          slot: 'single',
          label: 'Handwritten Photo',
          dataUrl: firstPhoto,
        });
      }
    }
  }
  return items;
}

/**
 * Splits photo items into PDF batches of at most `maxItems` (default 25) and
 * `maxBytes` (default 20 MB of decoded JPEG data), so classes up to 25 students
 * produce 1 single PDF and larger classes split cleanly into a few PDFs.
 */
export function splitPhotoBatches(items, { maxItems = 25, maxBytes = 20 * 1024 * 1024 } = {}) {
  const batches = [];
  let current = [];
  let currentBytes = 0;
  for (const item of items || []) {
    const estBytes = Math.ceil((stripDataUrlPrefix(item.dataUrl).length * 3) / 4);
    if (current.length > 0 && (current.length >= maxItems || currentBytes + estBytes > maxBytes)) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += estBytes;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Builds a valid multi-page PDF 1.4 Uint8Array containing one JPEG photo per A4 page
 * with a clear top banner showing the Photo ID, Student Name, and Draft label.
 */
export function buildPhotoBatchPdf(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('No handwritten JPEG photos available to bundle into a PDF.');
  }

  // Object numbering:
  // 1: Catalog
  // 2: Pages
  // 3: Font (Helvetica-Bold)
  // For each page idx (0..n-1):
  //   imgObj  = 4 + idx * 3
  //   contObj = 5 + idx * 3
  //   pageObj = 6 + idx * 3
  const pageWidth = 595;
  const pageHeight = 842;
  const margin = 36;
  const headerHeight = 36;
  const maxImgW = pageWidth - margin * 2;
  const maxImgH = pageHeight - margin * 2 - headerHeight;

  const chunks = [];
  let offset = 0;
  const offsets = [0]; // index 0 unused; objNum -> byte offset

  const pushBytes = (u8) => {
    chunks.push(u8);
    offset += u8.length;
  };
  const pushStr = (s) => pushBytes(asciiBytes(s));

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  const pageObjNums = items.map((_, idx) => 6 + idx * 3);

  // 1: Catalog
  offsets[1] = offset;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2: Pages
  offsets[2] = offset;
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${items.length} >>\nendobj\n`);

  // 3: Helvetica-Bold
  offsets[3] = offset;
  pushStr('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n');

  items.forEach((item, idx) => {
    const imgObj = 4 + idx * 3;
    const contObj = 5 + idx * 3;
    const pageObj = 6 + idx * 3;

    const jpegBytes = base64ToBytes(stripDataUrlPrefix(item.dataUrl));
    const { width: iw, height: ih } = readJpegDimensions(jpegBytes);
    const scale = Math.min(maxImgW / iw, maxImgH / ih);
    const drawW = Math.max(1, Math.round(iw * scale));
    const drawH = Math.max(1, Math.round(ih * scale));
    const drawX = Math.round((pageWidth - drawW) / 2);
    const drawY = Math.round(pageHeight - margin - headerHeight - drawH);

    // Image XObject
    offsets[imgObj] = offset;
    pushStr(
      `${imgObj} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
    );
    pushBytes(jpegBytes);
    pushStr('\nendstream\nendobj\n');

    // Page content stream (header banner + image)
    const banner = pdfEscapeText(`${item.id} | Student: ${item.studentName} | ${item.label}`);
    const content = [
      'BT',
      '/F1 14 Tf',
      `${margin} ${pageHeight - margin - 14} Td`,
      `(${banner}) Tj`,
      'ET',
      'q',
      `${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm`,
      '/Im0 Do',
      'Q',
      '',
    ].join('\n');
    const contentBytes = asciiBytes(content);
    offsets[contObj] = offset;
    pushStr(`${contObj} 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`);
    pushBytes(contentBytes);
    pushStr('endstream\nendobj\n');

    // Page object
    offsets[pageObj] = offset;
    pushStr(
      `${pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R >> /XObject << /Im0 ${imgObj} 0 R >> >> /Contents ${contObj} 0 R >>\nendobj\n`
    );
  });

  const totalObjs = 3 + items.length * 3;
  const xrefOffset = offset;
  pushStr(`xref\n0 ${totalObjs + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let n = 1; n <= totalObjs; n += 1) {
    pushStr(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(offset);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

/**
 * Builds a single copy-paste prompt for College Gemini to transcribe every page
 * of the attached handwritten photo PDF into structured JSON.
 *
 * When `tidyEverydayWords` is true (default), Gemini lightly tidies common everyday
 * English words and basic punctuation while strictly preserving subject-specific
 * key terminology, formulas, and factual claims untouched.
 */
export function buildHandwritingPrompt(items, { questionPrompt = '', subject = '', tidyEverydayWords = true } = {}) {
  const list = items.map((it) => `- ${it.id}: ${it.studentName} (${it.label})`).join('\n');
  const rule1 = tidyEverydayWords
    ? `1. TIDY EVERYDAY WORDS, PRESERVE KEY TERMINOLOGY — You may lightly tidy obvious handwriting slips or minor spelling errors in common everyday English words (e.g. connectives, articles, basic punctuation) so the answer reads cleanly. However, DO NOT rewrite, correct, upgrade, substitute, or invent any subject-specific key terminology${subject ? ` (especially ${subject} terms)` : ''}, technical vocabulary, formulas, or factual claims — keep all subject terminology and student ideas strictly as written.`
    : '1. STRICT VERBATIM — Preserve the student\'s exact wording, spelling, and punctuation. Do NOT correct their errors, grammar, or subject misunderstandings.';
  return [
    `I have attached a PDF containing ${items.length} page${items.length === 1 ? '' : 's'} of handwritten student work${subject ? ` for ${subject}` : ''}.`,
    questionPrompt ? `Question prompt: "${questionPrompt}"` : '',
    '',
    'Pages in the attached PDF:',
    list,
    '',
    'Please transcribe the handwritten student response on each page into clean electronic text for teacher marking.',
    'IMPORTANT RULES:',
    rule1,
    '2. UNCERTAIN OR UNREADABLE WORDS — If you are making an uncertain guess on a messy word, wrap it in brackets with a question mark like [word?]. If a word or phrase cannot be read reliably, write [illegible] in its place.',
    '3. Match each page ID (P1, P2, ...) and student name from the top banner of each page.',
    '4. Reply ONLY with a single valid JSON object (no extra commentary) in this exact format:',
    '```json',
    '{',
    '  "transcriptions": [',
    ...items.map(
      (it, idx) =>
        `    { "id": "${it.id}", "studentName": ${JSON.stringify(it.studentName)}, "text": "transcribed handwritten text here" }${idx < items.length - 1 ? ',' : ''}`
    ),
    '  ]',
    '}',
    '```',
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');
}

function cleanJsonString(str) {
  return str
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,\s*([}\]])/g, '$1')
    .trim();
}

/**
 * Parses Gemini's transcription reply (JSON or fallback `P1: ...` lines)
 * and maps each entry back to `{ responseId, slot, text, id, studentName }`.
 */
export function parseHandwritingOutput(rawText, items) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('Paste Gemini\'s transcription reply first.');
  const byId = new Map((items || []).map((it) => [it.id.toUpperCase(), it]));
  const byName = new Map((items || []).map((it) => [it.studentName.toLowerCase(), it]));

  const results = [];
  let parsedJson = null;

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fenced) candidates.push(fenced[1]);
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(text.slice(firstBrace, lastBrace + 1));
  const firstBracket = text.indexOf('[');
  const lastBracket = text.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) candidates.push(text.slice(firstBracket, lastBracket + 1));

  for (const cand of candidates) {
    try {
      parsedJson = JSON.parse(cleanJsonString(cand));
      break;
    } catch {
      // try next
    }
  }

  const entries = Array.isArray(parsedJson)
    ? parsedJson
    : Array.isArray(parsedJson?.transcriptions)
      ? parsedJson.transcriptions
      : Array.isArray(parsedJson?.items)
        ? parsedJson.items
        : null;

  if (entries) {
    for (const entry of entries) {
      const idKey = String(entry.id || entry.page || '').trim().toUpperCase();
      const nameKey = String(entry.studentName || entry.student_name || entry.name || '').trim().toLowerCase();
      const matched = byId.get(idKey) || byName.get(nameKey);
      const transcribed = String(entry.text ?? entry.transcription ?? entry.answer ?? '').trim();
      if (matched && transcribed) {
        results.push({
          id: matched.id,
          responseId: matched.responseId,
          slot: matched.slot,
          studentName: matched.studentName,
          text: transcribed,
        });
      }
    }
  } else {
    // Fallback: parse `P1: ...` / `P1 - ...` blocks
    const regex = /(?:^|\n)\s*(P\d+)\s*(?:[:\-–|]\s*(?:[^\n]*?\n)?)?([\s\S]*?)(?=(?:\n\s*P\d+\s*[:\-–|])|$)/gi;
    let m;
    while ((m = regex.exec(text)) !== null) {
      const idKey = m[1].toUpperCase();
      const matched = byId.get(idKey);
      const transcribed = String(m[2] || '').trim();
      if (matched && transcribed) {
        results.push({
          id: matched.id,
          responseId: matched.responseId,
          slot: matched.slot,
          studentName: matched.studentName,
          text: transcribed,
        });
      }
    }
  }

  if (results.length === 0) {
    throw new Error('Could not match any transcriptions (expected P1, P2... JSON from Gemini).');
  }
  return results;
}
