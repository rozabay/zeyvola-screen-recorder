// Starts the app for development. Windows and Linux: Electron with this folder (Linux after a
// check of Chromium's sandbox, tools/linux-sandbox.mjs). macOS, below:
//
// macOS attributes privacy permissions (screen recording, camera, microphone) to the
// "responsible" app. Launched from a terminal, that is the terminal, so the request
// shows up under the wrong name. We therefore build a small development bundle,
// "Zeyvola (geliştirme)", with its own identifier and usage texts, and start it through
// LaunchServices so it owns its permissions. The bundle is built once; re-signing
// would reset granted permissions, so it is reused until Electron's version changes.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const require = createRequire(import.meta.url);

if (process.platform !== 'darwin') {
  const electron = require('electron');
  // Linux: Chromium's sandbox stays on. When this machine cannot start it (Ubuntu 23.10+ with
  // Electron's npm copy, for example), say how to enable it instead of turning it off;
  // ZEYVOLA_DEV_NO_SANDBOX=1 is the explicit, development-only way out (tools/linux-sandbox.mjs).
  const { linuxSandboxArgs } = await import(pathToFileURL(resolve(appDir, '..', '..', 'tools', 'linux-sandbox.mjs')).href);
  const sandbox = linuxSandboxArgs(dirname(electron));
  for (const line of sandbox.warning ?? []) console.warn(line);
  if (sandbox.error) {
    for (const line of sandbox.error) console.error(line);
    process.exit(1);
  }
  spawn(electron, [...sandbox.args, appDir, ...process.argv.slice(2)], { stdio: 'inherit' })
    .on('exit', (code) => process.exit(code ?? 0));
} else {
  const electronApp = resolve(dirname(require.resolve('electron/package.json')), 'dist', 'Electron.app');
  const electronVersion = JSON.parse(readFileSync(require.resolve('electron/package.json'), 'utf8')).version;
  const bundle = join(appDir, '.dev-app', 'Zeyvola Geliştirme.app');
  const stamp = join(appDir, '.dev-app', 'electron-version.txt');
  const plist = join(bundle, 'Contents', 'Info.plist');

  const current = existsSync(stamp) ? readFileSync(stamp, 'utf8').trim() : '';
  if (!existsSync(bundle) || current !== electronVersion) {
    console.log('Geliştirme uygulaması hazırlanıyor (bir kez)…');
    rmSync(bundle, { recursive: true, force: true });
    execFileSync('mkdir', ['-p', dirname(bundle)]);
    // APFS clone: no extra disk space until files change.
    execFileSync('cp', ['-cR', electronApp, bundle]);
    const set = (key, type, value) => {
      try { execFileSync('/usr/libexec/PlistBuddy', ['-c', `Delete :${key}`, plist], { stdio: 'ignore' }); } catch { /* absent */ }
      execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} ${type} ${value}`, plist]);
    };
    set('CFBundleName', 'string', 'Zeyvola (geliştirme)');
    set('CFBundleDisplayName', 'string', 'Zeyvola (geliştirme)');
    set('CFBundleIdentifier', 'string', 'com.zeyvola.app.dev');
    set('NSCameraUsageDescription', 'string', 'Zeyvola, kamera görüntünüzü ekrandan ayrı kaydetmek için kameraya erişir.');
    set('NSMicrophoneUsageDescription', 'string', 'Zeyvola, sesinizi kaydetmek için mikrofona erişir.');
    set('NSAudioCaptureUsageDescription', 'string', 'Zeyvola, bilgisayarın sesini ekran kaydına eklemek için sistem sesine erişir.');
    set('NSCameraUseContinuityCameraDeviceType', 'bool', 'true');
    // Info.plist changed, so the bundle must be re-signed (ad hoc, local use only).
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' });
    writeFileSync(stamp, electronVersion);
  }
  // -n: new instance; arguments after --args reach Electron (the app folder to load).
  execFileSync('open', ['-n', bundle, '--args', appDir], { stdio: 'inherit' });
  console.log('Zeyvola (geliştirme) açıldı.');
}
