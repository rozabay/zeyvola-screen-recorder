// End-to-end check of the Linux recording helper: builds nothing, but drives the real binary
// through its line protocol (helper-client.ts) and then rebuilds the recording from what reached
// the disk (recovery.ts + webm-probe.ts). Skipped when the helper has not been built.
//
//   bash native/kayit-linux/build.sh
//   pnpm vitest run apps/desktop/src/main/capture/kayit-linux.test.ts
//
// It records the screen of whatever DISPLAY points at (CI: `xvfb-run -a -s "-screen 0 1280x800x24"`).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { msToTicks } from '@zeyvola/timing';
import { probeWebmFolder } from './webm-probe';
import { parseSessionLog, rebuildRecording, SESSION_FILE } from './recovery';
import type { ProbedFile } from './helper-client';

const HELPER = resolve(import.meta.dirname, '../../../../../native/kayit-linux/bin/zeyvola-kayit');
// Wayland records through the portal, which needs the app's window. This test drives the helper
// alone, so it only runs where the helper uses ximagesrc (an X11 session, including xvfb).
const X11 = process.platform === 'linux' && existsSync(HELPER) && !!process.env.DISPLAY
  && (process.env.XDG_SESSION_TYPE ?? '').toLowerCase() !== 'wayland';

// With no window id, ximagesrc records the whole X screen, not the bounds we send. xvfb-run's
// default is 1280x1024; a local Xvfb is often 1280x800. Read the live size so either one matches.
function ekranOlcusu(): { genislik: number; yukseklik: number } {
  const varsayilan = { genislik: 1280, yukseklik: 800 };
  try {
    const cikti = execFileSync('xdpyinfo', { encoding: 'utf8' });
    const eslesen = cikti.match(/dimensions:\s+(\d+)x(\d+)/);
    if (!eslesen) return varsayilan;
    return { genislik: Number(eslesen[1]), yukseklik: Number(eslesen[2]) };
  } catch {
    return varsayilan;
  }
}

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe.skipIf(!X11)('Linux recording helper (zeyvola-kayit)', () => {
  it('records each source into its own file and logs what reconstruction needs', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'zeyvola-kayit-test-'));
    dirs.push(outDir);
    const olcu = ekranOlcusu();
    const { spawn } = await import('node:child_process');
    const proc = spawn(HELPER, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    const lines: Record<string, unknown>[] = [];
    let buffer = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        try { lines.push(JSON.parse(line) as Record<string, unknown>); } catch { /* not JSON */ }
      }
    });
    const wait = async (type: string, timeoutMs = 30_000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const found = lines.find((l) => l.type === type);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`${type} gelmedi (${lines.map((l) => l.type).join(', ')})`);
    };

    proc.stdin.write(`${JSON.stringify({
      cmd: 'prepare',
      outDir,
      display: 0,
      window: null,
      region: null,
      bounds: { x: 0, y: 0, w: olcu.genislik, h: olcu.yukseklik },
      fps: 30,
      quality: 'high',
      camera: null,
      mic: null,
      systemAudio: false,
      excludePid: process.pid,
      meta: {
        recordingId: 'rec_kayit0001',
        backend: 'native-linux',
        target: { kind: 'display', label: 'Xvfb', bounds: { x: 0, y: 0, w: olcu.genislik, h: olcu.yukseklik }, scaleFactor: 1 },
      },
    })}\n`);
    expect(await wait('hello')).toMatchObject({ type: 'hello' });
    await wait('ready');
    proc.stdin.write('{"cmd":"go"}\n');
    const started = await wait('started');
    expect(typeof started.startedAtMs).toBe('number');
    await new Promise((r) => setTimeout(r, 2500));
    proc.stdin.write('{"cmd":"mark"}\n');
    await new Promise((r) => setTimeout(r, 300));
    proc.stdin.write('{"cmd":"stop"}\n');
    const stopped = await wait('stopped');
    expect(stopped.durationMs).toBeGreaterThan(1500);
    proc.kill('SIGKILL');

    // The same files the app reads after a crash.
    const log = parseSessionLog(readFileSync(join(outDir, SESSION_FILE), 'utf8'));
    expect(log?.meta).toMatchObject({ backend: 'native-linux', recordingId: 'rec_kayit0001' });
    const parents = Object.keys((log?.meta?.target ?? {}) as object);
    expect(parents.length).toBeGreaterThan(0);
    const probed: ProbedFile[] = await probeWebmFolder(outDir, (log?.tracks ?? []).map((t) => t.name));
    const screen = probed.find((p) => p.name === 'screen.webm');
    expect(screen?.error).toBeUndefined();
    expect(screen?.width).toBe(olcu.genislik);
    expect(screen?.height).toBe(olcu.yukseklik);

    const files = (log?.tracks ?? []).map((t) => t.name).concat(['session.jsonl']);
    const rebuilt = rebuildRecording({ recordingId: 'rec_kayit0001', log: log!, probed, files, platform: 'linux-x64' });
    expect(rebuilt).not.toBeNull();
    expect(rebuilt!.recording.capture.backend).toBe('native-linux');
    expect(rebuilt!.recording.capture.cursorInFrames).toBe(false);
    expect(rebuilt!.recording.sources.screen?.file).toBe('media/rec_kayit0001/screen.webm');
    expect(rebuilt!.recording.duration).toBeGreaterThan(msToTicks(1500));
    expect(rebuilt!.cleanEnd).toBe(true);
  }, 60_000);

  it('keeps a usable log when the process is killed mid-recording', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'zeyvola-kayit-crash-'));
    dirs.push(outDir);
    const { spawn } = await import('node:child_process');
    const proc = spawn(HELPER, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '';
    const lines: Record<string, unknown>[] = [];
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        try { lines.push(JSON.parse(line) as Record<string, unknown>); } catch { /* not JSON */ }
      }
    });
    const wait = async (type: string) => {
      const start = Date.now();
      while (Date.now() - start < 20_000) {
        if (lines.some((l) => l.type === type)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`${type} gelmedi`);
    };
    proc.stdin.write(`${JSON.stringify({
      cmd: 'prepare', outDir, display: 0, window: null, region: null,
      bounds: { x: 0, y: 0, w: 1280, h: 800 }, fps: 30, quality: 'high',
      camera: null, mic: null, systemAudio: false, excludePid: process.pid,
      meta: {
        recordingId: 'rec_crash0009', backend: 'native-linux',
        target: { kind: 'display', label: 'Xvfb', bounds: { x: 0, y: 0, w: 1280, h: 800 }, scaleFactor: 1 },
      },
    })}\n`);
    await wait('ready');
    proc.stdin.write('{"cmd":"go"}\n');
    await wait('started');
    await new Promise((r) => setTimeout(r, 2000));
    proc.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 300));

    const log = parseSessionLog(readFileSync(join(outDir, SESSION_FILE), 'utf8'));
    expect(log).not.toBeNull();
    expect(log!.meta?.backend).toBe('native-linux');
    // Killed before "stop": no end line, so recovery keeps what reached the disk.
    expect(log!.endDurationMs).toBeNull();
    expect(log!.tracks.length).toBeGreaterThan(0);
    const probed = await probeWebmFolder(outDir, log!.tracks.map((t) => t.name));
    const files = log!.tracks.map((t) => t.name).concat(['session.jsonl']);
    const rebuilt = rebuildRecording({ recordingId: 'rec_crash0009', log: log!, probed, files, platform: 'linux-x64' });
    if (rebuilt) {
      expect(rebuilt.cleanEnd).toBe(false);
      expect(rebuilt.recording.capture.backend).toBe('native-linux');
    }
  }, 60_000);

  it('records only the chosen window, then stops when that window closes', async () => {
    const kok = mkdtempSync(join(tmpdir(), 'zeyvola-pencere-'));
    dirs.push(kok);
    writeFileSync(join(kok, 'pencereler.c'), PENCERELER_C);
    execFileSync('cc', ['-O2', '-o', join(kok, 'pencereler'), join(kok, 'pencereler.c'), '-lX11']);
    const pencereler = spawn(join(kok, 'pencereler'), { stdio: ['pipe', 'pipe', 'pipe'] });
    const satir = await new Promise<string>((resolve, reject) => {
      let buf = '';
      const t = setTimeout(() => reject(new Error('pencere numarası gelmedi')), 5000);
      pencereler.stdout.on('data', (d: Buffer) => {
        buf += String(d);
        const nl = buf.indexOf('\n');
        if (nl >= 0) { clearTimeout(t); resolve(buf.slice(0, nl).trim()); }
      });
      pencereler.on('exit', (c) => { clearTimeout(t); reject(new Error(`pencereler çıktı: ${c}`)); });
    });
    const [secilen, diger] = satir.split(/\s+/).map((n) => Number(n));
    expect(secilen).toBeGreaterThan(0);
    expect(diger).toBeGreaterThan(0);
    expect(secilen).not.toBe(diger);
    await new Promise((r) => setTimeout(r, 400));

    const outDir = join(kok, 'kayit');
    mkdirSync(outDir);
    const { proc, wait } = yardimci();
    proc.stdin.write(`${JSON.stringify({
      cmd: 'prepare', outDir, display: null, window: secilen, region: null,
      bounds: null, fps: 30, quality: 'high', camera: null, mic: null, systemAudio: false,
      excludePid: process.pid,
      meta: { recordingId: 'rec_pencere01', backend: 'native-linux', target: { kind: 'window', label: 'Seçilen', bounds: { x: 0, y: 0, w: 200, h: 120 }, scaleFactor: 1 } },
    })}\n`);
    await wait('ready');
    proc.stdin.write('{"cmd":"go"}\n');
    await wait('started');
    await new Promise((r) => setTimeout(r, 1500));
    proc.stdin.write('{"cmd":"stop"}\n');
    await wait('stopped');
    proc.kill('SIGKILL');

    const log = parseSessionLog(readFileSync(join(outDir, SESSION_FILE), 'utf8'));
    const probed = await probeWebmFolder(outDir, (log?.tracks ?? []).map((t) => t.name));
    const screen = probed.find((p) => p.name === 'screen.webm');
    expect(screen?.error).toBeUndefined();
    const olcu = ekranOlcusu();
    expect(screen?.width).toBeLessThan(olcu.genislik);
    expect(screen?.height).toBeLessThan(olcu.yukseklik);
    const renk = kareRengi(join(outDir, 'screen.webm'), screen!.width!, screen!.height!);
    // The chosen window is magenta; the neighbour is green. A full-screen grab would mix them.
    expect(renk.r).toBeGreaterThan(180);
    expect(renk.b).toBeGreaterThan(180);
    expect(renk.g).toBeLessThan(80);

    const ikinci = yardimci();
    const out2 = join(kok, 'kapanis');
    mkdirSync(out2);
    ikinci.proc.stdin.write(`${JSON.stringify({
      cmd: 'prepare', outDir: out2, display: null, window: secilen, region: null,
      bounds: null, fps: 30, quality: 'high', camera: null, mic: null, systemAudio: false,
      excludePid: process.pid,
      meta: { recordingId: 'rec_pencere02', backend: 'native-linux', target: { kind: 'window', label: 'Seçilen', bounds: { x: 0, y: 0, w: 200, h: 120 }, scaleFactor: 1 } },
    })}\n`);
    await ikinci.wait('ready');
    ikinci.proc.stdin.write('{"cmd":"go"}\n');
    await ikinci.wait('started');
    pencereler.stdin.write('kapat\n');
    const kesildi = await ikinci.wait('interrupted');
    expect(kesildi.code).toBe('window-not-found');
    ikinci.proc.stdin.write('{"cmd":"stop"}\n');
    await Promise.race([
      ikinci.wait('stopped').catch(() => undefined),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
    ikinci.proc.kill('SIGKILL');
    pencereler.kill('SIGKILL');
  }, 60_000);
});

