// The hidden capture window's life around a recording: it may fail to load, its page may crash,
// it may close, the user may cancel while it is still opening, a recorder may stop by itself.
// (Source matching has its own tests in web-backend.test.ts.)
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { desktopCapturer, type BrowserWindow } from 'electron';
import type { CaptureConfig } from '@zeyvola/protocol';
import { ProjectStore } from '../projects';
import { CaptureManager } from './manager';
import type { NativeHelperBackend } from './native-helper';
import { SESSION_FILE } from './recovery';
import { RecorderCrash, type BackendStartArgs } from './types';
import { WebCaptureBackend } from './web-backend';
import { deferred, unavailableNative } from './__fixtures__/fake-backend';
import { FakeCapturePage } from './__fixtures__/fake-window';

// These tests exercise source lookup (X11, macOS, Windows). On a Wayland machine the app
// opens the portal instead, which this stand-in does not drive.
process.env.XDG_SESSION_TYPE = 'x11';
delete process.env.WAYLAND_DISPLAY;

vi.mock('electron', () => {
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
  return {
    desktopCapturer: { getSources: vi.fn() },
    screen: { getCursorScreenPoint: () => ({ x: 10, y: 10 }), getAllDisplays: () => [display], getPrimaryDisplay: () => display },
    app: { isPackaged: false, getAppPath: () => '/zeyvola-test-nonexistent' },
  };
});

// Only `open` is replaced, so a test can hand out a file that cannot be written (disk full).
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, open: vi.fn(real.open) };
});

const SOURCE = { id: 'screen:1:0', name: 'Ekran 1', display_id: '1' };

const roots: string[] = [];
afterEach(() => {
  vi.mocked(desktopCapturer.getSources).mockReset();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); // the test's own temp folders
});

function setup(root = mkdtempSync(join(tmpdir(), 'zeyvola-web-backend-'))) {
  vi.mocked(desktopCapturer.getSources).mockResolvedValue([SOURCE] as never);
  roots.push(root);
  const pages: FakeCapturePage[] = [];
  /** Settings for the next page the backend opens. */
  const nextPage: Partial<Pick<FakeCapturePage, 'load' | 'prepare' | 'go' | 'stop'>> = {};
  const backend = new WebCaptureBackend(() => {
    const page = new FakeCapturePage(backend);
    Object.assign(page, nextPage);
    pages.push(page);
    return page.win as unknown as BrowserWindow;
  });
  const config: CaptureConfig = {
    target: { kind: 'display', sourceId: SOURCE.id, displayId: '1', label: 'Ekran 1' },
    cameraDeviceId: null, cameraLabel: null, micDeviceId: null, micLabel: null,
    systemAudio: false, fps: 30, quality: 'high', countdown: 0, backend: 'web',
  };
  const outDir = join(root, 'media', 'rec_1');
  const args: BackendStartArgs = {
    config, outDir, recordingId: 'rec_1', scaleFactor: 1,
    targetBounds: { x: 0, y: 0, w: 1920, h: 1080 }, displayBounds: { x: 0, y: 0, w: 1920, h: 1080 },
  };
  const events: string[] = [];
  const crashes: Error[] = [];
  const interruptions: Error[] = [];
  backend.on('crashed', (e: Error) => { events.push('crashed'); crashes.push(e); });
  backend.on('interrupted', (e: Error) => { events.push('interrupted'); interruptions.push(e); });
  backend.on('error', () => events.push('error'));
  return { backend, pages, nextPage, args, outDir, events, crashes, interruptions, page: () => pages.at(-1)! };
}

/** Rejects if `p` has not settled within `ms`: a wait that should end at once but hangs. */
function within<T>(p: Promise<T>, ms = 1000): Promise<T> {
  return Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms))]);
}

