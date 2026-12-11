import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveResponseView } from '../lib/response-view.mjs';
import {
  computePhotoPlacement,
  nextZoom,
  normaliseRotation,
  selectSpotlight,
  visibleAspect,
} from '../lib/photo-spotlight.mjs';

const resolve = (r) => resolveResponseView(r);
const photoResp = (id, extra = {}) => ({ id, answer_text: '', photo_data_url: `data:image/jpeg;base64,${id}`, ...extra });

test('auto-spotlights 1 to 3 revealed responses when all have photos', () => {
  assert.equal(selectSpotlight([photoResp('a')], { resolve }).items.length, 1);
  assert.equal(selectSpotlight([photoResp('a'), photoResp('b'), photoResp('c')], { resolve }).items.length, 3);
  assert.equal(selectSpotlight([photoResp('a'), photoResp('b'), photoResp('c'), photoResp('d')], { resolve }), null);
  assert.equal(selectSpotlight([photoResp('a'), { id: 'b', answer_text: 'typed only' }], { resolve }), null);
  assert.equal(selectSpotlight([], { resolve }), null);
  assert.equal(selectSpotlight([photoResp('a')], { resolve }).manual, false);
});

test('manual spotlight picks one photo response from a larger set', () => {
  const list = ['a', 'b', 'c', 'd', 'e'].map((id) => photoResp(id));
  const s = selectSpotlight(list, { spotlightId: 'd', resolve });
  assert.equal(s.manual, true);
  assert.deepEqual(s.items.map((i) => i.response.id), ['d']);
  // Unknown id falls back to the normal rules
  assert.equal(selectSpotlight(list, { spotlightId: 'zz', resolve }), null);
});

test('single photo carries its transcript as side text; multi-photo does not', () => {
  const one = selectSpotlight([photoResp('a', { photo_transcript: 'VLANs isolate traffic' })], { resolve });
  assert.equal(one.text, 'VLANs isolate traffic');
  const two = selectSpotlight(
    [photoResp('a', { photo_transcript: 'x' }), photoResp('b', { photo_transcript: 'y' })],
    { resolve }
  );
  assert.equal(two.text, '');
});

test('Deconstruct response with two photos shows Before and After without text', () => {
  const r = photoResp('a', { initial_photo_data_url: 'data:image/jpeg;base64,first', photo_transcript: 'z' });
  const s = selectSpotlight([r], { deconstruct: true, resolve: (x) => resolveResponseView(x, { deconstruct: true }) });
  assert.deepEqual(s.items[0].photos.map((p) => p.label), ['Before', 'After']);
  assert.equal(s.items[0].photos[0].src, 'data:image/jpeg;base64,first');
  assert.equal(s.text, '');
});

test('zoom cycles whole page -> top half -> bottom half and rotation normalises', () => {
  assert.equal(nextZoom('full'), 'top');
  assert.equal(nextZoom('top'), 'bottom');
  assert.equal(nextZoom('bottom'), 'full');
  assert.equal(nextZoom(undefined), 'full');
  assert.equal(normaliseRotation(450), 90);
  assert.equal(normaliseRotation(-90), 270);
});

test('portrait photo fills frame height; halves double the scale', () => {
  const full = computePhotoPlacement({ naturalW: 750, naturalH: 1000, frameW: 1600, frameH: 800 });
  assert.equal(full.height, 800);
  assert.equal(full.top, 0);
  assert.equal(full.left, (1600 - 600) / 2);

  const top = computePhotoPlacement({ naturalW: 750, naturalH: 1000, zoom: 'top', frameW: 1600, frameH: 800 });
  assert.equal(top.height, 1600);
  assert.equal(top.top, 0);
  const bottom = computePhotoPlacement({ naturalW: 750, naturalH: 1000, zoom: 'bottom', frameW: 1600, frameH: 800 });
  assert.equal(bottom.top, -800);
  assert.equal(visibleAspect({ naturalW: 750, naturalH: 1000 }), 0.75);
  assert.equal(visibleAspect({ naturalW: 750, naturalH: 1000, zoom: 'top' }), 1.5);
});

test('sideways photo rotated 90 degrees becomes portrait and fills frame height', () => {
  const p = computePhotoPlacement({ naturalW: 1000, naturalH: 750, rotation: 90, frameW: 1600, frameH: 800 });
  // Rotated footprint is 750 wide x 1000 tall, scaled to 800 tall
  assert.equal(p.scale, 0.8);
  assert.equal(p.width, 800);
  assert.equal(p.height, 600);
  // Centre of the image sits in the centre of the frame
  assert.equal(p.left + p.width / 2, 800);
  assert.equal(p.top + p.height / 2, 400);
  assert.equal(visibleAspect({ naturalW: 1000, naturalH: 750, rotation: 90 }), 0.75);
});

test('zoomed half that cannot fill the frame height is pinned to its edge, not letterboxed', () => {
  // Landscape photo: top half is very wide, so it leaves spare height in a squarish frame
  const top = computePhotoPlacement({ naturalW: 2000, naturalH: 1500, zoom: 'top', frameW: 1000, frameH: 800 });
  assert.equal(top.top, 0);
  const bottom = computePhotoPlacement({ naturalW: 2000, naturalH: 1500, zoom: 'bottom', frameW: 1000, frameH: 800 });
  assert.equal(bottom.top + bottom.height, 800);
});
