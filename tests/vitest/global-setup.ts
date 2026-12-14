import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

/**
 * Runs once in vitest's main process, before any test worker starts.
 *
 * licenses.test.ts reads the license files of the Electron binary (dist/LICENSE,
 * dist/LICENSES.chromium.html). Electron 44's npm package has no install script: the binary is
 * downloaded the first time something asks for it. Right after a fresh `pnpm install` the first
 * `pnpm test` therefore found no binary (and test workers that imported `electron` started their own
 * downloads into the same folder at the same time), so it failed while the next run passed.
 * The binary is installed here, once and before the tests, with Electron's own installer. It uses the
 * same download cache as `pnpm start` and the packaging scripts (electron_config_cache).
 */
const ROOT = resolve(import.meta.dirname, '..', '..');

function electronDir(): string {
  const require = createRequire(join(ROOT, 'apps', 'desktop', 'package.json'));
  return dirname(require.resolve('electron/package.json'));
}

/** The installed binary matches the package and has the files the license check reads. */
export function electronBinaryReady(dir: string): boolean {
  try {
    const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string };
    if (readFileSync(join(dir, 'dist', 'version'), 'utf8').trim().replace(/^v/, '') !== version) return false;
  } catch {
    return false;
  }
  return existsSync(join(dir, 'dist', 'LICENSE')) && existsSync(join(dir, 'dist', 'LICENSES.chromium.html'));
}

export default function setup(): void {
  const dir = electronDir();
  if (electronBinaryReady(dir)) return;
  process.stdout.write('Electron ikilisi kurulu değil; testlerden önce bir kez kuruluyor (lisans kontrolü bunu okur)…\n');
  try {
    execFileSync(process.execPath, [join(dir, 'install.js')], { stdio: 'inherit' });
  } catch {
    // Reported below with what to do.
  }
  if (!electronBinaryReady(dir)) {
    throw new Error('Electron ikilisi kurulamadı; lisans testleri onun lisans dosyalarını okur. İnternet bağlantısıyla '
      + '`pnpm --filter @zeyvola/desktop exec node node_modules/electron/install.js` çalıştırıp testleri yeniden başlatın.');
  }
}
