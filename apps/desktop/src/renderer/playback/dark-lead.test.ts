import { describe, expect, it } from 'vitest';
import { isBlackFrame } from './dark-lead';

const W = 32;
const H = 18;

/** An RGBA frame, the color of each pixel from `at(x, y)`. */
function frame(at: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [r, g, b] = at(x, y);
      px.set([r, g, b, 255], (y * W + x) * 4);
    }
  }
  return px;
}

/** Repeatable noise in 0..1. */
const noise = (x: number, y: number) => ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1 + 1) % 1;

describe('black camera frames', () => {
  it('finds the frames a warming-up camera writes', () => {
    expect(isBlackFrame(frame(() => [0, 0, 0]))).toBe(true);
    // Sensor noise on black.
    expect(isBlackFrame(frame((x, y) => { const v = Math.round(noise(x, y) * 8); return [v, v, v]; }))).toBe(true);
    // A few bright pixels (a status light) do not make a picture.
    expect(isBlackFrame(frame((x, y) => (x === 3 && y < 4 ? [255, 255, 255] : [2, 2, 2])))).toBe(true);
  });

  it('keeps every frame with a picture in it, dark ones too', () => {
    // A face in a dim room: dark background, a lit part in the middle.
    expect(isBlackFrame(frame((x, y) => (Math.hypot(x - 16, y - 9) < 6 ? [120, 90, 80] : [12, 12, 14])))).toBe(false);
    // An evenly dim picture.
    expect(isBlackFrame(frame((x, y) => { const v = 30 + Math.round(noise(x, y) * 20); return [v, v, v]; }))).toBe(false);
    // A camera still adjusting: much darker than it will be, but already showing something.
    expect(isBlackFrame(frame((x, y) => { const v = Math.round(noise(x, y) * 60); return [v, v, v]; }))).toBe(false);
  });
});
