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
});
