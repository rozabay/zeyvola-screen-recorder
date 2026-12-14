#!/usr/bin/env node
// Builds and runs the Windows helper's C tests with Zig (the compiler the helper is built with).
//
//   node native/helper-windows/tests/run.mjs
//     Host tests (macOS, Linux): core-test.c, the helper's logic without Windows, built twice and
//     run: by `zig cc` with UndefinedBehaviorSanitizer, and by the system's clang with
//     AddressSanitizer + UBSan (required on macOS, where Apple's clang always has them).
//
//   node native/helper-windows/tests/run.mjs --windows [--helper <zeyvola-win.exe>]
//     Windows tests, cross-built on any system: a strict compile of zeyvola-win.c (warnings are
//     errors; no stack frame over 4 KiB, since the helper is built without stack probes),
//     core-test.exe and win-test.exe, both without a C runtime like the helper. On Windows they
//     also run: core-test.exe, then win-test.exe against the helper built by build.sh
//     (bin/zeyvola-win.exe unless --helper says otherwise).
//
// zig: $ZIG, else tools/.cache/zig/zig (node tools/zig-fetch.mjs), else the one on PATH.
// Nothing here goes into the helper: outputs stay in native/helper-windows/.build/tests.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tests = dirname(fileURLToPath(import.meta.url));
const helperDir = resolve(tests, '..');
const root = resolve(helperDir, '..', '..');
const out = join(helperDir, '.build', 'tests');
const args = process.argv.slice(2);
const windows = args.includes('--windows');
const helperArg = args.includes('--helper') ? resolve(args[args.indexOf('--helper') + 1]) : join(helperDir, 'bin', 'zeyvola-win.exe');

function findZig() {
  if (process.env.ZIG) return process.env.ZIG;
  for (const f of ['zig.exe', 'zig']) { const p = join(root, 'tools', '.cache', 'zig', f); if (existsSync(p)) return p; }
  return 'zig';
}
const zig = findZig();

function sh(cmd, argv, opts = {}) {
  console.log(`$ ${[cmd, ...argv].join(' ')}`);
  execFileSync(cmd, argv, { stdio: 'inherit', cwd: helperDir, ...opts });
}

/** Runs a test program; returns its exit code (its output goes straight through). */
function run(exe, argv = []) {
  console.log(`\n▶ ${exe} ${argv.join(' ')}`);
  const r = spawnSync(exe, argv, { stdio: 'inherit', cwd: helperDir, timeout: 10 * 60_000 });
  if (r.error) { console.error(r.error.message); return 1; }
  if (r.signal) { console.error(`stopped by ${r.signal}`); return 1; }
  return r.status ?? 1;
}

const WARN = ['-std=c11', '-Wall', '-Wextra', '-Werror'];
let failed = 0;
mkdirSync(out, { recursive: true });

if (!windows) {
  if (process.platform === 'win32') { console.error('Host tests run on macOS or Linux; on Windows use --windows.'); process.exit(2); }
  const ubsan = join(out, 'core-test-ubsan');
  sh(zig, ['cc', ...WARN, '-g', '-O1', '-fsanitize=undefined', '-fno-sanitize-recover=all', 'tests/core-test.c', '-o', ubsan]);
  failed += run(ubsan) ? 1 : 0;

  const asan = join(out, 'core-test-asan');
  const cc = process.env.CC ?? 'cc';
  const built = spawnSync(cc, [...WARN, '-g', '-O1', '-fsanitize=address,undefined', '-fno-sanitize-recover=all', '-fno-omit-frame-pointer',
    'tests/core-test.c', '-o', asan], { stdio: 'inherit', cwd: helperDir });
  if (built.status === 0) failed += run(asan) ? 1 : 0;
  else if (process.platform === 'darwin') { console.error(`${cc}: AddressSanitizer build failed`); failed++; }
  else console.log(`(${cc} could not build with AddressSanitizer here; UBSan run above only)`);
} else {
  const win = join(out, 'win');
  mkdirSync(win, { recursive: true });
  const importLibs = (dir, prefix) => readdirSync(dir).filter((f) => f.endsWith('.def')).sort().map((def) => {
    const lib = join(win, `${prefix}${def.replace(/\.def$/, '.lib')}`);
    sh(zig, ['dlltool', '-m', 'i386:x86-64', '-d', join(dir, def), '-l', lib]);
    return lib;
  });
  const helperLibs = importLibs(join(helperDir, 'imports'), '');
  const testLibs = importLibs(join(tests, 'imports'), 'test-');
  // The flags of build.sh (and package.mjs's buildWindowsHelperOnWindows), plus the strict checks.
  const FLAGS = ['-target', 'x86_64-windows-gnu', '-O2', ...WARN, '-Wno-unused-parameter', '-Wframe-larger-than=4096',
    '-nostdinc', '-nostdlib', '-fno-stack-protector', '-mno-stack-arg-probe', '-fno-builtin'];
  const LINK = ['-Wl,--entry=mainCRTStartup', '-Wl,--subsystem,console'];
  sh(zig, ['cc', ...FLAGS, ...LINK, 'zeyvola-win.c', '-o', join(win, 'zeyvola-win-strict.exe'), ...helperLibs]);
  sh(zig, ['cc', ...FLAGS, ...LINK, 'tests/core-test.c', '-o', join(win, 'core-test.exe'), ...testLibs]);
  sh(zig, ['cc', ...FLAGS, ...LINK, 'tests/win-test.c', '-o', join(win, 'win-test.exe'), ...testLibs]);
  if (process.platform === 'win32') {
    failed += run(join(win, 'core-test.exe')) ? 1 : 0;
    if (!existsSync(helperArg)) { console.error(`${helperArg}: not built (bash native/helper-windows/build.sh)`); failed++; }
    else failed += run(join(win, 'win-test.exe'), [helperArg]) ? 1 : 0;
  } else {
    console.log('\nBuilt for Windows; they run on Windows (the native-tests workflow does).');
  }
}

console.log(failed ? `\n${failed} test program(s) failed` : '\nAll test programs passed');
process.exit(failed ? 1 : 0);
