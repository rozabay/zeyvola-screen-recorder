import { setDarkLead } from '@zeyvola/project-model';
import { secondsToTicks } from '@zeyvola/timing';
import type { EditorStore } from '../state/editor-store';

/** Size the frames are looked at (plenty to tell black from a picture). */
const SAMPLE_W = 32;
const SAMPLE_H = 18;
/** Longest run of black frames looked for. A file black for longer is a dark picture (a dark room, a covered lens) and is left as it is. */
const MAX_LEAD_S = 3;
/** On 0–255: a black frame's average brightness stays under BLACK_MEAN, and 9 in 10 of its pixels under BLACK_BRIGHT. */
const BLACK_MEAN = 10;
const BLACK_BRIGHT = 24;

/**
 * True for a frame with no picture in it, as a camera writes while it warms up: all black or
 * nearly so. A dim room still has light in places, so besides the average the brighter part
 * of the frame is looked at (a few bright pixels alone do not make a picture).
 */
export function isBlackFrame(rgba: ArrayLike<number>): boolean {
  const n = Math.floor(rgba.length / 4);
  if (n === 0) return true;
  const luma = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const y = 0.2126 * rgba[i * 4]! + 0.7152 * rgba[i * 4 + 1]! + 0.0722 * rgba[i * 4 + 2]!;
    luma[i] = y;
    sum += y;
  }
  luma.sort();
  return sum / n < BLACK_MEAN && luma[Math.floor(n * 0.9)]! < BLACK_BRIGHT;
}

/** Waits for `name` after `start()`; false on an error or after `ms`. */
function once(el: HTMLMediaElement, name: string, start: () => void, ms = 5000): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      el.removeEventListener(name, onEvent);
      el.removeEventListener('error', onError);
      resolve(ok);
    };
    const onEvent = () => done(true);
    const onError = () => done(false);
    const timer = setTimeout(() => done(false), ms);
    el.addEventListener(name, onEvent);
    el.addEventListener('error', onError);
    start();
  });
}

/**
 * How long the video at `url` starts with black frames, in seconds: 0 when its first frame has
 * a picture, else the time of the first lit frame. Frames are looked at one by one from the
 * start, each in its middle, so showing the file at the returned time shows that lit frame.
 * Null when the file could not be read.
 */
export async function measureDarkLead(url: string, fps: number): Promise<number | null> {
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'auto';
  v.crossOrigin = 'anonymous';
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_W;
  canvas.height = SAMPLE_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  try {
    if (!ctx || !(await once(v, 'loadeddata', () => { v.src = url; }, 15_000))) return null;
    const step = 1 / (fps > 0 ? fps : 30);
    const end = Math.min(MAX_LEAD_S, Number.isFinite(v.duration) ? v.duration : MAX_LEAD_S);
    for (let k = 0; (k + 0.5) * step < end; k++) {
      const at = (k + 0.5) * step;
      if (!(await once(v, 'seeked', () => { v.currentTime = at; }))) return null;
      ctx.drawImage(v, 0, 0, SAMPLE_W, SAMPLE_H);
      if (!isBlackFrame(ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data)) return k === 0 ? 0 : at;
    }
    return 0;
  } catch {
    return null;
  } finally {
    v.removeAttribute('src');
    v.load();
  }
}

/**
 * Measures, once per recording, the black frames at the start of its camera file and records
 * them with the source (MediaSource.darkLead) outside the undo history. Preview, thumbnails and
 * export then hold the first lit frame there instead of showing a black bubble.
 */
export async function measureCameraLeads(store: EditorStore, signal?: AbortSignal): Promise<void> {
  for (const rec of Object.values(store.project.recordings)) {
    const cam = rec.sources.camera;
    if (!cam || cam.darkLead !== undefined) continue;
    const url = store.getState().mediaBase + cam.file.split('/').map(encodeURIComponent).join('/');
    const seconds = await measureDarkLead(url, cam.fps ?? 30);
    if (signal?.aborted) return;
    if (seconds !== null) store.amendMedia((p) => setDarkLead(p, rec.id, 'camera', secondsToTicks(seconds)));
  }
}
