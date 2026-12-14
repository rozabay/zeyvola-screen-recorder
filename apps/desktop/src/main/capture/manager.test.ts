import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptureConfig, CaptureResult, CaptureState, RecoveryNotice } from '@zeyvola/protocol';
import { msToTicks } from '@zeyvola/timing';
import { ProjectStore } from '../projects';
import { CaptureManager } from './manager';
import type { NativeHelperBackend } from './native-helper';
import { RecorderCrash } from './types';
import { WebCaptureBackend } from './web-backend';
import { deferred, FakeBackend, unavailableNative, writeCrashedSession } from './__fixtures__/fake-backend';
import { webmStream } from './__fixtures__/webm';

vi.mock('electron', () => {
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
  return {
    screen: { getAllDisplays: () => [display], getPrimaryDisplay: () => display },
    desktopCapturer: { getSources: async () => [] },
    app: { isPackaged: false, getAppPath: () => '/zeyvola-test-nonexistent' },
  };
});

const config = (over: Partial<CaptureConfig> = {}): CaptureConfig => ({
  target: { kind: 'display', sourceId: 'screen:1:0', displayId: '1', label: 'Ekran 1' },
  cameraDeviceId: null, cameraLabel: null, micDeviceId: null, micLabel: null,
  systemAudio: false, fps: 30, quality: 'high', countdown: 0, backend: 'auto', ...over,
});

const roots: string[] = [];
const managers: CaptureManager[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const m of managers.splice(0)) await m.cancel();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); // the test's own temp folders
});

async function setup(opts: { diskFree?: () => Promise<number>; sleep?: (ms: number) => Promise<void>; windowOpen?: (sourceId: string) => Promise<boolean> } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'zeyvola-manager-test-'));
  roots.push(root);
  const store = new ProjectStore(root);
  await store.init();
  const web = new FakeBackend();
  const native = unavailableNative();
  const hud = { shown: 0, hidden: 0 };
  const sessionStarts: string[] = [];
  const m = new CaptureManager({
    store,
    createCaptureWindow: () => { throw new Error('not used: the web backend is a stand-in'); },
    showHud: () => { hud.shown++; },
    hideHud: () => { hud.hidden++; },
    onSessionStart: (kind) => { sessionStarts.push(kind); },
    backends: { web: web as unknown as WebCaptureBackend, native: native as unknown as NativeHelperBackend },
    // The countdown's second passes at once, but still as a separate turn of the event loop, like a timer.
    sleep: opts.sleep ?? (() => new Promise<void>((r) => setImmediate(r))),
    diskFree: opts.diskFree ?? (async () => 100 * 1024 ** 3),
    ...(opts.windowOpen ? { windowOpen: opts.windowOpen } : {}),
  });
  managers.push(m);
  const phases: CaptureState['phase'][] = [];
  const countdowns: number[] = [];
  m.on('state', (s: CaptureState) => {
    if (phases.at(-1) !== s.phase) phases.push(s.phase);
    if (s.phase === 'countdown' && countdowns.at(-1) !== s.countdown) countdowns.push(s.countdown);
  });
  const finished: CaptureResult[] = [];
  m.on('finished', (r: CaptureResult) => finished.push(r));
  return { m, store, web, native, hud, phases, countdowns, finished, sessionStarts };
}

/** Resolves on the next state with this phase. */
function phase(m: CaptureManager, p: CaptureState['phase']): Promise<CaptureState> {
  return new Promise((resolve) => {
    if (m.state.phase === p) { resolve(m.state); return; }
    const on = (s: CaptureState) => { if (s.phase === p) { m.off('state', on); resolve(s); } };
    m.on('state', on);
  });
}

