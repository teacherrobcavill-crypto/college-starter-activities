// Pure, isomorphic Word (.docx) & copied-text quiz/options parser (zero external dependencies)

import { parseGeminiOutput, extractBalancedJson } from './gemini-parser.mjs';

const LETTERS = ['A', 'B', 'C', 'D'];

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

/**
 * Extracts plain text lines from Word's word/document.xml content.
 * Preserves paragraph breaks (<w:p>) and explicit line breaks (<w:br/>, <w:cr/>).
 */
export function extractTextFromWordXml(xmlString) {
  const xml = String(xmlString || '');
  const paragraphs = [];
  const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let pm;
  while ((pm = pRe.exec(xml)) !== null) {
    const pBody = pm[1];
    // Extract tokens in document order: <w:t>, <w:tab/>, <w:br/>, <w:cr/>
    const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>/g;
    let line = '';
    let tm;
    while ((tm = tokenRe.exec(pBody)) !== null) {
      if (tm[1] !== undefined) {
        line += decodeXmlEntities(tm[1]);
      } else if (tm[0].startsWith('<w:tab')) {
        line += '\t';
      } else {
        line += '\n';
      }
    }
    const subLines = line.split('\n').map((s) => s.replace(/\s+/g, ' ').trim());
    for (const sl of subLines) {
      paragraphs.push(sl);
    }
  }
  return paragraphs.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function findEocdOffset(bytes) {
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      return i;
    }
  }
  return -1;
}

async function inflateStream(compressedBytes, format = 'deflate-raw') {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support built-in decompression. Please copy and paste the text instead.');
  }
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(compressedBytes);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream(format));
  return await new Response(stream).arrayBuffer();
}

async function readZipEntries(arrayBuffer, matchFn) {
  const bytes = new Uint8Array(arrayBuffer);
  const eocdOffset = findEocdOffset(bytes);
  if (eocdOffset < 0) return null;

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const totalEntries = dv.getUint16(eocdOffset + 10, true);
  const cdOffset = dv.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const out = new Map();

  let pos = cdOffset;
  for (let i = 0; i < totalEntries && pos + 46 <= bytes.length; i++) {
    if (dv.getUint32(pos, true) !== 0x02014b50) break;
    const compressionMethod = dv.getUint16(pos + 10, true);
    const compressedSize = dv.getUint32(pos + 20, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    const localHeaderOffset = dv.getUint32(pos + 42, true);
    const fileName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));

    if (matchFn(fileName)) {
      if (dv.getUint32(localHeaderOffset, true) !== 0x04034b50) {
        throw new Error('Corrupt Office ZIP archive header.');
      }
      const lhNameLen = dv.getUint16(localHeaderOffset + 26, true);
      const lhExtraLen = dv.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const slice = bytes.subarray(dataStart, dataStart + compressedSize);

      if (compressionMethod === 0) {
        out.set(fileName, decoder.decode(slice));
      } else if (compressionMethod === 8) {
        const buf = await inflateStream(slice, 'deflate-raw');
        out.set(fileName, decoder.decode(buf));
      }
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/**
 * Extracts plain text from a .docx ArrayBuffer using built-in browser DecompressionStream.
 */
export async function extractTextFromDocx(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);

  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new Error('Legacy .doc files are binary and cannot be read directly. Please Save As .docx in Word, or copy and paste the text.');
  }

  const entries = await readZipEntries(arrayBuffer, (name) => name === 'word/document.xml');
  if (!entries) {
    throw new Error('Could not read file as a Word (.docx) document. Please check the file or paste the text directly.');
  }
  const xmlText = entries.get('word/document.xml');
  if (!xmlText) {
    throw new Error('No document content found inside this .docx file.');
  }
  const text = extractTextFromWordXml(xmlText);
  if (!text) {
    throw new Error('The Word document appears to be empty.');
  }
  return text;
}

/**
 * Extracts plain text from PowerPoint (.pptx) slides.
 */