const sessionLog = (dir: string) => readFileSync(join(dir, SESSION_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { e: string });

async function recording(t: ReturnType<typeof setup>): Promise<void> {
  await fsp.mkdir(t.args.outDir, { recursive: true });
  await t.backend.prepare(t.args);
  await t.backend.start(t.args);
  await t.page().sendChunk();
}

describe('web capture: a normal recording', () => {
  it('prepares, records, stops: the file is kept, the session log ends cleanly and the window is gone', async () => {
    const t = setup();
    await recording(t);
    await t.page().sendChunk();
    const r = await t.backend.stop();
    expect(r.sources.screen).toMatchObject({ file: 'media/rec_1/screen.webm', mime: 'video/webm', width: 1920, height: 1080 });
    expect(statSync(join(t.outDir, 'screen.webm')).size).toBeGreaterThan(1000);
    expect(sessionLog(t.outDir).map((l) => l.e)).toEqual(['session', 'track', 'end']);
    expect(t.page().win.isDestroyed()).toBe(true);
    expect(t.events).toEqual([]);
  });

  it('cancel deletes the files and says so in the session log', async () => {
    const t = setup();
    await recording(t);
    await t.backend.cancel();
    expect(existsSync(join(t.outDir, 'screen.webm'))).toBe(false);
    expect(sessionLog(t.outDir).map((l) => l.e)).toEqual(['session', 'track', 'cancelled']);
    expect(t.page().win.isDestroyed()).toBe(true);
  });

  it('only the capture window may send cw:* messages', async () => {
    const t = setup();
    await fsp.mkdir(t.args.outDir, { recursive: true });
    await t.backend.prepare(t.args);
    expect(t.backend.owns({ sender: t.page().win.wc } as never)).toBe(true);
    expect(t.backend.owns({ sender: {} } as never)).toBe(false);
  });

  it('the page refusing a device fails the preparation with its reason', async () => {
    const t = setup();
    t.nextPage.prepare = 'fail';
    await expect(t.backend.prepare(t.args)).rejects.toThrow('NotAllowedError');
  });
});

describe('web capture: the capture window dies', () => {
  it('a page that cannot load fails the preparation at once instead of waiting forever', async () => {
    const t = setup();
    t.nextPage.load = 'fail';
    await expect(within(t.backend.prepare(t.args))).rejects.toThrow('Kayıt penceresi beklenmedik şekilde kapandı.');
  });

  it('a page that crashes before it is ready fails the preparation at once (not after 20 s)', async () => {
    const t = setup();
    t.nextPage.prepare = 'silent';
    const prepared = t.backend.prepare(t.args);
    await vi.waitFor(() => expect(t.page().win.wc.sent).toContain('cw:prepare'));
    t.page().crash();
    await expect(within(prepared)).rejects.toThrow('Kayıt penceresi beklenmedik şekilde kapandı.');
  });

  it('a page that crashes during the countdown fails the start at once (not after 15 s)', async () => {
    const t = setup();
    await t.backend.prepare(t.args);
    t.page().crash();
    await expect(within(t.backend.start(t.args))).rejects.toThrow('Kayıt penceresi beklenmedik şekilde kapandı.');
  });

  it.each([
    ['its page crashes', (p: FakeCapturePage) => p.crash()],
    ['the window closes', (p: FakeCapturePage) => p.win.destroy()],
  ])('while recording, %s: reported as a crash, the recorded part kept and measurable', async (_what, kill) => {
    const t = setup();
    await recording(t);
    await t.page().sendChunk();
    kill(t.page());
    await vi.waitFor(() => expect(t.events).toEqual(['crashed']));
    expect(t.crashes[0]).toBeInstanceOf(RecorderCrash);
    // Nothing is deleted, and the log has no clean end: recovery rebuilds the recording from it.
    expect(sessionLog(t.outDir).map((l) => l.e)).toEqual(['session', 'track']);
    const probed = await t.backend.probe!(t.outDir);
    expect(probed).toEqual([expect.objectContaining({ name: 'screen.webm', kind: 'video', width: 1920 })]);
    expect(probed[0]!.durationMs).toBeGreaterThan(1900);
    expect(t.page().win.isDestroyed()).toBe(true);
  });

  it('a page that crashes while its files are being closed: stop reports a crash at once (not after 20 s)', async () => {
    const t = setup();
    await recording(t);
    t.page().stop = 'silent';
    const stopped = t.backend.stop();
    await vi.waitFor(() => expect(t.page().win.wc.sent).toContain('cw:stop'));
    t.page().crash();
    await expect(within(stopped)).rejects.toBeInstanceOf(RecorderCrash);
    expect(existsSync(join(t.outDir, 'screen.webm'))).toBe(true);
    expect(t.events).toEqual([]); // reported once, through stop(), not also as an event
  });

  it('pause and resume after the window is gone do not throw', async () => {
    const t = setup();
    await recording(t);
    t.page().win.destroy();
    await vi.waitFor(() => expect(t.events).toEqual(['crashed']));
    await expect(t.backend.pause()).resolves.toBeUndefined();
    await expect(t.backend.resume()).resolves.toBeUndefined();
  });
});

describe('web capture: cancelled while it is still opening', () => {
  it('a cancel while the screen list loads: no window is opened afterwards (no camera left on)', async () => {
    const t = setup();
    const sources = deferred<unknown[]>();
    vi.mocked(desktopCapturer.getSources).mockReturnValueOnce(sources.promise as never);
    const prepared = t.backend.prepare(t.args);
    await vi.waitFor(() => expect(desktopCapturer.getSources).toHaveBeenCalled());
    await t.backend.cancel();
    sources.resolve([SOURCE]);
    await within(prepared).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 50));
    expect(t.pages.every((p) => p.win.isDestroyed())).toBe(true);
    expect(t.pages.flatMap((p) => p.win.wc.sent)).not.toContain('cw:prepare');
  });

  it('a cancel while the page loads: the preparation ends instead of hanging', async () => {
    const t = setup();
    t.nextPage.load = 'none';
    const prepared = t.backend.prepare(t.args);
    await vi.waitFor(() => expect(t.pages).toHaveLength(1));
    await t.backend.cancel();
    await expect(within(prepared)).rejects.toThrow('Kayıt iptal edildi.');
    expect(t.page().win.isDestroyed()).toBe(true);
  });

  it('after a cancelled preparation the next one opens a fresh window', async () => {
    const t = setup();
    t.nextPage.load = 'none';
    const first = t.backend.prepare(t.args);
    await vi.waitFor(() => expect(t.pages).toHaveLength(1));
    await t.backend.cancel();
    await first.catch(() => undefined);
    t.nextPage.load = 'load';
    await within(t.backend.prepare(t.args));
    expect(t.pages).toHaveLength(2);
    expect(t.pages[1]!.win.isDestroyed()).toBe(false);
  });
});

