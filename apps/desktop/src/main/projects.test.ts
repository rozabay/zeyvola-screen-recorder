import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseProject, serializeProject, type Recording } from '@zeyvola/project-model';
import { msToTicks } from '@zeyvola/timing';
import { PROJECT_FILE } from '../shared/brand';
import { ProjectStore } from './projects';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); }); // the test's own temp folders

async function store(): Promise<ProjectStore> {
  const root = mkdtempSync(join(tmpdir(), 'zeyvola-projects-'));
  roots.push(root);
  const s = new ProjectStore(root);
  await s.init();
  return s;
}

const recording = (id: string, ms = 1000): Recording => ({
  id, createdAt: new Date(0).toISOString(), duration: msToTicks(ms),
  sources: { screen: { kind: 'screen', file: `media/${id}/screen.webm`, mime: 'video/webm', width: 1920, height: 1080, fps: 30, startOffset: 0, duration: msToTicks(ms) } },
  capture: { backend: 'web', target: { kind: 'display', label: 'Ekran 1', bounds: { x: 0, y: 0, w: 1920, h: 1080 }, scaleFactor: 1 }, cursorInFrames: true, hasClicks: false, platform: 'test' },
  syncOffsets: {}, markers: [],
});

const file = (s: ProjectStore, id: string) => join(s.dirOf(id), PROJECT_FILE);

