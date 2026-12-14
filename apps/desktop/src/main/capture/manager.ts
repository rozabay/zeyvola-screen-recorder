import { EventEmitter } from 'node:events';
import { readdir, readFile, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { desktopCapturer, nativeImage, screen, type BrowserWindow } from 'electron';
import { newId, type Rect, type Recording } from '@zeyvola/project-model';
import type { BackendInfo, CaptureConfig, CaptureResult, CaptureState, CaptureTarget, RecoveryNotice, SourceInfo } from '@zeyvola/protocol';
import { msToTicks } from '@zeyvola/timing';
import { localeOf } from '../../shared/i18n';
import type { ProjectStore } from '../projects';
import { currentLang, tm } from '../settings';
import type { ProbedFile } from './helper-client';
import { NativeHelperBackend } from './native-helper';
import { parseSessionLog, recoverAbandoned, recoverFolder, SESSION_FILE, type FolderResult, type ProjectEntry, type RecoveryDeps } from './recovery';
import { RecorderCrash, type CaptureBackend } from './types';
import { isPortalSourceId, listingGroups, lookupTypes } from './sources';
import { WebCaptureBackend } from './web-backend';
import { waylandSession } from './session-type';
import { probeWebmFolder } from './webm-probe';

export interface ManagerDeps {
  store: ProjectStore;
  createCaptureWindow: () => BrowserWindow;
  showHud: (displayBounds: Rect) => void;
  hideHud: (temporarily?: boolean) => void;
  /** A session begins (countdown starts): get our own windows out of the way. */
  onSessionStart?: (targetKind: 'display' | 'window' | 'region') => void;
  /** Resolves once it is safe to record (e.g. minimize animations have finished). */
  beforeRecording?: () => Promise<void>;
  /** Tests: stand-ins for the recording backends, the countdown's wait and the free-space check. */
  backends?: { web?: WebCaptureBackend; native?: NativeHelperBackend };
  sleep?: (ms: number) => Promise<void>;
  diskFree?: (dir: string) => Promise<number>;
  /** Whether the window a source id names is still open (tests: a stand-in for the system's window list). */
  windowOpen?: (sourceId: string) => Promise<boolean>;
}

/** `newProject`: the session made the project (rather than recording into one the user chose). */
type Session = { projectId: string; recordingId: string; outDir: string; startedAt: number; newProject: boolean; target: CaptureTarget };
/** What a session that ends up keeping nothing has written so far (see discard). */
type Leftovers = { projectId: string; outDir: string | null; newProject: boolean };

/**
 * A recording stopped this soon may have no screen frame yet (the native helper had none ~0.15 s
 * in): that is "too short", not a failed recording.
 */
const TOO_SHORT_TICKS = msToTicks(1000);
type Recovered = Extract<FolderResult, { status: 'recovered' }>;
/** A recording found on disk at start: rebuilt and added, or nothing in it could be played. */
type FoundRecording = { projectId: string; recordingId: string; recoveredMs: number; lost: boolean; projectName: string };

// `message` is listed so that spreading IDLE over a state clears an old message too.
const IDLE: CaptureState = { phase: 'idle', backend: null, elapsedMs: 0, countdown: 0, micLevel: 0, droppedFrames: 0, diskFreeBytes: null, devicesReady: false, message: undefined };

/**
 * Orchestrates one recording session: backend choice, countdown, status, saving into a project.
 * If the recorder dies, the recording is rebuilt from its files (recovery.ts), both right away
 * and, for sessions lost with the app itself, on the next start (recoverAbandoned).
 * Events: 'state', 'finished', 'recoveries' (RecoveryNotice[]), 'releaseDevices', 'recordingStarted'.
 */
export class CaptureManager extends EventEmitter {
  state: CaptureState = { ...IDLE };
  readonly web: WebCaptureBackend;
  readonly native: NativeHelperBackend;
  private active: CaptureBackend | null = null;
  private session: Session | null = null;
  /** Recordings rebuilt (or found but not rebuildable) after a crash, until the user dismisses them. */
  private recovered: FoundRecording[] = [];
  private statusTimer: NodeJS.Timeout | null = null;
  private elapsedBase = 0;
  private runningSince = 0;
  /** Shown after the session ends (for example why it stopped early). */
  private notice: string | undefined;
  /**
   * Bumped by cancel(). A start() that began before the cancel is stale: whatever its awaits
   * return later (a failed device, a finished countdown) must not touch the state, nor the
   * backend that a newer start() may already be using.
   */
  private generation = 0;

  constructor(private readonly deps: ManagerDeps) {
    super();
    this.web = deps.backends?.web ?? new WebCaptureBackend(deps.createCaptureWindow);
    this.native = deps.backends?.native ?? new NativeHelperBackend();
    for (const b of [this.web, this.native] as CaptureBackend[]) {
      b.on('level', (v: number) => { this.state.micLevel = v; });
      b.on('status', (s: { droppedFrames: number }) => { this.state.droppedFrames = s.droppedFrames; });
      b.on('error', (e: Error) => this.fail(e));
      b.on('crashed', (e: Error) => void this.crashed(e));
      b.on('interrupted', (e: Error) => this.interrupted(e));
      b.on('releaseDevices', () => this.emit('releaseDevices'));
    }
  }

  backends(): BackendInfo[] {
    return [this.native.info, this.web.info];
  }

  private set(patch: Partial<CaptureState>): void {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }

  async listSources(): Promise<SourceInfo[]> {
    const displays = screen.getAllDisplays();
    const primaryId = String(screen.getPrimaryDisplay().id);
    const isPrimary = (s: SourceInfo) => s.kind === 'display' && s.displayId === primaryId;
    // Wayland: desktopCapturer.getSources() either returns nothing usable or opens the portal's
    // share dialog just to list. The list is built from the displays Electron knows; the real
    // choice happens in the portal dialog at recording time. On X11, screens and windows are
    // asked one after the other: together, Chromium's screen capturer can fail to start.
    const sources = waylandSession()
      ? this.syntheticWaylandSources(displays)
      : (await Promise.all(listingGroups().map((types) => desktopCapturer.getSources({ types, thumbnailSize: { width: 480, height: 300 }, fetchWindowIcons: true })))).flat();
    return sources.map((s): SourceInfo => {
      const isScreen = s.id.startsWith('screen:');
      // A screen picked in the Wayland portal's dialog names no display: its place on the desktop is
      // known only when there is a single display (otherwise no bounds, so no region on it).
      const d = isScreen ? displays.find((x) => String(x.id) === s.display_id) ?? (displays.length === 1 ? displays[0] : undefined) : undefined;
      return {
        id: s.id,
        kind: isScreen ? 'display' : 'window',
        name: s.name,
        displayId: s.display_id || undefined,
        thumbnail: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL(),
        appIcon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
        bounds: d ? { x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height } : undefined,
        scaleFactor: d?.scaleFactor,
      };
    }).filter((s) => s.kind === 'display' || !/^(Zeyvola|Electron)$/.test(s.name))
      // The main display first: the recording screen preselects the first entry, and the
      // pointer is usually on the main display (recording another screen leaves no zooms).
      .sort((a, b) => Number(isPrimary(b)) - Number(isPrimary(a)));
  }

  /**
   * The source list on Wayland, built without asking the portal. A display entry per screen, and
   * for windows one entry that says the choice happens in the portal's own dialog: the portal
   * decides what is shared, and a list of windows is something Wayland does not give an
   * application at all. Asking desktopCapturer here would be both empty and a second prompt.
   */
  private syntheticWaylandSources(displays: Electron.Display[]): Electron.DesktopCapturerSource[] {
    const asSource = (id: string, name: string, displayId: string): Electron.DesktopCapturerSource => ({
      id, name, display_id: displayId, thumbnail: nativeImage.createEmpty(), appIcon: nativeImage.createEmpty(),
    });
    const screens = displays.map((d, i) => asSource(
      `screen:${d.id}:0`, displays.length > 1 ? `${tm('Ekran')} ${i + 1} (${d.size.width}×${d.size.height})` : tm('Tüm ekran'), String(d.id)));
    const windows = [asSource('window:0:0', tm('Paylaşım penceresinde seç'), displays[0] ? String(displays[0].id) : '0')];
    return [...screens, ...windows];
  }

  private pickBackend(config: CaptureConfig): CaptureBackend {
    if (config.backend === 'web') return this.web;
    if (config.backend === 'native') {
      if (!this.native.info.available) throw new Error(this.native.info.reason ?? tm("Yerel kayıt kullanılamıyor"));
      return this.native;
    }
    return this.native.info.available ? this.native : this.web;
  }

  async start(config: CaptureConfig): Promise<void> {
    if (this.state.phase !== 'idle' && this.state.phase !== 'error') throw new Error(tm("Zaten bir kayıt sürüyor"));
    const backend = this.pickBackend(config);
    const generation = ++this.generation;
    const stale = () => generation !== this.generation;
    this.set({ ...IDLE, phase: 'preparing', backend: backend.info.id });
    // Until the session exists, this start owns what it made: a cancel cannot see it yet.
    let made: Leftovers | null = null;
    try {
      const store = this.deps.store;
      const projectId = config.projectId ?? (await store.create(config.projectName?.trim() || defaultProjectName())).id;
      made = { projectId, outDir: null, newProject: !config.projectId };
      if (stale()) { await this.discard(made); return; }
      const recordingId = newId('rec');
      const outDir = await store.mediaDir(projectId, recordingId);
      made.outDir = outDir;
      if (stale()) { await this.discard(made); return; }
      const displays = screen.getAllDisplays();
      const t = config.target;
      const display = displays.find((d) => String(d.id) === t.displayId) ?? screen.getPrimaryDisplay();
      const displayBounds = { x: display.bounds.x, y: display.bounds.y, w: display.bounds.width, h: display.bounds.height };
      const targetBounds = t.kind === 'region' && t.region
        ? { x: displayBounds.x + t.region.x, y: displayBounds.y + t.region.y, w: t.region.w, h: t.region.h }
        : displayBounds;
      this.session = { projectId, recordingId, outDir, startedAt: Date.now(), newProject: made.newProject, target: t };

      const args = { config, outDir, recordingId, targetBounds, displayBounds, scaleFactor: display.scaleFactor };
      this.deps.showHud(displayBounds);
      this.deps.onSessionStart?.(t.kind);
      this.active = backend;
      // Devices open and warm up while the countdown runs, so recording starts on good frames.
      let prepError: Error | null = null;
      let prepDone = false;
      const prep = (backend.prepare ? backend.prepare(args) : Promise.resolve())
        .then(() => { prepDone = true; this.set({ devicesReady: true }); })
        .catch((e: Error) => { prepError = e; prepDone = true; });
      for (let n = config.countdown; n > 0; n--) {
        this.set({ phase: 'countdown', countdown: n });
        await (this.deps.sleep ?? sleep)(1000);
        if (stale()) return; // cancelled during the countdown
        if (prepError) throw prepError;
      }
      if (!prepDone) this.set({ phase: 'preparing', countdown: 0, message: tm("Kamera hazırlanıyor…") });
      await prep;
      if (stale()) return;
      if (prepError) throw prepError;
      await this.deps.beforeRecording?.();
      if (stale()) return;
      // Chromium capture on macOS and Linux would record our own HUD (neither can exclude windows
      // from the stream the way the native helpers do); hide it and rely on tray + shortcuts.
      if (backend === this.web && (process.platform === 'darwin' || process.platform === 'linux')) this.deps.hideHud(true);
      await backend.start(args);
      // Cancelled while starting: cancel() has already stopped this backend.
      if (stale()) return;
      this.elapsedBase = 0;
      this.runningSince = Date.now();
      this.set({ phase: 'recording', countdown: 0, message: undefined });
      this.emit('recordingStarted', config.target.kind);
      this.statusTimer = setInterval(() => void this.tick(), 250);
    } catch (e) {
      // Cancelled meanwhile: cancel() has cleaned up, and the failure is the cancel's doing.
      if (stale()) return;
      await this.active?.cancel().catch(() => undefined);
      this.active = null;
      this.session = null;
      this.deps.hideHud();
      this.fail(e as Error);
      // Nothing was recorded: the project made for it goes too (the error stays on screen).
      await this.discard(made);
      throw e;
    }
  }

  private async tick(): Promise<void> {
    const running = this.state.phase === 'recording' ? Date.now() - this.runningSince : 0;
    let diskFreeBytes: number | null = this.state.diskFreeBytes;
    if (this.session) {
      try { diskFreeBytes = await (this.deps.diskFree ?? freeBytes)(this.session.outDir); } catch { /* keep last */ }
    }
    this.set({ elapsedMs: this.elapsedBase + running, diskFreeBytes });
    // Stop cleanly before the disk fills up.
    if (diskFreeBytes !== null && diskFreeBytes < 1.5 * 1024 ** 3 && this.state.phase === 'recording') {
      // Kept as the notice too, so the reason is still there once the recording is saved.
      this.notice = tm("Disk alanı azaldı; kayıt güvenli şekilde durduruldu.");
      this.set({ message: tm("Disk alanı azaldı; kayıt güvenli şekilde durduruluyor.") });
      void this.stop();
    }
  }

  async pause(): Promise<void> {
    if (!this.active || this.state.phase !== 'recording') return;
    await this.active.pause();
    this.elapsedBase += Date.now() - this.runningSince;
    this.set({ phase: 'paused' });
  }

  async resume(): Promise<void> {
    if (!this.active || this.state.phase !== 'paused') return;
    await this.active.resume();
    this.runningSince = Date.now();
    this.set({ phase: 'recording' });
  }

  mark(): void {
    if (this.state.phase === 'recording') this.active?.mark();
  }

  async stop(): Promise<CaptureResult | null> {
    // Stopped before recording began (even while the project is still being made): nothing to keep.
    if (this.state.phase === 'countdown' || this.state.phase === 'preparing') {
      await this.cancel();
      this.set({ message: tm("Kayıt başlamadan durduruldu; kaydedilmedi.") });
      return null;
    }
    const backend = this.active;
    const session = this.session;
    if (!session || !backend || this.state.phase === 'finishing') return null;
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = null;
    this.set({ phase: 'finishing' });
    /** Shown once back in idle, when the session kept nothing (a kept one carries its notice in the result). */
    let idleMessage: string | undefined;
    try {
      const r = await backend.stop();
      if (!r.sources.screen && r.durationTicks < TOO_SHORT_TICKS) {
        await this.discard(session);
        idleMessage = tm("Kayıt çok kısaydı; kaydedilmedi.");
        return null;
      }
      const recording: Recording = {
        id: session.recordingId,
        createdAt: new Date(session.startedAt).toISOString(),
        duration: r.durationTicks,
        sources: r.sources,
        cursorFile: r.cursorFile,
        capture: { ...r.capture, platform: `${process.platform}-${process.arch}` },
        syncOffsets: {},
        markers: r.markers,
      };
      if (!recording.sources.screen) throw new Error(tm("Ekran kaydı oluşmadı."));
      await this.deps.store.appendRecording(session.projectId, recording);
      const result: CaptureResult = { projectId: session.projectId, recordingId: session.recordingId, ...(this.notice ? { notice: this.notice } : {}) };
      this.emit('finished', result);
      return result;
    } catch (e) {
      if (e instanceof RecorderCrash) {
        try { return await this.recoverSession(session, backend, e); } catch (err) { this.fail(err as Error); return null; }
      }
      this.fail(e as Error);
      return null;
    } finally {
      this.active = null;
      this.session = null;
      this.deps.hideHud();
      if (this.state.phase !== 'error') this.set({ ...IDLE, message: idleMessage });
      this.notice = undefined;
    }
  }

  async cancel(): Promise<void> {
    // The recording is already being saved (a crashed one rebuilt): too late to throw it away,
    // and cancelling the backend now would delete the files being saved.
    if (this.state.phase === 'finishing') return;
    this.generation++;
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = null;
    const session = this.session;
    // Resolves once the backend has let go of the files, so they can be removed.
    await this.active?.cancel().catch(() => undefined);
    this.active = null;
    this.session = null;
    this.deps.hideHud();
    this.set({ ...IDLE });
    // A cancelled recording is not kept anywhere: what the user threw away must not stay on disk.
    await this.discard(session);
  }

  /**
   * Removes what a session that keeps nothing has written: its recording folder, and the project
   * when the session made it and nothing else is in it. A project the user chose, or one holding
   * any other recording or file, is left alone.
   */
  private async discard(s: Leftovers | null): Promise<void> {
    if (!s) return;
    const store = this.deps.store;
    // Windows: a handle closed a moment ago can still hold the folder briefly.
    const remove = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    try {
      if (s.outDir) await remove(s.outDir);
      if (!s.newProject) return;
      const project = await store.read(s.projectId);
      const dir = store.dirOf(s.projectId);
      if (Object.keys(project.recordings).length > 0 || (await readdir(join(dir, 'media'))).length > 0) return;
      await remove(dir);
      store.forget(s.projectId);
    } catch (e) {
      process.stderr.write(`Kaydedilmeyen oturumun dosyaları silinemedi: ${String(e)}\n`);
    }
  }

  /** The recorder died while recording: rebuild the recording from what reached the disk. */
  private async crashed(e: Error): Promise<void> {
    const session = this.session;
    const backend = this.active;
    const phase = this.state.phase;
    if (!session || !backend || (phase !== 'recording' && phase !== 'paused')) return;
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = null;
    this.set({ phase: 'finishing', message: tm("Kayıt yardımcısı kapandı; kayıt kurtarılıyor…") });
    try {
      await this.recoverSession(session, backend, e);
    } catch (err) {
      this.fail(err as Error);
    } finally {
      this.active = null;
      this.session = null;
      this.deps.hideHud();
      if (this.state.phase !== 'error') this.set({ ...IDLE });
    }
  }

  private async recoverSession(session: Session, backend: CaptureBackend, cause: Error): Promise<CaptureResult> {
    if (!backend.probe) throw cause;
    const r = await recoverFolder(session.projectId, session.outDir, session.recordingId,
      this.recoveryDeps((dir) => this.measureFolder(dir, backend.probe!.bind(backend)), true));
    if (r.status !== 'recovered') throw new Error(tm("Kayıt yardımcısı beklenmedik şekilde kapandı; kurtarılabilecek görüntü kalmadı."));
    await this.noteRecovered(r);
    const result = { projectId: session.projectId, recordingId: session.recordingId };
    this.emit('finished', result);
    return result;
  }

  /**
   * How much of each file can be played. WebM logs (the Chromium path and the Linux helper) are
   * measured here; the other platforms' helpers report it themselves (`--probe-files`).
   */
  private async measureFolder(dir: string, fallback: (dir: string) => Promise<ProbedFile[]>): Promise<ProbedFile[]> {
    let log;
    try { log = parseSessionLog(await readFile(join(dir, SESSION_FILE), 'utf8')); } catch { return fallback(dir); }
    const webm = log?.meta?.backend === 'web' || log?.meta?.backend === 'native-linux';
    if (log && webm && log.tracks.length > 0) {
      const probed = await probeWebmFolder(dir, log.tracks.map((t) => t.name));
      // A real WebM (Linux helper, browser path) is measured here. A placeholder, or a helper
      // that reports its own containers, is answered by `fallback`. If that probe cannot run,
      // the WebM result still says the folder had nothing playable.
      if (probed.some((p) => !p.error && (p.durationMs ?? 0) > 0)) return probed;
      try {
        return await fallback(dir);
      } catch {
        return probed;
      }
    }
    return fallback(dir);
  }

  /** `ownSession`: the folder of the session that just ended, whose helper is known to be gone. */
  private recoveryDeps(probe: (dir: string) => Promise<ProbedFile[]>, ownSession = false): RecoveryDeps {
    const store = this.deps.store;
    return {
      probe,
      hasRecording: async (projectId, recordingId) => recordingId in (await store.read(projectId)).recordings,
      appendRecording: (projectId, recording) => store.appendRecording(projectId, recording),
      platform: `${process.platform}-${process.arch}`,
      fallbackLabel: tm("Kurtarılan kayıt"),
      ...(ownSession ? { isAlive: () => false } : { isBusy: (dir: string) => this.session?.outDir === dir }),
    };
  }

  /**
   * Finds recordings left on disk by a recorder (or app) that stopped unexpectedly and adds
   * them to their projects. Runs once at start. Files of the browser recording path are
   * measured here (webm-probe.ts); native ones by the native helper, when it is present.
   */
  async recoverAbandoned(): Promise<void> {
    const store = this.deps.store;
    const projects: ProjectEntry[] = [];
    for (const { id, dir } of await store.entries()) {
      try { projects.push({ id, dir, recordingIds: new Set(Object.keys((await store.read(id)).recordings)) }); } catch { /* unreadable project */ }
    }
    const probe = async (dir: string): Promise<ProbedFile[]> => {
      // WebM logs are measured here; anything else by the platform's helper, when it is present.
      // A folder that cannot be measured yet is tried again on the next start.
      return this.measureFolder(dir, async () => {
        if (!this.native.info.available) throw new Error('native helper not available');
        return this.native.probe(dir);
      });
    };
    const results = await recoverAbandoned(projects, this.recoveryDeps(probe), (dir, e) => {
      process.stderr.write(`Kurtarma başarısız (${dir}): ${String(e)}\n`);
    });
    for (const r of results) {
      if (r.status === 'recovered') await this.noteRecovered(r);
      // Nothing playable: said once (the folder is marked and not examined again), files untouched.
      else if (r.status === 'empty') await this.noteRecovered({ ...r, recoveredMs: 0 }, true);
    }
  }

  private async noteRecovered(r: Pick<Recovered, 'projectId' | 'recordingId' | 'recoveredMs'>, lost = false): Promise<void> {
    let projectName = '';
    try { projectName = (await this.deps.store.read(r.projectId)).name; } catch { /* shown without a name */ }
    const found: FoundRecording = { projectId: r.projectId, recordingId: r.recordingId, recoveredMs: r.recoveredMs, lost, projectName };
    this.recovered = [...this.recovered.filter((x) => x.recordingId !== r.recordingId), found];
    this.emit('recoveries', this.recoveryNotices());
  }

  /** Built on every read so the text follows the current language. */
  recoveryNotices(): RecoveryNotice[] {
    const seconds = new Intl.NumberFormat(localeOf(currentLang()), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return this.recovered.map((r) => ({
      projectId: r.projectId, recordingId: r.recordingId, recoveredMs: r.recoveredMs,
      message: r.lost
        ? tm("Yarıda kalan bir kayıt kurtarılamadı: içinde oynatılabilir ekran görüntüsü yok. Dosyaları “{project}” projesinin klasöründe duruyor.", { project: r.projectName })
        : tm("Kayıt yarıda kaldı; {seconds} sn kurtarıldı ve “{project}” projesine eklendi.", { seconds: seconds.format(r.recoveredMs / 1000), project: r.projectName }),
    }));
  }

  dismissRecovery(recordingId: string): void {
    this.recovered = this.recovered.filter((r) => r.recordingId !== recordingId);
    this.emit('recoveries', this.recoveryNotices());
  }

  /**
   * The system ended the capture: save what was recorded and say why it stopped. For a window, the
   * usual reason is that it was closed; the system only says the capture ended, so the window list
   * tells (usage test, 2026-12-10: a window recording stopped by itself and nothing said why).
   */
  private interrupted(e: Error): void {
    const running = () => this.state.phase === 'recording' || this.state.phase === 'paused';
    if (!running()) return;
    const session = this.session;
    void (async () => {
      let notice = e.message;
      if (session?.target.kind === 'window' && !(await this.windowOpen(session.target.sourceId))) {
        notice = tm("Kaydedilen pencere kapandığı için kayıt durduruldu.");
      }
      // Finished or cancelled meanwhile, or another session already: nothing to stop here.
      if (!running() || this.session !== session) return;
      this.notice = notice;
      await this.stop();
    })();
  }

  /** Whether a window is still open; true when the system does not answer in time (the reason stays unknown). */
  private async windowOpen(sourceId: string): Promise<boolean> {
    const check = this.deps.windowOpen ?? windowListed;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((r) => { timer = setTimeout(() => r(true), 3000); });
    try {
      return await Promise.race([check(sourceId).catch(() => true), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private fail(e: Error): void {
    this.set({ phase: 'error', message: e.message });
  }

  /** Dismisses an error, or the notice of a session that kept nothing. */
  resetError(): void {
    if (this.state.phase === 'error') this.set({ ...IDLE });
    else if (this.state.phase === 'idle' && this.state.message) this.set({ message: undefined });
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Whether the system still lists the window (no pictures are made for the answer). Where windows are
 * listed only through the desktop portal's dialog (Linux under Wayland, see sources.ts), asking would
 * open that dialog: nothing is asked, and the system's own reason is shown.
 */
async function windowListed(sourceId: string): Promise<boolean> {
  const types = lookupTypes('window');
  // Wayland lists windows only through the portal dialog. Asking would open it; the system's
  // own reason is shown instead.
  if (waylandSession() || !types.length || isPortalSourceId(sourceId)) return true;
  const windows = await desktopCapturer.getSources({ types, thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
  return windows.some((w) => w.id === sourceId);
}

async function freeBytes(dir: string): Promise<number> {
  const s = await statfs(dir);
  return s.bavail * s.bsize;
}

function defaultProjectName(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return tm("Kayıt {date}", { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}` });
}
