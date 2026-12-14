// The Debian/Ubuntu package (.deb) of Zeyvola: its control fields, desktop entry and the checks
// its contents must pass. Pure functions (unit-tested in apps/desktop/src/shared/linux-deb.test.ts);
// apps/desktop/scripts/package-deb.mjs builds the package with them, and
//
//   node tools/linux-deb.mjs <file.deb>
//
// reads a built package back with dpkg-deb and prints what is wrong with it (exit 1 if anything).
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Libraries Electron 44's executable and its bundled libraries link to, as Debian/Ubuntu package
 * names. Ubuntu 24.04 and Debian 13 renamed several for the 64-bit time_t transition (…t64); each
 * such dependency names both, so one package installs on Ubuntu 22.04/24.04+ and Debian 12/13.
 * GTK 3 is loaded at run time (file dialogs, theme), not linked, but Electron needs it.
 */
export const DEPENDS = [
  'libasound2 | libasound2t64',
  'libatk-bridge2.0-0 | libatk-bridge2.0-0t64',
  'libatk1.0-0 | libatk1.0-0t64',
  'libatspi2.0-0 | libatspi2.0-0t64',
  'libc6',
  'libcairo2',
  'libcups2 | libcups2t64',
  'libdbus-1-3',
  'libdrm2',
  'libexpat1',
  'libgbm1',
  'libgcc-s1 | libgcc1',
  'libglib2.0-0 | libglib2.0-0t64',
  'libgtk-3-0 | libgtk-3-0t64',
  'libnspr4',
  'libnss3',
  'libpango-1.0-0',
  'libstdc++6',
  'libudev1',
  'libx11-6',
  'libxcb1',
  'libxcomposite1',
  'libxdamage1',
  'libxext6',
  'libxfixes3',
  'libxkbcommon0',
  'libxrandr2',
];

/** Screen sharing under Wayland goes through the desktop portal and PipeWire (not needed on X11). */
export const SUGGESTS = ['xdg-desktop-portal', 'pipewire'];

const MAINTAINER = /^[^<>@\n]*[^\s<>@][^<>@\n]* <[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>$/;

/** "Name <address>" (Debian Policy 5.6.2), or null. */
export function maintainerOf(...candidates) {
  for (const c of candidates) if (typeof c === 'string' && MAINTAINER.test(c.trim())) return c.trim();
  return null;
}

export function debArch(arch) {
  const a = { x64: 'amd64', arm64: 'arm64' }[arch];
  if (!a) throw new Error(`Desteklenmeyen mimari: ${arch}`);
  return a;
}

/** DEBIAN/control. `installedKb`: size of the installed files in KiB. */
export function debControl({ version, arch, maintainer, installedKb, homepage }) {
  if (!maintainerOf(maintainer)) throw new Error(`Geçersiz Maintainer: "${maintainer}" ("Ad <e-posta>" olmalı)`);
  return [
    'Package: zeyvola',
    `Version: ${version}`,
    'Section: video',
    'Priority: optional',
    `Architecture: ${debArch(arch)}`,
    `Maintainer: ${maintainer}`,
    `Installed-Size: ${installedKb}`,
    `Depends: ${DEPENDS.join(', ')}`,
    `Suggests: ${SUGGESTS.join(', ')}`,
    `Homepage: ${homepage}`,
    'Description: screen recording and video editing',
    ' Zeyvola records the screen, the camera and the microphone separately, then',
    ' shapes the video afterwards: automatic zoom from clicks, privacy masks,',
    ' camera layout and vertical formats, all on the computer itself. It makes no',
    ' network requests and sends no telemetry.',
    '',
  ].join('\n');
}

/** /usr/share/applications/zeyvola.desktop (Desktop Entry Specification 1.5). */
export function desktopEntry() {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Zeyvola',
    'GenericName=Screen Recorder',
    'GenericName[tr]=Ekran Kaydedici',
    'GenericName[pt_BR]=Gravador de Tela',
    'Comment=Screen recording and video editing',
    'Comment[tr]=Ekran kaydı ve video düzenleme',
    'Comment[pt_BR]=Gravação de tela e edição de vídeo',
    'Exec=zeyvola',
    'Icon=zeyvola',
    'Terminal=false',
    'Categories=AudioVideo;Video;Recorder;',
    'Keywords=screen;recording;screencast;video;editor;',
    'StartupNotify=true',
    // Electron sets WM_CLASS to (lower-case app name, app name) on X11; Wayland gets the app id
    // "zeyvola" from desktopName in the app's package.json (package.mjs).
    'StartupWMClass=Zeyvola',
    '',
  ].join('\n');
}