export async function extractTextFromPptx(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new Error('Legacy .ppt files are binary. Please Save As .pptx in PowerPoint, or copy and paste the slide text.');
  }
  const entries = await readZipEntries(arrayBuffer, (name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  if (!entries || entries.size === 0) {
    throw new Error('No slides found inside this PowerPoint (.pptx) file.');
  }
  const sorted = [...entries.entries()].sort((a, b) => {
    const na = Number(a[0].match(/slide(\d+)\.xml/)?.[1] || 0);
    const nb = Number(b[0].match(/slide(\d+)\.xml/)?.[1] || 0);
    return na - nb;
  });
  const slideBlocks = [];
  for (const [name, xml] of sorted) {
    const num = name.match(/slide(\d+)\.xml/)?.[1] || '?';
    const lines = [];
    const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
    let pm;
    while ((pm = pRe.exec(xml)) !== null) {
      const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
      let line = '';
      let tm;
      while ((tm = tRe.exec(pm[1])) !== null) {
        line += decodeXmlEntities(tm[1]);
      }
      const clean = line.replace(/\s+/g, ' ').trim();
      if (clean) lines.push(clean);
    }
    if (lines.length > 0) {
      slideBlocks.push(`Slide ${num}:\n${lines.join('\n')}`);
    }
  }
  return slideBlocks.join('\n\n').trim();
}

/**
 * Extracts plain text from Excel / exported Google Sheets (.xlsx).
 */
export async function extractTextFromXlsx(arrayBuffer) {
  const entries = await readZipEntries(
    arrayBuffer,
    (name) => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(name)
  );
  if (!entries || entries.size === 0) {
    throw new Error('No spreadsheet data found inside this .xlsx file.');
  }
  const sharedStrings = [];
  const ssXml = entries.get('xl/sharedStrings.xml');
  if (ssXml) {
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let sim;
    while ((sim = siRe.exec(ssXml)) !== null) {
      let val = '';
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tm;
      while ((tm = tRe.exec(sim[1])) !== null) val += decodeXmlEntities(tm[1]);
      sharedStrings.push(val.trim());
    }
  }
  const sheets = [...entries.entries()]
    .filter(([n]) => n.startsWith('xl/worksheets/'))
    .sort((a, b) => a[0].localeCompare(b[0]));

  const outRows = [];
  for (const [, xml] of sheets) {
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(xml)) !== null) {
      const cells = [];
      const cRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cm;
      while ((cm = cRe.exec(rm[1])) !== null) {
        const attrs = cm[1];
        const body = cm[2];
        const isShared = /\bt="s"/.test(attrs);
        const inlineMatch = body.match(/<is>[\s\S]*?<t\b[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/);
        const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        if (inlineMatch) {
          cells.push(decodeXmlEntities(inlineMatch[1]).trim());
        } else if (vMatch) {
          const rawVal = vMatch[1].trim();
          cells.push(isShared ? (sharedStrings[Number(rawVal)] ?? rawVal) : rawVal);
        }
      }
      const line = cells.filter(Boolean).join(' | ');
      if (line) outRows.push(line);
    }
  }
  return outRows.join('\n').trim();
}

