import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A small local log of how the app ends: crashed windows and helper processes, errors in the main
 * process, failed recordings, and starts that follow a run which never quit cleanly. It answers
 * "the app just closed" reports after the fact. Nothing in it leaves the computer.
 *
 * Everything is written synchronously: the events are rare, and a write that waits for the next
 * tick may never happen when the process is about to go down.
 *
 * A marker file (running.json) is left while the app runs and removed on a clean exit (app.quit and
 * app.exit both end in process 'exit'). Finding it at the next start means the last run was cut short:
 * a crash of the main process, a forced kill, or the computer shutting down under it.
 */
export interface RunLogOptions {
  dir: string;
  version: string;
  platform: string;
  /** The log is rotated to `<file>.1` once it grows past this size. */
  maxBytes?: number;
  now?: () => Date;
  pid?: number;
}

/** What the marker of a run that never reached a clean exit says. */
export interface PreviousRun {
  startedAt: string | null;
  version: string | null;
  pid: number | null;
  /** What the app was doing last (a capture phase such as "recording"), if it was told. */
  activity: string | null;
}

export const LOG_FILE = 'zeyvola.log';
export const MARKER_FILE = 'running.json';
const DEFAULT_MAX_BYTES = 512 * 1024;
const MAX_TEXT = 2000;

/** Details are kept short: a long stack or message is cut, so one event never floods the file. */
function clip(value: unknown): unknown {
  if (typeof value === 'string') return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
  return value;
}

/** An Error (or anything thrown) as plain fields for the log. */
export function describeError(e: unknown): { message: string; name?: string; stack?: string } {
  if (e instanceof Error) return { name: e.name, message: e.message, ...(e.stack ? { stack: e.stack } : {}) };
  return { message: String(e) };
}

export class RunLog {
  readonly file: string;
  readonly dir: string;
  private readonly marker: string;
  private readonly maxBytes: number;
  private readonly now: () => Date;
  private readonly pid: number;
  private startedAt: string | null = null;
  private activity: string | null = null;
  private ended = false;

  constructor(private readonly opts: RunLogOptions) {
    this.dir = opts.dir;
    this.file = join(opts.dir, LOG_FILE);
    this.marker = join(opts.dir, MARKER_FILE);
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    this.now = opts.now ?? (() => new Date());
    this.pid = opts.pid ?? process.pid;
  }

  /**
   * Starts this run: reports a previous run that ended without a clean exit, then leaves this run's
   * own marker. Returns that previous run, or null when the last one quit cleanly (or there was none).
   */
  start(): PreviousRun | null {
    let previous: PreviousRun | null = null;
    let raw: string | null = null;
    try { raw = readFileSync(this.marker, 'utf8'); } catch { /* no marker: the last run quit cleanly */ }
    if (raw !== null) {
      previous = { startedAt: null, version: null, pid: null, activity: null };
      try {
        const m = JSON.parse(raw) as Partial<Record<keyof PreviousRun, unknown>>;
        previous = {
          startedAt: typeof m.startedAt === 'string' ? m.startedAt : null,
          version: typeof m.version === 'string' ? m.version : null,
          pid: typeof m.pid === 'number' ? m.pid : null,
          activity: typeof m.activity === 'string' ? m.activity : null,
        };
      } catch { /* unreadable marker: still a run that did not end cleanly */ }
      this.write('previous-run-ended-unexpectedly', { ...previous });
    }
    this.startedAt = this.now().toISOString();
    this.write('start', { version: this.opts.version, platform: this.opts.platform, pid: this.pid });
    this.saveMarker();
    return previous;
  }

  /** Remembers what the app is doing, so a run that is cut short can say so at the next start. */
  setActivity(activity: string): void {
    if (activity === this.activity || this.ended) return;
    this.activity = activity;
    if (this.startedAt) this.saveMarker();
  }

  /** Appends one line: time, event name, details as JSON. Never throws. */
  write(event: string, details: Record<string, unknown> = {}): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      this.rotate();
      const body = Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined).map(([k, v]) => [k, clip(v)]));
      const json = Object.keys(body).length ? ` ${JSON.stringify(body)}` : '';
      appendFileSync(this.file, `${this.now().toISOString()} ${event}${json}\n`);
    } catch { /* a log that cannot be written must never take the app down */ }
  }

  /** A clean exit: notes it and removes the marker. Synchronous, for process 'exit'. */
  end(code: number): void {
    if (this.ended || !this.startedAt) return;
    this.ended = true;
    this.write('exit', { code });
    try { rmSync(this.marker, { force: true }); } catch { /* the next start will report this run */ }
  }

  private saveMarker(): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.marker, `${JSON.stringify({ startedAt: this.startedAt, version: this.opts.version, pid: this.pid, activity: this.activity })}\n`);
    } catch { /* without a marker the next start simply reports nothing */ }
  }

  private rotate(): void {
    let size = 0;
    try { size = statSync(this.file).size; } catch { return; }
    if (size < this.maxBytes) return;
    try { renameSync(this.file, `${this.file}.1`); } catch { /* keep appending to the big file */ }
  }
}
