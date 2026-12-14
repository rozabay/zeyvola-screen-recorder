import { describe, expect, it } from 'vitest';
import { secondsToTicks as sec } from '@zeyvola/timing';
import {
  History, addRecording, createProject, evaluate, parseProject, serializeProject, setDarkLead, sourceMediaTime, type Recording,
} from './index';

/** A recording whose camera started 0.26 s after the screen (no countdown), as measured on a real one. */
function rec(darkLead?: number): Recording {
  return {
    id: 'r1', createdAt: '2026-12-10T00:00:00Z', duration: sec(8),
    sources: {
      screen: { kind: 'screen', file: 'media/s.mp4', mime: 'video/mp4', width: 2344, height: 1904, fps: 60, startOffset: sec(0.017), duration: sec(8) },
      camera: {
        kind: 'camera', file: 'media/c.mp4', mime: 'video/mp4', width: 1920, height: 1080, fps: 30, startOffset: sec(0.26), duration: sec(7.7),
        ...(darkLead !== undefined ? { darkLead: sec(darkLead) } : {}),
      },
    },
    capture: { backend: 'native-macos', platform: 'test', target: { kind: 'window', label: 'Pencere', bounds: { x: 0, y: 0, w: 1172, h: 952 }, scaleFactor: 2 }, cursorInFrames: false, hasClicks: true },
    syncOffsets: {}, markers: [],
  };
}

const camTime = (r: Recording, s: number) => evaluate(addRecording(createProject('Test'), r), sec(s)).camera!.mediaTime;

describe('camera bubble at the start of a recording', () => {
  it('shows the first lit frame, never the black ones a warming-up camera writes first', () => {
    // The camera file starts with 0.1 s of black frames (darkLead). Every frame drawn before
    // the camera's first lit frame takes that frame, and none falls in the black part.
    const r = rec(0.1);
    for (let s = 0; s < 0.36; s += 1 / 60) expect(camTime(r, s)).toBe(sec(0.1));
    // From there on the camera runs with the screen, as before.
    expect(camTime(r, 1)).toBe(sec(1) - sec(0.26));
    expect(camTime(r, 5)).toBe(sec(5) - sec(0.26));
  });

  it('holds the first frame while the camera has not started yet', () => {
    const r = rec(0);
    expect(camTime(r, 0)).toBe(0);
    expect(camTime(r, 0.2)).toBe(0);
    expect(sourceMediaTime(r, 'camera', sec(0.2)).held).toBe(true);
    expect(sourceMediaTime(r, 'camera', sec(0.3)).held).toBe(false);
    // Not measured yet: the file's first frame, as before.
    expect(camTime(rec(), 0)).toBe(0);
  });

  it('keeps a user sync offset', () => {
    const p = addRecording(createProject('Test'), rec(0.1));
    const shifted = { ...p, recordings: { r1: { ...p.recordings.r1!, syncOffsets: { camera: sec(0.5) } } } };
    expect(evaluate(shifted, sec(0.5)).camera!.mediaTime).toBe(sec(0.1));
    expect(evaluate(shifted, sec(2)).camera!.mediaTime).toBe(sec(2) - sec(0.26) - sec(0.5));
  });

  it('is recorded with the source, kept on save and by undo', () => {
    const base = addRecording(createProject('Test'), rec());
    const measured = setDarkLead(base, 'r1', 'camera', sec(0.1));
    expect(measured.recordings.r1!.sources.camera!.darkLead).toBe(sec(0.1));
    expect(setDarkLead(measured, 'r1', 'camera', sec(0.1))).toBe(measured);
    expect(setDarkLead(base, 'nope', 'camera', sec(0.1))).toBe(base);
    expect(parseProject(JSON.parse(serializeProject(measured))).recordings.r1!.sources.camera!.darkLead).toBe(sec(0.1));

    // A fact about the file is written into every state, so undoing an edit does not bring the black frames back.
    const h = new History(base);
    h.push({ ...base, name: 'Edited' });
    h.mapAll((p) => setDarkLead(p, 'r1', 'camera', sec(0.1)));
    expect(h.present.recordings.r1!.sources.camera!.darkLead).toBe(sec(0.1));
    expect(h.undo()).toBe(true);
    expect(h.present.name).toBe('Test');
    expect(h.present.recordings.r1!.sources.camera!.darkLead).toBe(sec(0.1));
    expect(h.canUndo).toBe(false);
  });
});
