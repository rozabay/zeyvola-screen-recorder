// Stand-in for the hidden capture window (BrowserWindow + capture.html) in WebCaptureBackend tests.
// The page answers the backend the way renderer/capture.ts does through main.ts's cw:* handlers,
// and a test can make it fail to load, stay silent, stop a track by itself or crash.
import { EventEmitter } from 'node:events';
import type { WebCaptureBackend } from '../web-backend';
import { webmStream } from './webm';

/** Like Electron's: `send` to a crashed page is dropped silently; to a destroyed one it throws. */
export class FakeWebContents extends EventEmitter {
  destroyed = false;
  crashed = false;
  readonly sent: string[] = [];
  displayMediaHandler: unknown = null;
  readonly session = { setDisplayMediaRequestHandler: (h: unknown) => { this.displayMediaHandler = h; } };
  onSend: (channel: string, payload: unknown) => void = () => undefined;

  send(channel: string, payload?: unknown): void {
    if (this.destroyed) throw new TypeError('Object has been destroyed');
    this.sent.push(channel);
    if (!this.crashed) setImmediate(() => this.onSend(channel, payload));
  }

  isDestroyed(): boolean { return this.destroyed; }
}

export class FakeWindow extends EventEmitter {
  readonly wc = new FakeWebContents();
  private destroyed = false;

  /** Electron throws when a destroyed window's webContents is read. */
  get webContents(): FakeWebContents {
    if (this.destroyed) throw new TypeError('Object has been destroyed');
    return this.wc;
  }

  isDestroyed(): boolean { return this.destroyed; }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.wc.destroyed = true;
    this.emit('closed');
  }
}

/** A synthetic screen track at 30 fps as MediaRecorder sends it with a 1 s timeslice: header and first second, then a second per chunk. */
export function screenChunks(seconds = 3): Uint8Array[] {
  const frames = Array.from({ length: 30 }, (_, i) => Math.round(i * 33.333));
  const header = webmStream([], { width: 1920 });
  return Array.from({ length: seconds }, (_, s) => {
    const cluster = webmStream([{ at: s * 1000, blocks: frames }], { width: 1920 }).slice(header.length);
    return new Uint8Array(s === 0 ? [...header, ...cluster] : cluster);
  });
}

type Meta = { firstFrameMs: number | null; width?: number; height?: number; fps?: number };

/** The capture page in a FakeWindow, answering the backend like capture.ts does. */
export class FakeCapturePage {
  readonly win = new FakeWindow();
  /** How the page loads: 'load' (did-finish-load), 'fail' (did-fail-load) or 'none' (never). */
  load: 'load' | 'fail' | 'none' = 'load';
  /** Answer to cw:prepare. */
  prepare: 'ready' | 'fail' | 'silent' = 'ready';
  /** Answer to cw:go. */
  go: 'start' | 'silent' = 'start';
  /** Answer to cw:stop: close the files, or say nothing (stuck). */
  stop: 'close' | 'silent' = 'close';
  readonly handles = new Map<string, Meta>();
  private chunks = screenChunks();
  private next = 0;

  constructor(private readonly backend: WebCaptureBackend) {
    this.win.wc.onSend = (channel) => void this.receive(channel);
    setImmediate(() => {
      if (this.load === 'load') this.win.wc.emit('did-finish-load');
      else if (this.load === 'fail') this.win.wc.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///capture.html', true);
    });
  }

  private async receive(channel: string): Promise<void> {
    if (channel === 'cw:prepare') {
      if (this.prepare === 'ready') this.backend.onReady();
      else if (this.prepare === 'fail') this.backend.onFailed('Kayıt hazırlanamadı: NotAllowedError');
    } else if (channel === 'cw:go' && this.go === 'start') {
      const handle = await this.backend.onOpen('screen', 'video/webm;codecs=vp9');
      this.handles.set(handle, { firstFrameMs: Date.now(), width: 1920, height: 1080, fps: 30 });
      this.backend.onStarted(Date.now());
    } else if (channel === 'cw:stop' && this.stop === 'close') {
      await this.closeAll();
    }
  }

  /** The next second of the screen track reaches main (what MediaRecorder's dataavailable sends). */
  async sendChunk(): Promise<void> {
    const [handle, meta] = [...this.handles][0]!;
    const data = this.chunks[this.next++]!;
    await this.backend.onChunk(handle, data, this.next === 1 ? meta : undefined);
  }

  /** Every recorder stopped and its file closed (after cw:stop, or by itself when its track ended). */
  async closeAll(): Promise<void> {
    for (const [handle, meta] of this.handles) await this.backend.onClose(handle, meta);
    this.handles.clear();
  }

  crash(reason = 'crashed'): void {
    this.win.wc.crashed = true;
    this.win.wc.emit('render-process-gone', {}, { reason, exitCode: 133 });
  }
}