function decodePdfLiteral(str) {
  return str
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function extractTextOpsFromPdfContent(content) {
  const chunks = [];
  const btRe = /BT\b([\s\S]*?)\bET\b/g;
  let bm;
  while ((bm = btRe.exec(content)) !== null) {
    const block = bm[1];
    const litRe = /\((?:\\.|[^\\()])*\)/g;
    let lm;
    const parts = [];
    while ((lm = litRe.exec(block)) !== null) {
      const inner = lm[0].slice(1, -1);
      const decoded = decodePdfLiteral(inner).replace(/[^\x20-\x7E\n\r\t£€–—’‘“”]/g, '');
      if (decoded.trim()) parts.push(decoded);
    }
    if (parts.length) chunks.push(parts.join(' ').replace(/\s+/g, ' ').trim());
  }
  return chunks.join('\n').trim();
}

/**
 * Best-effort zero-dependency PDF text extractor (supports uncompressed & FlateDecode text streams).
 */
export async function extractTextFromPdf(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const latin = new TextDecoder('latin1').decode(bytes);
  const extracted = [];

  const streamRe = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let sm;
  while ((sm = streamRe.exec(latin)) !== null) {
    const dict = sm[1];
    const startOffset = sm.index + sm[0].indexOf('stream') + 6 + (latin[sm.index + sm[0].indexOf('stream') + 6] === '\r' ? 2 : 1);
    const rawLen = sm[2].length;
    const streamBytes = bytes.subarray(startOffset, startOffset + rawLen);
    let textContent = '';
    if (/\/FlateDecode\b/.test(dict)) {
      try {
        const inflated = await inflateStream(streamBytes, 'deflate');
        textContent = new TextDecoder('latin1').decode(inflated);
      } catch {
        // ignore non-text or unsupported stream
      }
    } else if (!/\/Filter\b/.test(dict)) {
      textContent = sm[2];
    }
    if (textContent) {
      const txt = extractTextOpsFromPdfContent(textContent);
      if (txt) extracted.push(txt);
    }
  }

  if (extracted.length === 0) {
    const direct = extractTextOpsFromPdfContent(latin);
    if (direct) extracted.push(direct);
  }
  return extracted.join('\n\n').trim();
}

/**
 * Unified file extractor for .docx, .pptx, .xlsx, .pdf, and plain text formats.
 */
export async function extractTextFromFileBuffer(fileName, arrayBuffer) {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.docx')) {
    return { text: await extractTextFromDocx(arrayBuffer), kind: 'Word (.docx)' };
  }
  if (lower.endsWith('.pptx')) {
    return { text: await extractTextFromPptx(arrayBuffer), kind: 'PowerPoint (.pptx)' };
  }
  if (lower.endsWith('.xlsx')) {
    return { text: await extractTextFromXlsx(arrayBuffer), kind: 'Spreadsheet (.xlsx)' };
  }
  if (lower.endsWith('.pdf')) {
    const text = await extractTextFromPdf(arrayBuffer);
    return { text, kind: 'PDF (.pdf)' };
  }
  if (/\.(txt|md|csv|tsv|text)$/i.test(lower)) {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(arrayBuffer)).trim();
    return { text, kind: 'Text' };
  }
  throw new Error('Supported formats: .pptx, .docx, .pdf, .xlsx, .csv, .txt, .md (or paste text / Google Docs link directly).');
}

function stripCorrectMarkers(text) {
  let isCorrect = false;
  let cleaned = String(text || '').trim();

  // Leading markers: * , ✓ , ✔ , [x] , [✓]
  if (/^(?:\*|✓|✔|\[\s*[xX✓✔]\s*\])\s*/.test(cleaned)) {
    isCorrect = true;
    cleaned = cleaned.replace(/^(?:\*|✓|✔|\[\s*[xX✓✔]\s*\])\s*/, '').trim();
  }

  // Trailing markers: * , ✓ , ✔ , (correct) , [correct] , (answer) , [answer] , <--
  const trailingRe = /\s*(?:\*|✓|✔|\(\s*(?:correct|answer|ans)\s*\)|\[\s*(?:correct|answer|ans)\s*\]|<--+|←)\s*$/i;
  while (trailingRe.test(cleaned)) {
    isCorrect = true;
    cleaned = cleaned.replace(trailingRe, '').trim();
  }

  return { text: cleaned, isCorrect };
}

function parseOptionLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;

  // Check for leading marker before option letter, e.g. "*A) Foo" or "[x] B. Bar"
  let leadingCorrect = false;
  let work = trimmed;
  if (/^(?:\*|✓|✔|\[\s*[xX✓✔]\s*\])\s*/.test(work)) {
    leadingCorrect = true;
    work = work.replace(/^(?:\*|✓|✔|\[\s*[xX✓✔]\s*\])\s*/, '').trim();
  }

  // Lettered option: A) ..., A. ..., A: ..., (A) ..., [A] ..., A - ...
  const letterMatch = work.match(/^(?:\(([A-Da-d])\)|\[([A-Da-d])\]|([A-Da-d])[.):\-])\s+(.+)$/);
  if (letterMatch) {
    const letter = (letterMatch[1] || letterMatch[2] || letterMatch[3]).toUpperCase();
    const { text, isCorrect } = stripCorrectMarkers(letterMatch[4]);
    return {
      kind: 'letter',
      index: LETTERS.indexOf(letter),
      text,
      isCorrect: leadingCorrect || isCorrect,
    };
  }

  // Bulleted option: - ..., • ..., ○ ... (note: * alone at start could be bullet OR correct marker, handled carefully)
  const bulletMatch = trimmed.match(/^(?:[-•●○▪▫]|\[\s*[xX✓✔]?\s*\])\s+(.+)$/);
  if (bulletMatch) {
    const isCheckedBullet = /^\[\s*[xX✓✔]\s*\]/.test(trimmed);
    const { text, isCorrect } = stripCorrectMarkers(bulletMatch[1]);
    return {
      kind: 'bullet',
      index: -1,
      text,
      isCorrect: isCheckedBullet || isCorrect,
    };
  }

  return null;
}

