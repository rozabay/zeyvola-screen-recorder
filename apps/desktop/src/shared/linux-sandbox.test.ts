import { describe, expect, it } from 'vitest';
import { linuxSandboxArgs, sandboxState, type SandboxFacts } from '../../../../tools/linux-sandbox.mjs';

const ubuntu24: SandboxFacts['sysctl'] = { maxUserNamespaces: '63288\n', apparmorRestrictUnprivilegedUserns: '1\n' };
const plainHelper = { uid: 1000, mode: 0o100755 };
const suidHelper = { uid: 0, mode: 0o104755 };

describe('Linux sandbox check for development runs', () => {
  it('accepts a root-owned setuid chrome-sandbox whatever the kernel says', () => {
    expect(sandboxState({ helper: suidHelper, sysctl: ubuntu24 })).toEqual({ ok: true, via: 'suid', blockedBy: [] });
  });

  it('accepts user namespaces when nothing forbids them (Fedora, Debian 12, Ubuntu 22.04)', () => {
    expect(sandboxState({ helper: plainHelper, sysctl: { maxUserNamespaces: '63288\n' } }).via).toBe('userns');
    expect(sandboxState({ helper: plainHelper, sysctl: { unprivilegedUsernsClone: '1', apparmorRestrictUnprivilegedUserns: '0' } }).via).toBe('userns');
  });

  it('names what blocks it on Ubuntu 23.10+ and on hardened kernels', () => {
    expect(sandboxState({ helper: plainHelper, sysctl: ubuntu24 })).toEqual({ ok: false, via: null, blockedBy: ['kernel.apparmor_restrict_unprivileged_userns=1'] });
    expect(sandboxState({ helper: null, sysctl: { unprivilegedUsernsClone: '0', maxUserNamespaces: '0' } }).blockedBy).toEqual(['kernel.unprivileged_userns_clone=0', 'user.max_user_namespaces=0']);
  });

  it('does not count a setuid helper that root does not own, or a root helper without the setuid bit', () => {
    expect(sandboxState({ helper: { uid: 1000, mode: 0o104755 }, sysctl: ubuntu24 }).ok).toBe(false);
    expect(sandboxState({ helper: { uid: 0, mode: 0o100755 }, sysctl: ubuntu24 }).ok).toBe(false);
  });

  it('never turns the sandbox off unless asked, and only on Linux', () => {
    const blocked = { helper: plainHelper, sysctl: ubuntu24 };
    const refused = linuxSandboxArgs('/x/dist', { platform: 'linux', env: {}, facts: blocked });
    expect(refused.args).toEqual([]);
    expect(refused.error?.join('\n')).toContain("sudo chmod 4755 '/x/dist/chrome-sandbox'");
    const optIn = linuxSandboxArgs('/x/dist', { platform: 'linux', env: { ZEYVOLA_DEV_NO_SANDBOX: '1' }, facts: blocked });
    expect(optIn.args).toEqual(['--no-sandbox']);
    expect(optIn.warning).toBeDefined();
    expect(linuxSandboxArgs('/x/dist', { platform: 'linux', env: { ZEYVOLA_DEV_NO_SANDBOX: '1' }, facts: { helper: suidHelper, sysctl: ubuntu24 } }).args).toEqual([]);
    for (const platform of ['win32', 'darwin']) {
      expect(linuxSandboxArgs('/x/dist', { platform, env: { ZEYVOLA_DEV_NO_SANDBOX: '1' }, facts: blocked })).toEqual({ args: [] });
    }
  });
});