describe('ProjectStore: projects as folders', () => {
  it('creates a folder with project.json, media/ and cache/; a name with odd characters makes a safe folder name', async () => {
    const s = await store();
    const a = await s.create('Ders: 1/2 <taslak>');
    const b = await s.create('Ders: 1/2 <taslak>');
    expect(a.dir).not.toBe(b.dir);
    expect(basename(a.dir)).toMatch(/^Ders 12 taslak \w{8}$/);
    expect(readdirSync(a.dir).sort()).toEqual(['cache', 'media', PROJECT_FILE].sort());
    expect((await s.read(a.id)).name).toBe('Ders: 1/2 <taslak>');
    const blank = await s.create('///');
    expect(basename(blank.dir)).toMatch(/^Proje /);
  });

  it('lists projects newest first with their size and thumbnail, skipping folders that are not projects', async () => {
    const s = await store();
    const old = await s.create('Eski');
    await new Promise((r) => setTimeout(r, 5));
    const recent = await s.create('Yeni');
    await s.setThumbnail(recent.id, new Uint8Array([0xff, 0xd8, 0xff]));
    mkdirSync(join(s.dirOf(old.id), 'media', 'rec_1'));
    writeFileSync(join(s.dirOf(old.id), 'media', 'rec_1', 'screen.webm'), Buffer.alloc(1000));
    mkdirSync(join(s.root, 'not a project'));
    writeFileSync(join(s.root, 'stray.txt'), 'x');
    const list = await s.list();
    expect(list.map((p) => p.name)).toEqual(['Yeni', 'Eski']);
    expect(list[0]!.thumbnail).toBe('data:image/jpeg;base64,/9j/');
    expect(list[1]).toMatchObject({ thumbnail: null, sizeBytes: 1000, recordings: 0 });
  });

  it('saves only valid projects with the right id, keeping the previous one as project.json.bak', async () => {
    const s = await store();
    const { id, project } = await s.create('Bir');
    await s.save(id, serializeProject({ ...project, name: 'İki' }));
    await s.save(id, serializeProject({ ...project, name: 'Üç' }));
    expect((await s.read(id)).name).toBe('Üç');
    expect(parseProject(JSON.parse(readFileSync(`${file(s, id)}.bak`, 'utf8'))).name).toBe('İki');
    await expect(s.save(id, '{"yarım')).rejects.toThrow();
    await expect(s.save(id, serializeProject({ ...project, id: 'prj_baska' }))).rejects.toThrow('Proje kimliği uyuşmuyor');
    expect((await s.read(id)).name).toBe('Üç');
  });

  it('saves of one project never interleave: the last one wins and both files stay valid', async () => {
    const s = await store();
    const { id, project } = await s.create('Sıra');
    await Promise.all(Array.from({ length: 20 }, (_, i) => s.save(id, serializeProject({ ...project, name: `v${i}` }))));
    expect((await s.read(id)).name).toBe('v19');
    expect(parseProject(JSON.parse(readFileSync(`${file(s, id)}.bak`, 'utf8'))).name).toBe('v18');
    expect(readdirSync(s.dirOf(id)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('adds recordings and renames (an empty name keeps the old one)', async () => {
    const s = await store();
    const { id } = await s.create('Kayıtlar');
    await s.appendRecording(id, recording('rec_a'));
    await s.appendRecording(id, recording('rec_b', 2000));
    const p = await s.read(id);
    expect(Object.keys(p.recordings)).toEqual(['rec_a', 'rec_b']);
    await s.rename(id, '  ');
    expect((await s.read(id)).name).toBe('Kayıtlar');
    await s.rename(id, ' Yeni ad ');
    expect((await s.read(id)).name).toBe('Yeni ad');
  });

  it('copies an imported video into the project and removes it again', async () => {
    const s = await store();
    const { id } = await s.create('İçe aktar');
    const src = join(s.root, 'Tatil Videosu.MOV');
    writeFileSync(src, Buffer.alloc(64));
    const imp = await s.importVideo(id, src);
    expect(imp).toMatchObject({ mime: 'video/mp4', name: 'Tatil Videosu', bytes: 64 });
    expect(existsSync(s.resolve(id, imp.file))).toBe(true);
    await s.discardImport(id, imp.recordingId);
    expect(existsSync(s.resolve(id, `media/${imp.recordingId}`))).toBe(false);
    await expect(s.importVideo(id, join(s.root, 'belge.pdf'))).rejects.toThrow('Bu dosya türü desteklenmiyor');
  });

  it('refuses paths that leave the project and ids it does not know', async () => {
    const s = await store();
    const { id } = await s.create('Güvenli');
    expect(() => s.resolve(id, '../../etc/passwd')).toThrow('Geçersiz yol');
    expect(() => s.dirOf('prj_yok')).toThrow('Proje bulunamadı');
    s.forget(id);
    expect(() => s.dirOf(id)).toThrow('Proje bulunamadı');
    expect((await s.entries()).map((e) => e.id)).toEqual([id]); // a fresh scan finds it again
  });
});

// Usage test, 2026-12-10: the app was killed during a recording, and on the next start the recording
// was not recovered. The start-up recovery reads the project (dirOf) while the project list, loading
// at the same moment, rescans the folder; the rescan emptied the lookup first, so the recovery got
// "project not found" and gave up. Opening a project while the list refreshed failed the same way.
describe('ProjectStore: lookups while the project list is being refreshed', () => {
  it('a project can be read, opened and added to while list() rescans the folder', async () => {
    const s = await store();
    const { id } = await s.create('Kurtarılacak');
    const listing = s.list();
    await expect(s.read(id)).resolves.toMatchObject({ id });
    expect(() => s.dirOf(id)).not.toThrow();
    await expect(s.appendRecording(id, recording('rec_kurtarilan'))).resolves.toBeDefined();
    expect((await listing).map((p) => p.id)).toEqual([id]);
  });

  it('a project created during a rescan stays known; one removed from disk is forgotten by the next scan', async () => {
    const s = await store();
    const { id: old } = await s.create('Eski');
    const listing = s.entries();
    const { id: fresh } = await s.create('Yeni');
    await listing;
    expect(() => s.dirOf(fresh)).not.toThrow();
    rmSync(s.dirOf(old), { recursive: true });
    expect((await s.entries()).map((e) => e.id)).toEqual([fresh]);
    expect(() => s.dirOf(old)).toThrow('Proje bulunamadı');
  });
});

describe('ProjectStore: a damaged project.json (power cut on an external drive, a sync app conflict)', () => {
  async function damaged() {
    const s = await store();
    const { id, project } = await s.create('Önemli');
    await s.appendRecording(id, recording('rec_1'));
    await s.rename(id, 'Önemli proje'); // project.json.bak now holds the version with the recording
    writeFileSync(file(s, id), '{"schema":'); // cut off
    return { s, id, project };
  }

  it('the project still shows in the list, from its backup, instead of vanishing', async () => {
    const { s, id } = await damaged();
    const list = await s.list();
    expect(list.map((p) => p.id)).toEqual([id]);
    expect(list[0]!.recordings).toBe(1);
  });

  it('it opens from its backup', async () => {
    const { s, id } = await damaged();
    const p = await s.read(id);
    expect(Object.keys(p.recordings)).toEqual(['rec_1']);
  });

  it('it is found after a restart (and so are its abandoned recordings)', async () => {
    const { s, id } = await damaged();
    const again = new ProjectStore(s.root);
    await again.init();
    expect((await again.entries()).map((e) => e.id)).toEqual([id]);
  });

  it('the next save repairs project.json and does not overwrite the good backup with the damaged file', async () => {
    const { s, id } = await damaged();
    const p = await s.read(id);
    await s.save(id, serializeProject({ ...p, name: 'Onarıldı' }));
    expect((await s.read(id)).name).toBe('Onarıldı');
    const bak = parseProject(JSON.parse(readFileSync(`${file(s, id)}.bak`, 'utf8')));
    expect(Object.keys(bak.recordings)).toEqual(['rec_1']);
  });

  it('a project.json from a newer version is not swapped for the older backup (saving that would undo newer work)', async () => {
    const { s, id } = await damaged();
    writeFileSync(file(s, id), JSON.stringify({ schema: 999, id, name: 'Gelecek' }));
    await expect(s.read(id)).rejects.toThrow('Desteklenmeyen proje şeması');
  });

  it('with no usable backup either, opening says the file is damaged', async () => {
    const { s, id } = await damaged();
    writeFileSync(`${file(s, id)}.bak`, 'çöp');
    await expect(s.read(id)).rejects.toThrow();
  });
});
