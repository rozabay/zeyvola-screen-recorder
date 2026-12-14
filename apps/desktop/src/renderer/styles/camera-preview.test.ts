import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The camera preview on the recording setup screen must show the picture the way it is recorded
// (and the way other recording apps show it), not flipped like a mirror.
describe('kayıt ekranındaki kamera önizlemesi', () => {
  it('görüntüyü aynalamıyor', () => {
    const css = readFileSync(join(__dirname, 'app.css'), 'utf8');
    const rules = css.split('}').filter((r) => /\.cam-preview\s+video\s*\{/.test(r));
    expect(rules.length).toBeGreaterThan(0);
    for (const r of rules) expect(r).not.toMatch(/scale\s*X?\s*\(\s*-1|rotateY\s*\(\s*180/);
  });
});
