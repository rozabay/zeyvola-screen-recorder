import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Writes a file atomically: temp file → fsync → rename. A crash leaves the old file intact.
 * Each write has its own temp file (two writes of one file may overlap), and a failed write
 * removes it again.
 */
export async function writeFileAtomic(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const fh = await open(tmp, 'w');
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await renameRetrying(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * rename(), retried on Windows while the target is held for a moment: an antivirus scan, the
 * search indexer or a sync app (OneDrive, Dropbox) opening the file refuses the replace with
 * EPERM, EACCES or EBUSY. Gives up after about two seconds with the original error.
 */
export async function renameRetrying(from: string, to: string, platform: NodeJS.Platform = process.platform, wait: (ms: number) => Promise<void> = sleep): Promise<void> {
  for (let attempt = 0, waited = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const held = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      if (platform !== 'win32' || !held || waited >= 2000) throw e;
      const ms = Math.min(50 * 2 ** attempt, 500);
      await wait(ms);
      waited += ms;
    }
  }
}

/** Resolves `rel` inside `root`, refusing anything that escapes it. */
export function safeJoin(root: string, rel: string): string | null {
  const base = resolve(root);
  const full = resolve(base, rel);
  const r = relative(base, full);
  if (!r || r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r)) return null;
  return full;
}

export async function dirSize(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else if (e.isFile()) {
      try { total += (await stat(p)).size; } catch { /* vanished */ }
    }
  }
  return total;
}

export async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true; } catch { return false; }
}

export async function removeQuiet(path: string): Promise<void> {
  try { await rm(path, { force: true, recursive: true }); } catch { /* ignore */ }
}

export { createReadStream };