const PENCERELER_C = `#include <X11/Xlib.h>
#include <stdio.h>
#include <string.h>
int main(void) {
  Display *d = XOpenDisplay(NULL);
  if (!d) return 1;
  int s = DefaultScreen(d);
  Window root = RootWindow(d, s);
  XSetWindowAttributes a;
  a.override_redirect = True;
  a.background_pixel = 0xFF00FF;
  unsigned long mask = CWBackPixel | CWOverrideRedirect;
  Window secilen = XCreateWindow(d, root, 40, 40, 200, 120, 0, CopyFromParent, InputOutput, CopyFromParent, mask, &a);
  a.background_pixel = 0x00FF00;
  Window diger = XCreateWindow(d, root, 420, 40, 200, 120, 0, CopyFromParent, InputOutput, CopyFromParent, mask, &a);
  XMapWindow(d, secilen);
  XMapWindow(d, diger);
  XClearWindow(d, secilen);
  XClearWindow(d, diger);
  XFlush(d);
  printf("%lu %lu\\n", (unsigned long)secilen, (unsigned long)diger);
  fflush(stdout);
  char buf[64];
  while (fgets(buf, sizeof buf, stdin)) {
    if (strncmp(buf, "kapat", 5) == 0) {
      XDestroyWindow(d, secilen);
      XFlush(d);
      XSync(d, False);
    }
  }
  return 0;
}
`;

function yardimci() {
  const proc = spawn(HELPER, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines: Record<string, unknown>[] = [];
  let buffer = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      try { lines.push(JSON.parse(line) as Record<string, unknown>); } catch { /* not JSON */ }
    }
  });
  const wait = async (type: string, timeoutMs = 20_000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = lines.find((l) => l.type === type);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`${type} gelmedi (${lines.map((l) => l.type).join(', ')})`);
  };
  return { proc, lines, wait };
}

function kareRengi(dosya: string, genislik: number, yukseklik: number): { r: number; g: number; b: number } {
  const ham = execFileSync('ffmpeg', [
    '-v', 'error', '-ss', '0.4', '-i', dosya, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { maxBuffer: 16 * 1024 * 1024 });
  const x = Math.floor(genislik / 2);
  const y = Math.floor(yukseklik / 2);
  const i = (y * genislik + x) * 3;
  return { r: ham[i] ?? 0, g: ham[i + 1] ?? 0, b: ham[i + 2] ?? 0 };
}

