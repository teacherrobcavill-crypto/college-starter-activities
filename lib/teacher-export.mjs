/**
 * Pure, isomorphic Teacher Console export & College Gemini handwriting transcription
 * orchestration module. Tested directly in-process in Node and imported by the
 * Teacher Console browser adapter.
 */

import {
  buildResponsesCsv,
  buildResponsesHtml,
  buildResponsesPlainText,
  hasUpdatedResponse,
  sanitizeFilename,
} from './response-exporter.mjs';
import {
  buildHandwritingPrompt,
  buildPhotoBatchPdf,
  collectPhotoItems,
  parseHandwritingOutput,
  splitPhotoBatches,
} from './handwriting-batch.mjs';

export function buildExportJob({
  sessionState,
  question,
  comparisonChecked = false,
  isStretch = false,
  dateStr = '',
}) {
  if (!sessionState || !question || question.type === 'mcq') return null;
  const responses = (sessionState.responses || [])
    .filter((r) => r.question_id === question.id && !r.is_hidden)
    .sort((a, b) => String(a.student_name || '').localeCompare(String(b.student_name || '')));
  if (responses.length === 0) return { empty: true, responses: [] };

  const isDeconstruct = question.type === 'deconstruct';
  const payload = {
    activityTitle: sessionState.activity.title,
    rosterName: sessionState.roster.name,
    department: sessionState.activity.department,
    questionPrompt: question.prompt,
    answerGuide: question.answer_guide || '',
    howToAnswer: question.how_to_answer || null,
    modelAnswer: question.model_answer || question.exemplars?.excellent || '',
    responses,
    dateStr,
  };
  const comparison =
    isDeconstruct || (isStretch ? responses.some((r) => hasUpdatedResponse(r)) : Boolean(comparisonChecked));
  const suffix = isStretch ? 'stretch' : isDeconstruct ? 'deconstruct-grid' : comparison ? 'before-after' : 'responses';
  const baseName = `${sanitizeFilename(sessionState.roster.name)}-${sanitizeFilename(sessionState.activity.title)}-${suffix}`;

  return {
    empty: false,
    payload,
    comparison,
    isDeconstruct,
    baseName,
    responses,
    renderCsv: () => buildResponsesCsv(payload, { comparison, deconstruct: isDeconstruct }),
    renderWordHtml: () => buildResponsesHtml(payload, { forWord: true, comparison, deconstruct: isDeconstruct }),
    renderPrintHtml: () => buildResponsesHtml(payload, { forPrint: true, comparison, deconstruct: isDeconstruct }),
    renderGdocBundle: () => ({
      html: buildResponsesHtml(payload, { comparison, deconstruct: isDeconstruct }),
      plain: buildResponsesPlainText(payload, { comparison, deconstruct: isDeconstruct }),
    }),
  };
}

export function prepareHandwritingBatch({
  sessionState,
  question,
  responses,
  tidyEverydayWords = true,
  maxItemsPerPdf = 25,
}) {
  let items = collectPhotoItems(responses, { onlyUntranscribed: true });
  if (items.length === 0) items = collectPhotoItems(responses, { onlyUntranscribed: false });
  if (items.length === 0) return null;

  const batches = splitPhotoBatches(items, { maxItems: maxItemsPerPdf });
  const prefix = sanitizeFilename(sessionState.roster.name);
  const pdfFiles = batches.map((batch, bi) => ({
    filename:
      batches.length === 1
        ? `${prefix}-handwritten-photos.pdf`
        : `${prefix}-handwritten-photos-part-${bi + 1}-of-${batches.length}.pdf`,
    bytes: buildPhotoBatchPdf(batch),
  }));

  const prompt = buildHandwritingPrompt(items, {
    questionPrompt: question.prompt,
    subject: sessionState.activity.department,
    tidyEverydayWords,
  });

  const modeLabel = tidyEverydayWords ? 'tidy everyday words (key terminology preserved)' : 'strict verbatim';
  const pdfDesc =
    batches.length === 1
      ? `${pdfFiles[0].filename} (${items.length} photo${items.length === 1 ? '' : 's'})`
      : `${batches.length} PDF batches (${items.length} photos total, split at ${maxItemsPerPdf}/PDF)`;
  const statusMessage = `Downloaded ${pdfDesc} & copied ${modeLabel} prompt. Drag the PDF${batches.length > 1 ? 's' : ''} into Gemini, paste prompt, then paste Gemini's reply below!`;

  return { items, batches, pdfFiles, prompt, statusMessage };
}

export function mapHandwritingReplyToUpdates(rawText, items) {
  const matched = parseHandwritingOutput(rawText, items);
  const byResp = new Map();
  for (const m of matched) {
    const entry = byResp.get(m.responseId) || { response_id: m.responseId };
    if (m.slot === 'initial') {
      entry.initial_photo_transcript = m.text;
    } else if (m.slot === 'current') {
      entry.photo_transcript = m.text;
    } else {
      entry.initial_photo_transcript = m.text;
      entry.photo_transcript = m.text;
    }
    byResp.set(m.responseId, entry);
  }
  return { matchedCount: matched.length, updates: Array.from(byResp.values()) };
}
