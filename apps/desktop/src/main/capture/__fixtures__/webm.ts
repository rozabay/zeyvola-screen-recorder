// Minimal EBML writer for test files shaped like MediaRecorder output (live stream:
// unknown-size Segment and Clusters, no duration, no index). Synthetic: no recorded media.
export const idBytes = (id: number) => { const out: number[] = []; for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v % 256); return out; };
export const sizeBytes = (n: number) => [0x10, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]; // 4-byte vint
export const UNKNOWN = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
export const el = (id: number, data: number[]) => [...idBytes(id), ...sizeBytes(data.length), ...data];
export const open = (id: number) => [...idBytes(id), ...UNKNOWN];
export const uint = (v: number, n: number) => Array.from({ length: n }, (_, i) => (v / 256 ** (n - 1 - i)) & 0xff);
export const block = (rel: number, payload = 200, fill = 0x55) => el(0xa3, [0x81, (rel >> 8) & 0xff, rel & 0xff, 0x80, ...new Array(payload).fill(fill)]);

export function webmStream(clusters: Array<{ at: number; blocks: number[] }>, opts: { width?: number; audio?: boolean } = {}): number[] {
  const track = opts.audio
    ? el(0xae, [...el(0xd7, [1]), ...el(0x83, [2]), ...el(0xe1, [...el(0xb5, [0x47, 0x3b, 0x80, 0x00]), ...el(0x9f, [1])])]) // 48000 Hz float32
    : el(0xae, [...el(0xd7, [1]), ...el(0x83, [1]), ...el(0xe0, [...el(0xb0, uint(opts.width ?? 1280, 2)), ...el(0xba, uint(720, 2))])]);
  const out = [...el(0x1a45dfa3, [...el(0x4282, [...'webm'].map((c) => c.charCodeAt(0)))]), ...open(0x18538067),
    ...el(0x1549a966, el(0x2ad7b1, uint(1_000_000, 3))), ...el(0x1654ae6b, track)];
  for (const c of clusters) {
    out.push(...open(0x1f43b675), ...el(0xe7, uint(c.at, 4)));
    for (const b of c.blocks) out.push(...block(b));
  }
  return out;
}
