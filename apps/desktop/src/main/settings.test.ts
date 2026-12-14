import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const userData = await mkdtemp(join(tmpdir(), 'zeyvola-settings-'));
vi.mock('electron', () => ({
  app: { getPath: () => userData, getPreferredSystemLanguages: () => ['tr-TR'], getLocale: () => 'tr' },
}));
const settings = await import('./settings');

afterAll(async () => { await rm(userData, { recursive: true, force: true }); });

describe('settings: last export folder', () => {
  it('remembers the folder across restarts, next to the language', async () => {
    await settings.loadSettings();
    expect(settings.getLastExportFolder()).toBeNull();
    await settings.updateSettings({ language: 'en' });
    await settings.setLastExportFolder('/Volumes/Video/Exports');
    const saved = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8'));
    expect(saved).toEqual({ language: 'en', lastExportFolder: '/Volumes/Video/Exports' });
    // Changing the language keeps the folder.
    await settings.updateSettings({ language: 'tr' });
    expect(JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')).lastExportFolder).toBe('/Volumes/Video/Exports');
  });

  it('ignores a folder that is not an absolute path', async () => {
    await writeFile(join(userData, 'settings.json'), JSON.stringify({ language: 'tr', lastExportFolder: '../escape' }));
    vi.resetModules();
    const fresh = await import('./settings');
    await fresh.loadSettings();
    expect(fresh.getLastExportFolder()).toBeNull();
    await fresh.setLastExportFolder('relative/dir');
    expect(fresh.getLastExportFolder()).toBeNull();
  });

  it('test runs keep it in memory and never write the settings file', async () => {
    vi.resetModules();
    const fresh = await import('./settings');
    await writeFile(join(userData, 'settings.json'), '{"language":"tr"}');
    await fresh.loadSettings({ ephemeral: true });
    await fresh.setLastExportFolder('/tmp/somewhere');
    expect(fresh.getLastExportFolder()).toBe('/tmp/somewhere');
    expect(await readFile(join(userData, 'settings.json'), 'utf8')).toBe('{"language":"tr"}');
  });
});

describe('settings: the recording setup screen\'s last choices', () => {
  const chosen = {
    kind: 'window', displayId: '2', cameraOn: false, cameraId: 'cam-ext', cameraLabel: 'Harici kamera',
    micOn: true, micId: 'mic-usb', micLabel: 'USB mikrofon', systemAudio: false, fps: 30, quality: 'standard', countdown: 0,
  } as const;

  it('come back after the app is started again, next to the language and the export folder', async () => {
    await writeFile(join(userData, 'settings.json'), JSON.stringify({ language: 'en', lastExportFolder: '/Volumes/Video' }));
    vi.resetModules();
    const first = await import('./settings');
    await first.loadSettings();
    expect(first.getRecordingSetup()).toMatchObject({ kind: 'display', cameraOn: true, systemAudio: true, fps: 60, quality: 'high', countdown: 3 });
    await first.setRecordingSetup(chosen);

    vi.resetModules();
    const again = await import('./settings');
    await again.loadSettings();
    expect(again.getRecordingSetup()).toEqual(chosen);
    expect(again.getLastExportFolder()).toBe('/Volumes/Video');
    expect(again.settingsInfo().language).toBe('en');
  });

  it('choices saved in quick succession leave the last one in the file', async () => {
    vi.resetModules();
    const s = await import('./settings');
    await s.loadSettings();
    for (let round = 0; round < 10; round++) {
      const order = [0, 3, 5, 0, 5, 3, 0, 5, 3, 3].map((n, i) => [n, 0, 5, 3][(i + round) % 4]!) as (0 | 3 | 5)[];
      await Promise.all(order.map((countdown) => s.setRecordingSetup({ ...chosen, countdown })));
      expect(JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')).recordingSetup.countdown).toBe(order.at(-1));
    }
  });

  it('a setup written by another version keeps its valid choices and defaults the rest', async () => {
    await writeFile(join(userData, 'settings.json'), JSON.stringify({ language: 'tr', recordingSetup: { ...chosen, fps: 120, kind: 'tab' } }));
    vi.resetModules();
    const s = await import('./settings');
    await s.loadSettings();
    expect(s.getRecordingSetup()).toEqual({ ...chosen, fps: 60, kind: 'display' });
  });

  it('test runs keep them in memory and never write the settings file', async () => {
    await writeFile(join(userData, 'settings.json'), '{"language":"tr"}');
    vi.resetModules();
    const s = await import('./settings');
    await s.loadSettings({ ephemeral: true });
    await s.setRecordingSetup(chosen);
    expect(s.getRecordingSetup()).toEqual(chosen);
    expect(await readFile(join(userData, 'settings.json'), 'utf8')).toBe('{"language":"tr"}');
  });
});
