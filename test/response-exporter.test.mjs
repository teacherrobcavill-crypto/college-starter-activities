import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildResponsesCsv,
  buildResponsesHtml,
  buildResponsesPlainText,
  sanitizeFilename,
} from '../lib/response-exporter.mjs';

const samplePayload = {
  activityTitle: 'Early Multitrack vs DAW',
  rosterName: 'Pool C',
  department: 'Music Tech',
  questionPrompt: 'Compare 1960s multitrack tape with modern DAW workflows.',
  answerGuide: 'Cover track counts, bouncing, and non-destructive editing.',
  modelAnswer: 'Early 4-track tape required destructive track bouncing, whereas DAWs offer unlimited non-destructive tracks.',
  dateStr: '10 Dec 2026',
  responses: [
    {
      student_name: 'Alex Morgan',
      answer_text: 'Tape had 4 tracks, so engineers bounced tracks; DAWs have "unlimited" tracks.',
      is_highlighted: true,
      updated_at: '2026-12-10 09:05:00',
    },
    {
      student_name: 'Sam Taylor',
      answer_text: 'Editing tape required a razor blade.\nDAWs allow instant undo.',
      is_highlighted: false,
      updated_at: '2026-12-10 09:06:00',
    },
  ],
};

test('buildResponsesCsv escapes quotes, commas, and newlines with UTF-8 BOM', () => {
  const csv = buildResponsesCsv(samplePayload);
  assert.ok(csv.startsWith('\uFEFFStudent Name,Written Response,'));
  assert.match(csv, /Alex Morgan,"Tape had 4 tracks, so engineers bounced tracks; DAWs have ""unlimited"" tracks\.",Yes/);
  assert.match(csv, /Sam Taylor,"Editing tape required a razor blade\.\nDAWs allow instant undo\.",No/);
});

test('buildResponsesHtml formats Word and print-ready PDF documents with student names and reference notes', () => {
  const wordHtml = buildResponsesHtml(samplePayload, { forWord: true });
  assert.match(wordHtml, /urn:schemas-microsoft-com:office:word/);
  assert.match(wordHtml, /1\. Alex Morgan/);
  assert.match(wordHtml, /2\. Sam Taylor/);
  assert.match(wordHtml, /How to Answer/);
  assert.match(wordHtml, /Model Answer \(A-Level Standard\)/);

  const pdfHtml = buildResponsesHtml(samplePayload, { forPrint: true });
  assert.match(pdfHtml, /Save as PDF \/ Print/);
  assert.match(pdfHtml, /@media print/);
});

test('buildResponsesPlainText and sanitizeFilename produce clean output', () => {
  const txt = buildResponsesPlainText(samplePayload);
  assert.match(txt, /Alex Morgan ★/);
  assert.match(txt, /Sam Taylor/);
  assert.equal(sanitizeFilename('Pool C — Music Tech!'), 'pool-c-music-tech');
});

