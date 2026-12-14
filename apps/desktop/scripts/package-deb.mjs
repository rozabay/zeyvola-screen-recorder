#!/usr/bin/env node
// Builds the Debian/Ubuntu package (.deb) of Zeyvola from the Linux package folder that
// package.mjs writes (apps/desktop/out/<profile>/linux-<arch>/, codec-audited there). Nothing is
// downloaded here beyond what package.mjs fetches, and no dependency is added: dpkg-deb builds it.
//
//   node apps/desktop/scripts/package-deb.mjs [--profile mp4] [--arch x64|arm64] [--skip-package] [--maintainer "Ad <e-posta>"]
//
// Installed layout (Debian Policy, FHS):
//   /usr/lib/zeyvola/                 the package folder: Electron, the codec-free libffmpeg.so, the app,
//                                     Electron's LICENSE and LICENSES.chromium.html, resources/licenses/
//   /usr/lib/zeyvola/chrome-sandbox   root:root 4755. Chromium's setuid sandbox helper, used where
//                                     unprivileged user namespaces are blocked (Ubuntu 23.10+). The
//                                     sandbox stays on; the app is never started with --no-sandbox.
//   /usr/bin/zeyvola                  link to /usr/lib/zeyvola/zeyvola
//   /usr/share/applications/zeyvola.desktop, /usr/share/icons/hicolor/<n>x<n>/apps/zeyvola.png
//   /usr/share/doc/zeyvola/copyright, changelog.Debian.gz, /usr/share/lintian/overrides/zeyvola
//
// Maintainer ("Ad <e-posta>", Debian Policy 5.6.2): --maintainer, else ZEYVOLA_DEB_MAINTAINER, else
// "maintainer" in apps/desktop/package.json (the developer's GitHub noreply address, so no personal
// address is published). Without a valid one the script stops: no address is made up.
//
// Output: apps/desktop/out/<profile>/zeyvola_<version>-1_<amd64|arm64>.deb, then the package is read
// back and checked (tools/linux-deb.mjs).
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const root = resolve(appDir, '..', '..');
const { debArch, debControl, debProblems, desktopEntry, maintainerOf, readDeb } = await import(pathToFileURL(join(root, 'tools', 'linux-deb.mjs')).href);

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const profile = arg('profile', 'mp4');
const arch = arg('arch', process.arch);
if (process.platform !== 'linux') throw new Error('.deb paketi Linux üzerinde derlenir (dpkg-deb)');

const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
const maintainer = maintainerOf(arg('maintainer'), process.env.ZEYVOLA_DEB_MAINTAINER, pkg.maintainer);
if (!maintainer) {
  throw new Error('Debian paketinin sorumlusu (Maintainer) "Ad <e-posta>" biçiminde verilmedi: --maintainer, ZEYVOLA_DEB_MAINTAINER ya da apps/desktop/package.json "maintainer". Uydurma adres yazılmaz.');
}
const version = `${pkg.version}-1`;
const folder = join(appDir, 'out', profile, `linux-${arch}`);

// 1) The package folder (build, official Electron + codec-free FFmpeg, notices, codec audit).
if (!process.argv.includes('--skip-package')) {
  execFileSync(process.execPath, [join(here, 'package.mjs'), '--platform', 'linux', '--arch', arch, '--profile', profile], { stdio: 'inherit' });
}
if (!existsSync(join(folder, 'zeyvola'))) throw new Error(`Linux paket klasörü yok: ${folder} (package.mjs --platform linux)`);

// 2) Staging tree.
const stage = mkdtempSync(join(tmpdir(), 'zeyvola-deb-'));
const lib = join(stage, 'usr', 'lib', 'zeyvola');
const share = join(stage, 'usr', 'share');
mkdirSync(dirname(lib), { recursive: true });
cpSync(folder, lib, { recursive: true, verbatimSymlinks: true });
mkdirSync(join(stage, 'usr', 'bin'), { recursive: true });
symlinkSync('../lib/zeyvola/zeyvola', join(stage, 'usr', 'bin', 'zeyvola'));

mkdirSync(join(share, 'applications'), { recursive: true });
writeFileSync(join(share, 'applications', 'zeyvola.desktop'), desktopEntry());

// Icons: the app's own procedural icon (src/main/png.ts), drawn at each size the desktop asks for.
const req = createRequire(join(appDir, 'package.json'));
const iconWork = mkdtempSync(join(tmpdir(), 'zeyvola-icon-'));
const iconJs = join(iconWork, 'png.cjs');
writeFileSync(iconJs, req('esbuild').buildSync({ entryPoints: [join(appDir, 'src', 'main', 'png.ts')], bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text);
const { appIcon } = req(iconJs);
for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
  const dir = join(share, 'icons', 'hicolor', `${size}x${size}`, 'apps');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'zeyvola.png'), appIcon(size));
}
rmSync(iconWork, { recursive: true, force: true });