describe('CaptureManager: a recording from start to finish', () => {
  it('goes preparing → countdown → recording → finishing → idle and saves the recording into a new project', async () => {
    const t = await setup();
    await t.m.start(config({ countdown: 3, projectName: 'Deneme' }));
    expect(t.m.state.phase).toBe('recording');
    expect(t.countdowns).toEqual([3, 2, 1]);
    expect(t.web.calls).toEqual(['prepare', 'start']);
    expect(t.hud.shown).toBe(1);
    expect(t.sessionStarts).toEqual(['display']);

    const r = await t.m.stop();
    expect(r).not.toBeNull();
    expect(r!.notice).toBeUndefined();
    expect(t.phases).toEqual(['preparing', 'countdown', 'recording', 'finishing', 'idle']);
    expect(t.finished).toEqual([r]);
    const project = await t.store.read(r!.projectId);
    expect(project.name).toBe('Deneme');
    expect(project.recordings[r!.recordingId]).toMatchObject({ duration: msToTicks(2000), sources: { screen: { file: `media/${r!.recordingId}/screen.webm` } } });
    expect(project.recordings[r!.recordingId]!.capture.platform).toBe(`${process.platform}-${process.arch}`);
    expect(t.hud.hidden).toBeGreaterThan(0);
  });

  it('records into an existing project when one is named', async () => {
    const t = await setup();
    const { id } = await t.store.create('Var olan');
    await t.m.start(config({ projectId: id }));
    const r = await t.m.stop();
    expect(r?.projectId).toBe(id);
    expect(Object.keys((await t.store.read(id)).recordings)).toEqual([r!.recordingId]);
  });

  it('refuses a second start while one is running', async () => {
    const t = await setup();
    await t.m.start(config());
    await expect(t.m.start(config())).rejects.toThrow('Zaten bir kayıt sürüyor');
    expect(t.web.count('prepare')).toBe(1);
  });

  it('pauses and resumes; paused time is not counted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const t = await setup();
    await t.m.start(config());
    vi.setSystemTime(1_003_000);
    await t.m.pause();
    expect(t.m.state.phase).toBe('paused');
    t.m.mark(); // ignored while paused
    vi.setSystemTime(1_010_000);
    await t.m.resume();
    expect(t.m.state.phase).toBe('recording');
    vi.setSystemTime(1_012_000);
    await (t.m as unknown as { tick(): Promise<void> }).tick();
    expect(t.m.state.elapsedMs).toBe(5000);
    t.m.mark();
    expect(t.web.calls).toEqual(['prepare', 'start', 'pause', 'resume', 'mark']);
  });

  it('pause and resume do nothing outside their phase', async () => {
    const t = await setup();
    await t.m.pause();
    await t.m.resume();
    await t.m.start(config());
    await t.m.resume();
    expect(t.web.calls).toEqual(['prepare', 'start']);
  });

  it('stopping during the countdown keeps nothing and releases the devices', async () => {
    const gate = deferred();
    const t = await setup({ sleep: () => gate.promise });
    const started = t.m.start(config({ countdown: 3 }));
    await phase(t.m, 'countdown');
    expect(await t.m.stop()).toBeNull();
    gate.resolve();
    await started;
    expect(t.m.state.phase).toBe('idle');
    expect(t.web.calls).toEqual(['prepare', 'cancel']);
    expect(t.finished).toEqual([]);
  });

  it('a stop with nothing running returns null', async () => {
    const t = await setup();
    expect(await t.m.stop()).toBeNull();
  });

  it('a second stop while the first is saving returns null and saves once', async () => {
    const t = await setup();
    await t.m.start(config());
    const [a, b] = await Promise.all([t.m.stop(), t.m.stop()]);
    expect(a).not.toBeNull();
    expect(b).toBeNull();
    expect(t.web.count('stop')).toBe(1);
  });
});