test('comparison mode formats 1st and 2nd responses side by side with word diff and reflection in HTML and CSV', () => {
  const payload = {
    ...samplePayload,
    responses: [
      {
        student_name: 'Alex Morgan',
        initial_answer_text: 'Tape had fewer tracks.',
        answer_text: '1960s 4-track tape had fewer tracks and required destructive bouncing.',
        reflection_text: 'I learnt about destructive track bouncing and non-destructive DAW editing.',
        is_highlighted: false,
        updated_at: '2026-12-10 09:50:00',
      },
    ],
  };
  const html = buildResponsesHtml(payload, { comparison: true });
  assert.match(html, /1st Response \(Start of Lesson\)/);
  assert.match(html, /2nd Response \(End of Lesson/);
  assert.match(html, /<ins /);
  assert.match(html, /destructive bouncing/);
  assert.match(html, /What I Learnt During the Lesson/);
  assert.match(html, /non-destructive DAW editing/);

  const csv = buildResponsesCsv(payload, { comparison: true });
  assert.match(csv, /1st Response \(Start of Lesson\),2nd Response \(End of Lesson\),What I Learnt During the Lesson,Updated/);
  assert.match(csv, /I learnt about destructive track bouncing/);
});

test('deconstruct mode exports Original Sample vs Student Rewritten Answer grid with reflection', () => {
  const payload = {
    activityTitle: 'Compression Deconstruct',
    rosterName: 'A-Level Music Tech',
    department: 'Music Technology',
    questionPrompt: 'Explain how attack time affects a snare transient.',
    answerGuide: 'Discuss transient preservation and fast vs slow attack times.',
    modelAnswer: 'A slower attack lets the transient through before gain reduction engages.',
    dateStr: '11 Dec 2026',
    responses: [
      {
        student_name: 'Student A',
        initial_answer_text: 'Attack makes the snare louder.',
        answer_text: 'Fast attack attenuates the snare transient, while slow attack preserves punch.',
        reflection_text: 'Fixed the misconception that attack boosts volume.',
      },
    ],
  };
  const html = buildResponsesHtml(payload, { comparison: true, deconstruct: true });
  assert.match(html, /Original Sample Answer/);
  assert.match(html, /Student Rewritten Answer/);
  assert.match(html, /What I Fixed \/ Improved/);
  assert.match(html, /<ins /);
  assert.match(html, /<del /);
  assert.match(html, /Fixed the misconception/);
});

test('handwriting photo transcriptions appear above photos with diffing in HTML and cleanly in CSV', () => {
  const payload = {
    activityTitle: 'Compression Starter',
    rosterName: 'A-Level Music Tech',
    department: 'Music Technology',
    questionPrompt: 'Explain dynamic range compression.',
    dateStr: '11 Dec 2026',
    responses: [
      {
        student_name: 'Student A',
        answer_text: '[Handwritten work photo]',
        initial_answer_text: '[Handwritten work photo]',
        initial_photo_data_url: 'data:image/jpeg;base64,AAA',
        photo_data_url: 'data:image/jpeg;base64,BBB',
        initial_photo_transcript: 'Compression makes audio quieter.',
        photo_transcript: 'Compression reduces dynamic range above the threshold.',
        reflection_text: 'Learnt about threshold and ratio.',
      },
    ],
  };
  const html = buildResponsesHtml(payload, { comparison: true });
  assert.match(html, /Transcribed from Handwritten Photo/);
  assert.match(html, /<ins /);
  assert.match(html, /dynamic range/);
  assert.match(html, /data:image\/jpeg;base64,AAA/);
  assert.match(html, /data:image\/jpeg;base64,BBB/);

  const csv = buildResponsesCsv(payload, { comparison: true });
  assert.match(csv, /Compression makes audio quieter\./);
  assert.match(csv, /Compression reduces dynamic range above the threshold\./);
  assert.doesNotMatch(csv, /\[Handwritten work photo\]/);
});

test('deconstruct handwritten photo places original sample only in Column 1 and transcript + diff + photo only in Column 2', () => {
  const sample = 'Attack makes the snare louder.';
  const payload = {
    activityTitle: 'Compression Deconstruct',
    rosterName: 'A-Level Music Tech',
    department: 'Music Technology',
    questionPrompt: 'Explain how attack time affects a snare transient.',
    dateStr: '11 Dec 2026',
    responses: [
      {
        student_name: 'Student A',
        initial_answer_text: sample,
        answer_text: sample, // unedited pre-filled box because student handwrote & uploaded a photo
        initial_photo_data_url: 'data:image/jpeg;base64,HANDWRITTEN',
        photo_data_url: 'data:image/jpeg;base64,HANDWRITTEN',
        initial_photo_transcript: 'Fast attack attenuates the snare transient peak.',
        photo_transcript: 'Fast attack attenuates the snare transient peak.',
        reflection_text: 'Corrected the loudness error.',
      },
    ],
  };
  const html = buildResponsesHtml(payload, { comparison: true, deconstruct: true });
  const tdMatches = [...html.matchAll(/<td style="width:50%[^>]*>([\s\S]*?)<\/td>/g)];
  assert.equal(tdMatches.length, 2);
  const col1 = tdMatches[0][1];
  const col2 = tdMatches[1][1];

  // Column 1: strictly Original Sample Answer, zero student photo or transcript
  assert.match(col1, /Attack/);
  assert.doesNotMatch(col1, /<img /);
  assert.doesNotMatch(col1, /Transcribed from Handwritten Photo/);
  assert.doesNotMatch(col1, /attenuates/);

  // Column 2: student transcribed handwriting with diff + photo underneath, no duplicated original sample
  assert.match(col2, /Transcribed from Handwritten Photo/);
  assert.match(col2, /<ins /);
  assert.match(col2, /attenuates/);
  assert.match(col2, /data:image\/jpeg;base64,HANDWRITTEN/);

  const csv = buildResponsesCsv(payload, { comparison: true, deconstruct: true });
  assert.match(csv, /Original Sample Answer,Student Rewritten Answer,What I Fixed \/ Improved/);
  assert.match(csv, /Attack makes the snare louder\.,Fast attack attenuates the snare transient peak\./);
});

test('buildResponsesHtml and buildResponsesPlainText render structured howToAnswer criteria and steps', () => {
  const payload = {
    activityTitle: 'Compression Starter',
    rosterName: 'MT Y12',
    questionPrompt: 'Explain attack time.',
    howToAnswer: {
      successCriteria: ['Names parameter', 'Links to transient'],
      steps: [
        { label: 'Identify', text: 'Fast attack is 1-5 ms.', keywords: ['1-5 ms'] },
      ],
    },
    responses: [{ student_name: 'Sam', answer_text: 'Fast attack catches peaks.' }],
  };
  const html = buildResponsesHtml(payload);
  assert.match(html, /Success Criteria &amp; Worked Steps/);
  assert.match(html, /Names parameter/);
  assert.match(html, /Fast attack is 1-5 ms\./);

  const txt = buildResponsesPlainText(payload);
  assert.match(txt, /Success Criteria & Worked Steps:/);
  assert.match(txt, /1\. Identify: Fast attack is 1-5 ms\. \[Keywords: 1-5 ms\]/);
});



