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

async function inflateRawBytes(compressedBytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support built-in ZIP decompression. Please copy and paste the text instead.');
  }
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(compressedBytes);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream('deflate-raw'));
  return await new Response(stream).text();
}

/**
 * Extracts plain text from a .docx ArrayBuffer using built-in browser DecompressionStream.
 */
export async function extractTextFromDocx(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);

  // Detect legacy binary .doc (OLE2 compound file)
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  ) {
    throw new Error('Legacy .doc files are binary and cannot be read directly. Please Save As .docx in Word, or copy and paste the text.');
  }

  const eocdOffset = findEocdOffset(bytes);
  if (eocdOffset < 0) {
    throw new Error('Could not read file as a Word (.docx) document. Please check the file or paste the text directly.');
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const totalEntries = dv.getUint16(eocdOffset + 10, true);
  const cdOffset = dv.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');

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

    if (fileName === 'word/document.xml') {
      if (dv.getUint32(localHeaderOffset, true) !== 0x04034b50) {
        throw new Error('Corrupt Word (.docx) archive header.');
      }
      const lhNameLen = dv.getUint16(localHeaderOffset + 26, true);
      const lhExtraLen = dv.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const slice = bytes.subarray(dataStart, dataStart + compressedSize);

      let xmlText;
      if (compressionMethod === 0) {
        xmlText = decoder.decode(slice);
      } else if (compressionMethod === 8) {
        xmlText = await inflateRawBytes(slice);
      } else {
        throw new Error(`Unsupported Word (.docx) compression method (${compressionMethod}).`);
      }

      const text = extractTextFromWordXml(xmlText);
      if (!text) {
        throw new Error('The Word document appears to be empty.');
      }
      return text;
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }

  throw new Error('No document content found inside this .docx file.');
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
