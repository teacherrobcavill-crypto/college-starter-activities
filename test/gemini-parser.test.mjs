import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGeminiPrompt, parseGeminiOutput } from '../lib/gemini-parser.mjs';

test('parseGeminiOutput handles prose brackets, fenced JSON, and rich schema', () => {
  const raw = `Here is [Note: UK Level 3] your starter:
\`\`\`json
{
  "title": "SQL Starter",
  "questions": [
    { "type": "mcq", "prompt": "Best defence?", "options": ["CSS", "Prepared statements"], "correct": 1 },
    { "type": "stretch", "prompt": "Compare both" }
  ]
}
\`\`\``;
  const res = parseGeminiOutput(raw);
  assert.equal(res.title, 'SQL Starter');
  assert.equal(res.questions.length, 2);
  assert.equal(res.questions[0].type, 'mcq');
  assert.equal(res.questions[0].correct_option, 1);
  assert.equal(res.questions[1].type, 'stretch');
});

test('parseGeminiOutput handles simple [{q, a, stretch}] format with smart quotes and trailing commas', () => {
  const raw = `Sure! [{"q": “What is osmosis?”, "a": “Water diffusion”, "stretch": “Explain water potential”,}]`;
  const res = parseGeminiOutput(raw, 'Biology');
  assert.equal(res.title, 'Biology Starter');
  assert.equal(res.questions.length, 2);
  assert.equal(res.questions[0].type, 'open');
  assert.equal(res.questions[1].type, 'stretch');
});

test('buildGeminiPrompt includes subject, level, topic, and count', () => {
  const p = buildGeminiPrompt({ subject: 'Computing', topic: 'TLS', level: 'Level 3', count: 3, mix: 'balanced' });
  assert.match(p, /Computing/);
  assert.match(p, /TLS/);
  assert.match(p, /Generate 3 starter questions/);
});

test('buildGeminiPrompt supports custom per-question MCQ/Open mix', () => {
  const p = buildGeminiPrompt({
    subject: 'Music Tech',
    topic: 'Microphones',
    level: 'Level 3 / BTEC',
    count: 3,
    mix: 'custom',
    questionTypes: ['mcq', 'open', 'mcq'],
  });
  assert.match(p, /Q1: "mcq"/);
  assert.match(p, /Q2: "open"/);
  assert.match(p, /Q3: "mcq"/);
});

test('buildGeminiPrompt places stretch questions after all mcq and open questions', () => {
  const p = buildGeminiPrompt({
    subject: 'Computing',
    topic: 'Algorithms',
    level: 'Level 3 / BTEC',
    count: 4,
    mix: 'custom',
    questionTypes: ['stretch', 'mcq', 'stretch', 'open'],
  });
  assert.match(p, /Q1: "mcq"/);
  assert.match(p, /Q2: "open"/);
  assert.match(p, /Q3: "stretch"/);
  assert.match(p, /Q4: "stretch"/);
  assert.match(p, /"answerGuide"/);
  assert.match(p, /A-Level/);
});

test('parseGeminiOutput extracts answerGuide and modelAnswer for open questions', () => {
  const raw = `\`\`\`json
{
  "title": "Compression Starter",
  "questions": [
    {
      "type": "open",
      "prompt": "Explain how threshold and ratio interact in a dynamic range compressor.",
      "answerGuide": "Define threshold (dB) and ratio (e.g. 4:1), explain gain reduction above threshold, cite A-Level Music Tech specification & Sound on Sound guide.",
      "modelAnswer": "Threshold sets the level in dB above which gain reduction begins, while ratio determines how much the signal above threshold is attenuated (e.g. 4:1 reduces every 4 dB over threshold to 1 dB)."
    }
  ]
}
\`\`\``;
  const res = parseGeminiOutput(raw);
  assert.equal(res.questions.length, 1);
  assert.match(res.questions[0].answer_guide, /Define threshold/);
  assert.match(res.questions[0].model_answer, /Threshold sets the level/);
});