describe('CaptureManager: failures', () => {
  it('a device that cannot be opened ends in an error with the reason, and the backend is released', async () => {
    const t = await setup();
    t.web.prepareImpl = async () => { throw new Error('Kamera bulunamadı'); };
    await expect(t.m.start(config())).rejects.toThrow('Kamera bulunamadı');
    expect(t.m.state).toMatchObject({ phase: 'error', message: 'Kamera bulunamadı' });
    expect(t.web.calls).toEqual(['prepare', 'cancel']);
    expect(t.hud.hidden).toBeGreaterThan(0);
    t.m.resetError();
    expect(t.m.state.phase).toBe('idle');
  });

  it('a device failure during the countdown stops the countdown', async () => {
    const t = await setup();
    t.web.prepareImpl = async () => { throw new Error('Mikrofon meşgul'); };
    await expect(t.m.start(config({ countdown: 5 }))).rejects.toThrow('Mikrofon meşgul');
    expect(t.countdowns).toEqual([5]);
  });

  it('a backend that cannot start recording ends in an error', async () => {
    const t = await setup();
    t.web.startImpl = async () => { throw new Error('Kayıt başlatılamadı (zaman aşımı).'); };
    await expect(t.m.start(config())).rejects.toThrow('zaman aşımı');
    expect(t.m.state.phase).toBe('error');
  });

  it('a recording of some length without a screen file is an error, not an empty recording; its folder is kept', async () => {
    const t = await setup();
    await t.m.start(config());
    t.web.stopImpl = async (args) => ({ ...(await import('./__fixtures__/fake-backend')).cleanResult(args), sources: {} });
    expect(await t.m.stop()).toBeNull();
    expect(t.m.state).toMatchObject({ phase: 'error', message: 'Ekran kaydı oluşmadı.' });
    expect(t.finished).toEqual([]);
    expect(existsSync(t.web.args!.outDir)).toBe(true);
  });

  it('the recorder dying while recording: the recording is rebuilt from its files and saved', async () => {
    const t = await setup();
    t.web.startImpl = async (args) => writeCrashedSession(args);
    t.web.probe = async () => [{ name: 'screen.webm', kind: 'video', durationMs: 4200, firstMs: 0, width: 1920, height: 1080 }];
    const recovered = new Promise<RecoveryNotice[]>((r) => t.m.once('recoveries', r));
    await t.m.start(config());
    const id = t.web.args!.recordingId;
    t.web.emit('crashed', new RecorderCrash('kapandı'));
    await phase(t.m, 'idle');
    const notices = await recovered;
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ recordingId: id, recoveredMs: 4200 });
    expect(notices[0]!.message).toContain('4,2 sn kurtarıldı');
    expect(t.finished.map((f) => f.recordingId)).toEqual([id]);
    const project = await t.store.read(t.finished[0]!.projectId);
    expect(project.recordings[id]?.duration).toBe(msToTicks(4200));
    t.m.dismissRecovery(id);
    expect(t.m.recoveryNotices()).toEqual([]);
  });

  it('the recorder dying with nothing playable left: an error that says so', async () => {
    const t = await setup();
    t.web.startImpl = async (args) => writeCrashedSession(args);
    t.web.probe = async () => [{ name: 'screen.webm', error: 'bozuk' }];
    await t.m.start(config());
    t.web.emit('crashed', new RecorderCrash('kapandı'));
    const s = await phase(t.m, 'error');
    expect(s.message).toContain('kurtarılabilecek görüntü kalmadı');
    expect(t.finished).toEqual([]);
  });

  it('the recorder dying while it closes its files is recovered the same way', async () => {
    const t = await setup();
    t.web.startImpl = async (args) => writeCrashedSession(args);
    t.web.probe = async () => [{ name: 'screen.webm', kind: 'video', durationMs: 1000, firstMs: 0 }];
    t.web.stopImpl = async () => { throw new RecorderCrash('dosyalar kapanırken kapandı'); };
    await t.m.start(config());
    const r = await t.m.stop();
    expect(r?.recordingId).toBe(t.web.args!.recordingId);
    expect(t.m.state.phase).toBe('idle');
  });

  it('a crash report after the recording ended is ignored', async () => {
    const t = await setup();
    await t.m.start(config());
    await t.m.stop();
    t.web.emit('crashed', new RecorderCrash('geç'));
    expect(t.m.state.phase).toBe('idle');
  });

  it('the system ending the capture keeps what was recorded and says why', async () => {
    const t = await setup();
    await t.m.start(config());
    t.web.emit('interrupted', new Error('Ekran kaydı durduruldu; o ana kadar kaydedilenler saklanıyor.'));
    const s = await phase(t.m, 'idle');
    expect(s.message).toBeUndefined();
    expect(t.finished).toHaveLength(1);
    // The editor opens with the saved recording and says why it stopped.
    expect(t.finished[0]!.notice).toBe('Ekran kaydı durduruldu; o ana kadar kaydedilenler saklanıyor.');
  });

  // Usage test, 2026-12-10: closing the recorded window ended the recording (saved properly) and
  // nothing said why.
  describe('a window recording that the system ends', () => {
    const windowConfig = () => config({ target: { kind: 'window', sourceId: 'window:4242:0', label: 'Notlar' } });
    const stopped = new Error('Ekran kaydı macOS tarafından durduruldu; o ana kadar kaydedilenler saklanıyor.');

    it('because the window was closed: saved, and the editor says the window was closed', async () => {
      const asked: string[] = [];
      const t = await setup({ windowOpen: async (id) => { asked.push(id); return false; } });
      await t.m.start(windowConfig());
      t.web.emit('interrupted', stopped);
      await phase(t.m, 'idle');
      expect(asked).toEqual(['window:4242:0']);
      expect(t.finished).toHaveLength(1);
      expect(t.finished[0]!.notice).toBe('Kaydedilen pencere kapandığı için kayıt durduruldu.');
      expect(Object.keys((await t.store.read(t.finished[0]!.projectId)).recordings)).toEqual([t.finished[0]!.recordingId]);
    });

    it('with the window still open (the list was asked): the system\'s own reason', async () => {
      const asked: string[] = [];
      const t = await setup({ windowOpen: async (id) => { asked.push(id); return true; } });
      await t.m.start(windowConfig());
      t.web.emit('interrupted', stopped);
      await phase(t.m, 'idle');
      expect(asked).toEqual(['window:4242:0']);
      expect(t.finished[0]!.notice).toBe(stopped.message);
    });

    it('when the window list does not answer: the system\'s own reason, and the recording is still saved', async () => {
      const asked: string[] = [];
      const t = await setup({ windowOpen: async (id) => { asked.push(id); throw new Error('liste alınamadı'); } });
      await t.m.start(windowConfig());
      t.web.emit('interrupted', stopped);
      await phase(t.m, 'idle');
      expect(asked).toEqual(['window:4242:0']);
      expect(t.finished).toHaveLength(1);
      expect(t.finished[0]!.notice).toBe(stopped.message);
    });

    it('only a window recording asks about windows; a display recording never does', async () => {
      const asked: string[] = [];
      const windowOpen = async (id: string) => { asked.push(id); return false; };
      const display = await setup({ windowOpen });
      await display.m.start(config());
      display.web.emit('interrupted', stopped);
      await phase(display.m, 'idle');
      expect(asked).toEqual([]);
      expect(display.finished[0]!.notice).toBe(stopped.message);

      const win = await setup({ windowOpen });
      await win.m.start(windowConfig());
      win.web.emit('interrupted', stopped);
      await phase(win.m, 'idle');
      expect(asked).toEqual(['window:4242:0']);
    });

    it('Finish pressed while the window list is read: saved once, without the notice', async () => {
      const list = deferred<boolean>();
      const t = await setup({ windowOpen: () => list.promise });
      await t.m.start(windowConfig());
      t.web.emit('interrupted', stopped);
      const r = await t.m.stop();
      list.resolve(false);
      await new Promise((res) => setImmediate(res));
      expect(r).not.toBeNull();
      expect(t.finished).toEqual([r]);
      expect(r!.notice).toBeUndefined();
      expect(t.m.state.phase).toBe('idle');
    });
  });

  it('low disk space stops the recording safely and keeps it', async () => {
    const t = await setup({ diskFree: async () => 1024 ** 3 });
    await t.m.start(config());
    await (t.m as unknown as { tick(): Promise<void> }).tick();
    const s = await phase(t.m, 'idle');
    // The reason is still there after the recording is saved, not only while it closes: with the
    // saved recording, which the editor opens with (not in the idle state, shown on the home screen).
    expect(s.message).toBeUndefined();
    expect(t.finished).toHaveLength(1);
    expect(t.finished[0]!.notice).toBe('Disk alanı azaldı; kayıt güvenli şekilde durduruldu.');
  });
});

