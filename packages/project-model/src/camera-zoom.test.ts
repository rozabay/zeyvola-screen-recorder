import { describe, expect, it } from 'vitest';
import { secondsToTicks as sec } from '@zeyvola/timing';
import {
  CAMERA_ZOOM_SCALE, addRecording, addZoom, cameraZoomScaleOf, createProject, evaluate, frameGeometry, parseProject, presetTransition,
  serializeProject, setStyle, shrinkCameraRect, zoomEngagementAt, zoomViewAt, type Project, type Recording, type ZoomItem,
} from './index';

function rec(): Recording {
  return {
    id: 'r1', createdAt: '2026-12-09T00:00:00Z', duration: sec(30),
    sources: {
      screen: { kind: 'screen', file: 'media/s.mp4', mime: 'video/mp4', width: 2880, height: 1800, fps: 60, startOffset: 0, duration: sec(30) },
      camera: { kind: 'camera', file: 'media/c.mp4', mime: 'video/mp4', width: 1920, height: 1080, fps: 30, startOffset: 0, duration: sec(30) },
    },
    capture: { backend: 'web', platform: 'test', target: { kind: 'display', label: 'Ekran', bounds: { x: 0, y: 0, w: 1440, h: 900 }, scaleFactor: 2 }, cursorInFrames: false, hasClicks: true },
    syncOffsets: {}, markers: [],
  };
}

const zoom = (start: number, end: number, scale = 2, cx = 0.3): Omit<ZoomItem, 'id' | 'type'> => ({
  recordingId: 'r1', start: sec(start), end: sec(end), origin: 'manual', mode: 'region',
  center: { x: cx, y: 0.4 }, scale, enter: presetTransition('smooth'), exit: presetTransition('smooth'),
});

function withZooms(...zooms: Omit<ZoomItem, 'id' | 'type'>[]): Project {
  let p = addRecording(createProject('Test'), rec());
  for (const z of zooms) p = addZoom(p, z).project;
  return p;
}

const camAt = (p: Project, s: number) => evaluate(p, sec(s)).camera!;

