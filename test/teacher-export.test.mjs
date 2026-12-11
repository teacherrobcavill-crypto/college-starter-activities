import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExportJob,
  mapHandwritingReplyToUpdates,
  prepareHandwritingBatch,
} from '../lib/teacher-export.mjs';

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x64, 0x00, 0x64, 0x03, 0x01, 0x11, 0x00, 0xff, 0xd9]);
const JPEG_URL = `data:image/jpeg;base64,${Buffer.from(JPEG_BYTES).toString('base64')}`;

test('buildExportJob forces Deconstruct grid mode and sorts visible student responses alphabetically', () => {
  const sessionState = {
    activity: { title: 'Compression Starter', department: 'Music Tech' },
    roster: { name: 'Year 12' },
    responses: [
      { id: 'r1', question_id: 'q1', student_name: 'Zara', initial_answer_text: 'Old', answer_text: 'New', is_hidden: false },
      { id: 'r2', question_id: 'q1', student_name: 'Alex', initial_answer_text: 'Old', answer_text: 'Better', is_hidden: false },
      { id: 'r3', question_id: 'q1', student_name: 'Muted', initial_answer_text: 'Old', answer_text: 'Bad', is_hidden: true },
    ],
  };
  const question = {
    id: 'q1',
    type: 'deconstruct',
    prompt: 'Explain attack.',
    exemplars: { excellent: 'Full marks answer.' },
  };
  const job = buildExportJob({ sessionState, question, comparisonChecked: false, dateStr: '11 Dec 2026' });
  assert.equal(job.empty, false);
  assert.equal(job.isDeconstruct, true);
  assert.equal(job.comparison, true);
  assert.deepEqual(job.responses.map((r) => r.student_name), ['Alex', 'Zara']);
  assert.match(job.baseName, /deconstruct-grid$/);
  assert.match(job.renderCsv(), /Original Sample Answer,Student Rewritten Answer/);
});

test('prepareHandwritingBatch and mapHandwritingReplyToUpdates orchestrate PDF batching and slot mapping', () => {
  const sessionState = {
    activity: { title: 'Starter', department: 'Biology' },
    roster: { name: 'Bio Y12' },
  };
  const question = { id: 'q1', prompt: 'Explain mitosis.' };
  const responses = [
    { id: 'r1', student_name: 'Alex', initial_photo_data_url: JPEG_URL, photo_data_url: JPEG_URL, photo_transcript: '' },
  ];
  const prepared = prepareHandwritingBatch({ sessionState, question, responses, tidyEverydayWords: true });
  assert.equal(prepared.pdfFiles.length, 1);
  assert.equal(prepared.pdfFiles[0].filename, 'bio-y12-handwritten-photos.pdf');
  assert.match(prepared.prompt, /TIDY EVERYDAY WORDS/);

  const mapped = mapHandwritingReplyToUpdates(
    '```json\n{"transcriptions":[{"id":"P1","studentName":"Alex","text":"Mitosis divides the nucleus."}]}\n```',
    prepared.items
  );
  assert.equal(mapped.matchedCount, 1);
  assert.deepEqual(mapped.updates, [
    {
      response_id: 'r1',
      initial_photo_transcript: 'Mitosis divides the nucleus.',
      photo_transcript: 'Mitosis divides the nucleus.',
    },
  ]);
});
