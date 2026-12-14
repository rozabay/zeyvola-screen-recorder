// The recording setup screen's last choices, as main keeps them in settings.json (usage test,
// 2026-12-10: every new recording, and every start of the app, began again from Screen 1, system
// sound on and a 3 s countdown).
import { describe, expect, it } from 'vitest';
import { DEFAULT_RECORDING_SETUP, readRecordingSetup, RecordingSetup, Schemas } from './index';

const chosen: RecordingSetup = {
  kind: 'region', displayId: '69733382', cameraOn: false, cameraId: 'a1b2', cameraLabel: 'Harici kamera',
  micOn: true, micId: 'c3d4', micLabel: 'USB mikrofon', systemAudio: false, fps: 30, quality: 'max', countdown: 0,
};

describe('recording setup', () => {
  it('a saved setup reads back as it was saved', () => {
    expect(readRecordingSetup(JSON.parse(JSON.stringify(chosen)))).toEqual(chosen);
  });

  it('nothing saved yet: the defaults (screen, camera and microphone on, system sound on, 60 fps, high, 3 s)', () => {
    expect(readRecordingSetup(undefined)).toEqual(DEFAULT_RECORDING_SETUP);
    expect(readRecordingSetup('bozuk')).toEqual(DEFAULT_RECORDING_SETUP);
    expect(DEFAULT_RECORDING_SETUP).toMatchObject({ kind: 'display', cameraOn: true, micOn: true, systemAudio: true, fps: 60, quality: 'high', countdown: 3 });
  });

  it('a choice that is no longer valid falls back to its default alone; the others are kept', () => {
    const r = readRecordingSetup({ ...chosen, fps: 24, countdown: 10, kind: 'tab', quality: 'ultra' });
    expect(r).toEqual({ ...chosen, fps: 60, countdown: 3, kind: 'display', quality: 'high' });
    expect(readRecordingSetup({ systemAudio: false })).toEqual({ ...DEFAULT_RECORDING_SETUP, systemAudio: false });
  });

  it('never carries which window or area was picked', () => {
    const r = readRecordingSetup({ ...chosen, sourceId: 'window:1234:0', region: { x: 0, y: 0, w: 100, h: 100 } });
    expect(Object.keys(r).sort()).toEqual(Object.keys(DEFAULT_RECORDING_SETUP).sort());
    expect(r).not.toHaveProperty('sourceId');
    expect(r).not.toHaveProperty('region');
  });

  it('main accepts only a whole, valid setup from the window', () => {
    const set = Schemas['settings:setRecordingSetup'];
    expect(set.safeParse(chosen).success).toBe(true);
    for (const bad of [{ ...chosen, fps: 24 }, { ...chosen, countdown: 4 }, { ...chosen, cameraId: 'x'.repeat(513) }, { ...chosen, kind: undefined }]) {
      expect(set.safeParse(bad).success, JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
  });
});