// /usr/share/doc/zeyvola: copyright (machine-readable format 1.0) and changelog (Debian Policy 12.5, 12.7).
const doc = join(share, 'doc', 'zeyvola');
mkdirSync(doc, { recursive: true });
const indent = (text) => text.replace(/\r\n/g, '\n').trimEnd().split('\n').map((l) => (l.trim() ? ` ${l}` : ' .')).join('\n');
const copyright = `Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: Zeyvola
Upstream-Contact: ${maintainer}
Source: ${pkg.homepage}

Files: *
Copyright: Electron contributors, GitHub Inc., The Chromium Authors and the authors
 listed in /usr/lib/zeyvola/LICENSES.chromium.html
License: MIT and Chromium-notices
Comment: Electron ${readFileSync(join(folder, 'version'), 'utf8').trim()} with the Chromium, Node.js and FFmpeg components it
 contains. libffmpeg.so is Electron's official build without proprietary codecs
 (LGPL-2.1-or-later). Its license, and where its corresponding source is
 offered (the GitHub release of this version): /usr/lib/zeyvola/resources/licenses/FFMPEG-LGPL.md.

Files: usr/lib/zeyvola/resources/app/* usr/share/applications/* usr/share/icons/*
Copyright: 2026 ${pkg.author}
License: PolyForm-Shield-1.0.0
Comment: The npm packages bundled with the app and their licenses:
 /usr/lib/zeyvola/resources/licenses/THIRD_PARTY_NOTICES.md

License: MIT
${indent(readFileSync(join(folder, 'LICENSE'), 'utf8'))}

License: Chromium-notices
 The licenses of Chromium's components, with their full texts, are in
 /usr/lib/zeyvola/LICENSES.chromium.html (Electron's file for this platform,
 also /usr/lib/zeyvola/resources/licenses/LICENSES.chromium.html).

License: PolyForm-Shield-1.0.0
${indent(readFileSync(join(root, 'LICENSE'), 'utf8'))}
 .
${indent(readFileSync(join(root, 'NOTICE'), 'utf8'))}
`;
writeFileSync(join(doc, 'copyright'), copyright);
// The date of the commit being packaged, so the same commit gives the same changelog.
const epoch = Number(process.env.SOURCE_DATE_EPOCH ?? execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: root, encoding: 'utf8' }).trim());
const changelog = `zeyvola (${version}) unstable; urgency=medium

  * Zeyvola ${pkg.version} for Linux. Changes: /usr/lib/zeyvola/resources/app is built
    from ${pkg.homepage} (CHANGELOG.md).

 -- ${maintainer}  ${new Date(epoch * 1000).toUTCString().replace(/GMT$/, '+0000')}
`;
writeFileSync(join(doc, 'changelog.Debian.gz'), gzipSync(changelog, { level: 9 }));

// Lintian: what an Electron app is, said once (each line names why).
mkdirSync(join(share, 'lintian', 'overrides'), { recursive: true });
writeFileSync(join(share, 'lintian', 'overrides', 'zeyvola'), [
  '# Chromium\'s setuid sandbox helper: the sandbox where user namespaces are blocked.',
  'zeyvola: elevated-privileges 4755 root/root [usr/lib/zeyvola/chrome-sandbox]',
  '# Electron\'s own build of Chromium\'s libraries, loaded from the application folder only.',
  'zeyvola: embedded-library *',
  'zeyvola: shared-library-lacks-prerequisites *',
  'zeyvola: unstripped-binary-or-object *',
  'zeyvola: hardening-no-fortify-functions *',
  '# Electron app, no manual page: zeyvola takes no command-line options of its own.',
  'zeyvola: no-manual-page [usr/bin/zeyvola]',
  '# Not uploaded to Debian\'s archive: there is no bug for the first upload to close.',
  'zeyvola: initial-upload-closes-no-bugs *',
  '',
].join('\n'));

// 3) Modes: directories 755, executables 755, chrome-sandbox 4755, everything else 644
// (shared libraries included, as Debian Policy 8.1 asks). dpkg-deb --root-owner-group makes root own all.
const executables = new Set(['zeyvola', 'chrome_crashpad_handler']);
function modes(dir) {
  chmodSync(dir, 0o755);
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { modes(p); continue; }
    const inLib = dirname(p) === lib;
    chmodSync(p, inLib && e.name === 'chrome-sandbox' ? 0o4755 : inLib && executables.has(e.name) ? 0o755 : 0o644);
  }
}
modes(stage);

let bytes = 0;
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else bytes += lstatSync(p).size; } };
walk(stage);
mkdirSync(join(stage, 'DEBIAN'), { mode: 0o755 });
writeFileSync(join(stage, 'DEBIAN', 'control'), debControl({ version, arch, maintainer, installedKb: Math.ceil(bytes / 1024), homepage: pkg.homepage }), { mode: 0o644 });

// 4) Build and check.
const deb = join(appDir, 'out', profile, `zeyvola_${version}_${debArch(arch)}.deb`);
rmSync(deb, { force: true });
execFileSync('dpkg-deb', ['--build', '--root-owner-group', '-Zxz', stage, deb], { stdio: 'inherit', env: { ...process.env, SOURCE_DATE_EPOCH: String(epoch) } });
rmSync(stage, { recursive: true, force: true });

const problems = debProblems(readDeb(deb));
for (const p of problems) console.error(`  ✗ ${p}`);
if (problems.length) throw new Error('.deb paketi denetimden geçmedi');
console.log(`Paket: ${deb} (${(statSync(deb).size / 1048576).toFixed(1)} MB)`);
