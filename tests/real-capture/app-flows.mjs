#!/usr/bin/env node
// The real app with the real Swift helper, driven like a user would: what is left after a
// recording ends badly. Usage test, 2026-12-10 (each scenario failed then):
//   cokme       the app is killed mid-recording; the next start adds the recording to its project
//               and says so
//   iptal       a cancelled recording leaves no files and no project made for it
//   erken-bitir Finish while the recording is still being prepared: a plain notice, no project
//   cok-kisa    Finish 0.2 s into the recording: a saved recording or a plain "too short" notice;
//               never a helper error, never an empty project
// and the setup and recording screens (usage test, same day; each failed then too):
//   kurulum         the setup screen starts from the last choices, also after a restart, and passes
//                   over a display or camera that is gone; a window must be picked before "Kaydı
//                   başlat" works; that button is in view without scrolling (1400×860 and the smallest
//                   window). Uses Chromium's stand-in camera and microphone: no real device is opened.
//   iptal-onay      deleting the running recording asks first, away from Finish; the recording goes on
//                   until the answer
//   pencere-kapandi closing the recorded window saves the recording and the editor says why it stopped
//
//   node tests/real-capture/app-flows.mjs [--only cokme,iptal,…] [--bundle <app>] [--keep]
//
// Needs a build (`pnpm --filter @zeyvola/desktop build`), the helper (`pnpm native:mac`) and the
// development bundle with the screen recording permission (`pnpm start` once; see README.md).
// The app runs with a temporary home (ZEYVOLA_TEST_HOME): your own projects and settings are never
// read. Only a still test window that this script opens is recorded; the recordings are deleted at
// the end (--keep leaves them and prints where). The app is driven over the DevTools remote debugging
// protocol on 127.0.0.1 with the same calls its interface makes.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const appDir = join(root, 'apps', 'desktop');
const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const ALL = ['cokme', 'iptal', 'erken-bitir', 'cok-kisa', 'kurulum', 'iptal-onay', 'pencere-kapandi'];
const only = opt('--only', null)?.split(',') ?? ALL;
const keep = argv.includes('--keep');
const bundle = opt('--bundle', join(appDir, '.dev-app', 'Zeyvola Geliştirme.app'));
const helper = join(root, 'native', 'recorder-macos', 'bin', 'zeyvola-recorder');

if (process.platform !== 'darwin') { console.error('Yalnızca macOS.'); process.exit(2); }
for (const s of only) if (!ALL.includes(s)) { console.error(`Bilinmeyen senaryo: ${s} (${ALL.join(', ')})`); process.exit(2); }
if (!existsSync(bundle)) { console.error('Geliştirme uygulaması yok: önce `pnpm start` ile bir kez oluşturun.'); process.exit(1); }
if (!existsSync(helper)) { console.error('Kayıt yardımcısı yok: önce `pnpm native:mac`.'); process.exit(1); }
if (!existsSync(join(appDir, 'dist', 'main', 'main.cjs'))) { console.error('Uygulama derlenmemiş: önce `pnpm --filter @zeyvola/desktop build`.'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nfc = (s) => s.normalize('NFC');
const checks = [];
const check = (scenario, what, ok, detail = '') => {
  checks.push({ scenario, what, ok: !!ok, detail });
  console.log(`${ok ? '  ✓' : '  ✗'} ${what}${detail ? ` — ${detail}` : ''}`);
};

function processes() {
  return execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => { const i = l.indexOf(' '); return { pid: Number(l.slice(0, i)), cmd: l.slice(i + 1) }; });
}
const appPids = (port) => processes().filter((p) => p.cmd.includes(`--remote-debugging-port=${port}`) && !p.cmd.includes('--type=')).map((p) => p.pid);
const helperPids = () => processes().filter((p) => p.cmd.startsWith(helper)).map((p) => p.pid);
const freePort = () => new Promise((res) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

/** A still window with synthetic content to record; returns its capture source id. */
async function openTestWindow(work, { folder = 'test-window', title = 'Sınama penceresi', x = 80, color = '#226a4a' } = {}) {
  const dir = join(work, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'zeyvola-sinama-penceresi', private: true, main: 'main.cjs' }));
  const page = `<title>${title}</title><body style="margin:0;background:${color};color:#fff;font:40px sans-serif;display:grid;place-items:center;height:100vh">${title}</body>`;
  writeFileSync(join(dir, 'main.cjs'), `const { app, BrowserWindow } = require('electron');
app.whenReady().then(() => {
  const w = new BrowserWindow({ width: 520, height: 360, x: ${x}, y: 120, title: ${JSON.stringify(title)}, backgroundColor: ${JSON.stringify(color)} });
  w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(${JSON.stringify(page)}));
  w.webContents.once('did-finish-load', () => process.stdout.write(w.getMediaSourceId() + '\\n'));
});
`);
  const electron = createRequire(join(appDir, 'package.json'))('electron');
  const child = spawn(electron, [dir], { stdio: ['ignore', 'pipe', 'ignore'] });
  const id = await new Promise((res, rej) => {
    let out = '';
    child.stdout.on('data', (d) => { out += d; if (out.includes('\n')) res(out.trim()); });
    child.on('exit', () => rej(new Error('test window closed')));
    setTimeout(() => rej(new Error('test window did not open')), 20_000);
  });
  return { id, close: () => child.kill() };
}