function splitInlineOptionsLine(line) {
  // Detect lines like "A) Red   B) Blue   C) Green   D) Yellow" or "(A) Red (B) Blue (C) Green (D) Yellow"
  const hasA = /(?:^|\s)(?:\([Aa]\)|\[[Aa]\]|[Aa][).:])\s+\S/.test(line);
  const hasB = /\s(?:\([Bb]\)|\[[Bb]\]|[Bb][).:])\s+\S/.test(line);
  if (!hasA || !hasB) return [line];

  const parts = line
    .split(/(?=(?:^|\s)(?:\([A-Da-d]\)|\[[A-Da-d]\]|[A-Da-d][).:])\s+)/)
    .map((p) => p.trim())
    .filter(Boolean);

  return parts.length >= 2 ? parts : [line];
}

function parseAnswerLine(line) {
  const m = line.trim().match(/^(?:correct\s*answer|answer|correct|ans|key|solution)\s*[:=\-]\s*(.+)$/i);
  if (!m) return null;
  return m[1].trim();
}

function resolveAnswerIndex(answerValue, options) {
  if (!answerValue) return null;
  const val = answerValue.trim();

  // Single letter or "Option B" or "B) ..." or "B."
  const letterM = val.match(/^(?:option\s+)?(?:\(([A-Da-d])\)|\[([A-Da-d])\]|([A-Da-d]))(?:[.):\s]|$)/i);
  if (letterM) {
    const letter = (letterM[1] || letterM[2] || letterM[3]).toUpperCase();
    const idx = LETTERS.indexOf(letter);
    if (idx >= 0 && idx < options.length) return idx;
  }

  // Exact or substring match against option text
  const lower = val.toLowerCase();
  const exactIdx = options.findIndex((o) => o.trim().toLowerCase() === lower);
  if (exactIdx >= 0) return exactIdx;

  const partialIdx = options.findIndex((o) => o.trim() && lower.includes(o.trim().toLowerCase()));
  if (partialIdx >= 0) return partialIdx;

  return null;
}

function parseAnswerKeySection(lines) {
  const map = new Map();
  const joined = lines.join(' ');
  // Match patterns like "1. B", "1) B", "1: B", "1-B", "Q1: B"
  const pairRe = /(?:^|(?<=[\s,;]))(?:q\s*)?(\d+)\s*[.):\-]\s*(?:\(?([A-Da-d])\)?(?=[.)\s,;]|$)|([^\s,;]+))/gi;
  let m;
  while ((m = pairRe.exec(joined)) !== null) {
    const qNum = Number(m[1]);
    const ans = (m[2] || m[3] || '').trim();
    if (qNum > 0 && ans) {
      map.set(qNum, ans);
    }
  }
  return map;
}

function stripQuestionNumber(line) {
  return line
    .replace(/^(?:q(?:uestion)?\s*)?\d+\s*[.):\-]\s+/i, '')
    .trim();
}

function finalizeOptions(rawOpts) {
  const opts = rawOpts.slice(0, 4);
  while (opts.length < 4) opts.push('');
  return opts;
}