describe('CaptureManager: cancelling while a recording is still being set up', () => {
  it('a cancel while the devices are still opening stays a cancel (no error when they fail later)', async () => {
    const t = await setup();
    const opening = deferred();
    t.web.prepareImpl = () => opening.promise;
    const started = t.m.start(config());
    await phase(t.m, 'preparing');
    await vi.waitFor(() => expect(t.web.calls).toContain('prepare'));
    await t.m.cancel();
    expect(t.m.state.phase).toBe('idle');
    // The cancelled backend gives up on its devices a little later.
    opening.reject(new Error('Kamera veya mikrofon hazırlanamadı (zaman aşımı).'));
    await started.catch(() => undefined);
    expect(t.m.state.phase).toBe('idle');
    expect(t.m.state.message).toBeUndefined();
  });

  it('a late answer from a cancelled start does not touch the recording started after it', async () => {
    const t = await setup();
    const opening = deferred();
    t.web.prepareImpl = () => opening.promise;
    const first = t.m.start(config());
    await vi.waitFor(() => expect(t.web.calls).toContain('prepare'));
    await t.m.cancel();

    t.web.prepareImpl = async () => undefined;
    await t.m.start(config());
    expect(t.m.state.phase).toBe('recording');
    const second = t.web.args!.recordingId;

    opening.reject(new Error('Kamera veya mikrofon hazırlanamadı (zaman aşımı).'));
    await first.catch(() => undefined);
    expect(t.m.state.phase).toBe('recording');
    expect(t.web.count('cancel')).toBe(1);
    const r = await t.m.stop();
    expect(r?.recordingId).toBe(second);
  });

  it('a cancel right after start, while the project is being made, never starts recording', async () => {
    const t = await setup();
    const started = t.m.start(config());
    await t.m.cancel();
    await started;
    expect(t.web.calls).not.toContain('start');
    expect(t.m.state.phase).toBe('idle');
  });

  it('a stop right after start, while the project is being made, never starts recording', async () => {
    const t = await setup();
    const started = t.m.start(config());
    expect(await t.m.stop()).toBeNull();
    await started;
    expect(t.web.calls).not.toContain('start');
    expect(t.m.state.phase).toBe('idle');
  });

  it('a start that the backend confirms after a cancel does not come back as recording', async () => {
    const t = await setup();
    const starting = deferred();
    t.web.startImpl = () => starting.promise;
    const first = t.m.start(config());
    await vi.waitFor(() => expect(t.web.calls).toContain('start'));
    await t.m.cancel();
    starting.resolve(); // the cancelled backend answers late
    await first;
    expect(t.m.state.phase).toBe('idle');
    expect(t.hud.shown).toBe(1);
  });
});

