// Main-process trouble reaches the run log (run-log.ts): the file a user can send when the app
// closed by itself. Electron's own objects are stood in for by plain event emitters.
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOG_FILE, RunLog } from './run-log';
import { reportStartupFailure, watchRunLog } from './run-log-hooks';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function watched() {
  const dir = mkdtempSync(join(tmpdir(), 'zeyvola-runlog-hooks-'));
  dirs.push(dir);
  const log = new RunLog({ dir, version: '1.0.0', platform: 'test', pid: 1 });
  log.start();
  const proc = new EventEmitter();
  const app = new EventEmitter();
  const stderr = vi.fn();
  watchRunLog(log, { proc: proc as unknown as NodeJS.Process, app, windowName: (wc) => (wc === 'main-wc' ? 'main' : 'other'), stderr });
  // Each line: "<time> <event> <details as JSON>".
  const events = () => readFileSync(join(dir, LOG_FILE), 'utf8').trim().split('\n').map((l) => {
    const [, event, json] = /^\S+ (\S+)(?: (.*))?$/.exec(l)!;
    return { event, ...(json ? JSON.parse(json) as Record<string, unknown> : {}) } as Record<string, unknown>;
  });
  return { dir, log, proc, app, stderr, events };
}

describe('run log: what the main process reports', () => {
  it('an uncaught exception, with where it came from and its stack', () => {
    const t = watched();
    const e = new TypeError('Cannot read properties of null');
    t.proc.emit('uncaughtExceptionMonitor', e, 'uncaughtException');
    expect(t.events().at(-1)).toMatchObject({ event: 'main-exception', origin: 'uncaughtException', name: 'TypeError', message: 'Cannot read properties of null' });
  });

  it('a promise rejection nobody handled, also on stderr', () => {
    const t = watched();
    t.proc.emit('unhandledRejection', new Error('EACCES: permission denied'));
    expect(t.events().at(-1)).toMatchObject({ event: 'main-unhandled-rejection', message: 'EACCES: permission denied' });
    expect(t.stderr).toHaveBeenCalledWith(expect.stringContaining('EACCES'));
  });

  it('a window whose page crashed, and which window it was; a clean close is not logged', () => {
    const t = watched();
    t.app.emit('render-process-gone', {}, 'main-wc', { reason: 'oom', exitCode: -536870904 });
    t.app.emit('render-process-gone', {}, 'other-wc', { reason: 'clean-exit', exitCode: 0 });
    const gone = t.events().filter((e) => e.event === 'window-process-gone');
    expect(gone).toEqual([expect.objectContaining({ window: 'main', reason: 'oom' })]);
  });

  it('a crashed GPU or utility process', () => {
    const t = watched();
    t.app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed', exitCode: 3 });
    t.app.emit('child-process-gone', {}, { type: 'Utility', reason: 'clean-exit', exitCode: 0, name: 'Audio Service' });
    expect(t.events().filter((e) => e.event === 'child-process-gone')).toEqual([expect.objectContaining({ type: 'GPU', reason: 'crashed', exitCode: 3 })]);
  });

  it('a window that stops and starts answering', () => {
    const t = watched();
    const win = Object.assign(new EventEmitter(), { webContents: 'main-wc' });
    t.app.emit('browser-window-created', {}, win);
    win.emit('unresponsive');
    win.emit('responsive');
    expect(t.events().slice(-2).map((e) => [e.event, e.window])).toEqual([['window-unresponsive', 'main'], ['window-responsive', 'main']]);
  });

  it('the exit, with its code', () => {
    const t = watched();
    t.proc.emit('exit', 0);
    expect(t.events().at(-1)).toMatchObject({ event: 'exit', code: 0 });
  });
});

describe('a start that fails', () => {
  it('is logged, said in a dialog with the reason and where the log is, then the app quits with code 1', () => {
    const t = watched();
    const showErrorBox = vi.fn();
    const exit = vi.fn();
    reportStartupFailure(new Error("EPERM: operation not permitted, mkdir 'D:\\\\Videos\\\\Zeyvola'"), { showErrorBox, exit, runLog: t.log, stderr: () => undefined });
    expect(t.events().at(-1)).toMatchObject({ event: 'startup-failed', message: expect.stringContaining('EPERM') });
    expect(showErrorBox).toHaveBeenCalledWith('Zeyvola açılamadı', expect.stringContaining("EPERM: operation not permitted, mkdir 'D:\\\\Videos\\\\Zeyvola'"));
    expect(showErrorBox.mock.calls[0]![1]).toContain(t.dir);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('still quits when no dialog can be shown and there is no log', () => {
    const exit = vi.fn();
    reportStartupFailure('boom', { showErrorBox: () => { throw new Error('not ready'); }, exit, runLog: null, stderr: () => undefined });
    expect(exit).toHaveBeenCalledWith(1);
  });
});
