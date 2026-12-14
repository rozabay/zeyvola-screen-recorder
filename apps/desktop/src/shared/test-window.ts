/**
 * The window the real recording test records on its own (testing/uitest.ts with
 * ZEYVOLA_TEST_REAL_CAPTURE=1): one colour, with a mark of another colour in a known place. In the
 * recording it shows whether the app recorded this window, the whole of it and nothing around it,
 * and the right way round. main.ts opens it (test runs only); testing/frame-measure.ts finds it
 * in a decoded frame. Synthetic content only.
 *
 * Pure: no DOM, no Electron.
 */

export type RGB = [number, number, number];

export const TEST_WINDOW = {
  title: 'Sınama penceresi',
  /** Content size in DIP. 2:1, a shape no display has, so a recorded screen cannot pass for it. */
  width: 600,
  height: 300,
  ground: [0, 190, 255] as RGB,
  /** The mark, as fractions of the content: off the middle, so a mirrored or turned picture shows. */
  mark: { color: [255, 140, 0] as RGB, fx: 0.08, fy: 0.15, fw: 0.3, fh: 0.4 },
} as const;

const css = (c: RGB) => `rgb(${c[0]},${c[1]},${c[2]})`;

/** The window's page, as a data: URL (no file, no network). */
export function testWindowUrl(): string {
  const m = TEST_WINDOW.mark;
  const pct = (f: number) => `${(f * 100).toFixed(2)}%`;
  const html = `<!doctype html><meta charset="utf-8"><title>${TEST_WINDOW.title}</title>`
    + `<body style="margin:0;width:100vw;height:100vh;overflow:hidden;background:${css(TEST_WINDOW.ground)}">`
    + `<div style="position:absolute;left:${pct(m.fx)};top:${pct(m.fy)};width:${pct(m.fw)};height:${pct(m.fh)};background:${css(m.color)}"></div></body>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
