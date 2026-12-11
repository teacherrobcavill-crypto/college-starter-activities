import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanResponseText,
  PHOTO_SENTINEL,
  resolvePhotoSlots,
  resolveResponseView,
} from '../lib/response-view.mjs';

test('cleanResponseText strips the handwritten photo sentinel', () => {
  assert.equal(cleanResponseText(PHOTO_SENTINEL), '');
  assert.equal(cleanResponseText('  Real answer  '), 'Real answer');
});

test('resolvePhotoSlots distinguishes 1-photo vs 2-photo responses', () => {
  const single = resolvePhotoSlots({ initial_photo_data_url: 'data:image/jpeg;base64,A', photo_data_url: 'data:image/jpeg;base64,A' });
  assert.equal(single.hasFirstPhoto, true);
  assert.equal(single.hasTwoPhotos, false);
  assert.equal(single.secondPhoto, '');

  const dual = resolvePhotoSlots({ initial_photo_data_url: 'data:image/jpeg;base64,A', photo_data_url: 'data:image/jpeg;base64,B' });
  assert.equal(dual.hasTwoPhotos, true);
  assert.equal(dual.firstPhoto, 'data:image/jpeg;base64,A');
  assert.equal(dual.secondPhoto, 'data:image/jpeg;base64,B');
});

test('resolveResponseView keeps Deconstruct original sample strictly in col1 and student handwritten transcript + photo in col2', () => {
  const sample = 'Attack makes the snare louder.';
  const view = resolveResponseView(
    {
      initial_answer_text: sample,
      answer_text: sample,
      initial_photo_data_url: 'data:image/jpeg;base64,IMG1',
      photo_data_url: 'data:image/jpeg;base64,IMG1',
      initial_photo_transcript: 'Fast attack attenuates the snare transient.',
      photo_transcript: '',
      reflection_text: 'Fixed loudness misconception.',
    },
    { deconstruct: true }
  );
  assert.equal(view.col1Text, sample);
  assert.equal(view.col1FromPhoto, false);
  assert.deepEqual(view.col1Photos, []);
  assert.equal(view.col2Text, 'Fast attack attenuates the snare transient.');
  assert.equal(view.col2FromPhoto, true);
  assert.deepEqual(view.col2Photos, ['data:image/jpeg;base64,IMG1']);
  assert.equal(view.textUpdated, true);
  assert.equal(view.boardText, 'Fast attack attenuates the snare transient.');
});

test('resolveResponseView falls back to initial_photo_transcript for Board projection on Open questions', () => {
  const view = resolveResponseView({
    answer_text: PHOTO_SENTINEL,
    initial_answer_text: PHOTO_SENTINEL,
    photo_data_url: 'data:image/jpeg;base64,IMG1',
    initial_photo_transcript: 'Ratio controls gain reduction above threshold.',
    photo_transcript: '',
  });
  assert.equal(view.boardText, 'Ratio controls gain reduction above threshold.');
  assert.equal(view.boardExtraTranscript, '');
  assert.equal(view.boardPhoto, 'data:image/jpeg;base64,IMG1');
});
