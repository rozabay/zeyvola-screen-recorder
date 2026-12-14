import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scrollToShow } from './timeline-scroll';

const LABEL_W = 128;
/** The visible part of the timeline (px from time 0) at scroll `s` in a view `width` wide. */
const visible = (s: number, width: number) => ({ from: s, to: s + width - LABEL_W });

describe('scrolling the timeline to a new clip', () => {
  it('stays at the start when a video is added to an empty project', () => {
    // A 6 s video fitted into a 1272 px wide timeline: the content (clip, trailing space and the
    // "+ Video ekle" button) is a little wider than the view. Scrolling to its very end cut off
    // the clip's first second, the playhead and the row hints.
    const width = 1272;
    const pps = (width - LABEL_W - 60) / 6;
    const s = scrollToShow({ start: 0, end: 6 * pps }, { width, labelW: LABEL_W });
    expect(s).toBe(0);
  });

  it('shows a clip added after a long recording, start and end', () => {
    const width = 1000;
    const clip = { start: 3000, end: 3400 };
    const s = scrollToShow(clip, { width, labelW: LABEL_W });
    const v = visible(s, width);
    expect(v.from).toBeLessThanOrEqual(clip.start);
    expect(v.to).toBeGreaterThanOrEqual(clip.end);
    // As much of the timeline before it as fits.
    expect(v.to - clip.end).toBeLessThan(40);
  });

  it('shows a clip longer than the view from its start', () => {
    const width = 1000;
    const clip = { start: 3000, end: 6000 };
    const v = visible(scrollToShow(clip, { width, labelW: LABEL_W }), width);
    expect(v.from).toBeLessThanOrEqual(clip.start);
    expect(clip.start - v.from).toBeLessThan(40);
  });

  it('is what the timeline uses after a video is added', () => {
    const src = readFileSync(join(import.meta.dirname, 'Timeline.tsx'), 'utf8');
    const add = src.slice(src.indexOf('const addVideo'), src.indexOf('const addLane'));
    expect(add).toContain('scrollToShow(');
    expect(add).not.toContain('scrollWidth');
  });
});