/** `args`: more switches for the app (Chromium's own too). */
async function launch(home, label, args = []) {
  const port = await freePort();
  execFileSync('open', ['-n', bundle, '--env', `ZEYVOLA_TEST_HOME=${home}`, '--stdout', join(home, `${label}.out`), '--stderr', join(home, `${label}.err`),
    '--args', appDir, `--remote-debugging-port=${port}`, ...args]);
  for (let i = 0; i < 150; i++) {
    await sleep(200);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
      if (page) return { port, ...(await devtools(page.webSocketDebuggerUrl)) };
    } catch { /* not up yet */ }
  }
  throw new Error('the app did not start');
}

async function devtools(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let n = 0;
  const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); };
  const evaluate = async (expression) => {
    const id = ++n;
    const reply = new Promise((r) => pending.set(id, r));
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    const m = await reply;
    if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description ?? 'evaluate failed');
    return m.result?.result?.value;
  };
  /** A DevTools command (emulating a window size, for one). */
  const send = async (method, params = {}) => {
    const id = ++n;
    const reply = new Promise((r) => pending.set(id, r));
    ws.send(JSON.stringify({ id, method, params }));
    const m = await reply;
    if (m.error) throw new Error(`${method}: ${m.error.message}`);
    return m.result;
  };
  // The renderer's bridge gives errors without the IPC prefix, as the interface shows them.
  const invoke = (channel, payload) => evaluate(`window.zeyvola.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload ?? null)})`);
  return { evaluate, invoke, send, close: () => ws.close() };
}

/** Another page of the running app (the recording controls, hud.html), once it is open. */
async function pageOf(app, pattern, ms = 10_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const list = await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json();
    const page = list.find((t) => t.type === 'page' && pattern.test(t.url));
    if (page) return devtools(page.webSocketDebuggerUrl);
    await sleep(200);
  }
  throw new Error(`no page ${pattern}`);
}

/**
 * Helpers put into a page to find and press what a person sees: buttons by their text or name,
 * options of a segmented control by the group's name. In the page as `window.__af`.
 */
const DOM_HELPERS = `(() => {
  if (window.__af) return;
  const all = (sel, root = document) => [...root.querySelectorAll(sel)];
  const text = (el) => (el?.textContent ?? '').trim();
  const visible = (el) => !!el && el.getClientRects().length > 0;
  const button = (name, root = document) => all('button', root).find((b) => visible(b) && (text(b) === name || b.getAttribute('aria-label') === name)) ?? null;
  const group = (name) => all('[role="radiogroup"]').find((g) => g.getAttribute('aria-label') === name) ?? null;
  const option = (g, name) => all('[role="radio"]', group(g) ?? document.createElement('div')).find((b) => text(b) === name) ?? null;
  const checked = (g) => text(all('[role="radio"]', group(g) ?? document.createElement('div')).find((b) => b.getAttribute('aria-checked') === 'true')) || null;
  const card = (title) => all('.nr-card').find((c) => text(c.querySelector('header strong')) === title) ?? null;
  const until = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return null; };
  window.__af = { all, text, visible, button, group, option, checked, card, until };
})()`;

