// NativeMacBackend around a stand-in helper (__fixtures__/fake-helper.mjs, same line protocol):
// what reaches the capture manager when the helper is refused, dies, is interrupted or cancelled.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptureConfig, RecoveryNotice } from '@zeyvola/protocol';
import { msToTicks } from '@zeyvola/timing';
import { ProjectStore } from '../projects';
import { nativeBackendIdFor } from './helper-client';
import { CaptureManager } from './manager';
import { NativeHelperBackend } from './native-helper';
import { RecorderCrash, type BackendStartArgs } from './types';
import type { WebCaptureBackend } from './web-backend';
import { FakeBackend } from './__fixtures__/fake-backend';

vi.mock('electron', () => {
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 2 };
  return {
    screen: { getAllDisplays: () => [display], getPrimaryDisplay: () => display },
    app: { isPackaged: false, getAppPath: () => '/zeyvola-test-nonexistent' },
  };
});

const FAKE = join(import.meta.dirname, '__fixtures__', 'fake-helper.mjs');
const backend = (mode = 'normal') => new NativeHelperBackend({ command: process.execPath, args: [FAKE, mode] });

const config: CaptureConfig = {
  target: { kind: 'display', sourceId: 'screen:1:0', displayId: '1', label: 'Ekran 1' },
  cameraDeviceId: null, cameraLabel: null, micDeviceId: 'mic-1', micLabel: 'Mikrofon', systemAudio: true,
  fps: 60, quality: 'high', countdown: 0, backend: 'native',
};

const roots: string[] = [];
const live: NativeHelperBackend[] = [];
afterEach(async () => {
  for (const b of live.splice(0)) await b.cancel();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); // the test's own temp folders
});

function argsIn(dir = mkdtempSync(join(tmpdir(), 'zeyvola-native-'))): BackendStartArgs {
  roots.push(dir);
  return { config, outDir: join(dir, 'rec_1'), recordingId: 'rec_1', targetBounds: { x: 0, y: 0, w: 1920, h: 1080 }, displayBounds: { x: 0, y: 0, w: 1920, h: 1080 }, scaleFactor: 2 };
}

function started(mode: string) {
  const b = backend(mode);
  live.push(b);
  const events: { name: string; value: unknown }[] = [];
  for (const name of ['level', 'status', 'error', 'interrupted', 'crashed']) b.on(name, (value: unknown) => events.push({ name, value }));
  return { b, events };
}

describe('native macOS backend with a stand-in helper', () => {
  it('records: microphone level and dropped frames arrive, the files come back as sources', async () => {
    const { b, events } = started('normal');
    const args = argsIn();
    await b.prepare(args);
    await b.start(args);
    b.mark();
    await vi.waitFor(() => expect(events.map((e) => e.name)).toEqual(['level', 'status']));
    expect(events[0]!.value).toBe(0.25);
    const r = await b.stop();
    expect(Object.keys(r.sources).sort()).toEqual(['camera', 'mic', 'screen']); // system audio failed to write: left out
    expect(r.durationTicks).toBe(msToTicks(2000));
    expect(r.capture).toMatchObject({ backend: nativeBackendIdFor(process.platform), hasClicks: true });
    expect(r.markers).toHaveLength(1);
  });

  it('starts without a separate prepare (prepares itself)', async () => {
    const { b } = started('normal');
    const args = argsIn();
    await b.start(args);
    await expect(b.stop()).resolves.toMatchObject({ durationTicks: msToTicks(2000) });
  });

  it('a refused screen permission fails the preparation with what to do, in the user language', async () => {
    const { b } = started('deny-screen');
    await expect(b.prepare(argsIn())).rejects.toThrow('Ekran kaydı izni gerekli.');
  });

  it('the helper dying while recording is reported as a crash (its files can be recovered)', async () => {
    const { b, events } = started('crash-after-go');
    const args = argsIn();
    await b.start(args);
    await vi.waitFor(() => expect(events.map((e) => e.name)).toContain('crashed'));
    const crash = events.find((e) => e.name === 'crashed')!.value;
    expect(crash).toBeInstanceOf(RecorderCrash);
    expect((crash as Error).message).toContain('beklenmedik şekilde kapandı');
  });

  it('macOS ending the screen stream is an interruption, not an error', async () => {
    const { b, events } = started('interrupt');
    await b.start(argsIn());
    await vi.waitFor(() => expect(events.map((e) => e.name)).toContain('interrupted'));
    expect((events.find((e) => e.name === 'interrupted')!.value as Error).message).toBe('Ekran kaydı sistem tarafından durduruldu; o ana kadar kaydedilenler saklanıyor.');
    expect(events.map((e) => e.name)).not.toContain('error');
  });

  it('the helper dying while it closes the files: stop reports a crash, and the files are measured by the probe', async () => {
    const { b } = started('crash-with-files');
    const args = argsIn();
    await b.start(args);
    await expect(b.stop()).rejects.toBeInstanceOf(RecorderCrash);
    expect(await b.probe(args.outDir)).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'screen.mp4', durationMs: 6000 })]));
  });

  it('cancel ends the helper quietly (no crash reported) and a stop afterwards has nothing to stop', async () => {
    const { b, events } = started('normal');
    await b.start(argsIn());
    await b.cancel();
    await new Promise((r) => setTimeout(r, 300));
    expect(events.map((e) => e.name)).not.toContain('crashed');
    await expect(b.stop()).rejects.toThrow('beklenmedik şekilde kapandı');
  });

  // Usage test, 2026-12-10: the files of a cancelled recording stayed on disk. The app now removes
  // the folder after a cancel; that is only safe once the helper has stopped writing to it.
  it('cancel returns only when the helper is gone, so the folder can be removed after it', async () => {
    const { b } = started('slow-cancel');
    const args = argsIn();
    await b.start(args);
    await b.cancel();
    expect(existsSync(join(args.outDir, 'screen.mp4'))).toBe(true);
    expect(readFileSync(join(args.outDir, 'screen.mp4'), 'utf8')).toBe('last frames');
  });
});

describe('native macOS backend with the capture manager', () => {
  it('the helper dying while saving: the recording is rebuilt from its files and added to the project', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zeyvola-native-projects-'));
    roots.push(root);
    const store = new ProjectStore(root);
    await store.init();
    const native = backend('crash-with-files');
    live.push(native);
    const m = new CaptureManager({
      store, createCaptureWindow: () => { throw new Error('not used'); }, showHud: () => undefined, hideHud: () => undefined,
      backends: { native, web: new FakeBackend() as unknown as WebCaptureBackend },
      sleep: async () => undefined, diskFree: async () => 100 * 1024 ** 3,
    });
    const notices = new Promise<RecoveryNotice[]>((r) => m.once('recoveries', r));
    await m.start({ ...config, projectName: 'Yerel' });
    m.mark();
    const r = await m.stop();
    expect(r).not.toBeNull();
    expect(m.state.phase).toBe('idle');
    const rec = (await store.read(r!.projectId)).recordings[r!.recordingId]!;
    expect(rec.duration).toBe(msToTicks(6000));
    expect(rec.sources.screen?.file).toBe(`media/${r!.recordingId}/screen.mp4`);
    expect((await notices)[0]!.recoveredMs).toBe(6000);
  });
});
