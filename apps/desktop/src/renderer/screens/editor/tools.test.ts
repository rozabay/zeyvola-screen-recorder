import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { addRecording, createProject, type Recording } from '@zeyvola/project-model';
import { secondsToTicks as sec } from '@zeyvola/timing';
import { Segmented } from '../../ui/controls';
import { cssDeclarations } from '../../testing/css-rules';
import { toolOptions, toolUnavailable } from './tools';

function project(withCamera: boolean) {
  const rec: Recording = {
    id: 'r1', createdAt: '2026-12-10T00:00:00Z', duration: sec(10),
    sources: {
      screen: { kind: 'screen', file: 'media/s.mp4', mime: 'video/mp4', width: 1920, height: 1080, fps: 60, startOffset: 0, duration: sec(10) },
      ...(withCamera ? { camera: { kind: 'camera' as const, file: 'media/c.mp4', mime: 'video/mp4', width: 1920, height: 1080, fps: 30, startOffset: 0, duration: sec(10) } } : {}),
    },
    capture: { backend: 'native-macos', platform: 'test', target: { kind: 'window', label: 'Pencere', bounds: { x: 0, y: 0, w: 1172, h: 952 }, scaleFactor: 2 }, cursorInFrames: false, hasClicks: true },
    syncOffsets: {}, markers: [],
  };
  return addRecording(createProject('Test'), rec);
}

describe('editing tools', () => {
  it('dims Dinamik kamera in a recording without a camera and says why', () => {
    const camera = toolOptions(project(false)).find((o) => o.value === 'camera')!;
    expect(camera.unavailable).toMatch(/kamera yok/);
    expect(toolUnavailable(project(false), 'camera')).toBe(camera.unavailable);
    // Every other tool stays usable.
    expect(toolOptions(project(false)).filter((o) => o.unavailable).map((o) => o.value)).toEqual(['camera']);
    // With a camera nothing is dimmed.
    expect(toolOptions(project(true)).some((o) => o.unavailable)).toBe(false);
    expect(toolUnavailable(project(true), 'camera')).toBeNull();
  });

  it('draws an unavailable tool dimmed, with its reason on hover', () => {
    const html = renderToStaticMarkup(createElement(Segmented<string>, {
      value: 'select', onChange: () => undefined, options: toolOptions(project(false)),
    }));
    const button = /<button[^>]*>(?:(?!<\/button>).)*Dinamik kamera(?:(?!<button).)*<\/button>/.exec(html)?.[0] ?? '';
    expect(button).toContain('aria-disabled="true"');
    expect(button).toContain('is-unavailable');
    expect(button).toMatch(/title="Bu kayıtta kamera yok/);
    // The others are drawn as before.
    expect(html.match(/aria-disabled/g)).toHaveLength(1);
  });

  it('shows the whole tool hint, on its own line above the tools', () => {
    const css = readFileSync(join(import.meta.dirname, '../../styles/app.css'), 'utf8');
    const hint = cssDeclarations(css, '.stage-toolbar > .tool-hint');
    // Cut off after two lines beside the tools before.
    expect(hint['-webkit-line-clamp']).toBeUndefined();
    expect(hint.overflow).toBeUndefined();
    expect(hint.position).toBe('absolute');
    expect(hint['max-width']).toMatch(/100%/);
    expect(cssDeclarations(css, '.segmented button.is-unavailable').opacity).toBeDefined();
  });
});
