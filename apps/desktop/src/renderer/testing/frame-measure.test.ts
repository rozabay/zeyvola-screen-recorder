// The known-square search of the real screen recording test, on synthetic frames shaped like what
// the Windows runner showed: the real desktop with the driver's square, the plain area of run 8 and
// Chromium's fake capture pattern of run 9 (a wedge on green), which must not be taken for the square.
import { describe, expect, it } from 'vitest';
import { TEST_WINDOW } from '../../shared/test-window';
import { colorDistance, darkBands, findSquare, findTestWindow, isFound, meanColor, type Pixels } from './frame-measure';

type RGB = [number, number, number];
function frame(w: number, h: number, paint: (x: number, y: number) => RGB): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = paint(x, y); const i = (y * w + x) * 4; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255; }
  return { data, width: w, height: h };
}
// A busy desktop: blue-grey ground with light "text" stripes, a bit of noise.
const noise = (x: number, y: number) => ((x * 7919 + y * 104729) % 17) - 8;
const desktop = (x: number, y: number): RGB => (y % 14 < 2 && x % 90 < 60 ? [220 + noise(x, y), 220, 220] : [40 + noise(x, y), 70, 110 + noise(y, x)]);
/** The driver's square on a 1024×768 screen drawn into a w×h frame (stretched to fill it). */
function withSquare(w: number, h: number, colour: RGB, ground = desktop, framed = true): { p: Pixels; near: { cx: number; cy: number; fw: number; fh: number }; box: { fx: number; fy: number; fw: number; fh: number } } {
  const sx = w / 1024;
  const sy = h / 768;
  const sq = { x: 392, y: 264, s: 240 };
  const p = frame(w, h, (x, y) => {
    const X = x / sx;
    const Y = y / sy;
    if (X >= sq.x && X < sq.x + sq.s && Y >= sq.y && Y < sq.y + sq.s) return [colour[0] + noise(x, y), colour[1], colour[2] + noise(y, x)];
    if (framed && X >= sq.x - 20 && X < sq.x + sq.s + 20 && Y >= sq.y - 20 && Y < sq.y + sq.s + 20) return [4, 4, 4];
    return ground(x, y);
  });
  const fw = 240 / 1024;
  const fh = 240 / 768;
  return { p, near: { cx: 0.5, cy: 0.5, fw, fh }, box: { fx: 392 / 1024, fy: 264 / 768, fw, fh } };
}

describe('findSquare', () => {
  it('finds the driver square on a desktop in a frame of the screen\'s shape, at its place and size', () => {
    const { p, near, box } = withSquare(1024, 768, [255, 0, 255]);
    const f = findSquare(p, near);
    expect(isFound(f)).toBe(true);
    if (!isFound(f)) return;
    for (const k of ['fx', 'fy', 'fw', 'fh'] as const) expect(Math.abs(f[k] - box[k])).toBeLessThan(0.012);
    expect(colorDistance(f.rgb, [255, 0, 255])).toBeLessThan(60);
    expect((f.fw * p.width) / (f.fh * p.height)).toBeCloseTo(1, 1);
  });

  it('measures a 4:3 screen stretched into 960×540 as stretched (1.33), with the same fractions', () => {
    const { p, near, box } = withSquare(960, 540, [255, 0, 255]);
    const f = findSquare(p, near);
    expect(isFound(f)).toBe(true);
    if (!isFound(f)) return;
    expect(Math.abs(f.fx - box.fx)).toBeLessThan(0.012);
    expect((f.fw * 960) / (f.fh * 540)).toBeCloseTo(4 / 3, 1);
  });

  it('still measures the shape when the colours are wrong (the colour is judged on its own)', () => {
    const { p, near } = withSquare(1024, 768, [9, 155, 2]);
    const f = findSquare(p, near);
    expect(isFound(f)).toBe(true);
    if (isFound(f)) expect(colorDistance(f.rgb, [255, 0, 255])).toBeGreaterThan(60);
  });

  it('does not take a plain area of colour for the square (run 8)', () => {
    const p = frame(960, 540, () => [9, 155, 2]);
    const f = findSquare(p, { cx: 0.5, cy: 0.5, fw: 0.234, fh: 0.3125 });
    expect(isFound(f)).toBe(false);
  });

  it('does not take the fake capture pattern\'s wedge on green for the square (run 9)', () => {
    // Green ground, a light green wedge (quarter disc) in the middle, light green corner squares.
    const p = frame(960, 540, (x, y) => {
      const dx = x - 480;
      const dy = y - 270;
      if (Math.hypot(dx, dy) < 90 && dx > -10 && dy < 10 && dy > -Math.abs(dx)) return [100, 255, 30];
      if ((x < 60 || x > 900) && (y < 60 || y > 480)) return [100, 255, 30];
      return [0, 128, 0];
    });
    const f = findSquare(p, { cx: 0.5, cy: 0.5, fw: 0.234, fh: 0.3125 });
    expect(isFound(f)).toBe(false);
  });

  it('wants the black frame: a magenta square straight on the desktop is not the driver\'s', () => {
    const { p, near } = withSquare(1024, 768, [255, 0, 255], desktop, false);
    expect(isFound(findSquare(p, near))).toBe(false);
  });

  it('finds nothing when the middle is dark (the square not in the picture)', () => {
    const p = frame(640, 360, () => [3, 3, 3]);
    const f = findSquare(p, { cx: 0.5, cy: 0.5, fw: 0.2, fh: 0.3 });
    expect(isFound(f)).toBe(false);
    if (!isFound(f)) expect(f.reason).toContain('koyu');
  });

  // Windows CI run 48373481952 (packaged): the recording held the right magenta (YUV 107/201/221),
  // but at the sampled moment the mouse pointer from the driver's right click at the screen's middle
  // sat on the square's middle, and the middle's 8×8 mean read [227, 15, 227] (distance 71).
  it('gives the square\'s own colour when the mouse pointer sits on its middle', () => {
    const { p, near } = withSquare(1024, 768, [255, 0, 255]);
    // Windows' arrow pointer, its tip at the click (512, 384): a white triangle with a black outline.
    for (let r = 0; r < 17; r++) {
      for (let c = 0; c <= r; c++) {
        const i = ((384 + r) * 1024 + 512 + c) * 4;
        const edge = c === 0 || c === r || r === 16;
        p.data[i] = p.data[i + 1] = p.data[i + 2] = edge ? 0 : 255;
      }
    }
    // What the old measurement saw: the pointer averaged into the middle.
    expect(colorDistance(meanColor(p, 0.5, 0.5), [255, 0, 255])).toBeGreaterThan(60);
    const f = findSquare(p, near);
    expect(isFound(f)).toBe(true);
    if (!isFound(f)) return;
    expect(colorDistance(f.rgb, [255, 0, 255])).toBeLessThan(20);
  });
});

