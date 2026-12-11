import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHandwritingPrompt,
  buildPhotoBatchPdf,
  collectPhotoItems,
  parseHandwritingOutput,
  readJpegDimensions,
  splitPhotoBatches,
} from '../lib/handwriting-batch.mjs';

// Minimal valid JPEG byte header with SOF0 (width=640, height=480) + EOI
const SAMPLE_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, // SOI
  0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0x01, 0x11, 0x00, // SOF0: 480h x 640w
  0xff, 0xd9, // EOI
]);
const SAMPLE_JPEG_URL = `data:image/jpeg;base64,${Buffer.from(SAMPLE_JPEG_BYTES).toString('base64')}`;
const SAMPLE_JPEG_URL_2 = `data:image/jpeg;base64,${Buffer.from([...SAMPLE_JPEG_BYTES, 0x00]).toString('base64')}`;

test('readJpegDimensions extracts width and height from SOF0 marker', () => {
  const dims = readJpegDimensions(SAMPLE_JPEG_BYTES);
  assert.deepEqual(dims, { width: 640, height: 480 });
});

test('collectPhotoItems handles single-photo and 1st/2nd-photo responses and respects onlyUntranscribed', () => {
  const responses = [
    {
      id: 'r1',
      student_name: 'Student A',
      initial_photo_data_url: SAMPLE_JPEG_URL,
      photo_data_url: SAMPLE_JPEG_URL,
      photo_transcript: '',
      initial_photo_transcript: '',
    },
    {
      id: 'r2',
      student_name: 'Student B',
      initial_photo_data_url: SAMPLE_JPEG_URL,
      photo_data_url: SAMPLE_JPEG_URL_2,
      initial_photo_transcript: 'Already transcribed 1st photo',
      photo_transcript: '',
    },
  ];
  const all = collectPhotoItems(responses, { onlyUntranscribed: false });
  assert.equal(all.length, 3);
  assert.equal(all[0].id, 'P1');
  assert.equal(all[0].slot, 'single');
  assert.equal(all[1].slot, 'initial');
  assert.equal(all[2].slot, 'current');

  const pending = collectPhotoItems(responses, { onlyUntranscribed: true });
  assert.equal(pending.length, 2);
  assert.equal(pending[0].responseId, 'r1');
  assert.equal(pending[1].responseId, 'r2');
  assert.equal(pending[1].slot, 'current');
});

test('buildPhotoBatchPdf generates a valid multi-page PDF 1.4 with student names and JPEG XObjects', () => {
  const items = [
    { id: 'P1', responseId: 'r1', studentName: 'Student A', slot: 'single', label: 'Handwritten Photo', dataUrl: SAMPLE_JPEG_URL },
    { id: 'P2', responseId: 'r2', studentName: 'Student B', slot: 'current', label: '2nd Photo (Updated)', dataUrl: SAMPLE_JPEG_URL_2 },
  ];
  const pdf = buildPhotoBatchPdf(items);
  assert.ok(pdf instanceof Uint8Array);
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.match(text, /\/Count 2/);
  assert.match(text, /P1 \| Student: Student A \| Handwritten Photo/);
  assert.match(text, /P2 \| Student: Student B \| 2nd Photo \\\(Updated\\\)/);
  assert.match(text, /\/Filter \/DCTDecode/);
  assert.match(text, /\/Width 640 \/Height 480/);
  assert.match(text, /%%EOF\n$/);
});

test('buildHandwritingPrompt supports tidy everyday words (preserving key terminology) by default and strict verbatim mode', () => {
  const items = [
    { id: 'P1', responseId: 'r1', studentName: 'Student A', slot: 'initial', label: '1st Photo (Start)', dataUrl: SAMPLE_JPEG_URL },
    { id: 'P2', responseId: 'r1', studentName: 'Student A', slot: 'current', label: '2nd Photo (Updated)', dataUrl: SAMPLE_JPEG_URL_2 },
  ];
  const tidyPrompt = buildHandwritingPrompt(items, { questionPrompt: 'Explain compression.', subject: 'Music Technology' });
  assert.match(tidyPrompt, /TIDY EVERYDAY WORDS, PRESERVE KEY TERMINOLOGY/);
  assert.match(tidyPrompt, /Music Technology/);
  assert.match(tidyPrompt, /\[word\?\]/);
  assert.match(tidyPrompt, /\[illegible\]/);
  assert.match(tidyPrompt, /Student A/);

  const strictPrompt = buildHandwritingPrompt(items, {
    questionPrompt: 'Explain compression.',
    subject: 'Music Technology',
    tidyEverydayWords: false,
  });
  assert.match(strictPrompt, /STRICT VERBATIM/);

  const reply = `Here is the transcription:
\`\`\`json
{
  "transcriptions": [
    { "id": "P1", "studentName": "Student A", "text": "Compresion reduces loud bits [illegible]" },
    { "id": "P2", "studentName": "Student A", "text": "Compression reduces dynamic range above the threshold." }
  ]
}
\`\`\``;
  const parsed = parseHandwritingOutput(reply, items);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].responseId, 'r1');
  assert.equal(parsed[0].slot, 'initial');
  assert.match(parsed[0].text, /\[illegible\]/);
  assert.equal(parsed[1].slot, 'current');
  assert.match(parsed[1].text, /dynamic range/);
});

test('splitPhotoBatches keeps up to 25 photos in 1 PDF and splits above 25 or byte limit', () => {
  const makeItems = (n) =>
    Array.from({ length: n }, (_, i) => ({
      id: `P${i + 1}`,
      responseId: `r${i + 1}`,
      studentName: `Student ${i + 1}`,
      slot: 'single',
      label: 'Handwritten Photo',
      dataUrl: SAMPLE_JPEG_URL,
    }));

  const b25 = splitPhotoBatches(makeItems(25), { maxItems: 25 });
  assert.equal(b25.length, 1);
  assert.equal(b25[0].length, 25);

  const b26 = splitPhotoBatches(makeItems(26), { maxItems: 25 });
  assert.equal(b26.length, 2);
  assert.equal(b26[0].length, 25);
  assert.equal(b26[1].length, 1);

  // Also splits when maxBytes would be exceeded
  const bBytes = splitPhotoBatches(makeItems(4), { maxItems: 25, maxBytes: 30 });
  assert.ok(bBytes.length >= 2);
});

