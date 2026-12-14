import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dirSize, exists, removeQuiet, renameRetrying, safeJoin, writeFileAtomic } from './fsutil';

// Only `rename` is replaced, so a test can make it refuse for a moment (Windows file locks).
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, rename: vi.fn(real.rename) };
});

const roots: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'zeyvola-fsutil-')); roots.push(d); return d; };
afterEach(() => {
  vi.restoreAllMocks();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); // the test's own temp folders
});

const refuse = (code: string) => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });

describe('writeFileAtomic', () => {
  it('replaces the file whole and creates missing folders', async () => {
    const dir = temp();
    const file = join(dir, 'a', 'b', 'project.json');
    await writeFileAtomic(file, '{"v":1}');
    await writeFileAtomic(file, new TextEncoder().encode('{"v":2}'));
    expect(readFileSync(file, 'utf8')).toBe('{"v":2}');
    expect(readdirSync(join(dir, 'a', 'b'))).toEqual(['project.json']);
  });

  it('two writes of the same file in the same millisecond: the file ends whole, as one of them wrote it', async () => {
    const dir = temp();
    const file = join(dir, 'settings.json');
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const big = 'a'.repeat(2_000_000);
    const small = 'b'.repeat(10);
    const results = await Promise.allSettled([writeFileAtomic(file, big), writeFileAtomic(file, small)]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect([big, small]).toContain(readFileSync(file, 'utf8'));
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('a write that fails leaves no temporary file behind (a full disk would fill up with them)', async () => {
    const dir = temp();
    const target = join(dir, 'project.json');
    mkdirSync(target); // something that cannot be replaced by a file
    writeFileSync(join(target, 'x'), 'x');
    await expect(writeFileAtomic(target, '{}')).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(['project.json']);
  });
});

describe('renameRetrying (Windows: antivirus, search indexer or a sync app holding the file)', () => {
  it('on Windows, retries a rename refused for a moment', async () => {
    const dir = temp();
    writeFileSync(join(dir, 'new'), 'new');
    vi.mocked(fsp.rename).mockRejectedValueOnce(refuse('EPERM')).mockRejectedValueOnce(refuse('EBUSY'));
    await renameRetrying(join(dir, 'new'), join(dir, 'project.json'), 'win32', async () => undefined);
    expect(readFileSync(join(dir, 'project.json'), 'utf8')).toBe('new');
  });

  it('on Windows, gives up after a while with the original error', async () => {
    vi.mocked(fsp.rename).mockRejectedValue(refuse('EACCES'));
    const waits: number[] = [];
    await expect(renameRetrying('/a', '/b', 'win32', async (ms) => { waits.push(ms); })).rejects.toMatchObject({ code: 'EACCES' });
    expect(waits.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(1000);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(5000);
  });

  it('elsewhere, and for other errors, fails at once', async () => {
    vi.mocked(fsp.rename).mockRejectedValue(refuse('EPERM'));
    const wait = vi.fn(async () => undefined);
    await expect(renameRetrying('/a', '/b', 'darwin', wait)).rejects.toMatchObject({ code: 'EPERM' });
    vi.mocked(fsp.rename).mockRejectedValue(refuse('ENOENT'));
    await expect(renameRetrying('/a', '/b', 'win32', wait)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(wait).not.toHaveBeenCalled();
  });
});

describe('safeJoin', () => {
  it('stays inside the root', () => {
    // resolve(): on Windows '/p/proj' is on the current drive (D:\p\proj on CI).
    expect(safeJoin('/p/proj', 'media/rec_1/screen.webm')).toBe(join(resolve('/p/proj'), 'media', 'rec_1', 'screen.webm'));
    for (const bad of ['', '.', '..', '../other/project.json', 'media/../../x', '/etc/passwd']) expect(safeJoin('/p/proj', bad)).toBeNull();
  });
});

describe('small helpers', () => {
  it('dirSize counts files in sub folders; a missing folder is 0', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'a'));
    writeFileSync(join(dir, 'a', 'x'), '12345');
    writeFileSync(join(dir, 'y'), '123');
    expect(await dirSize(dir)).toBe(8);
    expect(await dirSize(join(dir, 'missing'))).toBe(0);
  });

  it('exists and removeQuiet', async () => {
    const dir = temp();
    expect(await exists(dir)).toBe(true);
    await removeQuiet(dir);
    expect(await exists(dir)).toBe(false);
    await expect(removeQuiet(join(dir, 'missing'))).resolves.toBeUndefined();
  });
});
