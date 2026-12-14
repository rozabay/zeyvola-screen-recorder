import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEVELOPER } from './brand';
import { DEPENDS, REQUIRED_FILES, debControl, debProblems, desktopEntry, maintainerOf, parseListing } from '../../../../tools/linux-deb.mjs';

const fieldsOf = (control: string): Record<string, string> => {
  const out: Record<string, string> = {};
  let last = '';
  for (const line of control.split('\n')) {
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (m) { last = m[1]!; out[last] = m[2]!; } else if (last && line.startsWith(' ')) out[last] += `\n${line}`;
  }
  return out;
};

/** A dpkg-deb -c listing of a good package (sizes and dates do not matter). */
function goodListing(): string {
  const dirs = ['./', './usr/', './usr/bin/', './usr/lib/', './usr/lib/zeyvola/', './usr/lib/zeyvola/resources/', './usr/lib/zeyvola/resources/app/', './usr/lib/zeyvola/resources/licenses/', './usr/share/'];
  const line = (mode: string, path: string, extra = '') => `${mode} root/root     1234 2026-12-09 10:00 ${path}${extra}`;
  return [
    ...dirs.map((d) => line('drwxr-xr-x', d)),
    line('lrwxrwxrwx', './usr/bin/zeyvola', ' -> ../lib/zeyvola/zeyvola'),
    ...REQUIRED_FILES.map((f) => line(f.endsWith('/zeyvola') ? '-rwxr-xr-x' : f.endsWith('/chrome-sandbox') ? '-rwsr-xr-x' : '-rw-r--r--', `.${f}`)),
    line('-rwxr-xr-x', './usr/lib/zeyvola/chrome_crashpad_handler'),
    line('-rw-r--r--', './usr/lib/zeyvola/libEGL.so'),
  ].join('\n');
}
const control = () => fieldsOf(debControl({ version: '0.1.0-1', arch: 'x64', maintainer: 'Ada Lovelace <ada@example.org>', installedKb: 300000, homepage: 'https://example.org' }));

describe('.deb control fields', () => {
  it('names both the old and the 64-bit time_t (t64) package for renamed libraries', () => {
    expect(DEPENDS).toContain('libasound2 | libasound2t64');
    expect(DEPENDS).toContain('libgcc-s1 | libgcc1');
    expect(DEPENDS).toContain('libgtk-3-0 | libgtk-3-0t64');
    // Every alternative of a t64 library is "old | old + t64".
    for (const d of DEPENDS.filter((x) => x.includes('t64'))) {
      const [a, b] = d.split(' | ');
      expect(b).toBe(`${a}t64`);
    }
  });

  it('accepts only a real "Name <address>" maintainer and never makes one up', () => {
    expect(maintainerOf('Yıldız Dikme')).toBeNull();
    expect(maintainerOf(undefined, '', 'Yıldız Dikme <yildiz@example.org>')).toBe('Yıldız Dikme <yildiz@example.org>');
    expect(maintainerOf('<a@b.org>')).toBeNull();
    expect(maintainerOf('Name <not-an-address>')).toBeNull();
    expect(() => debControl({ version: '0.1.0-1', arch: 'x64', maintainer: 'Yıldız Dikme', installedKb: 1, homepage: 'https://example.org' })).toThrow(/Maintainer/);
  });

  it('publishes the developer with a GitHub noreply address only (apps/desktop/package.json "maintainer")', () => {
    const desktop = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as { author: string; maintainer?: string };
    const m = maintainerOf(desktop.maintainer);
    expect(m).not.toBeNull();
    expect(m!.startsWith(`${DEVELOPER} <`)).toBe(true);
    // A personal address must never end up in a package: GitHub's private commit address only.
    expect(m).toMatch(/ <\d+\+[A-Za-z0-9-]+@users\.noreply\.github\.com>$/);
    // The author stays the bare name (macOS and Windows copyright lines, brand.test.ts).
    expect(desktop.author).toBe(DEVELOPER);
  });

  it('writes a control file the checks accept', () => {
    const f = control();
    expect(f.Architecture).toBe('amd64');
    expect(f.Description).toMatch(/^screen recording/);
    expect(debProblems({ fields: f, listing: parseListing(goodListing()) })).toEqual([]);
  });
});

describe('.deb contents', () => {
  it('reads dpkg-deb listings, links included', () => {
    const l = parseListing(goodListing());
    expect(l.find((e) => e.path === '/usr/bin/zeyvola')).toMatchObject({ mode: 'lrwxrwxrwx', link: '../lib/zeyvola/zeyvola' });
    expect(l.find((e) => e.path === '/usr/lib/zeyvola/chrome-sandbox')?.mode).toBe('-rwsr-xr-x');
    expect(l.find((e) => e.path === '/')).toBeDefined();
  });

  it('refuses a package whose sandbox helper is not root-owned setuid', () => {
    const text = goodListing().replace('-rwsr-xr-x root/root     1234 2026-12-09 10:00 ./usr/lib/zeyvola/chrome-sandbox', '-rwxr-xr-x root/root     1234 2026-12-09 10:00 ./usr/lib/zeyvola/chrome-sandbox');
    expect(debProblems({ fields: control(), listing: parseListing(text) })).toEqual([expect.stringContaining('chrome-sandbox root/root 4755')]);
  });

  it('refuses missing licenses, foreign owners, extra setuid files and files outside /usr', () => {
    const text = goodListing()
      .split('\n').filter((l) => !l.endsWith('/THIRD_PARTY_NOTICES.md')).join('\n')
      .replace('-rwxr-xr-x root/root     1234 2026-12-09 10:00 ./usr/lib/zeyvola/chrome_crashpad_handler', '-rwsr-xr-x runner/runner 1234 2026-12-09 10:00 ./usr/lib/zeyvola/chrome_crashpad_handler')
      .concat('\n-rw-r--r-- root/root 1 2026-12-09 10:00 ./etc/zeyvola.conf');
    const p = debProblems({ fields: control(), listing: parseListing(text) });
    expect(p).toContain('eksik dosya: /usr/lib/zeyvola/resources/licenses/THIRD_PARTY_NOTICES.md');
    expect(p).toContain('sahibi root değil: /usr/lib/zeyvola/chrome_crashpad_handler (runner/runner)');
    expect(p).toContain('beklenmeyen setuid/setgid: /usr/lib/zeyvola/chrome_crashpad_handler');
    expect(p).toContain('/usr dışında: /etc/zeyvola.conf');
  });

  it('has a desktop entry that starts the installed command and matches the window class', () => {
    const d = desktopEntry();
    expect(d.startsWith('[Desktop Entry]\n')).toBe(true);
    for (const k of ['Type=Application', 'Name=Zeyvola', 'Exec=zeyvola', 'Icon=zeyvola', 'StartupWMClass=Zeyvola', 'Comment[tr]=', 'Comment[pt_BR]=']) expect(d).toContain(k);
    expect(d).not.toMatch(/%[UFuf]/); // the app opens no files or links given on the command line
  });
});