describe('meanColor and darkBands', () => {
  it('reads the colour at a point and the black bands of a 4:3 picture in a 16:9 frame', () => {
    const p = frame(320, 180, (x) => (x < 40 || x >= 280 ? [0, 0, 0] : [200, 10, 30]));
    expect(meanColor(p, 0.5, 0.5)).toEqual([200, 10, 30]);
    expect(darkBands(p)).toEqual({ left: 40, right: 40, top: 0, bottom: 0 });
  });
});

// The real recording test also records one window by itself (shared/test-window.ts). Windows CI
// recorded the first display instead, whatever was chosen (main.ts: Chromium's stand-in screen
// picker); these frames are what each case looks like.
describe('findTestWindow', () => {
  const W = TEST_WINDOW;
  /** The test window's content, w×h pixels, with a little encoding noise. */
  const windowAt = (x: number, y: number, w: number, h: number) => (X: number, Y: number): RGB | null => {
    if (X < x || Y < y || X >= x + w || Y >= y + h) return null;
    const fx = (X - x) / w;
    const fy = (Y - y) / h;
    const m = W.mark;
    const c = fx >= m.fx && fx < m.fx + m.fw && fy >= m.fy && fy < m.fy + m.fh ? m.color : W.ground;
    return [c[0] + noise(X, Y), c[1], c[2] - Math.abs(noise(Y, X))];
  };
  const markMiddle = { cx: W.mark.fx + W.mark.fw / 2, cy: W.mark.fy + W.mark.fh / 2 };

  it('the window recorded by itself (Retina scale): fills the frame, 2:1, the mark in its place', () => {
    const win = windowAt(0, 0, 1200, 600);
    const f = findTestWindow(frame(1200, 600, (x, y) => win(x, y)!), W);
    expect(isFound(f)).toBe(true);
    if (!isFound(f)) return;
    expect(f.cover).toBeGreaterThan(0.97);
    expect(f.fill).toBeGreaterThan(0.97);
    expect(f.aspect).toBeCloseTo(2, 1);
    expect(f.mark!.cx).toBeCloseTo(markMiddle.cx, 1);
    expect(f.mark!.cy).toBeCloseTo(markMiddle.cy, 1);
  });

  it('a recording of the whole display with the window on it: found, but it covers a small part of the frame', () => {
    const win = windowAt(40, 40, 600, 300);
    const f = findTestWindow(frame(1024, 768, (x, y) => win(x, y) ?? desktop(x, y)), W);
    expect(isFound(f)).toBe(true);
    if (!isFound(f)) return;
    expect(f.cover).toBeLessThan(0.3);
    expect(f.fx).toBeCloseTo(40 / 1024, 2);
    expect(f.fy).toBeCloseTo(40 / 768, 2);
    expect(f.aspect).toBeCloseTo(2, 1);
  });

  it('a desktop in a similar blue is not taken for the window', () => {
    const win = windowAt(200, 300, 600, 300);
    const f = findTestWindow(frame(1024, 768, (x, y) => win(x, y) ?? [0, 120, 215]), W);
    expect(isFound(f) && f.fw).toBeCloseTo(600 / 1024, 2);
    expect(isFound(f) && f.fh).toBeCloseTo(300 / 768, 2);
  });

  it('the window delivered inside black bars: the box is the window, its shape still 2:1', () => {
    const win = windowAt(0, 40, 1280, 640);
    const f = findTestWindow(frame(1280, 720, (x, y) => win(x, y) ?? [0, 0, 0]), W);
    expect(isFound(f)).toBe(true);
    if (!isFound(f)) return;
    expect(f.aspect).toBeCloseTo(2, 1);
    expect(f.cover).toBeCloseTo(640 / 720, 1);
  });

  it('a frame without the window says so', () => {
    expect(isFound(findTestWindow(frame(800, 600, desktop), W))).toBe(false);
  });
});