describe('CaptureManager: a cancel while the recording is being saved', () => {
  it('does not throw the recording away', async () => {
    const t = await setup();
    const closing = deferred<void>();
    t.web.stopImpl = async (args) => { await closing.promise; return (await import('./__fixtures__/fake-backend')).cleanResult(args); };
    await t.m.start(config());
    const stopped = t.m.stop();
    await phase(t.m, 'finishing');
    await t.m.cancel(); // e.g. "Kaydı iptal et" in the tray menu, which stays enabled while saving
    closing.resolve();
    const r = await stopped;
    expect(r).not.toBeNull();
    expect(t.web.count('cancel')).toBe(0);
    expect(Object.keys((await t.store.read(r!.projectId)).recordings)).toEqual([r!.recordingId]);
  });
});

// Usage test, 2026-12-10 (macOS, native recorder): a recording cancelled with × left its camera,
// microphone and screen files on disk and an empty project in the list. A recording finished about
// 0.2 s after it began showed a raw English helper message and left an empty project too.
describe('CaptureManager: a session that keeps nothing leaves nothing behind', () => {
  /** What the native recorder has written into the recording folder by then. */
  const leaveFiles = async (args: { outDir: string }) => {
    mkdirSync(args.outDir, { recursive: true });
    for (const f of ['camera.mp4', 'mic.m4a', 'screen.mp4', 'cursor.jsonl', 'session.jsonl']) writeFileSync(join(args.outDir, f), 'x');
  };
  const projectFolders = (t: { store: ProjectStore }) => readdirSync(t.store.root);

  it('a cancelled recording: its files and the project made for it are removed', async () => {
    const t = await setup();
    t.web.startImpl = leaveFiles;
    await t.m.start(config({ projectName: 'İptal' }));
    const dir = t.web.args!.outDir;
    expect(existsSync(join(dir, 'camera.mp4'))).toBe(true);
    await t.m.cancel();
    expect(existsSync(dir)).toBe(false);
    expect(await t.store.list()).toEqual([]);
    expect(projectFolders(t)).toEqual([]);
    expect(t.m.state).toMatchObject({ phase: 'idle', message: undefined });
  });

  it('a cancelled recording into an existing project: only its own folder goes; the project and its recordings stay', async () => {
    const t = await setup();
    await t.m.start(config({ projectName: 'Var olan' }));
    const kept = (await t.m.stop())!;
    t.web.startImpl = leaveFiles;
    await t.m.start(config({ projectId: kept.projectId }));
    const dir = t.web.args!.outDir;
    await t.m.cancel();
    expect(existsSync(dir)).toBe(false);
    expect(Object.keys((await t.store.read(kept.projectId)).recordings)).toEqual([kept.recordingId]);
    expect(existsSync(join(t.store.dirOf(kept.projectId), 'media', kept.recordingId))).toBe(true);
  });

  it('an existing project that is still empty is not removed when its recording is cancelled', async () => {
    const t = await setup();
    const { id } = await t.store.create('Boş ama benim');
    await t.m.start(config({ projectId: id }));
    await t.m.cancel();
    expect((await t.store.list()).map((p) => p.id)).toEqual([id]);
  });

  it('a cancel while the project is still being made leaves no project', async () => {
    const t = await setup();
    const started = t.m.start(config({ projectName: 'Yarım' }));
    await t.m.cancel();
    await started;
    expect(await t.store.list()).toEqual([]);
    expect(projectFolders(t)).toEqual([]);
  });

  it('a start that fails (camera busy) leaves no project behind', async () => {
    const t = await setup();
    t.web.prepareImpl = async () => { throw new Error('Kamera veya mikrofon başka bir uygulama tarafından kullanılıyor.'); };
    await expect(t.m.start(config({ projectName: 'Başlamayan' }))).rejects.toThrow('kullanılıyor');
    expect(t.m.state.phase).toBe('error');
    expect(await t.store.list()).toEqual([]);
  });

  it('Finish before the recording began: nothing is kept, no project, and a plain notice says so', async () => {
    const gate = deferred();
    const t = await setup({ sleep: () => gate.promise });
    const started = t.m.start(config({ countdown: 3, projectName: 'Geri sayımda bitti' }));
    await phase(t.m, 'countdown');
    expect(await t.m.stop()).toBeNull();
    gate.resolve();
    await started;
    expect(t.m.state).toMatchObject({ phase: 'idle', message: 'Kayıt başlamadan durduruldu; kaydedilmedi.' });
    expect(await t.store.list()).toEqual([]);
    t.m.resetError(); // the notice's "Kapat"
    expect(t.m.state.message).toBeUndefined();
  });

  it('Finish a moment after the recording began, before the screen had a frame: "too short", not an error; nothing left', async () => {
    const t = await setup();
    t.web.startImpl = leaveFiles;
    t.web.stopImpl = async (args) => ({ ...(await import('./__fixtures__/fake-backend')).cleanResult(args, 150), sources: {} });
    await t.m.start(config({ projectName: 'Çok kısa' }));
    const dir = t.web.args!.outDir;
    expect(await t.m.stop()).toBeNull();
    expect(t.m.state).toMatchObject({ phase: 'idle', message: 'Kayıt çok kısaydı; kaydedilmedi.' });
    expect(t.finished).toEqual([]);
    expect(existsSync(dir)).toBe(false);
    expect(await t.store.list()).toEqual([]);
    // The next recording starts without the old notice.
    t.web.stopImpl = async (args) => (await import('./__fixtures__/fake-backend')).cleanResult(args);
    await t.m.start(config());
    expect(t.m.state.message).toBeUndefined();
  });
});