/** One `dpkg-deb -c` line → { mode, owner, size, path, link }. */
export function parseListing(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^([-dlcbps][-rwxsStT]{9})\s+(\S+)\s+(\d+)\s+\S+\s+\S+\s+(.+?)(?: -> (.+))?$/.exec(line.trim());
    if (m) out.push({ mode: m[1], owner: m[2], size: Number(m[3]), path: m[4].replace(/^\.\//, '/').replace(/\/$/, '') || '/', link: m[5] ?? null });
  }
  return out;
}

/** Files every package must hold (installed paths). */
export const REQUIRED_FILES = [
  '/usr/lib/zeyvola/zeyvola',
  '/usr/lib/zeyvola/chrome-sandbox',
  '/usr/lib/zeyvola/libffmpeg.so',
  '/usr/lib/zeyvola/LICENSE',
  '/usr/lib/zeyvola/LICENSES.chromium.html',
  '/usr/lib/zeyvola/resources/app/package.json',
  '/usr/lib/zeyvola/resources/licenses/THIRD_PARTY_NOTICES.md',
  '/usr/lib/zeyvola/resources/licenses/third-party.json',
  '/usr/lib/zeyvola/resources/licenses/ZEYVOLA-LICENSE.md',
  '/usr/lib/zeyvola/resources/licenses/NOTICE.txt',
  '/usr/lib/zeyvola/resources/licenses/electron-LICENSE.txt',
  '/usr/lib/zeyvola/resources/licenses/LICENSES.chromium.html',
  '/usr/lib/zeyvola/resources/licenses/FFMPEG-LGPL.md',
  '/usr/lib/zeyvola/resources/licenses/DISTRIBUTION.json',
  '/usr/share/applications/zeyvola.desktop',
  '/usr/share/icons/hicolor/256x256/apps/zeyvola.png',
  '/usr/share/doc/zeyvola/copyright',
  '/usr/share/doc/zeyvola/changelog.Debian.gz',
];

/** What is wrong with a package, from its control fields and its file list. Empty when fine. */
export function debProblems({ fields, listing }) {
  const problems = [];
  if (fields.Package !== 'zeyvola') problems.push(`Package: ${fields.Package}`);
  if (!/^\d+\.\d+\.\d+(-\d+)?$/.test(fields.Version ?? '')) problems.push(`Version: ${fields.Version}`);
  if (!['amd64', 'arm64'].includes(fields.Architecture)) problems.push(`Architecture: ${fields.Architecture}`);
  if (!maintainerOf(fields.Maintainer)) problems.push(`Maintainer "Ad <e-posta>" biçiminde değil: ${fields.Maintainer}`);
  const depends = (fields.Depends ?? '').split(',').map((d) => d.trim());
  for (const d of ['libasound2 | libasound2t64', 'libgcc-s1 | libgcc1', 'libgtk-3-0 | libgtk-3-0t64', 'libnss3']) {
    if (!depends.includes(d)) problems.push(`Depends içinde yok: ${d}`);
  }
  if (!fields.Description) problems.push('Description yok');

  const byPath = new Map(listing.map((e) => [e.path, e]));
  for (const f of REQUIRED_FILES) if (!byPath.has(f)) problems.push(`eksik dosya: ${f}`);
  const sandbox = byPath.get('/usr/lib/zeyvola/chrome-sandbox');
  if (sandbox && !(sandbox.mode === '-rwsr-xr-x' && sandbox.owner === 'root/root')) problems.push(`chrome-sandbox root/root 4755 değil: ${sandbox.mode} ${sandbox.owner}`);
  const exe = byPath.get('/usr/lib/zeyvola/zeyvola');
  if (exe && exe.mode !== '-rwxr-xr-x') problems.push(`zeyvola çalıştırılabilir değil: ${exe.mode}`);
  const bin = byPath.get('/usr/bin/zeyvola');
  if (!bin || !bin.mode.startsWith('l') || !['../lib/zeyvola/zeyvola', '/usr/lib/zeyvola/zeyvola'].includes(bin.link ?? '')) problems.push('/usr/bin/zeyvola, /usr/lib/zeyvola/zeyvola bağlantısı değil');
  for (const e of listing) {
    if (e.owner !== 'root/root') problems.push(`sahibi root değil: ${e.path} (${e.owner})`);
    if (!e.mode.startsWith('l') && e.mode[8] === 'w') problems.push(`herkes yazabiliyor: ${e.path}`);
    if (e.path !== '/' && e.path !== '/usr' && !e.path.startsWith('/usr/')) problems.push(`/usr dışında: ${e.path}`);
    if (/\.map$|\/default_app\.asar$/.test(e.path)) problems.push(`pakette olmamalı: ${e.path}`);
    if (/[sS]/.test(e.mode[3] + e.mode[6]) && e.path !== '/usr/lib/zeyvola/chrome-sandbox') problems.push(`beklenmeyen setuid/setgid: ${e.path}`);
  }
  return problems;
}

/** Reads a built .deb back with dpkg-deb (Linux, or anywhere dpkg is installed). */
export function readDeb(file) {
  const fields = {};
  const control = execFileSync('dpkg-deb', ['-f', file], { encoding: 'utf8' });
  let last = null;
  for (const line of control.split('\n')) {
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (m) { last = m[1]; fields[last] = m[2]; } else if (last && line.startsWith(' ')) fields[last] += `\n${line}`;
  }
  return { fields, listing: parseListing(execFileSync('dpkg-deb', ['-c', file], { encoding: 'utf8', maxBuffer: 64 << 20 })) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) { console.error('Kullanım: node tools/linux-deb.mjs <dosya.deb>'); process.exit(2); }
  const deb = readDeb(resolve(file));
  const problems = debProblems(deb);
  console.log(`${file}: ${deb.fields.Package} ${deb.fields.Version} ${deb.fields.Architecture} · ${deb.listing.length} girdi · Maintainer: ${deb.fields.Maintainer}`);
  for (const p of problems) console.log(`  ✗ ${p}`);
  console.log(problems.length ? '  SONUÇ: SORUNLU' : '  SONUÇ: uygun');
  process.exit(problems.length ? 1 : 0);
}