describe('camera bubble during a zoom', () => {
  it('shrinks while zoomed in and is back to its size after the zoom', () => {
    const p = withZooms(zoom(4, 10));
    const full = camAt(p, 2).rect;
    const held = camAt(p, 7).rect;
    const scale = cameraZoomScaleOf(p.style.cameraOnZoom);
    expect(scale).toBe(0.75);
    expect(p.style.cameraOnZoom.shrink).toBe(true);
    expect(held.h).toBeCloseTo(full.h * scale, 6);
    expect(held.w).toBeCloseTo(full.w * scale, 6);
    expect(camAt(p, 12).rect).toEqual(full);
    // The layout's own center is kept for dragging, while the drawn bubble moves into its corner.
    expect(camAt(p, 7).center).toEqual(camAt(p, 2).center);
  });

  it('starts and ends with the zoom, on the same curve', () => {
    const p = withZooms(zoom(4, 10, 2));
    const geom = frameGeometry(1920, 1080, p.style.frame, 16 / 10);
    const full = camAt(p, 2).rect.h;
    const scale = cameraZoomScaleOf(p.style.cameraOnZoom);
    // Before the zoom starts and after it has ended: unchanged.
    expect(camAt(p, 3.99).rect.h).toBeCloseTo(full, 9);
    expect(camAt(p, 10).rect.h).toBeCloseTo(full, 9);
    // In between, the bubble's size follows the zoom's own progress (log of the zoom depth,
    // which is what the zoom moves linearly in), so both move together frame by frame.
    for (let s = sec(3.5); s < sec(10.5); s += sec(1 / 60)) {
      const z = zoomViewAt(p.zooms, s, geom).z;
      const progress = Math.log(z) / Math.log(2);
      const h = evaluate(p, s).camera!.rect.h;
      expect(h / full).toBeCloseTo(1 + (scale - 1) * progress, 6);
    }
  });

  it('shrinks smoothly: no jumps between frames, steadily down on the way in and up on the way out', () => {
    const p = withZooms(zoom(4, 10));
    const sizes: number[] = [];
    for (let s = sec(3.5); s < sec(10.5); s += sec(1 / 60)) sizes.push(evaluate(p, s).camera!.rect.h);
    const steps = sizes.slice(1).map((h, i) => h - sizes[i]!);
    expect(Math.max(...steps.map(Math.abs))).toBeLessThan(sizes[0]! * 0.03);
    const turn = sizes.indexOf(Math.min(...sizes));
    expect(steps.slice(0, turn).every((d) => d <= 1e-9)).toBe(true);
    expect(steps.slice(sizes.lastIndexOf(Math.min(...sizes))).every((d) => d >= -1e-9)).toBe(true);
  });

  it('stays small across chained zooms (a pan) instead of growing in between', () => {
    const p = withZooms(zoom(4, 8, 2, 0.3), zoom(8, 12, 2, 0.7));
    const held = camAt(p, 6).rect.h;
    for (let s = 7; s <= 9.5; s += 0.05) expect(camAt(p, s).rect.h).toBeCloseTo(held, 6);
  });

  it('stays in its corner: the margins to the nearby edges barely change', () => {
    const p = withZooms(zoom(4, 10));
    const full = camAt(p, 2).rect;
    const held = camAt(p, 7).rect;
    const right = (r: typeof full) => 1920 - (r.x + r.w);
    const bottom = (r: typeof full) => 1080 - (r.y + r.h);
    // Default bubble: bottom right. Shrinking about its center would add (w - w') / 2 to each margin.
    expect(Math.abs(right(held) - right(full))).toBeLessThan((full.w - held.w) * 0.2);
    expect(Math.abs(bottom(held) - bottom(full))).toBeLessThan((full.h - held.h) * 0.2);
    // A bubble in the middle shrinks about its center.
    const mid = shrinkCameraRect({ x: 860, y: 440, w: 200, h: 200 }, 0.5, 1920, 1080);
    expect(mid.x + mid.w / 2).toBeCloseTo(960, 9);
    expect(mid.y + mid.h / 2).toBeCloseTo(540, 9);
  });

  it('shrinks less for shallow zooms and not at all without zoom depth', () => {
    const deep = withZooms(zoom(4, 10, 2));
    const shallow = withZooms(zoom(4, 10, 1.2));
    expect(camAt(shallow, 7).rect.h).toBeGreaterThan(camAt(deep, 7).rect.h);
    expect(camAt(shallow, 7).rect.h).toBeLessThan(camAt(shallow, 2).rect.h);
    expect(zoomEngagementAt(deep.zooms, sec(7), 0)).toBe(0); // a format with zoom strength 0
  });

  it('can be turned off and set to another size', () => {
    const base = withZooms(zoom(4, 10));
    const off = setStyle(base, { cameraOnZoom: { shrink: false } });
    expect(camAt(off, 7).rect).toEqual(camAt(off, 2).rect);
    const half = setStyle(base, { cameraOnZoom: { scale: 0.5 } });
    expect(camAt(half, 7).rect.h).toBeCloseTo(camAt(half, 2).rect.h * 0.5, 6);
    // Out-of-range values are held to the slider's range.
    const tiny = setStyle(base, { cameraOnZoom: { scale: 0.01 } });
    expect(camAt(tiny, 7).rect.h).toBeCloseTo(camAt(tiny, 2).rect.h * CAMERA_ZOOM_SCALE.min, 6);
  });

  it('is on, at the default size, for projects saved before the setting existed', () => {
    const json = JSON.parse(serializeProject(withZooms(zoom(4, 10))));
    delete json.style.cameraOnZoom;
    const p = parseProject(json);
    expect(p.style.cameraOnZoom).toEqual({ shrink: true });
    expect(camAt(p, 7).rect.h).toBeCloseTo(camAt(p, 2).rect.h * 0.75, 6);
  });

  it('follows the default until the user picks a size, and keeps the size they picked', () => {
    expect(CAMERA_ZOOM_SCALE).toEqual({ min: 0.3, max: 0.95, default: 0.75 });
    const reopen = (p: Project) => parseProject(JSON.parse(serializeProject(p)));
    // A new project stores no size, so saving it does not pin today's default.
    const fresh = withZooms(zoom(4, 10));
    expect(fresh.style.cameraOnZoom.scale).toBeUndefined();
    expect(reopen(fresh).style.cameraOnZoom.scale).toBeUndefined();
    // Turning the shrink off and on again is not picking a size.
    const toggled = setStyle(setStyle(fresh, { cameraOnZoom: { shrink: false } }), { cameraOnZoom: { shrink: true } });
    expect(reopen(toggled).style.cameraOnZoom).toEqual({ shrink: true });
    // A size picked on the slider is kept as it is.
    for (const picked of [0.5, 0.63, 0.75, 0.9]) {
      const p = reopen(setStyle(fresh, { cameraOnZoom: { scale: picked } }));
      expect(p.style.cameraOnZoom.scale).toBe(picked);
      expect(camAt(p, 7).rect.h).toBeCloseTo(camAt(p, 2).rect.h * picked, 6);
    }
    // Earlier test builds wrote the old default (62%) into every project: those take the default now.
    const json = JSON.parse(serializeProject(fresh));
    json.style.cameraOnZoom = { shrink: true, scale: 0.62 };
    const older = parseProject(json);
    expect(older.style.cameraOnZoom).toEqual({ shrink: true });
    expect(camAt(older, 7).rect.h).toBeCloseTo(camAt(older, 2).rect.h * 0.75, 6);
    json.style.cameraOnZoom = { shrink: false, scale: 0.62 };
    expect(parseProject(json).style.cameraOnZoom).toEqual({ shrink: false });
  });
});