// Usage test, 2026-12-10: after the app was killed mid-recording, the next start must find the
// recording, add it to its project and say so; one that cannot be rebuilt must be reported too
// (it used to be set aside without a word).
describe('CaptureManager: recordings left behind by an app that was killed', () => {
  async function leftBehind(t: { store: ProjectStore }, screen: number[] | string) {
    const { id } = await t.store.create('Yarıda kalan');
    const recordingId = 'rec_0123456789abcdef';
    const outDir = await t.store.mediaDir(id, recordingId);
    const bounds = { x: 0, y: 0, w: 1920, h: 1080 };
    writeCrashedSession({ config: config(), outDir, recordingId, targetBounds: bounds, displayBounds: bounds, scaleFactor: 1 }, 'web');
    writeFileSync(join(outDir, 'screen.webm'), typeof screen === 'string' ? screen : Buffer.from(screen));
    return { id, recordingId };
  }

  it('one that can be rebuilt is added to its project, and the notice says how much came back', async () => {
    const t = await setup();
    const { id, recordingId } = await leftBehind(t, webmStream([{ at: 0, blocks: [0, 1000] }, { at: 2000, blocks: [0, 1000] }]));
    await t.m.recoverAbandoned();
    expect(Object.keys((await t.store.read(id)).recordings)).toEqual([recordingId]);
    const [n] = t.m.recoveryNotices();
    expect(n).toMatchObject({ projectId: id, recordingId });
    expect(n!.message).toMatch(/kurtarıldı ve “Yarıda kalan” projesine eklendi/);
  });

  it('one with nothing playable is reported as not recovered (once), and its files are left where they are', async () => {
    const t = await setup();
    const { id, recordingId } = await leftBehind(t, 'bozuk');
    await t.m.recoverAbandoned();
    expect((await t.store.read(id)).recordings).toEqual({});
    const notices = t.m.recoveryNotices();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ projectId: id, recordingId, recoveredMs: 0 });
    expect(notices[0]!.message).toBe('Yarıda kalan bir kayıt kurtarılamadı: içinde oynatılabilir ekran görüntüsü yok. Dosyaları “Yarıda kalan” projesinin klasöründe duruyor.');
    expect(existsSync(join(t.store.dirOf(id), 'media', recordingId, 'screen.webm'))).toBe(true);
    // The next start does not report it again.
    const next = await setup();
    const again = new CaptureManager({ ...(next.m as unknown as { deps: ConstructorParameters<typeof CaptureManager>[0] }).deps, store: t.store });
    managers.push(again);
    await again.recoverAbandoned();
    expect(again.recoveryNotices()).toEqual([]);
  });
});