describe('web capture: a recorder stops by itself', () => {
  it('the screen track ending (display unplugged, window closed, sharing stopped) is reported as an interruption', async () => {
    const t = setup();
    await recording(t);
    await t.page().closeAll(); // MediaRecorder stops when its only track ends, and closes its file
    await vi.waitFor(() => expect(t.events).toEqual(['interrupted']));
    expect(t.interruptions[0]!.message).toBe('Ekran kaydı durdu (ekran ayrılmış ya da paylaşım kapatılmış olabilir); o ana kadar kaydedilenler saklanıyor.');
    const r = await within(t.backend.stop());
    expect(r.sources.screen).toBeDefined();
  });

  it('closing the files after stop is not an interruption', async () => {
    const t = setup();
    await recording(t);
    await t.backend.stop();
    expect(t.events).toEqual([]);
  });

  it('a chunk that cannot be written (disk full): interrupted once, the file closed, stop does not wait 20 s', async () => {
    const t = setup();
    const realOpen = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open;
    vi.mocked(fsp.open).mockImplementationOnce(async (path, flags) => {
      const fh = await realOpen(path, flags);
      let writes = 0;
      return new Proxy(fh, {
        get(target, prop) {
          if (prop === 'write') {
            return async (data: Uint8Array) => {
              if (++writes > 1) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
              return target.write(data);
            };
          }
          const v = Reflect.get(target, prop) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
      });
    });
    await recording(t); // first chunk written
    await t.page().sendChunk(); // the disk is full now
    await t.page().sendChunk(); // and later chunks are dropped, not an error each
    await vi.waitFor(() => expect(t.events).toEqual(['interrupted']));
    expect(t.interruptions[0]!.message).toBe('Kayıt diske yazılamadı (disk dolu olabilir); o ana kadar kaydedilenler saklanıyor.');
    t.page().stop = 'silent'; // the page has closed nothing yet; the failed file must not hold up stop
    await expect(within(t.backend.stop())).resolves.toMatchObject({ sources: { screen: expect.anything() } });
  });
});

describe('web capture with the capture manager: what the user ends up with', () => {
  async function managed() {
    const t = setup();
    const root = mkdtempSync(join(tmpdir(), 'zeyvola-web-projects-'));
    roots.push(root);
    const store = new ProjectStore(root);
    await store.init();
    const m = new CaptureManager({
      store,
      createCaptureWindow: () => { throw new Error('the backend below opens its own windows'); },
      showHud: () => undefined, hideHud: () => undefined,
      backends: { web: t.backend, native: unavailableNative() as unknown as NativeHelperBackend },
      sleep: async () => undefined, diskFree: async () => 100 * 1024 ** 3,
    });
    const finished: { projectId: string; recordingId: string; notice?: string }[] = [];
    m.on('finished', (r: { projectId: string; recordingId: string; notice?: string }) => finished.push(r));
    const idle = () => vi.waitFor(() => expect(['idle', 'error']).toContain(m.state.phase), { timeout: 3000 });
    return { ...t, m, store, finished, idle };
  }

  it('the capture page crashing mid-recording: the recording is rebuilt from its file and added to the project', async () => {
    const t = await managed();
    await t.m.start({ ...t.args.config, projectName: 'Çökme' });
    await t.page().sendChunk();
    await t.page().sendChunk();
    t.page().crash('oom');
    await t.idle();
    expect(t.m.state.phase).toBe('idle');
    expect(t.finished).toHaveLength(1);
    const project = await t.store.read(t.finished[0]!.projectId);
    const rec = project.recordings[t.finished[0]!.recordingId]!;
    expect(rec.sources.screen?.file).toMatch(/screen\.webm$/);
    expect(t.m.recoveryNotices()).toHaveLength(1);
  });

  it('the screen track ending mid-recording: the recording stops, is saved and says why', async () => {
    const t = await managed();
    await t.m.start(t.args.config);
    await t.page().sendChunk();
    await t.page().closeAll();
    await t.idle();
    // The reason travels with the saved recording (the editor shows it), not in the idle state.
    expect(t.m.state).toMatchObject({ phase: 'idle', message: undefined });
    expect(t.finished).toHaveLength(1);
    expect(t.finished[0]!.notice).toBe('Ekran kaydı durdu (ekran ayrılmış ya da paylaşım kapatılmış olabilir); o ana kadar kaydedilenler saklanıyor.');
  });

  it('cancelling while the capture window is still loading leaves no window open', async () => {
    const t = await managed();
    t.nextPage.load = 'none';
    const started = t.m.start(t.args.config);
    await vi.waitFor(() => expect(t.pages).toHaveLength(1));
    await t.m.cancel();
    await started;
    expect(t.m.state.phase).toBe('idle');
    expect(t.pages.every((p) => p.win.isDestroyed())).toBe(true);
  });
});