test('buildGeminiPrompt and parseGeminiOutput support deconstruct questions with 3 graded exemplars', () => {
  const p = buildGeminiPrompt({
    subject: 'Music Technology',
    level: 'A-Level',
    topic: 'Dynamic Range Compression',
    count: 2,
    mix: 'custom',
    questionTypes: ['stretch', 'deconstruct'],
  });
  assert.match(p, /Q1: "deconstruct"/);
  assert.match(p, /Q2: "stretch"/);
  assert.match(p, /"exemplars"/);

  const raw = `\`\`\`json
{
  "title": "Compression Deconstruct",
  "questions": [
    {
      "type": "deconstruct",
      "prompt": "Explain how attack and release times affect a snare drum transient.",
      "answerGuide": "Refer to A-Level Music Tech spec on envelope shaping and transient control.",
      "exemplars": {
        "poor": "Attack makes the snare louder and release turns the compressor off forever.",
        "good": "Fast attack reduces the snare peak quickly, and release controls when compression stops, though fast release always sounds clean.",
        "excellent": "A fast attack time (e.g. 1-5 ms) attenuates the initial transient peak, reducing punch, whereas a slower attack (20-40 ms) lets the transient pass before gain reduction. Release time determines how quickly gain returns to 0 dB reduction, avoiding pumping artifacts when timed to the tempo."
      }
    }
  ]
}
\`\`\``;
  const parsed = parseGeminiOutput(raw);
  assert.equal(parsed.questions.length, 1);
  assert.equal(parsed.questions[0].type, 'deconstruct');
  assert.match(parsed.questions[0].answer_guide, /envelope shaping/);
  assert.match(parsed.questions[0].exemplars.poor, /louder/);
  assert.match(parsed.questions[0].exemplars.good, /snare peak/);
  assert.match(parsed.questions[0].exemplars.excellent, /initial transient peak/);
});

test('buildGeminiPrompt and parseGeminiOutput include 3 graded exemplars on open questions', () => {
  const p = buildGeminiPrompt({
    subject: 'Biology',
    level: 'A-Level',
    topic: 'Mitosis',
    count: 1,
    mix: 'open',
  });
  assert.match(p, /"exemplars"/);

  const raw = `\`\`\`json
{
  "title": "Mitosis Starter",
  "questions": [
    {
      "type": "open",
      "prompt": "Explain the role of spindle fibres in anaphase.",
      "answerGuide": "Mention centromere division and sister chromatids moving to opposite poles.",
      "exemplars": {
        "poor": "Spindle fibres make the cell grow bigger.",
        "good": "Spindle fibres pull chromosomes apart to each side of the cell.",
        "excellent": "During anaphase, the centromeres divide and spindle fibres contract, pulling sister chromatids to opposite poles of the cell."
      }
    }
  ]
}
\`\`\``;
  const parsed = parseGeminiOutput(raw);
  assert.equal(parsed.questions[0].type, 'open');
  assert.match(parsed.questions[0].exemplars.poor, /grow bigger/);
  assert.match(parsed.questions[0].exemplars.good, /chromosomes apart/);
  assert.match(parsed.questions[0].exemplars.excellent, /centromeres divide/);
  assert.match(parsed.questions[0].model_answer, /centromeres divide/);
});

test('parseGeminiOutput normalizes structured howToAnswer with steps, keywords, and comparison', () => {
  const raw = `\`\`\`json
{
  "title": "EQ Scaffolding",
  "questions": [
    {
      "type": "open",
      "prompt": "Explain why a high-pass filter is applied to vocals.",
      "howToAnswer": {
        "successCriteria": ["Names cutoff frequency", "Links to headroom"],
        "steps": [
          { "label": "Identify", "text": "Apply a high-pass filter around 80-100 Hz.", "keywords": ["high-pass filter", "80-100 Hz"] },
          { "label": "Link", "text": "Removes sub-bass rumble to preserve mix headroom.", "keywords": ["headroom"] }
        ],
        "comparison": {
          "enabled": true,
          "type": "spot-the-error",
          "altResponse": "Apply a low-pass filter at 80 Hz to remove rumble.",
          "annotations": [
            { "target": "alt", "quote": "low-pass filter", "critique": "A low-pass filter removes highs, not sub-bass.", "status": "error", "criterionIndex": 0 }
          ]
        }
      }
    }
  ]
}
\`\`\``;
  const parsed = parseGeminiOutput(raw);
  const q = parsed.questions[0];
  assert.equal(q.how_to_answer.successCriteria.length, 2);
  assert.equal(q.how_to_answer.steps.length, 2);
  assert.deepEqual(q.how_to_answer.steps[0].keywords, ['high-pass filter', '80-100 Hz']);
  assert.equal(q.how_to_answer.comparison.enabled, true);
  assert.equal(q.how_to_answer.comparison.type, 'spot-the-error');
  assert.match(q.model_answer, /high-pass filter around 80-100 Hz/);
});