describe('CaptureManager: backends and recoveries', () => {
  it('lists both backends and picks the web one when the native one is missing', async () => {
    const t = await setup();
    expect(t.m.backends().map((b) => b.id)).toEqual(['native-macos', 'web']);
    await expect(t.m.start(config({ backend: 'native' }))).rejects.toThrow('test');
    expect(t.m.state.phase).toBe('idle');
    await t.m.start(config({ backend: 'auto' }));
    expect(t.m.state.backend).toBe('web');
  });

  it('carries the microphone level and dropped frames into the state', async () => {
    const t = await setup();
    await t.m.start(config());
    t.web.emit('level', 0.5);
    t.web.emit('status', { droppedFrames: 7 });
    await (t.m as unknown as { tick(): Promise<void> }).tick();
    expect(t.m.state).toMatchObject({ micLevel: 0.5, droppedFrames: 7, diskFreeBytes: 100 * 1024 ** 3 });
  });

  it('passes a request to free the camera on to the windows', async () => {
    const t = await setup();
    const released = vi.fn();
    t.m.on('releaseDevices', released);
    t.web.emit('releaseDevices');
    expect(released).toHaveBeenCalledOnce();
  });

  it('region recordings are placed inside their display', async () => {
    const t = await setup();
    await t.m.start(config({ target: { kind: 'region', sourceId: 'screen:1:0', displayId: '1', label: 'Bölge', region: { x: 100, y: 50, w: 800, h: 600 } } }));
    expect(t.web.args).toMatchObject({ targetBounds: { x: 100, y: 50, w: 800, h: 600 }, displayBounds: { x: 0, y: 0, w: 1920, h: 1080 } });
  });
});
