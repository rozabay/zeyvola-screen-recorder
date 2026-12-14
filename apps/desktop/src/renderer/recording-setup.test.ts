// What the recording setup screen preselects (usage test, 2026-12-10): the last choices come back,
// a display or device that is gone gives way to the default without a word, and a window is never
// picked for the person.
import { describe, expect, it } from 'vitest';
import { DEFAULT_RECORDING_SETUP, type SourceInfo } from '@zeyvola/protocol';
import { FIRST_SETUP, initialSource, missingChoice, pickDevice, sourcesFor } from './recording-setup';

const display = (n: number): SourceInfo => ({ id: `screen:${n}:0`, kind: 'display', name: `Ekran ${n}`, displayId: String(n), thumbnail: null });
const win = (n: number, name: string): SourceInfo => ({ id: `window:${n}:0`, kind: 'window', name, thumbnail: null });
const sources = [display(1), display(2), win(11, 'Notlar'), win(12, 'Tarayıcı')];

describe('recording setup: what is selected when it opens', () => {
  it('a display recording starts on the display used last time', () => {
    expect(initialSource('display', sourcesFor('display', sources), '2')).toBe('screen:2:0');
    expect(initialSource('region', sourcesFor('region', sources), '2')).toBe('screen:2:0');
  });

  it('a display that is no longer connected gives way to the first one (the main display)', () => {
    expect(initialSource('display', sourcesFor('display', sources), '7')).toBe('screen:1:0');
    expect(initialSource('display', sourcesFor('display', sources), null)).toBe('screen:1:0');
    expect(initialSource('display', [], '2')).toBeNull();
  });

  it('a window is never picked for the person, not even the first in the list', () => {
    const windows = sourcesFor('window', sources);
    expect(windows.map((s) => s.name)).toEqual(['Notlar', 'Tarayıcı']);
    expect(initialSource('window', windows, '1')).toBeNull();
    expect(initialSource('window', windows, null)).toBeNull();
  });

  it('only windows are offered for a window recording, only displays otherwise', () => {
    expect(sourcesFor('window', sources).every((s) => s.kind === 'window')).toBe(true);
    expect(sourcesFor('display', sources).every((s) => s.kind === 'display')).toBe(true);
    expect(sourcesFor('region', sources).every((s) => s.kind === 'display')).toBe(true);
  });
});

describe('recording setup: "Kaydı başlat" waits for a choice', () => {
  it('without a window picked it does not start, and says a window has to be chosen', () => {
    expect(missingChoice('window', false, false)).toBe('window');
    expect(missingChoice('window', true, false)).toBeNull();
  });

  it('a display recording starts with its display; a region recording also needs its area', () => {
    expect(missingChoice('display', true, false)).toBeNull();
    expect(missingChoice('display', false, false)).toBe('source');
    expect(missingChoice('region', true, false)).toBe('region');
    expect(missingChoice('region', true, true)).toBeNull();
  });
});

describe('recording setup: camera and microphone', () => {
  const cams = [
    { deviceId: 'facetime', label: 'FaceTime HD Camera' },
    { deviceId: 'ext', label: 'Harici kamera' },
  ];

  it('the saved device is used while it is connected', () => {
    expect(pickDevice(cams, 'ext', 'Harici kamera')).toBe('ext');
  });

  it('found by its name when its id changed (another computer, the browser data reset)', () => {
    expect(pickDevice(cams, 'old-id', 'Harici kamera')).toBe('ext');
  });

  it('a device that is gone gives way to the default one without a word', () => {
    expect(pickDevice(cams, 'unplugged', 'Eski kamera')).toBe('facetime');
    expect(pickDevice(cams, null, null)).toBe('facetime');
    expect(pickDevice([], 'ext', 'Harici kamera')).toBe('');
  });

  it('an empty name never matches a device whose name is not known yet', () => {
    expect(pickDevice([{ deviceId: 'a', label: '' }, { deviceId: 'b', label: '' }], 'x', '')).toBe('a');
  });
});

describe('recording setup: the first setup', () => {
  it('the screen falls back to the same defaults as main', () => {
    expect(FIRST_SETUP).toEqual(DEFAULT_RECORDING_SETUP);
  });
});
