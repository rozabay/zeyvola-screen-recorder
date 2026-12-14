// Which timeline element takes a click is decided by the stylesheet's stacking order, which only a
// browser can exercise (`pnpm smoke` does, with real hit testing). These checks keep the rules that
// matter in place where CI can see them: the playhead's grab strip used to sit above every block,
// so a block starting or ending under the playhead could not be clicked or resized there.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cssDeclarations } from '../../testing/css-rules';

const css = readFileSync(join(import.meta.dirname, '../../styles/app.css'), 'utf8');
const timeline = readFileSync(join(import.meta.dirname, 'Timeline.tsx'), 'utf8');

const declarations = (selector: string) => cssDeclarations(css, selector);

const z = (selector: string) => Number(declarations(selector)['z-index'] ?? 0);

describe('timeline layering', () => {
  it('keeps the playhead grab strip under blocks and clips, above empty row space', () => {
    const strip = z('.tl-playhead-hit');
    expect(strip).toBeGreaterThan(0);
    expect(z('.tl-item')).toBeGreaterThan(strip);
    expect(z('.tl-seg')).toBeGreaterThan(strip);
    // The visible line is drawn above everything but takes no clicks.
    expect(declarations('.tl-playhead')['pointer-events']).toBe('none');
    // The strip must not sit inside the line, whose own z-index would lift it above the blocks.
    const line = timeline.match(/<PlayheadLine store=\{store\}>([\s\S]*?)<\/PlayheadLine>/)?.[1] ?? '';
    expect(line).not.toContain('tl-playhead-hit');
    expect(timeline).toContain('<PlayheadHit');
  });

  it('gives block edges a resize cursor and leaves the middle of short blocks free to move them', () => {
    const grip = declarations('.tl-grip');
    expect(grip.cursor).toBe('ew-resize');
    // Both edges together take less than the whole block, down to short blocks.
    const share = Number(/clamp\(\s*[\d.]+px\s*,\s*([\d.]+)%/.exec(grip.width ?? '')?.[1]);
    expect(share * 2).toBeLessThan(100);
  });
});

describe('Kaydı başlat stays on screen', () => {
  it('pins the start button to the bottom of the window', () => {
    const kural = declarations('.nr-start');
    expect(kural.position).toBe('sticky');
    expect(kural.bottom).toBe('0');
  });
});
