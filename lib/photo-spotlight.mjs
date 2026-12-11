// Photo Spotlight: enlarges revealed photo responses on the Board so handwriting is legible.
// Pure helpers shared by the server (state patches) and the Board (layout).

export const SPOTLIGHT_AUTO_MAX = 3;
export const ZOOM_STEPS = ['full', 'top', 'bottom'];

export function nextZoom(zoom) {
  const idx = ZOOM_STEPS.indexOf(zoom);
  return ZOOM_STEPS[(idx + 1) % ZOOM_STEPS.length] || 'full';
}

export function normaliseRotation(rot) {
  const n = Math.round(Number(rot) / 90) * 90;
  return Number.isFinite(n) ? ((n % 360) + 360) % 360 : 0;
}

export function readPhotoView(views, id) {
  const v = (views && views[id]) || {};
  return {
    rot: normaliseRotation(v.rot || 0),
    zoom: ZOOM_STEPS.includes(v.zoom) ? v.zoom : 'full',
  };
}

/**
 * Decide which revealed responses (if any) the Board should show as a Photo Spotlight.
 * - Manual: the teacher clicked a photo (spotlightId) and that response is still revealed with a photo.
 * - Auto: 1..SPOTLIGHT_AUTO_MAX responses are revealed and every one has a photo.
 * @param {Array} revealed responses projected to the Board
 * @param {{ spotlightId?: string, deconstruct?: boolean, resolve: (r:any)=>any }} opts
 */
export function selectSpotlight(revealed, { spotlightId = '', deconstruct = false, resolve }) {
  const list = Array.isArray(revealed) ? revealed : [];
  const withView = list.map((r) => ({ response: r, view: resolve(r) }));
  const hasPhoto = (x) => Boolean(x.view.boardPhoto);

  let chosen = null;
  let manual = false;
  if (spotlightId) {
    const hit = withView.find((x) => x.response.id === spotlightId && hasPhoto(x));
    if (hit) {
      chosen = [hit];
      manual = true;
    }
  }
  if (!chosen && withView.length >= 1 && withView.length <= SPOTLIGHT_AUTO_MAX && withView.every(hasPhoto)) {
    chosen = withView;
  }
  if (!chosen) return null;

  const items = chosen.map(({ response, view }) => {
    const photos =
      deconstruct && view.hasTwoPhotos
        ? [
            { src: view.firstPhoto, label: 'Before' },
            { src: view.secondPhoto, label: 'After' },
          ]
        : [{ src: view.boardPhoto, label: '' }];
    return { response, view, photos };
  });

  const only = items.length === 1 && items[0].photos.length === 1 ? items[0] : null;
  const text = only ? [only.view.boardText, only.view.boardExtraTranscript].filter(Boolean).join('\n\n') : '';

  return { manual, items, text };
}

/** Visible region of the (rotated) photo for a zoom step, in rotated-image pixels. */
function region(rw, rh, zoom) {
  if (zoom === 'top') return { x: 0, y: 0, w: rw, h: rh / 2 };
  if (zoom === 'bottom') return { x: 0, y: rh / 2, w: rw, h: rh / 2 };
  return { x: 0, y: 0, w: rw, h: rh };
}

/** Aspect ratio (width / height) of what the frame needs to show. */
export function visibleAspect({ naturalW, naturalH, rotation = 0, zoom = 'full' }) {
  const turned = normaliseRotation(rotation) % 180 !== 0;
  const rw = turned ? naturalH : naturalW;
  const rh = turned ? naturalW : naturalH;
  const reg = region(rw, rh, zoom);
  return reg.w / reg.h;
}

/**
 * Where to place the un-rotated <img> inside its frame so that, after `rotate(rotation)`
 * about its centre, the chosen zoom region is as large as possible and centred.
 */
export function computePhotoPlacement({ naturalW, naturalH, rotation = 0, zoom = 'full', frameW, frameH }) {
  const rot = normaliseRotation(rotation);
  const turned = rot % 180 !== 0;
  const rw = turned ? naturalH : naturalW;
  const rh = turned ? naturalW : naturalH;
  const reg = region(rw, rh, zoom);
  const scale = Math.min(frameW / reg.w, frameH / reg.h);
  const ox = (frameW - reg.w * scale) / 2 - reg.x * scale;
  // Whole page is centred; a zoomed half is pinned to its own edge so any spare height
  // shows the neighbouring part of the page rather than blank space.
  let oy;
  if (zoom === 'top') oy = 0;
  else if (zoom === 'bottom') oy = frameH - rh * scale;
  else oy = (frameH - reg.h * scale) / 2 - reg.y * scale;
  const cx = ox + (rw * scale) / 2;
  const cy = oy + (rh * scale) / 2;
  const width = naturalW * scale;
  const height = naturalH * scale;
  return { left: cx - width / 2, top: cy - height / 2, width, height, rotation: rot, scale };
}
