// zeyvola-media:// serves recordings to the editor's <video> elements: only files inside a
// project, with byte ranges for seeking.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { protocol } from 'electron';
import { MEDIA_SCHEME } from '../shared/brand';
import { handleMediaProtocol, mediaBase } from './media-protocol';
import { ProjectStore } from './projects';

vi.mock('electron', () => ({ protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() } }));

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

async function serve() {
  const root = mkdtempSync(join(tmpdir(), 'zeyvola-media-'));
  roots.push(root);
  const store = new ProjectStore(root);
  await store.init();
  const { id, dir } = await store.create('Medya');
  mkdirSync(join(dir, 'media', 'rec_1'), { recursive: true });
  writeFileSync(join(dir, 'media', 'rec_1', 'screen.webm'), '0123456789');
  writeFileSync(join(root, 'secret.txt'), 'gizli');
  vi.mocked(protocol.handle).mockClear();
  handleMediaProtocol(store);
  const handler = vi.mocked(protocol.handle).mock.calls[0]![1] as (req: Request) => Promise<Response>;
  const get = (path: string, range?: string) => handler({ url: `${mediaBase(id)}${path}`, headers: new Headers(range ? { range } : {}) } as Request);
  return { id, get };
}

describe('media protocol', () => {
  it('is registered under its scheme and serves a whole file with its type', async () => {
    const { get } = await serve();
    expect(vi.mocked(protocol.handle).mock.calls[0]![0]).toBe(MEDIA_SCHEME);
    const r = await get('media/rec_1/screen.webm');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('video/webm');
    expect(r.headers.get('content-length')).toBe('10');
    expect(r.headers.get('accept-ranges')).toBe('bytes');
    expect(await r.text()).toBe('0123456789');
  });

  it('serves byte ranges for seeking: a span, an open end, the last bytes, and clamps past the end', async () => {
    const { get } = await serve();
    const span = await get('media/rec_1/screen.webm', 'bytes=2-4');
    expect([span.status, span.headers.get('content-range'), await span.text()]).toEqual([206, 'bytes 2-4/10', '234']);
    const open = await get('media/rec_1/screen.webm', 'bytes=7-');
    expect(await open.text()).toBe('789');
    const tail = await get('media/rec_1/screen.webm', 'bytes=-3');
    expect([tail.headers.get('content-range'), await tail.text()]).toEqual(['bytes 7-9/10', '789']);
    const past = await get('media/rec_1/screen.webm', 'bytes=8-999');
    expect([past.headers.get('content-length'), await past.text()]).toEqual(['2', '89']);
  });

  it('answers 416 for a range that starts after the end', async () => {
    const { get } = await serve();
    const r = await get('media/rec_1/screen.webm', 'bytes=10-12');
    expect([r.status, r.headers.get('content-range')]).toEqual([416, 'bytes */10']);
  });

  it('never serves anything outside the project, nor folders or missing files', async () => {
    const { get } = await serve();
    for (const path of ['../secret.txt', '%2e%2e/secret.txt', 'media/..%2f..%2fsecret.txt', 'media/rec_1', 'media/rec_1/missing.webm']) {
      expect((await get(path)).status, path).toBe(404);
    }
  });
});