function parseBlock(blockLines, qNumber, answerKeyMap) {
  const lines = blockLines.flatMap(splitInlineOptionsLine).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  let prompt = '';
  const options = [];
  let correctOption = null;
  let modelAnswer = '';
  const plainLines = [];

  for (const line of lines) {
    const ansVal = parseAnswerLine(line);
    if (ansVal !== null) {
      if (options.length > 0) {
        const idx = resolveAnswerIndex(ansVal, options);
        if (idx !== null) correctOption = idx;
        else modelAnswer = ansVal;
      } else {
        modelAnswer = ansVal;
      }
      continue;
    }

    const opt = parseOptionLine(line);
    if (opt && (prompt || plainLines.length > 0 || options.length > 0 || opt.kind === 'letter')) {
      const targetIdx = opt.kind === 'letter' && opt.index >= 0 ? opt.index : options.length;
      if (targetIdx < 4) {
        options[targetIdx] = opt.text;
        if (opt.isCorrect) correctOption = targetIdx;
      }
      continue;
    }

    if (!prompt && options.length === 0) {
      prompt = stripQuestionNumber(line);
    } else if (options.length === 0) {
      plainLines.push(line);
    }
  }

  // Handle unlabeled 4-line options under a prompt:
  // e.g. Line 1 = Question, Lines 2-5 = 4 options
  if (options.length === 0 && prompt && plainLines.length >= 2 && plainLines.length <= 4) {
    for (let i = 0; i < plainLines.length; i++) {
      const { text, isCorrect } = stripCorrectMarkers(plainLines[i]);
      options.push(text);
      if (isCorrect) correctOption = i;
    }
  } else if (options.length === 0 && plainLines.length > 0) {
    // Multi-line open question prompt
    prompt = [prompt, ...plainLines].filter(Boolean).join(' ');
  }

  // Fill any sparse lettered slots
  for (let i = 0; i < options.length; i++) {
    if (options[i] === undefined) options[i] = '';
  }

  // Apply answer key from bottom of document if not already set
  if (options.length >= 2 && correctOption === null && answerKeyMap.has(qNumber)) {
    const keyVal = answerKeyMap.get(qNumber);
    const idx = resolveAnswerIndex(keyVal, options);
    if (idx !== null) correctOption = idx;
  }

  if (!prompt && options.filter(Boolean).length === 0) return null;

  if (options.filter(Boolean).length >= 2) {
    const finalOpts = finalizeOptions(options);
    if (correctOption === null || correctOption >= finalOpts.length) {
      correctOption = 0;
    }
    return {
      type: 'mcq',
      prompt,
      options: finalOpts,
      correctOption,
      correct_option: correctOption,
      modelAnswer,
    };
  }

  return {
    type: 'open',
    prompt,
    options: [],
    correctOption: null,
    correct_option: null,
    modelAnswer,
  };
}

/**
 * Parses copied text (or extracted Word document text) into starter activity questions
 * and/or 4 MCQ options.
 *
 * Returns:
 * - { title, questions, mode: 'questions' | 'options_only', options?, correctOption? }
 */