/** What the recording setup screen shows, read from the page. */
const SETUP_STATE = `(() => {
  const { all, text, checked, card } = window.__af;
  const start = document.querySelector('.new-recording .btn-record');
  const device = (title) => {
    const c = card(title);
    const sw = c?.querySelector('input[role="switch"]');
    const sel = c?.querySelector('select');
    return { on: sw ? sw.checked : null, device: sel ? sel.selectedOptions[0]?.textContent ?? null : null, devices: sel ? [...sel.options].map((o) => o.textContent) : [] };
  };
  return {
    kind: checked('Kayıt türü'), fps: checked('Kare hızı'), quality: checked('Kalite'), countdown: checked('Geri sayım'),
    camera: device('Kamera'), mic: device('Mikrofon'),
    systemAudio: card('Sistem sesi')?.querySelector('input[role="switch"]')?.checked ?? null,
    sources: all('.source-card').map((c) => text(c.querySelector('.source-name'))),
    selected: all('.source-card.is-on').map((c) => text(c.querySelector('.source-name'))),
    regionScreen: document.querySelector('.region-picker select')?.selectedOptions[0]?.textContent ?? null,
    start: start ? { text: text(start), disabled: start.disabled } : null,
    error: text(document.querySelector('.new-recording .note.is-error')) || null,
  };
})()`;

/** Opens the setup screen from the home screen ("Kayda başla") and waits for its sources. */
async function openSetup(app) {
  await app.evaluate(DOM_HELPERS);
  const ok = await app.evaluate(`(async () => {
    const { until } = window.__af;
    const cta = await until(() => document.querySelector('.record-cta'));
    if (!cta) return 'no "Kayda başla"';
    cta.click();
    if (!(await until(() => document.querySelector('.new-recording .btn-record')))) return 'no setup screen';
    if (!(await until(() => document.querySelector('.source-card, .region-picker')))) return 'no sources listed';
    await new Promise((r) => setTimeout(r, 800)); // devices listed, the saved ones chosen
    return 'ok';
  })()`);
  if (ok !== 'ok') throw new Error(`setup screen: ${ok}`);
  return app.evaluate(SETUP_STATE);
}

async function quit(app) {
  app.close();
  for (const pid of appPids(app.port)) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  for (let i = 0; i < 50 && appPids(app.port).length; i++) await sleep(100);
}

async function untilPhase(app, phases, ms = 20_000) {
  const t0 = Date.now();
  let s;
  while (Date.now() - t0 < ms) {
    s = await app.invoke('capture:state');
    if (phases.includes(s.phase)) return s;
    await sleep(50);
  }
  throw new Error(`capture phase ${s?.phase} (${s?.message ?? ''}), expected ${phases.join('/')}`);
}

/** Folders under the projects root that hold a project with this name, read from disk. */
function projectFolders(home, name) {
  const dir = join(home, 'projects');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => {
    try { return nfc(JSON.parse(readFileSync(join(dir, f, 'project.json'), 'utf8')).name) === nfc(name); } catch { return nfc(f).startsWith(nfc(name)); }
  });
}
const filesIn = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? filesIn(join(dir, n)) : [n])) : []);

const work = mkdtempSync(join(tmpdir(), 'zeyvola-uygulama-akislari-'));
const testWindow = await openTestWindow(work);
const config = (projectName) => ({
  projectName, target: { kind: 'window', sourceId: testWindow.id, label: 'Sınama penceresi' },
  cameraDeviceId: null, cameraLabel: null, micDeviceId: null, micLabel: null, systemAudio: false, fps: 30, quality: 'standard', countdown: 0, backend: 'native',
});
/** A fresh temporary home in Turkish, so the notices can be compared word for word. */
function newHome(name) {
  const home = join(work, name);
  mkdirSync(join(home, 'userData'), { recursive: true });
  writeFileSync(join(home, 'userData', 'settings.json'), JSON.stringify({ language: 'tr' }));
  return home;
}

