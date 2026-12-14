import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { describeError, LOG_FILE, MARKER_FILE, RunLog } from './run-log';

const dirs: string[] = [];
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), 'zeyvola-runlog-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const clock = (iso = '2026-12-09T20:00:00.000Z') => () => new Date(iso);
const make = (dir: string, extra: Partial<ConstructorParameters<typeof RunLog>[0]> = {}) =>
  new RunLog({ dir, version: '1.2.3', platform: 'win32-x64', now: clock(), pid: 4242, ...extra });
const lines = (dir: string) => readFileSync(join(dir, LOG_FILE), 'utf8').trim().split('\n');

describe('RunLog', () => {
  it('reports nothing on a first start and leaves a marker while running', () => {
    const dir = tempDir();
    const log = make(dir);
    expect(log.start()).toBeNull();
    expect(existsSync(join(dir, MARKER_FILE))).toBe(true);
    expect(lines(dir)).toEqual(['2026-12-09T20:00:00.000Z start {"version":"1.2.3","platform":"win32-x64","pid":4242}']);
  });

  it('removes the marker on a clean exit, so the next start reports nothing', () => {
    const dir = tempDir();
    const first = make(dir);
    first.start();
    first.end(0);
    expect(existsSync(join(dir, MARKER_FILE))).toBe(false);
    expect(make(dir).start()).toBeNull();
    expect(lines(dir).map((l) => l.split(' ')[1])).toEqual(['start', 'exit', 'start']);
  });

  it('reports a run that never exited cleanly, with what it was doing', () => {
    const dir = tempDir();
    const crashed = make(dir, { now: clock('2026-12-09T19:00:00.000Z'), pid: 111 });
    crashed.start();
    crashed.setActivity('recording');
    // No end(): the process died.
    const previous = make(dir).start();
    expect(previous).toEqual({ startedAt: '2026-12-09T19:00:00.000Z', version: '1.2.3', pid: 111, activity: 'recording' });
    const report = lines(dir).find((l) => l.includes('previous-run-ended-unexpectedly'));
    expect(report).toContain('"activity":"recording"');
  });

  it('still reports a run whose marker is unreadable', () => {
    const dir = tempDir();
    writeFileSync(join(dir, MARKER_FILE), '{not json');
    expect(make(dir).start()).toEqual({ startedAt: null, version: null, pid: null, activity: null });
    expect(lines(dir)[0]).toContain('previous-run-ended-unexpectedly');
  });

  it('writes events as one line each and leaves out undefined details', () => {
    const dir = tempDir();
    const log = make(dir);
    log.write('child-process-gone', { type: 'GPU', reason: 'crashed', exitCode: -1073741819, name: undefined });
    log.write('plain');
    expect(lines(dir)).toEqual([
      '2026-12-09T20:00:00.000Z child-process-gone {"type":"GPU","reason":"crashed","exitCode":-1073741819}',
      '2026-12-09T20:00:00.000Z plain',
    ]);
  });

  it('cuts very long text, so one event cannot flood the file', () => {
    const dir = tempDir();
    make(dir).write('main-exception', { stack: 'x'.repeat(10_000) });
    expect(lines(dir)[0]!.length).toBeLessThan(2200);
    expect(lines(dir)[0]).toContain('…');
  });

  it('moves a full log aside and starts a new one', () => {
    const dir = tempDir();
    const log = make(dir, { maxBytes: 200 });
    for (let i = 0; i < 10; i++) log.write('event', { i });
    expect(existsSync(join(dir, `${LOG_FILE}.1`))).toBe(true);
    expect(readFileSync(join(dir, LOG_FILE), 'utf8').length).toBeLessThanOrEqual(200 + 60);
  });

  it('never throws when the folder cannot be written', () => {
    const dir = tempDir();
    const blocker = join(dir, 'file');
    writeFileSync(blocker, '');
    // A file where the log folder should be: every write fails quietly.
    const log = make(join(blocker, 'logs'));
    expect(() => { log.start(); log.write('x'); log.setActivity('recording'); log.end(0); }).not.toThrow();
  });

  it('ignores end() before start() and a second end()', () => {
    const dir = tempDir();
    const log = make(dir);
    log.end(0);
    expect(existsSync(join(dir, LOG_FILE))).toBe(false);
    log.start();
    log.end(0);
    log.end(1);
    expect(lines(dir).filter((l) => l.includes(' exit '))).toHaveLength(1);
  });
});

describe('describeError', () => {
  it('keeps name, message and stack of an Error, and stringifies anything else', () => {
    const e = new TypeError('bad');
    expect(describeError(e)).toMatchObject({ name: 'TypeError', message: 'bad' });
    expect(describeError(e).stack).toContain('TypeError: bad');
    expect(describeError('plain')).toEqual({ message: 'plain' });
  });
});