export function parseImportedText(rawText, fallbackTitle = 'Imported Starter') {
  const raw = String(rawText || '').trim();
  if (!raw) {
    throw new Error('No text found to import. Drop a Word (.docx) file or paste text with questions/options.');
  }

  // 1. If it looks like Gemini JSON, delegate cleanly
  if ((raw.includes('{') || raw.includes('[')) && extractBalancedJson(raw)) {
    const gem = parseGeminiOutput(raw, fallbackTitle);
    return {
      title: gem.title,
      mode: 'questions',
      questions: gem.questions.map((q) => ({
        ...q,
        options: q.type === 'mcq' ? finalizeOptions(q.options || []) : [],
        correctOption: q.type === 'mcq' ? (q.correct_option ?? 0) : null,
        correct_option: q.type === 'mcq' ? (q.correct_option ?? 0) : null,
      })),
    };
  }

  const allLines = raw.split(/\r?\n/).map((l) => l.trimEnd());

  // 2. Extract optional trailing Answer Key section
  let bodyLines = allLines;
  let answerKeyMap = new Map();
  const keyHeaderIdx = allLines.findIndex((l) =>
    /^(?:answers|answer\s*key|solutions|mark\s*scheme)\s*:?\s*$/i.test(l.trim())
  );
  if (keyHeaderIdx > 0) {
    answerKeyMap = parseAnswerKeySection(allLines.slice(keyHeaderIdx + 1));
    bodyLines = allLines.slice(0, keyHeaderIdx);
  }

  // 3. Quick check: Did the user paste ONLY 4 options (with or without A-D prefixes, plus optional Answer: X)?
  const expandedNonEmpty = bodyLines
    .flatMap(splitInlineOptionsLine)
    .map((l) => l.trim())
    .filter(Boolean);

  if (expandedNonEmpty.length >= 2 && expandedNonEmpty.length <= 5) {
    const maybeOpts = [];
    let maybeCorrect = null;
    let allLookLikeOptionsOrAns = true;

    for (const ln of expandedNonEmpty) {
      const ansVal = parseAnswerLine(ln);
      if (ansVal !== null && maybeOpts.length >= 2) {
        const idx = resolveAnswerIndex(ansVal, maybeOpts);
        if (idx !== null) maybeCorrect = idx;
        continue;
      }
      const opt = parseOptionLine(ln);
      if (opt) {
        const idx = opt.kind === 'letter' && opt.index >= 0 ? opt.index : maybeOpts.length;
        if (idx < 4) {
          maybeOpts[idx] = opt.text;
          if (opt.isCorrect) maybeCorrect = idx;
          continue;
        }
      }
      allLookLikeOptionsOrAns = false;
      break;
    }

    // Also handle 4 plain lines (no A-D prefix, no question mark on line 1)
    if (!allLookLikeOptionsOrAns && expandedNonEmpty.length === 4 && !expandedNonEmpty[0].endsWith('?')) {
      const plainOpts = [];
      let plainCorrect = null;
      for (let i = 0; i < 4; i++) {
        const { text, isCorrect } = stripCorrectMarkers(expandedNonEmpty[i]);
        plainOpts.push(text);
        if (isCorrect) plainCorrect = i;
      }
      return {
        title: fallbackTitle,
        mode: 'options_only',
        options: plainOpts,
        correctOption: plainCorrect ?? 0,
        questions: [
          {
            type: 'mcq',
            prompt: '',
            options: plainOpts,
            correctOption: plainCorrect ?? 0,
            correct_option: plainCorrect ?? 0,
            modelAnswer: '',
          },
        ],
      };
    }

    if (allLookLikeOptionsOrAns && maybeOpts.filter(Boolean).length >= 2) {
      for (let i = 0; i < maybeOpts.length; i++) {
        if (maybeOpts[i] === undefined) maybeOpts[i] = '';
      }
      const finalOpts = finalizeOptions(maybeOpts);
      const corr = maybeCorrect ?? 0;
      return {
        title: fallbackTitle,
        mode: 'options_only',
        options: finalOpts,
        correctOption: corr,
        questions: [
          {
            type: 'mcq',
            prompt: '',
            options: finalOpts,
            correctOption: corr,
            correct_option: corr,
            modelAnswer: '',
          },
        ],
      };
    }
  }

  // 4. Split bodyLines into question blocks
  // Start a new block on blank lines OR when a numbered question "1. ..." / "Q2:" appears after options
  const blocks = [];
  let current = [];

  for (const rawLine of bodyLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
      continue;
    }

    const isNumberedQ = /^(?:q(?:uestion)?\s*)?\d+\s*[.):\-]\s+\S/i.test(trimmed);
    const hasOptionsAlready = current.some((l) => parseOptionLine(l) !== null);
    if (isNumberedQ && current.length > 0 && hasOptionsAlready) {
      blocks.push(current);
      current = [trimmed];
      continue;
    }

    current.push(trimmed);
  }
  if (current.length > 0) blocks.push(current);

  // 5. Check if first block is a document title (single line, no options, followed by numbered questions)
  let title = fallbackTitle;
  if (blocks.length > 1 && blocks[0].length === 1) {
    const firstLine = blocks[0][0];
    const isExplicitTitle = /^(?:#|title\s*:)/i.test(firstLine);
    const secondStartsNumbered = /^(?:q(?:uestion)?\s*)?1\s*[.):\-]\s+/i.test(blocks[1][0]);
    if (isExplicitTitle || (secondStartsNumbered && !firstLine.endsWith('?'))) {
      title = firstLine.replace(/^#+\s*/, '').replace(/^title\s*:\s*/i, '').trim() || fallbackTitle;
      blocks.shift();
    }
  }

  const questions = [];
  for (let i = 0; i < blocks.length; i++) {
    const parsed = parseBlock(blocks[i], i + 1, answerKeyMap);
    if (parsed) questions.push(parsed);
  }

  if (questions.length === 0) {
    throw new Error('Could not find any questions or options in that text.');
  }

  return {
    title,
    mode: 'questions',
    questions,
  };
}