const scenarios = {
  async cokme() {
    const home = newHome('cokme');
    let app = await launch(home, 'ilk');
    // Other projects in the list, as a user has: the longer the list takes to read at start, the
    // likelier the start-up recovery looks the project up while the list is being refreshed.
    for (let i = 1; i <= 40; i++) await app.invoke('projects:create', { name: `Başka proje ${i}` });
    await app.invoke('capture:start', config('Çökme testi'));
    await untilPhase(app, ['recording']);
    await sleep(5000);
    for (const pid of appPids(app.port)) process.kill(pid, 'SIGKILL');
    app.close();
    // The helper notices its app is gone and closes its files on its own.
    const t0 = Date.now();
    while (helperPids().length && Date.now() - t0 < 15_000) await sleep(100);
    check('cokme', 'kayıt yardımcısı dosyalarını kapatıp çıktı', helperPids().length === 0, `${Date.now() - t0} ms`);
    app = await launch(home, 'ikinci');
    let notices = [];
    for (let i = 0; i < 100 && !notices.length; i++) { await sleep(200); notices = await app.invoke('capture:recoveries'); }
    const project = (await app.invoke('projects:list')).find((p) => p.name === 'Çökme testi');
    check('cokme', 'kayıt projesine eklendi', project?.recordings === 1, `${project?.recordings ?? 'proje yok'} kayıt`);
    check('cokme', 'kullanıcıya söylendi', notices.length === 1 && /kurtarıldı ve “Çökme testi” projesine eklendi/.test(notices[0]?.message ?? ''), notices.map((n) => n.message).join(' | ') || 'bildirim yok');
    check('cokme', 'kurtarılan süre makul', notices[0]?.recoveredMs >= 3000, `${notices[0]?.recoveredMs ?? 0} ms`);
    const err = readFileSync(join(home, 'ikinci.err'), 'utf8');
    const failure = err.split('\n').find((l) => /Kurtarma.*başarısız/.test(l));
    check('cokme', 'kurtarma hatasız', !failure, failure ?? '');
    await quit(app);
  },

  async iptal() {
    const home = newHome('iptal');
    const app = await launch(home, 'uygulama');
    await app.invoke('capture:start', config('İptal testi'));
    await untilPhase(app, ['recording']);
    await sleep(3000);
    const [folder] = projectFolders(home, 'İptal testi');
    const before = folder ? filesIn(join(home, 'projects', folder, 'media')) : [];
    await app.invoke('capture:cancel');
    const s = await app.invoke('capture:state');
    check('iptal', 'iptalden sonra hazır, mesajsız', s.phase === 'idle' && !s.message, `${s.phase} ${s.message ?? ''}`);
    check('iptal', 'iptal edilen kaydın dosyaları silindi', before.length > 0 && !existsSync(join(home, 'projects', folder ?? '-')), `önce: ${before.join(', ') || 'yok'}; sonra: ${filesIn(join(home, 'projects')).join(', ') || 'yok'}`);
    check('iptal', 'onun için açılan proje kalmadı', !(await app.invoke('projects:list')).some((p) => p.name === 'İptal testi'));
    await quit(app);
  },

  async 'erken-bitir'() {
    const home = newHome('erken-bitir');
    const app = await launch(home, 'uygulama');
    // Finish a moment after start, while the helper is still opening the capture (≈0.1–0.3 s).
    const r = await app.evaluate(`(async () => {
      const started = window.zeyvola.invoke('capture:start', ${JSON.stringify(config('Erken bitirme testi'))}).then(() => null, (e) => e.message);
      await new Promise((r) => setTimeout(r, 50));
      const phase = (await window.zeyvola.invoke('capture:state')).phase;
      const result = await window.zeyvola.invoke('capture:stop');
      return { phase, result, startError: await started };
    })()`);
    const s = await app.invoke('capture:state');
    check('erken-bitir', `Bitir ${r.phase} sırasında: kaydedilmedi`, r.result === null && r.phase === 'preparing', JSON.stringify(r));
    check('erken-bitir', 'sade Türkçe bildirim', s.phase === 'idle' && s.message === 'Kayıt başlamadan durduruldu; kaydedilmedi.', `${s.phase}: ${s.message ?? ''}`);
    await sleep(1000);
    check('erken-bitir', 'proje ve klasör kalmadı', !projectFolders(home, 'Erken bitirme testi').length && !(await app.invoke('projects:list')).length);
    await quit(app);
  },

  async 'cok-kisa'() {
    const home = newHome('cok-kisa');
    const app = await launch(home, 'uygulama');
    // Finish as soon as recording shows, and 0.2 s later (the usage test).
    for (const after of [0, 200]) {
      const name = `Çok kısa kayıt ${after} ms`;
      await app.invoke('capture:start', config(name));
      await untilPhase(app, ['recording']);
      await sleep(after);
      const r = await app.invoke('capture:stop').catch((e) => ({ error: e.message }));
      const s = await app.invoke('capture:state');
      check('cok-kisa', `${after} ms: hata yok`, !r?.error && s.phase === 'idle', r?.error ?? `${s.phase}: ${s.message ?? ''}`);
      const project = (await app.invoke('projects:list')).find((p) => p.name === name);
      if (r && !r.error) {
        const opened = await app.invoke('projects:open', { id: r.projectId });
        const screen = opened.json.recordings[r.recordingId]?.sources.screen;
        check('cok-kisa', `${after} ms: ekran görüntüsüyle kaydedildi`, project?.recordings === 1 && !!screen, screen?.file ?? 'ekran yok');
      } else {
        check('cok-kisa', `${after} ms: sade Türkçe bildirim`, s.message === 'Kayıt çok kısaydı; kaydedilmedi.', s.message ?? '');
        check('cok-kisa', `${after} ms: proje ve klasör kalmadı`, !project && !projectFolders(home, name).length);
      }
      if (s.phase === 'error' || s.message) await app.invoke('capture:dismissError');
    }
    await quit(app);
  },

  async kurulum() {
    const home = newHome('kurulum');
    // Chromium's stand-in devices (two cameras): the setup previews them, no real camera turns on.
    const fake = ['--use-fake-device-for-media-stream=device-count=2'];
    let app = await launch(home, 'ilk', fake);
    let s = await openSetup(app);
    check('kurulum', 'ilk açılış: varsayılanlar (ekran, kamera ve mikrofon açık, 60 fps, Yüksek, 3 sn)',
      s.kind === 'Ekran' && s.camera.on && s.mic.on && s.fps === '60 fps' && s.quality === 'Yüksek' && s.countdown === '3 sn' && s.selected.length === 1, JSON.stringify(s));

    // "Kaydı başlat" in view without scrolling, at the size of the usage test and the smallest window.
    for (const [width, height] of [[1400, 860], [1080, 680]]) {
      await app.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
      const v = await app.evaluate(`(async () => {
        document.querySelector('.shell-main').scrollTop = 0;
        await new Promise((r) => setTimeout(r, 400));
        const b = document.querySelector('.new-recording .btn-record');
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), w: innerWidth, h: innerHeight, onTop: !!hit && b.contains(hit) };
      })()`);
      check('kurulum', `"Kaydı başlat" ${width}×${height} pencerede kaydırmadan görünür`, v.w === width && v.top >= 0 && v.bottom <= v.h && v.onTop,
        `düğme ${v.top}–${v.bottom}, pencere ${v.w}×${v.h}${v.onTop ? '' : ', üstünde başka bir şey var'}`);
    }
    await app.send('Emulation.clearDeviceMetricsOverride');

    // A window has to be picked: none is selected for the person, and the button says what is missing.
    await app.evaluate(`window.__af.option('Kayıt türü', 'Pencere').click()`);
    s = await app.evaluate(`(async () => { await window.__af.until(() => document.querySelector('.source-card')); await new Promise((r) => setTimeout(r, 300)); return ${SETUP_STATE}; })()`);
    check('kurulum', 'pencere kaynağında hiçbir pencere kendiliğinden seçilmez', s.kind === 'Pencere' && s.sources.includes('Sınama penceresi') && s.selected.length === 0,
      `seçili: ${s.selected.join(', ') || 'yok'}; listede: ${s.sources.join(', ')}`);
    check('kurulum', 'pencere seçilmeden "Kaydı başlat" çalışmaz ve "Bir pencere seçin" der', s.start?.disabled === true && s.start?.text === 'Bir pencere seçin', JSON.stringify(s.start));
    s = await app.evaluate(`(async () => {
      const { all, text } = window.__af;
      all('.source-card').find((c) => text(c.querySelector('.source-name')) === 'Sınama penceresi').click();
      await new Promise((r) => setTimeout(r, 300));
      return ${SETUP_STATE};
    })()`);
    check('kurulum', 'pencere seçilince "Kaydı başlat" çalışır', s.selected.join() === 'Sınama penceresi' && s.start?.disabled === false && s.start?.text === 'Kaydı başlat', JSON.stringify(s.start));

    // Choices that differ from every default.
    const chosen = await app.evaluate(`(async () => {
      const { option, card } = window.__af;
      option('Kare hızı', '30 fps').click();
      option('Kalite', 'Standart').click();
      option('Geri sayım', 'Yok').click();
      const sys = card('Sistem sesi').querySelector('input[role="switch"]');
      if (!sys.disabled && sys.checked) sys.click();
      const cam = card('Kamera').querySelector('select');
      if (cam.options.length > 1) { cam.value = cam.options[1].value; cam.dispatchEvent(new Event('change', { bubbles: true })); }
      card('Mikrofon').querySelector('input[role="switch"]').click();
      await new Promise((r) => setTimeout(r, 800));
      return ${SETUP_STATE};
    })()`);
    const same = (a, what) => {
      const keys = ['kind', 'fps', 'quality', 'countdown', 'systemAudio'];
      const diff = keys.filter((k) => a[k] !== chosen[k]);
      if (a.camera.on !== chosen.camera.on || a.camera.device !== chosen.camera.device) diff.push(`kamera ${a.camera.on ? a.camera.device : 'kapalı'}`);
      if (a.mic.on !== chosen.mic.on) diff.push(`mikrofon ${a.mic.on ? 'açık' : 'kapalı'}`);
      check('kurulum', what, diff.length === 0 && chosen.camera.devices.length > 1, diff.length ? `farklı: ${diff.map((k) => `${k}=${JSON.stringify(a[k] ?? k)}`).join(', ')}` : `${a.kind}, ${a.fps}, ${a.quality}, geri sayım ${a.countdown}, sistem sesi ${a.systemAudio ? 'açık' : 'kapalı'}, kamera ${a.camera.device}, mikrofon ${a.mic.on ? 'açık' : 'kapalı'}`);
    };
    check('kurulum', 'seçimler yapıldı', chosen.fps === '30 fps' && chosen.quality === 'Standart' && chosen.countdown === 'Yok' && chosen.mic.on === false && chosen.camera.device === chosen.camera.devices[1],
      JSON.stringify({ fps: chosen.fps, quality: chosen.quality, countdown: chosen.countdown, systemAudio: chosen.systemAudio, camera: chosen.camera, mic: chosen.mic.on }));

    // Back to the projects and into a new recording again.
    await app.evaluate(`window.__af.button('Geri').click()`);
    s = await openSetup(app);
    same(s, 'yeni kayda yeniden girince son seçimler geri gelir');
    await quit(app);

    // After a restart.
    app = await launch(home, 'ikinci', fake);
    s = await openSetup(app);
    same(s, 'uygulama yeniden açılınca son seçimler geri gelir');
    check('kurulum', 'yeniden açılınca da pencere kendiliğinden seçilmez', s.selected.length === 0 && s.start?.text === 'Bir pencere seçin', `seçili: ${s.selected.join(', ') || 'yok'}`);
    const saved = JSON.parse(readFileSync(join(home, 'userData', 'settings.json'), 'utf8')).recordingSetup ?? {};
    const keys = ['kind', 'displayId', 'cameraOn', 'cameraId', 'cameraLabel', 'micOn', 'micId', 'micLabel', 'systemAudio', 'fps', 'quality', 'countdown'];
    check('kurulum', 'seçilen pencere ayarlara yazılmaz (yalnızca türü: pencere)', saved.kind === 'window' && Object.keys(saved).every((k) => keys.includes(k))
      && !Object.values(saved).some((v) => typeof v === 'string' && (v.includes(testWindow.id) || v.includes('Sınama'))), JSON.stringify(saved));
    await quit(app);

    // A display and a camera that are not connected any more: the defaults, without an error.
    const file = join(home, 'userData', 'settings.json');
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    settings.recordingSetup = { ...settings.recordingSetup, kind: 'display', displayId: '999999', cameraOn: true, cameraId: 'takili-degil', cameraLabel: 'Takılı olmayan kamera' };
    writeFileSync(file, JSON.stringify(settings));
    app = await launch(home, 'ucuncu', fake);
    s = await openSetup(app);
    check('kurulum', 'artık bağlı olmayan ekran ve kamera yerine sessizce varsayılanlar', s.kind === 'Ekran' && s.selected.length === 1 && s.selected[0] === s.sources[0]
      && s.camera.on && s.camera.device === s.camera.devices[0] && !s.error && s.start?.disabled === false && s.start?.text === 'Kaydı başlat',
      `ekran ${s.selected.join(', ') || 'yok'} (ilk: ${s.sources[0]}), kamera ${s.camera.device} (ilk: ${s.camera.devices[0]}), hata ${s.error ?? 'yok'}`);
    await quit(app);
  },

  async 'iptal-onay'() {
    const home = newHome('iptal-onay');
    const app = await launch(home, 'uygulama');
    await app.invoke('capture:start', config('Silme onayı testi'));
    await untilPhase(app, ['recording']);
    const hud = await pageOf(app, /hud\.html/);
    await hud.evaluate(DOM_HELPERS);
    await hud.evaluate(`window.__af.until(() => window.__af.button('Bitir'))`);
    // Away from Finish: at the other end of the controls, behind a divider.
    const where = await hud.evaluate(`(() => {
      const { button, all } = window.__af;
      const del = button('Kaydı sil'), fin = button('Bitir');
      if (!del || !fin) return { found: false, buttons: all('button').map((b) => b.getAttribute('aria-label') || b.title || b.textContent.trim()) };
      const a = del.getBoundingClientRect(), b = fin.getBoundingClientRect();
      const between = all('.hud > *').slice(all('.hud > *').indexOf(del) + 1, all('.hud > *').indexOf(fin));
      return { found: true, gap: Math.round(b.left - a.right), divider: between.some((e) => e.classList.contains('sep')) };
    })()`);
    check('iptal-onay', 'kayıt göstergesinde "Kaydı sil" Bitir\'den ayrı (arada ayraç, en az 150 px)', where.found && where.gap >= 150 && where.divider, JSON.stringify(where));
    if (!where.found) { hud.close(); await app.invoke('capture:cancel'); await quit(app); return; }

    await hud.evaluate(`window.__af.button('Kaydı sil').click()`);
    await sleep(1500);
    let asked = await hud.evaluate(`document.querySelector('.hud').innerText.replace(/\\s+/g, ' ').trim()`);
    let st = await app.invoke('capture:state');
    check('iptal-onay', 'gösterge önce sorar: "Kaydı sil? Bu geri alınamaz."', /Kaydı sil\?/.test(asked) && /Bu geri alınamaz\./.test(asked), asked);
    check('iptal-onay', 'soru açıkken kayıt sürer', st.phase === 'recording' && st.elapsedMs >= 1000, `${st.phase}, ${st.elapsedMs} ms`);
    await hud.evaluate(`window.__af.button('Kayda devam et').click()`);
    await sleep(300);
    const back = await hud.evaluate(`!!window.__af.button('Bitir')`);
    st = await app.invoke('capture:state');
    check('iptal-onay', '"Kayda devam et" ile gösterge geri döner, kayıt sürer', back && st.phase === 'recording', st.phase);

    // The recording screen in the main window asks the same.
    await app.evaluate(DOM_HELPERS);
    const main = await app.evaluate(`(async () => {
      const { button, until } = window.__af;
      const del = await until(() => button('Kaydı sil'));
      if (!del) return { found: false };
      del.click();
      const confirm = await until(() => document.querySelector('.discard-confirm'));
      const text = confirm ? confirm.innerText.replace(/\\s+/g, ' ').trim() : '';
      button('Kayda devam et')?.click();
      await new Promise((r) => setTimeout(r, 200));
      return { found: true, text, closed: !document.querySelector('.discard-confirm') };
    })()`);
    st = await app.invoke('capture:state');
    check('iptal-onay', 'ana penceredeki kayıt ekranı da önce sorar, kayıt sürer', main.found && /Kaydı sil\?/.test(main.text) && main.closed && st.phase === 'recording', `${JSON.stringify(main)}; ${st.phase}`);

    const [folder] = projectFolders(home, 'Silme onayı testi');
    await hud.evaluate(`window.__af.button('Kaydı sil').click()`);
    await hud.evaluate(`window.__af.until(() => window.__af.button('Sil')).then((b) => b.click())`);
    const s = await untilPhase(app, ['idle', 'error']);
    hud.close();
    check('iptal-onay', '"Sil" ile kayıt silinir: dosyaları ve onun için açılan proje kalmaz', s.phase === 'idle' && !!folder && !existsSync(join(home, 'projects', folder)) && !(await app.invoke('projects:list')).length,
      `${s.phase}; klasör ${folder ?? 'yok'}`);
    await quit(app);
  },

  async 'pencere-kapandi'() {
    const home = newHome('pencere-kapandi');
    const closing = await openTestWindow(work, { folder: 'kapanacak-pencere', title: 'Kapanacak pencere', x: 660, color: '#3a4a8a' });
    const app = await launch(home, 'uygulama');
    await app.invoke('capture:start', { ...config('Pencere kapanma testi'), target: { kind: 'window', sourceId: closing.id, label: 'Kapanacak pencere' } });
    await untilPhase(app, ['recording']);
    await sleep(2500);
    closing.close();
    const t0 = Date.now();
    const s = await untilPhase(app, ['idle', 'error'], 20_000);
    // The editor opens with the saved recording and says once why it stopped.
    const toast = await app.evaluate(`(async () => {
      for (let i = 0; i < 100; i++) {
        const t = document.querySelector('.editor .toast');
        if (t) return t.textContent.trim();
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    })()`);
    const project = (await app.invoke('projects:list')).find((p) => p.name === 'Pencere kapanma testi');
    check('pencere-kapandi', 'pencere kapanınca kayıt kendiliğinden durdu ve kaydedildi', s.phase === 'idle' && project?.recordings === 1, `${s.phase} ${s.message ?? ''}; ${Date.now() - t0} ms sonra; ${project?.recordings ?? 'proje yok'} kayıt`);
    check('pencere-kapandi', 'düzenleyici nedenini söyler: "Kaydedilen pencere kapandığı için kayıt durduruldu."', toast === 'Kaydedilen pencere kapandığı için kayıt durduruldu.', toast ?? 'bildirim yok');
    await quit(app);
  },
};

try {
  for (const name of only) {
    console.log(`\n${name}`);
    try { await scenarios[name](); } catch (e) { check(name, 'senaryo tamamlandı', false, e.message); }
    for (const pid of helperPids()) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  }
} finally {
  testWindow.close();
  if (keep) console.log(`\nKayıtlar ve günlükler: ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} denetim geçti${failed.length ? `; geçmeyenler: ${failed.map((c) => `${c.scenario}: ${c.what}`).join('; ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
