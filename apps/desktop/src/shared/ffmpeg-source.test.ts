import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditVerdict, ffmpegSourceFindings } from '../../../../tools/codec-audit.mjs';

const root = resolve(__dirname, '..', '..', '..', '..');
const record = JSON.parse(readFileSync(resolve(root, 'docs', 'licenses', 'ffmpeg-source.json'), 'utf8')) as { electron: string; bundle: { file: string; sha256: string } };
// The Linux package's FFMPEG-LGPL.md (package.mjs ffmpegNotice) names the source bundle by SHA-256.
const linuxNotice = `FFmpeg (libffmpeg.so) ... ${record.bundle.file} (SHA-256 ${record.bundle.sha256}) ... /usr/lib/zeyvola/libffmpeg.so`;
const missingBundle = `FFmpeg kaynak paketi (${record.bundle.file}) yok ya da kayıttaki dosya değil`;

/** codec-audit's result for a Linux package whose only findings are the FFmpeg source ones. */
function linuxAudit(bundleSha256: string | null, release: boolean, lgplText: string = linuxNotice) {
  const source = ffmpegSourceFindings({ record, bundleSha256, lgplText, electronVersion: record.electron });
  return { source, ...auditVerdict({ fails: source.fails, blockers: source.blockers, release }) };
}

describe('codec-audit --release: a Linux package needs the FFmpeg LGPL source bundle', () => {
  it('fails the release audit when the source bundle is not there, as for Windows and macOS', () => {
    const r = linuxAudit(null, true);
    expect(r.source.blockers).toEqual([missingBundle]);
    expect(r.source.check).toMatchObject({ bundlePresent: false, bundleMatches: false, namedInPackage: true });
    expect(r.ok).toBe(false);
    expect(r.fails).toEqual([`yayın engeli: ${missingBundle}`]);
  });

  it('only reports it without --release (CI and test packages)', () => {
    expect(linuxAudit(null, false)).toMatchObject({ ok: true, fails: [], source: { blockers: [missingBundle] } });
  });

  it('fails a bundle that is not the recorded one', () => {
    expect(linuxAudit('0'.repeat(64), true)).toMatchObject({ ok: false, fails: [`yayın engeli: ${missingBundle}`] });
  });

  it('passes when the recorded bundle is there and the package names it', () => {
    expect(linuxAudit(record.bundle.sha256, true)).toMatchObject({ ok: true, fails: [], source: { blockers: [], fails: [] } });
  });

  it('fails a package whose FFMPEG-LGPL.md does not name the bundle, with or without --release', () => {
    for (const release of [true, false]) {
      expect(linuxAudit(record.bundle.sha256, release, 'FFmpeg is LGPL.')).toMatchObject({ ok: false, fails: ['FFMPEG-LGPL.md kaynak paketini (SHA-256) anmıyor'] });
    }
  });

  it('blocks a record for another Electron, or no record', () => {
    expect(ffmpegSourceFindings({ record, bundleSha256: record.bundle.sha256, lgplText: linuxNotice, electronVersion: '45.0.0' }).blockers)
      .toEqual([`FFmpeg kaynak paketi Electron ${record.electron} için, paket 45.0.0`]);
    expect(ffmpegSourceFindings({ record: null, bundleSha256: null, lgplText: linuxNotice, electronVersion: record.electron }).blockers)
      .toEqual(['FFmpeg kaynak paketi kaydı yok (node tools/ffmpeg-source.mjs)']);
  });
});
