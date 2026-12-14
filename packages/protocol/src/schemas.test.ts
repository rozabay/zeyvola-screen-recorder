// The IPC boundary: main validates every request from a window against these schemas
// (main.ts handle()/fromWorker()) before anything touches the disk or the recorder.
import { describe, expect, it } from 'vitest';
import { CaptureConfig, CaptureWorker, Schemas, type Channel } from './index';

const PRJ = 'prj_abcdef12';
const config = {
  target: { kind: 'display', sourceId: 'screen:1:0', displayId: '1', label: 'Ekran 1' },
  cameraDeviceId: null, micDeviceId: null, systemAudio: false, fps: 30, quality: 'high', countdown: 3,
};

/** One valid request per channel. */
const VALID: Record<Channel, unknown> = {
  'projects:create': { name: 'Ders 1' },
  'projects:open': { id: PRJ },
  'projects:save': { id: PRJ, json: '{}' },
  'projects:rename': { id: PRJ, name: 'Yeni' },
  'projects:trash': { id: PRJ },
  'projects:reveal': { id: PRJ },
  'projects:readText': { id: PRJ, path: 'media/rec_1/cursor.jsonl' },
  'projects:setThumbnail': { id: PRJ, dataUrl: 'data:image/jpeg;base64,/9j/' },
  'capture:start': config,
  'permissions:request': { kind: 'camera' },
  'permissions:openSettings': { kind: 'input' },
  'export:defaultTarget': { projectId: PRJ, suggestedName: 'Ders 1', extension: 'mp4' },
  'export:chooseTarget': { projectId: PRJ, suggestedName: 'Ders 1', extension: 'webm' },
  'export:begin': { token: `exp_${'a'.repeat(24)}` },
  'export:encoderInfo': { probe: true },
  'export:mfBegin': { token: `exp_${'b'.repeat(24)}`, width: 1920, height: 1080, fps: 60, bitrate: 12_000_000, audio: true },
  'export:mfWrite': { exportId: 'mf_123e4567-e89b-12d3-a456-426614174000', kind: 'video', time: 0, duration: 166_667, data: new Uint8Array(4) },
  'export:write': { exportId: 'exp_12345678', position: null, data: new Uint8Array(4) },
  'export:end': { exportId: 'exp_12345678' },
  'shell:showItem': { path: '/Users/test/Movies/Ders 1.mp4' },
  'settings:set': { language: 'en' },
  'settings:setRecordingSetup': {
    kind: 'window', displayId: '2', cameraOn: false, cameraId: 'cam-1', cameraLabel: 'FaceTime HD Camera',
    micOn: true, micId: null, micLabel: null, systemAudio: false, fps: 30, quality: 'standard', countdown: 0,
  },
  'media:importVideo': { id: PRJ, token: `pick_${'c'.repeat(16)}` },
  'media:discardImport': { id: PRJ, recordingId: `imp_${'d'.repeat(12)}` },
  'capture:dismissRecovery': { recordingId: 'rec_abcdefgh' },
};

describe('IPC schemas', () => {
  it('every channel has a valid example that passes', () => {
    for (const [channel, payload] of Object.entries(VALID)) {
      const r = Schemas[channel as Channel].safeParse(payload);
      expect(r.success, `${channel}: ${r.success ? '' : r.error.message}`).toBe(true);
    }
    expect(Object.keys(VALID).sort()).toEqual(Object.keys(Schemas).sort());
  });

  it('every channel refuses a request that is not an object of its shape', () => {
    for (const channel of Object.keys(Schemas) as Channel[]) {
      for (const bad of [undefined, null, 42, 'x', [], {}]) {
        expect(Schemas[channel].safeParse(bad).success, `${channel} accepted ${JSON.stringify(bad)}`).toBe(false);
      }
    }
    for (const [name, schema] of Object.entries(CaptureWorker)) {
      for (const bad of [undefined, null, 42, 'x', []]) expect(schema.safeParse(bad).success, `cw:${name}`).toBe(false);
    }
  });

  it('project ids and paths cannot reach outside the project', () => {
    const read = Schemas['projects:readText'];
    for (const path of ['../other/project.json', 'media/../../x', '/etc/passwd', 'media\\rec\\x', '']) {
      expect(read.safeParse({ id: PRJ, path }).success, path).toBe(false);
    }
    for (const id of ['prj_', '../prj_abcdef12', 'prj_abc/def12', 'rec_abcdef12', `prj_${'a'.repeat(65)}`]) {
      expect(Schemas['projects:open'].safeParse({ id }).success, id).toBe(false);
    }
  });

  it('a recording request outside what the recorder supports is refused', () => {
    const bad = [
      { ...config, fps: 24 },
      { ...config, countdown: -1 },
      { ...config, countdown: 11 },
      { ...config, quality: 'ultra' },
      { ...config, target: { ...config.target, kind: 'tab' } },
      { ...config, target: { ...config.target, kind: 'region', region: { x: 0, y: 0, w: 0, h: 100 } } },
      { ...config, target: { ...config.target, sourceId: '' } },
      { ...config, projectId: 'abc' },
      { ...config, projectName: 'x'.repeat(201) },
    ];
    for (const c of bad) expect(CaptureConfig.safeParse(c).success, JSON.stringify(c)).toBe(false);
    // Defaults filled in for older callers.
    expect(CaptureConfig.parse(config)).toMatchObject({ backend: 'auto', cameraLabel: null, micLabel: null });
  });

  it('export sizes and ids are checked before a helper is started', () => {
    const mf = Schemas['export:mfBegin'];
    const ok = VALID['export:mfBegin'] as Record<string, unknown>;
    for (const patch of [{ width: 1921 }, { height: 8 }, { width: 8194 }, { fps: 0 }, { bitrate: 0 }, { token: 'exp_short' }]) {
      expect(mf.safeParse({ ...ok, ...patch }).success, JSON.stringify(patch)).toBe(false);
    }
    const write = Schemas['export:mfWrite'];
    const w = VALID['export:mfWrite'] as Record<string, unknown>;
    for (const patch of [{ exportId: 'mf_x' }, { time: -1 }, { time: 0.5 }, { data: [1, 2] }, { kind: 'subtitle' }]) {
      expect(write.safeParse({ ...w, ...patch }).success, JSON.stringify(patch)).toBe(false);
    }
    expect(Schemas['export:end'].parse({ exportId: 'exp_12345678' })).toEqual({ exportId: 'exp_12345678', cancel: false });
  });

  it('only JPEG thumbnails of a bounded size are stored', () => {
    const t = Schemas['projects:setThumbnail'];
    expect(t.safeParse({ id: PRJ, dataUrl: 'data:image/png;base64,AAAA' }).success).toBe(false);
    expect(t.safeParse({ id: PRJ, dataUrl: `data:image/jpeg;base64,${'A'.repeat(2_000_000)}` }).success).toBe(false);
  });

  it('messages from the capture window are bounded too', () => {
    expect(CaptureWorker.chunk.safeParse({ handle: 'h1', data: 'not bytes' }).success).toBe(false);
    expect(CaptureWorker.level.safeParse({ mic: 2 }).success).toBe(false);
    expect(CaptureWorker.close.safeParse({ handle: 'h1', firstFrameMs: null, width: 99_999 }).success).toBe(false);
    expect(CaptureWorker.failed.safeParse({ message: 'x'.repeat(2001) }).success).toBe(false);
    expect(CaptureWorker.ready.safeParse({ cameraWarmupMs: 61_000 }).success).toBe(false);
  });
});
