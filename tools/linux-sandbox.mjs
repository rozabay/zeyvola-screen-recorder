// Chromium's sandbox on Linux, checked before Electron is started from this repository
// (apps/desktop/scripts/start.mjs, apps/desktop/scripts/run-suite.mjs).
//
// Chromium sandboxes its renderer and GPU processes with one of two kernel features:
//   - unprivileged user namespaces (its namespace sandbox), or
//   - its setuid helper, `chrome-sandbox` next to the executable, owned by root with mode 4755.
// Electron's npm package unpacks `chrome-sandbox` as an ordinary file, and Ubuntu 23.10+ blocks
// user namespaces for programs without an AppArmor profile
// (kernel.apparmor_restrict_unprivileged_userns=1), so on such a machine Electron stops at start
// with "The SUID sandbox helper binary was found, but is not configured correctly".
//
// The sandbox is never turned off silently. When neither feature is usable the scripts say how to
// enable one; only an explicit ZEYVOLA_DEV_NO_SANDBOX=1 starts a development run without it. The
// installed .deb needs none of this: its chrome-sandbox is root-owned with mode 4755
// (apps/desktop/scripts/package-deb.mjs).
import { readFileSync, statSync } from 'node:fs';
import { posix } from 'node:path';

// Linux-only paths: always POSIX, also when the unit tests run on Windows or macOS.
const { join } = posix;

/**
 * Pure decision from the facts (unit-tested):
 *   helper: chrome-sandbox's owner and mode, or null when it is missing.
 *   sysctl: the kernel switches that can forbid user namespaces, as read from /proc (strings,
 *           undefined when the file does not exist on this kernel).
 * Returns { ok, via: 'suid' | 'userns' | null, blockedBy: string[] }.
 */
export function sandboxState({ helper, sysctl }) {
  if (helper && helper.uid === 0 && (helper.mode & 0o4000) !== 0 && (helper.mode & 0o111) !== 0) {
    return { ok: true, via: 'suid', blockedBy: [] };
  }
  const blockedBy = [];
  if (sysctl.unprivilegedUsernsClone?.trim() === '0') blockedBy.push('kernel.unprivileged_userns_clone=0');
  if (sysctl.maxUserNamespaces?.trim() === '0') blockedBy.push('user.max_user_namespaces=0');
  if (sysctl.apparmorRestrictUnprivilegedUserns?.trim() === '1') blockedBy.push('kernel.apparmor_restrict_unprivileged_userns=1');
  return blockedBy.length ? { ok: false, via: null, blockedBy } : { ok: true, via: 'userns', blockedBy };
}

function readOptional(path) {
  try { return readFileSync(path, 'utf8'); } catch { return undefined; }
}

/** The facts of this machine for the Electron build in `electronDir` (the folder with chrome-sandbox). */
export function readSandboxFacts(electronDir) {
  let helper = null;
  try {
    const st = statSync(join(electronDir, 'chrome-sandbox'));
    helper = { uid: st.uid, mode: st.mode };
  } catch { /* missing */ }
  return {
    helper,
    sysctl: {
      unprivilegedUsernsClone: readOptional('/proc/sys/kernel/unprivileged_userns_clone'),
      maxUserNamespaces: readOptional('/proc/sys/user/max_user_namespaces'),
      apparmorRestrictUnprivilegedUserns: readOptional('/proc/sys/kernel/apparmor_restrict_unprivileged_userns'),
    },
  };
}

/** What to tell the developer when the sandbox cannot start (Turkish, as the scripts' output). */
export function sandboxAdvice(electronDir, state) {
  const helper = join(electronDir, 'chrome-sandbox');
  return [
    `Chromium'un Linux korumalı alanı (sandbox) bu makinede başlatılamıyor (${state.blockedBy.join(', ')}).`,
    'Uygulama korumalı alan olmadan açılmaz. Şu yollardan birini seçin:',
    `  1) Electron'un sandbox yardımcısını root'a verin (bu Electron kopyası için, kalıcı):`,
    `       sudo chown root:root '${helper}' && sudo chmod 4755 '${helper}'`,
    '  2) Kullanıcı ad alanlarını açın (tüm makine için, yeniden başlatınca sıfırlanır):',
    '       sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0',
    '  3) Yalnızca geliştirme denemesi için, korumasız: ZEYVOLA_DEV_NO_SANDBOX=1 ile başlatın.',
    'Kurulan .deb paketinde bu gerekmez: chrome-sandbox paketle root:root 4755 gelir.',
  ];
}

/**
 * Extra Electron arguments for a development or test run on Linux, or a refusal.
 * Returns { args: string[], warning?: string[], error?: string[] }. Other platforms: no change.
 */
export function linuxSandboxArgs(electronDir, { platform = process.platform, env = process.env, facts } = {}) {
  if (platform !== 'linux') return { args: [] };
  const state = sandboxState(facts ?? readSandboxFacts(electronDir));
  if (state.ok) return { args: [] };
  if (env.ZEYVOLA_DEV_NO_SANDBOX === '1') {
    return { args: ['--no-sandbox'], warning: ['UYARI: ZEYVOLA_DEV_NO_SANDBOX=1, uygulama korumalı alan (sandbox) OLMADAN açılıyor. Yalnızca geliştirme için.'] };
  }
  return { args: [], error: sandboxAdvice(electronDir, state) };
}
