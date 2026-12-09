import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  extractTextFromWordXml,
  extractTextFromDocx,
  parseImportedText,
} from '../lib/text-importer.mjs';

function buildMinimalZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { name, data, deflate = true } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(data, 'utf8');
    const compBuf = deflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = deflate ? 8 : 0;

    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    nameBuf.copy(lh, 30);

    localParts.push(lh, compBuf);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += lh.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('parseImportedText parses numbered MCQs with A-D options and Answer lines', () => {
  const raw = `
Networking Warm-Up

1. What does HTTP stand for?
A) HyperText Transfer Protocol
B) High Transmission Text Protocol
C) Hyperlink Transport Type Protocol
D) Host Transfer Text Process
Answer: A

2. Which port does HTTPS use by default?
A. 21
B. 80
C. 443
D. 22
Correct: C
`;
  const res = parseImportedText(raw);
  assert.equal(res.title, 'Networking Warm-Up');
  assert.equal(res.mode, 'questions');
  assert.equal(res.questions.length, 2);

  assert.equal(res.questions[0].type, 'mcq');
  assert.equal(res.questions[0].prompt, 'What does HTTP stand for?');
  assert.deepEqual(res.questions[0].options, [
    'HyperText Transfer Protocol',
    'High Transmission Text Protocol',
    'Hyperlink Transport Type Protocol',
    'Host Transfer Text Process',
  ]);
  assert.equal(res.questions[0].correctOption, 0);

  assert.equal(res.questions[1].prompt, 'Which port does HTTPS use by default?');
  assert.deepEqual(res.questions[1].options, ['21', '80', '443', '22']);
  assert.equal(res.questions[1].correctOption, 2);
});

test('parseImportedText handles inline options and asterisk/correct markers', () => {
  const raw = `
Which colour has the shortest wavelength?
A) Red   B) Green   C) Blue   D) Violet *
`;
  const res = parseImportedText(raw);
  assert.equal(res.questions.length, 1);
  assert.equal(res.questions[0].prompt, 'Which colour has the shortest wavelength?');
  assert.deepEqual(res.questions[0].options, ['Red', 'Green', 'Blue', 'Violet']);
  assert.equal(res.questions[0].correctOption, 3);
});

test('parseImportedText applies trailing Answer Key section', () => {
  const raw = `
1. Capital of France?
A) London
B) Paris
C) Berlin
D) Madrid

2. Closest planet to the Sun?
A) Venus
B) Mars
C) Mercury
D) Earth

Answers:
1. B
2. C
`;
  const res = parseImportedText(raw);
  assert.equal(res.questions.length, 2);
  assert.equal(res.questions[0].correctOption, 1);
  assert.equal(res.questions[1].correctOption, 2);
});

test('parseImportedText handles options-only paste (4 options with or without labels)', () => {
  const labeled = `
A) Mitosis
B) Meiosis (correct)
C) Osmosis
D) Diffusion
`;
  const res1 = parseImportedText(labeled);
  assert.equal(res1.mode, 'options_only');
  assert.deepEqual(res1.options, ['Mitosis', 'Meiosis', 'Osmosis', 'Diffusion']);
  assert.equal(res1.correctOption, 1);

  const plain = `
CPU
RAM *
SSD
GPU
`;
  const res2 = parseImportedText(plain);
  assert.equal(res2.mode, 'options_only');
  assert.deepEqual(res2.options, ['CPU', 'RAM', 'SSD', 'GPU']);
  assert.equal(res2.correctOption, 1);
});

test('extractTextFromDocx reads deflated word/document.xml and parses questions', async () => {
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
  <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>
      <w:p><w:r><w:t>1. Which organelle produces ATP?</w:t></w:r></w:p>
      <w:p><w:r><w:t>A) Nucleus</w:t></w:r></w:p>
      <w:p><w:r><w:t>B) Mitochondria</w:t></w:r></w:p>
      <w:p><w:r><w:t>C) Ribosome</w:t></w:r></w:p>
      <w:p><w:r><w:t>D) Golgi apparatus</w:t></w:r></w:p>
      <w:p><w:r><w:t>Answer: B</w:t></w:r></w:p>
    </w:body>
  </w:document>`;

  const docxBuf = buildMinimalZip([{ name: 'word/document.xml', data: docXml, deflate: true }]);
  const extracted = await extractTextFromDocx(docxBuf.buffer.slice(docxBuf.byteOffset, docxBuf.byteOffset + docxBuf.byteLength));
  const parsed = parseImportedText(extracted, 'Biology Starter');

  assert.equal(parsed.questions.length, 1);
  assert.equal(parsed.questions[0].prompt, 'Which organelle produces ATP?');
  assert.deepEqual(parsed.questions[0].options, ['Nucleus', 'Mitochondria', 'Ribosome', 'Golgi apparatus']);
  assert.equal(parsed.questions[0].correctOption, 1);
});

test('extractTextFromDocx rejects legacy binary .doc with helpful message', async () => {
  const fakeDoc = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0x00, 0x00]);
  await assert.rejects(() => extractTextFromDocx(fakeDoc.buffer), /Legacy \.doc files/);
});
