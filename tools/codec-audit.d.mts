export interface FfmpegSourceRecord { electron: string; revision?: string; tree?: string; bundle: { file: string; sha256: string } }
export interface FfmpegSourceCheck { revision?: string; tree?: string; bundle: string; bundlePresent: boolean; bundleMatches: boolean; namedInPackage: boolean }
export function ffmpegSourceFindings(o: { record: FfmpegSourceRecord | null; bundleSha256: string | null; lgplText: string | null; electronVersion: string }): { blockers: string[]; fails: string[]; check: FfmpegSourceCheck | null };
export function auditVerdict(o: { fails: string[]; blockers: string[]; release: boolean }): { ok: boolean; fails: string[] };
export const PATENT_POOL_DECODERS: string[];
