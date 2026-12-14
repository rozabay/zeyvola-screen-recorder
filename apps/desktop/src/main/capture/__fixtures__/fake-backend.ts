// Stand-in recording backend for CaptureManager tests: records nothing, and each step (prepare,
// start, stop, cancel) is a function the test can replace, to make it slow, fail or crash.
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BackendInfo } from '@zeyvola/protocol';
import { msToTicks } from '@zeyvola/timing';
import type { ProbedFile } from '../helper-client';
import { SESSION_FILE } from '../recovery';
import type { BackendResult, BackendStartArgs, CaptureBackend } from '../types';

/** A promise the test settles by hand. */
export function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** What a backend reports for a clean 2-second screen recording. */
export function cleanResult(args: BackendStartArgs, durationMs = 2000): BackendResult {
  return {
    sources: {
      screen: {
        kind: 'screen', file: `media/${args.recordingId}/screen.webm`, mime: 'video/webm', width: 1920, height: 1080, fps: 30,
        startOffset: 0, duration: msToTicks(durationMs),
      },
    },
    durationTicks: msToTicks(durationMs),
    capture: { backend: 'web', target: { kind: 'display', label: args.config.target.label, bounds: args.targetBounds, scaleFactor: args.scaleFactor }, cursorInFrames: true, hasClicks: false },
    markers: [],
  };
}

/**
 * Leaves in `args.outDir` what a recorder that died mid-recording leaves: its session log and a
 * screen file. `probe` answers how much of it plays.
 */
export function writeCrashedSession(args: BackendStartArgs, backend: 'web' | 'native-macos' = 'web'): void {
  mkdirSync(args.outDir, { recursive: true });
  const log = (m: unknown) => appendFileSync(join(args.outDir, SESSION_FILE), `${JSON.stringify(m)}\n`);
  log({
    e: 'session', startedAtMs: Date.now(), pid: 999_999, cursor: null,
    meta: { recordingId: args.recordingId, backend, target: { kind: 'display', label: args.config.target.label, bounds: args.targetBounds, scaleFactor: args.scaleFactor } },
  });
  log({ e: 'track', kind: 'screen', name: 'screen.webm', mime: 'video/webm', startOffsetMs: 0, width: 1920, height: 1080, fps: 30 });
  writeFileSync(join(args.outDir, 'screen.webm'), 'x');
}

export class FakeBackend extends EventEmitter implements CaptureBackend {
  readonly calls: string[] = [];
  args: BackendStartArgs | null = null;
  prepareImpl: (args: BackendStartArgs) => Promise<void> = async () => undefined;
  startImpl: (args: BackendStartArgs) => Promise<void> = async () => undefined;
  stopImpl: (args: BackendStartArgs) => Promise<BackendResult> = async (args) => cleanResult(args);
  cancelImpl: () => Promise<void> = async () => undefined;
  probe?: (dir: string) => Promise<ProbedFile[]>;

  constructor(readonly info: BackendInfo = {
    id: 'web', available: true, capabilities: { separateCursor: false, clicks: false, systemAudio: false, pause: true },
  }) {
    super();
  }

  prepare(args: BackendStartArgs): Promise<void> {
    this.calls.push('prepare');
    this.args = args;
    return this.prepareImpl(args);
  }

  start(args: BackendStartArgs): Promise<void> {
    this.calls.push('start');
    this.args = args;
    return this.startImpl(args);
  }

  async pause(): Promise<void> { this.calls.push('pause'); }
  async resume(): Promise<void> { this.calls.push('resume'); }
  mark(): void { this.calls.push('mark'); }

  stop(): Promise<BackendResult> {
    this.calls.push('stop');
    return this.stopImpl(this.args!);
  }

  cancel(): Promise<void> {
    this.calls.push('cancel');
    return this.cancelImpl();
  }

  count(call: string): number {
    return this.calls.filter((c) => c === call).length;
  }
}

/** Never-available native backend (the manager then picks the web one). */
export function unavailableNative(): FakeBackend {
  return new FakeBackend({ id: 'native-macos', available: false, reason: 'test', capabilities: { separateCursor: true, clicks: true, systemAudio: true, pause: true } });
}
