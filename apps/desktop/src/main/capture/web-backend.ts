import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync } from 'node:fs';
import { open, readFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { desktopCapturer, screen, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import type { MediaSource, SourceKind } from '@zeyvola/project-model';
import { msToTicks } from '@zeyvola/timing';
import { displayAspectFor } from '../../shared/display-frame';
import { trackSpan } from '../../shared/track-start';
import type { BackendInfo } from '@zeyvola/protocol';
import { removeQuiet } from '../fsutil';
import { tm } from '../settings';
import { BoundsTimeline, CursorTracker } from './cursor-tracker';
import type { ProbedFile } from './helper-client';
import { InputHelper, inputHelperArgs, inputHelperAvailable, inputHelperPath, windowIdOf, type PointerEvent, type WindowBoundsEvent } from './input-helper';
import { parseSessionLog, SESSION_FILE } from './recovery';
import { waylandSession } from './session-type';
import { nowMs, SessionClock } from './session-clock';
import { findMatchingSource, isPortalSourceId, lookupTypes } from './sources';
import { RecorderCrash, type BackendResult, type BackendStartArgs, type CaptureBackend } from './types';
import { probeWebmFolder } from './webm-probe';

interface OpenFile {
  kind: SourceKind;
  name: string;
  path: string;
  mime: string;
  fh: FileHandle;
  queue: Promise<void>;
  bytes: number;
  meta?: TrackMeta;
  /** Sent with the first chunk; written to the session log once the recording clock runs. */
  first?: TrackMeta;
  logged?: boolean;
  /** A write failed (disk full): the file ends at its last whole chunk and takes no more. */
  failed?: boolean;
}

type TrackMeta = { firstFrameMs: number | null; width?: number; height?: number; fps?: number; sampleRate?: number; channels?: number };

const EXT: Record<string, string> = { mp4: 'mp4', webm: 'webm', 'x-matroska': 'mkv' };

function extFor(mime: string, kind: SourceKind): string {
  const sub = mime.split(';')[0]!.split('/')[1] ?? 'webm';
  const e = EXT[sub] ?? 'webm';
  if (kind === 'mic' || kind === 'system') return e === 'mp4' ? 'm4a' : 'weba';
  return e;
}

/**
 * Fallback backend that records through Chromium (getDisplayMedia/getUserMedia +
 * MediaRecorder) in a hidden window. Works on every platform Electron supports, but the
 * cursor is baked into the video and system audio is only available on Windows (Electron
 * loopback limitation). Chromium cannot see clicks; the pointer helper (input-helper.ts)
 * reports them when it is present. For a window recording the helper also follows the window's
 * bounds, and the cursor log is relative to the window as it moves and resizes.
 */
export class WebCaptureBackend extends EventEmitter implements CaptureBackend {
  readonly info: BackendInfo = {
    id: 'web',
    available: true,
    // System audio: Electron's loopback exists on Windows only. Linux records it through the
    // native helper (kayit-linux); this browser path cannot, so the UI offers the native backend.
    capabilities: { separateCursor: false, clicks: inputHelperAvailable(), systemAudio: process.platform === 'win32', pause: true },
  };

  private win: BrowserWindow | null = null;
  private files = new Map<string, OpenFile>();
  private clock = new SessionClock();
  private tracker: CursorTracker | null = null;
  /** Pointer helper for clicks; null when absent or not started. */
  private input: InputHelper | null = null;
  private clicksRecorded = false;
  /** The recorded window's bounds (Electron screen coordinates) as the helper reports them; window recordings only. */
  private windowArea: BoundsTimeline | null = null;
  private markers: number[] = [];
  private args: BackendStartArgs | null = null;
  private startedWaiter: { resolve: (ms: number) => void; reject: (e: Error) => void } | null = null;
  private readyWaiter: { resolve: () => void; reject: (e: Error) => void } | null = null;
  private prepared: Promise<void> | null = null;
  private closedWaiter: (() => void) | null = null;
  /**
   * Rejects (RecorderCrash) when the current capture window's page dies, fails to load or the
   * window closes. Every wait on the page races with it, so none of them hangs on a dead window.
   */
  private gone: Promise<never> | null = null;
  /** Set when the window died during a recording: stop() reports it instead of waiting. */
  private lost: RecorderCrash | null = null;
  /** Bumped by cancel(): a preparation still under way stops at its next step. */
  private generation = 0;
  /** stop() is closing the files: their closing is expected, and a dying window is its to report. */
  private stopping = false;
  private interrupted = false;
  private seq = 0;
  /**
   * session.jsonl in the recording folder, the same log the native helpers keep (recovery.ts):
   * session start, each file once it has data, markers, and the clean end or the cancel. If the
   * app dies mid-recording, the next start rebuilds the recording from it and the files.
   */
  private sessionLog: string | null = null;

  constructor(private readonly createWindow: () => BrowserWindow) {
    super();
  }

  /** True if the IPC event comes from this backend's capture window. */
  owns(e: IpcMainInvokeEvent): boolean {
    return !!this.win && !this.win.isDestroyed() && e.sender === this.win.webContents;
  }

  prepare(args: BackendStartArgs): Promise<void> {
    if (!this.prepared) {
      const generation = this.generation;
      this.prepared = this.doPrepare(args, generation).catch(async (e: unknown) => {
        // After a cancel, the cancel has stopped the helper (and a newer preparation may own one).
        if (generation === this.generation) await this.stopInput();
        throw e;
      });
    }
    return this.prepared;
  }

  private async doPrepare(args: BackendStartArgs, generation: number): Promise<void> {
    // Cancelled meanwhile: stop here, before opening the window and the devices.
    const live = () => { if (generation !== this.generation) throw new Error(tm("Kayıt iptal edildi.")); };
    const step = async <T>(p: Promise<T>): Promise<T> => {
      try { const v = await p; live(); return v; } catch (e) { live(); throw e; }
    };
    this.args = args;
    this.markers = [];
    await step(this.startInput(args, generation));
    const t = args.config.target;
    const loopback = args.config.systemAudio && process.platform === 'win32';
    // Wayland: the source list was built from the displays, without the portal. The share dialog
    // opens inside getSources and needs this window, so the window comes first. The person picks
    // there; the synthetic id cannot select a portal source. Screens only: asking for screens and
    // windows together makes Electron 44 report the choice as a window.
    // Everywhere else the source is looked up before the window opens, among its own kind only,
    // and must still be exactly the one picked. A cancel during that lookup opens no window.
    const win = waylandSession() ? this.openWindow() : null;
    if (!win) {
      const types = lookupTypes(t.kind);
      const src = isPortalSourceId(t.sourceId)
        ? { id: t.sourceId, name: t.label }
        : types.length ? findMatchingSource(await step(desktopCapturer.getSources({ types, thumbnailSize: { width: 0, height: 0 } })), t) : undefined;
      if (!src) throw new Error(tm("Seçilen kaynak artık mevcut değil."));
      const opened = this.openWindow();
      const gone = this.gone!;
      opened.webContents.session.setDisplayMediaRequestHandler((_req, cb) => {
        cb(loopback ? { video: src, audio: 'loopback' } : { video: src });
      });
      await step(Promise.race([new Promise<void>((res) => opened.webContents.once('did-finish-load', () => res())), gone]));
    } else {
      const gone = this.gone!;
      const types = lookupTypes(t.kind);
      win.webContents.session.setDisplayMediaRequestHandler(async (_req, cb) => {
        try {
          const list = await desktopCapturer.getSources({ types: types.length ? types : ['screen'], thumbnailSize: { width: 0, height: 0 } });
          const chosen = list[0];
          if (!chosen) { cb(null); return; }
          cb(loopback ? { video: chosen, audio: 'loopback' } : { video: chosen });
        } catch {
          cb(null);
        }
      });
      await step(Promise.race([new Promise<void>((res) => win.webContents.once('did-finish-load', () => res())), gone]));
    }
    const ready = new Promise<void>((resolve, reject) => { this.readyWaiter = { resolve, reject }; });
    this.send('cw:prepare', {
      config: args.config,
      pixelWidth: Math.round(args.displayBounds.w * args.scaleFactor),
      pixelHeight: Math.round(args.displayBounds.h * args.scaleFactor),
      systemAudio: loopback,
    });
    await step(withTimeout(Promise.race([ready, this.gone!]), 20_000, tm("Kamera veya mikrofon hazırlanamadı (zaman aşımı).")));
  }

  /** Opens the capture window and watches it: see `gone`. */
  private openWindow(): BrowserWindow {
    const win = this.createWindow();
    this.win = win;
    this.lost = null;
    const gone = new Promise<never>((_resolve, reject) => {
      const fail = () => reject(new RecorderCrash(tm("Kayıt penceresi beklenmedik şekilde kapandı.")));
      win.webContents.on('render-process-gone', fail);
      win.webContents.on('did-fail-load', (_e, _code, _description, _url, isMainFrame) => { if (isMainFrame) fail(); });
      win.on('closed', fail);
    });
    // destroyWindow() lets go of the window before destroying it; any other end is unexpected.
    gone.catch((e: RecorderCrash) => { if (this.win === win) void this.windowLost(win, e); });
    this.gone = gone;
    return win;
  }

  /**
   * The capture window died on its own. Waits on it fail by themselves (they race with `gone`);
   * during a recording, what reached the disk is kept for recovery and the manager is told.
   */
  private async windowLost(win: BrowserWindow, e: RecorderCrash): Promise<void> {
    this.win = null;
    if (!win.isDestroyed()) win.destroy(); // a crashed page leaves its (hidden) window behind
    if (!this.sessionLog || this.stopping) return; // not recording yet, or stop() reports it
    this.lost = e;
    this.sessionLog = null; // no clean end in the log: recovery rebuilds the recording from it
    await this.release(true);
    this.emit('crashed', e);
  }

  /** Sends to the capture page if it is still there (a destroyed window throws, a crashed page drops it). */
  private send(channel: string, payload?: unknown): void {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send(channel, payload); } catch { /* gone meanwhile: `gone` reports it */ }
  }

  /** Measures the files a session left in `dir` (recovery after a crash; recovery.ts). */
  async probe(dir: string): Promise<ProbedFile[]> {
    const log = parseSessionLog(await readFile(join(dir, SESSION_FILE), 'utf8'));
    return probeWebmFolder(dir, log?.tracks.map((t) => t.name) ?? []);
  }

  /**
   * Starts the pointer helper before recording, so the first clicks are not missed. For a window
   * it also reports the window's bounds, starting before "ready", so they are known at the start.
   */
  private async startInput(args: BackendStartArgs, generation: number): Promise<void> {
    this.clicksRecorded = false;
    this.windowArea = null;
    await this.stopInput();
    const t = args.config.target;
    const windowId = t.kind === 'window' ? windowIdOf(t.sourceId) : null;
    if ((t.kind === 'window' && windowId === null) || !inputHelperAvailable()) return;
    const win32 = process.platform === 'win32';
    const input = new InputHelper(inputHelperPath(), undefined, inputHelperArgs(windowId));
    input.on('event', (ev: PointerEvent) => {
      // Before the clock starts there is no tracker; clicks during a pause are not part of the recording.
      if (!this.tracker || this.clock.paused || ev.atMs < this.clock.startedAt) return;
      // Windows reports physical pixels; the tracker works in Electron's screen coordinates.
      const p = win32 ? screen.screenToDipPoint({ x: ev.gx, y: ev.gy }) : { x: ev.gx, y: ev.gy };
      this.tracker.writeInput({ ...ev, gx: p.x, gy: p.y });
    });
    if (windowId !== null) {
      const area = new BoundsTimeline();
      this.windowArea = area;
      input.on('window', (ev: WindowBoundsEvent) => {
        const b = ev.bounds;
        const r = win32 ? screen.screenToDipRect(null, { x: b.x, y: b.y, width: b.w, height: b.h }) : { x: b.x, y: b.y, width: b.w, height: b.h };
        area.set({ x: r.x, y: r.y, w: r.width, h: r.height }, ev.atMs);
      });
    }
    if (await input.start()) {
      // Cancelled while it started: the cancel could not stop it yet.
      if (generation !== this.generation) { await input.stop(); return; }
      this.input = input;
      this.clicksRecorded = true;
    }
  }

  private async stopInput(): Promise<void> {
    const input = this.input;
    this.input = null;
    await input?.stop();
  }

  async start(args: BackendStartArgs): Promise<void> {
    await this.prepare(args);
    const started = new Promise<number>((resolve, reject) => { this.startedWaiter = { resolve, reject }; });
    this.send('cw:go');
    const startedAt = await withTimeout(Promise.race([started, this.gone!]), 15_000, tm("Kayıt başlatılamadı (zaman aşımı)."));
    this.interrupted = false;
    this.clock.start(startedAt);
    const t = args.config.target;
    // A window is followed through the helper's reports; without them its cursor log cannot be placed.
    // A portal source (Wayland) has no cursor log: apps there see the pointer only over their own
    // windows, and which display the person picked in the portal's dialog is not known.
    const area = isPortalSourceId(t.sourceId) ? null
      : t.kind !== 'window' ? new BoundsTimeline(args.targetBounds) : this.input && this.windowArea?.known ? this.windowArea : null;
    if (area) {
      this.tracker = new CursorTracker(this.clock, area);
      this.tracker.start(join(args.outDir, 'cursor.jsonl'));
    }
    this.sessionLog = join(args.outDir, SESSION_FILE);
    const crop = cropOf(args);
    this.log({
      e: 'session', startedAtMs: startedAt, pid: process.pid, cursor: area ? 'cursor.jsonl' : null, clicks: this.clicksRecorded && !!area,
      meta: { recordingId: args.recordingId, backend: 'web', target: { kind: t.kind, label: t.label, bounds: args.targetBounds, scaleFactor: args.scaleFactor }, ...(crop ? { crop } : {}) },
    });
    for (const f of this.files.values()) this.logTrack(f);
  }

  private log(line: Record<string, unknown>): void {
    if (!this.sessionLog) return;
    // Synchronous on purpose: each line reaches the system before the next step, even if the app dies.
    try { appendFileSync(this.sessionLog, `${JSON.stringify(line)}\n`); } catch { /* the recording itself goes on */ }
  }

  private logTrack(f: OpenFile): void {
    if (!this.sessionLog || f.logged || !f.first) return;
    f.logged = true;
    const m = f.first;
    this.log({
      e: 'track', kind: f.kind, name: f.name, mime: f.mime.split(';')[0]!,
      startOffsetMs: trackSpan(m.firstFrameMs, this.clock.startedAt, 0).startOffsetMs,
      width: m.width, height: m.height, ...this.shapeOf(f.kind, m), fps: m.fps, sampleRate: m.sampleRate, channels: m.channels,
    });
  }

  /**
   * MediaSource.displayAspect for a screen track whose frames did not keep the display's shape
   * (shared/display-frame.ts); empty otherwise. The capture window has already asked the
   * browser again; what remains is drawn with the display's shape instead of being refused.
   */
  private shapeOf(kind: SourceKind, m: { width?: number; height?: number }): { displayAspect?: number } {
    if (kind !== 'screen' || !this.args) return {};
    const b = this.args.displayBounds;
    const displayAspect = displayAspectFor(this.args.config.target.kind, { width: b.w, height: b.h }, { width: m.width, height: m.height });
    return displayAspect ? { displayAspect } : {};
  }

  // ─── Messages from the capture window ─────────────────────────────────────

  async onOpen(kind: SourceKind, mime: string): Promise<string> {
    if (!this.args) throw new Error('Oturum yok');
    const name = `${kind}.${extFor(mime, kind)}`;
    const path = join(this.args.outDir, name);
    const fh = await open(path, 'w');
    const handle = `h${++this.seq}`;
    this.files.set(handle, { kind, name, path, mime, fh, queue: Promise.resolve(), bytes: 0 });
    return handle;
  }

  onChunk(handle: string, data: Uint8Array, first?: TrackMeta): Promise<void> {
    const f = this.files.get(handle);
    if (!f) return Promise.reject(new Error('Bilinmeyen dosya'));
    if (first && !f.first) f.first = first;
    f.queue = f.queue.then(async () => {
      if (f.failed) return;
      try {
        await f.fh.write(data);
      } catch {
        this.writeFailed(f);
        return;
      }
      f.bytes += data.byteLength;
      this.logTrack(f); // after the data, so the log never names an empty file
    });
    return f.queue;
  }

  /**
   * A chunk could not be written (disk full, drive gone). The file keeps what it has (a block cut
   * off at its end is skipped when it is read) and is closed; the recording stops and is saved.
   */
  private writeFailed(f: OpenFile): void {
    f.failed = true;
    f.meta ??= f.first ?? { firstFrameMs: null };
    void f.fh.close().catch(() => undefined);
    this.interrupt(tm("Kayıt diske yazılamadı (disk dolu olabilir); o ana kadar kaydedilenler saklanıyor."));
    if (this.allClosed()) this.closedWaiter?.();
  }

  async onClose(handle: string, meta: NonNullable<OpenFile['meta']>): Promise<void> {
    const f = this.files.get(handle);
    if (!f) return;
    f.meta = meta;
    await f.queue;
    await f.fh.sync().catch(() => undefined);
    await f.fh.close().catch(() => undefined);
    // Unasked, a recorder stops when its track ends: for the screen, the display was unplugged,
    // the recorded window closed or the system stopped the sharing. Nothing more is recorded.
    if (f.kind === 'screen') this.interrupt(tm("Ekran kaydı durdu (ekran ayrılmış ya da paylaşım kapatılmış olabilir); o ana kadar kaydedilenler saklanıyor."));
    if (this.allClosed()) this.closedWaiter?.();
  }

  private allClosed(): boolean {
    return this.files.size > 0 && [...this.files.values()].every((x) => x.meta);
  }

  /** Asks the manager to stop and save, once, if this happens during a recording (not while stopping). */
  private interrupt(message: string): void {
    if (this.interrupted || !this.sessionLog || this.stopping) return;
    this.interrupted = true;
    this.emit('interrupted', new Error(message));
  }

  onReady(): void {
    this.readyWaiter?.resolve();
    this.readyWaiter = null;
  }

  /** The capture window could not open a device that another view (the preview) holds. */
  onBusy(): void {
    this.emit('releaseDevices');
  }

  onStarted(startedAtMs: number): void {
    this.startedWaiter?.resolve(startedAtMs);
    this.startedWaiter = null;
  }

  onFailed(message: string): void {
    const err = new Error(message);
    if (this.readyWaiter) {
      this.readyWaiter.reject(err);
      this.readyWaiter = null;
    } else if (this.startedWaiter) {
      this.startedWaiter.reject(err);
      this.startedWaiter = null;
    } else this.emit('error', err);
  }

  onLevel(mic: number): void {
    this.emit('level', mic);
  }

  // ─── Control ──────────────────────────────────────────────────────────────

  async pause(): Promise<void> {
    const at = nowMs();
    this.clock.pause(at);
    this.send('cw:pause');
    this.log({ e: 'pause', t: this.clock.ticks(at), atMs: at });
  }

  async resume(): Promise<void> {
    const at = nowMs();
    this.clock.resume(at);
    this.send('cw:resume');
    this.log({ e: 'resume', t: this.clock.ticks(at), atMs: at });
  }

  mark(): void {
    const t = this.clock.ticks();
    this.markers.push(t);
    this.tracker?.writeMarker(t);
    this.log({ e: 'mark', t });
  }

  async stop(): Promise<BackendResult> {
    const args = this.args;
    if (!args) throw new Error('Oturum yok');
    if (this.lost) throw this.lost; // the window died; its 'crashed' is being handled
    this.stopping = true;
    try {
      return await this.finish(args);
    } finally {
      this.stopping = false;
    }
  }

  private async finish(args: BackendStartArgs): Promise<BackendResult> {
    const durationMs = this.clock.elapsedMs();
    const allClosed = new Promise<void>((res) => {
      this.closedWaiter = res;
      if (this.allClosed()) res();
    });
    this.send('cw:stop');
    let crash = null as RecorderCrash | null;
    await withTimeout(Promise.race([allClosed, this.gone ?? allClosed]), 20_000, tm("Kayıt dosyaları kapatılamadı.")).catch((e: Error) => {
      if (e instanceof RecorderCrash) crash = e;
      else this.emit('error', e);
    });
    this.closedWaiter = null;
    if (crash) {
      // The page died while closing its files: keep them, without a clean end, for recovery.
      this.sessionLog = null;
      await this.release(true);
      this.destroyWindow();
      throw crash;
    }
    await this.stopInput();
    const tracker = this.tracker;
    await tracker?.stop();
    // A log that could not even be created is not offered to the editor.
    const cursorLogged = !!tracker && (!tracker.failed || existsSync(join(args.outDir, 'cursor.jsonl')));
    this.tracker = null;
    this.windowArea = null;
    this.destroyWindow();

    const sources: Partial<Record<SourceKind, MediaSource>> = {};
    const rel = (name: string) => `media/${args.recordingId}/${name}`;
    for (const f of this.files.values()) {
      if (f.bytes === 0) continue;
      const m = f.meta ?? f.first ?? { firstFrameMs: null };
      const span = trackSpan(m.firstFrameMs, this.clock.startedAt, durationMs);
      sources[f.kind] = {
        kind: f.kind, file: rel(f.name), mime: f.mime.split(';')[0]!,
        width: m.width, height: m.height, ...this.shapeOf(f.kind, m), fps: m.fps, sampleRate: m.sampleRate, channels: m.channels,
        startOffset: msToTicks(span.startOffsetMs),
        duration: msToTicks(span.durationMs),
      };
    }
    this.files.clear();
    const t = args.config.target;
    const crop = cropOf(args);
    this.log({ e: 'end', durationMs });
    this.sessionLog = null;
    return {
      sources,
      cursorFile: cursorLogged ? rel('cursor.jsonl') : undefined,
      durationTicks: msToTicks(durationMs),
      capture: {
        backend: 'web',
        target: { kind: t.kind, label: t.label, bounds: args.targetBounds, scaleFactor: args.scaleFactor },
        cursorInFrames: true,
        hasClicks: this.clicksRecorded && cursorLogged,
        ...(crop ? { crop } : {}),
      },
      markers: this.markers,
    };
  }

  async cancel(): Promise<void> {
    this.generation++;
    this.log({ e: 'cancelled' });
    this.sessionLog = null;
    if (this.win) {
      this.send('cw:stop');
      await new Promise((r) => setTimeout(r, 300));
    }
    await this.release(false);
    this.destroyWindow();
  }

  /** Lets go of the pointer helper, the cursor log and the files; `keep` leaves the files on disk. */
  private async release(keep: boolean): Promise<void> {
    await this.stopInput();
    await this.tracker?.stop();
    this.tracker = null;
    this.windowArea = null;
    const files = [...this.files.values()];
    this.files.clear();
    for (const f of files) {
      await f.queue.catch(() => undefined);
      if (keep) await f.fh.sync().catch(() => undefined);
      await f.fh.close().catch(() => undefined);
      if (!keep) await removeQuiet(f.path);
    }
  }

  private destroyWindow(): void {
    const win = this.win;
    // First, so the 'closed' that destroy() causes is known to be ours (see openWindow).
    this.win = null;
    this.prepared = null;
    if (win && !win.isDestroyed()) win.destroy();
  }
}

/** Region recordings record the whole display; the region is a crop of it (normalized). */
function cropOf(args: BackendStartArgs): { x: number; y: number; w: number; h: number } | undefined {
  const t = args.config.target;
  return t.kind === 'region' && t.region
    ? { x: t.region.x / args.displayBounds.w, y: t.region.y / args.displayBounds.h, w: t.region.w / args.displayBounds.w, h: t.region.h / args.displayBounds.h }
    : undefined;
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
