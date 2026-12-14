// The parts of zeyvola-win.c that do not call Windows: output lines, command line, clocks, the
// WAV header, the --encode-mp4 packet protocol and the three read loops (stdin watch, audio
// decode, packet reader). Kept apart so that tests/ can compile and run them on any machine,
// with fake readers and writers in place of stdin, Media Foundation and files.
//
// Header only, all functions static: zeyvola-win.c includes it, so the helper stays one
// translation unit built by build.sh. Needs win-api.h (types and Media Foundation constants)
// and memset/memcpy from the includer (zeyvola-win.c defines them; a host build has libc's).
#ifndef ZEYVOLA_HELPER_CORE_H
#define ZEYVOLA_HELPER_CORE_H

// ─── output lines ────────────────────────────────────────────────────────────

/// One JSON line of output. put() keeps room for the newline, so a line is never cut inside
/// line_end(); text beyond 510 bytes is dropped (no line the helper writes comes close).
typedef struct { char buf[512]; int len; } Line;

static void put(Line *l, const char *s) { while (*s && l->len < (int)sizeof l->buf - 2) l->buf[l->len++] = *s++; }

static void put_int(Line *l, long long v) {
    char tmp[24]; int n = 0;
    // 0 - v in unsigned arithmetic: also right for the most negative value, where -v overflows.
    unsigned long long u = v < 0 ? 0ULL - (unsigned long long)v : (unsigned long long)v;
    do { tmp[n++] = (char)('0' + u % 10); u /= 10; } while (u && n < 22);
    if (v < 0) put(l, "-");
    while (n) { char c[2] = { tmp[--n], 0 }; put(l, c); }
}

/// Fixed-point with three decimals (enough for millisecond times and wheel notches). Values
/// beyond ±9e15 (no time or notch count comes near) are clamped, and NaN is written as 0, so
/// the conversion to an integer is always defined.
static void put_fixed3(Line *l, double v) {
    if (v != v) v = 0;
    if (v > 9e15) v = 9e15;
    if (v < -9e15) v = -9e15;
    long long m = (long long)(v * 1000.0 + (v >= 0 ? 0.5 : -0.5));
    if (m < 0) { put(l, "-"); m = -m; }
    put_int(l, m / 1000);
    put(l, ".");
    long long f = m % 1000;
    char d[4] = { (char)('0' + f / 100), (char)('0' + f / 10 % 10), (char)('0' + f % 10), 0 };
    put(l, d);
}

static void put_hex(Line *l, DWORD v) {
    static const char digits[] = "0123456789abcdef";
    char t[11] = "0x00000000";
    for (int i = 0; i < 8; i++) t[9 - i] = digits[(v >> (i * 4)) & 0xf];
    put(l, t);
}

/// Ends the line with its newline; returns its length in bytes.
static int line_end(Line *l) {
    l->buf[l->len++] = '\n';
    return l->len;
}

// The messages, one function each (the formats are described at the top of zeyvola-win.c).
// Times are seconds, positions physical pixels.

/// Mouse button change: bit 1 left, 2 right, 4 other (middle, X buttons).
static void line_button(Line *l, int bit, int down, double at, double now, LONG x, LONG y) {
    put(l, "{\"e\":\""); put(l, down ? "d" : "u");
    put(l, "\",\"b\":\""); put(l, bit == 1 ? "l" : bit == 2 ? "r" : "o");
    put(l, "\",\"at\":"); put_fixed3(l, at);
    put(l, ",\"now\":"); put_fixed3(l, now);
    put(l, ",\"gx\":"); put_int(l, x);
    put(l, ",\"gy\":"); put_int(l, y);
    put(l, "}");
}

/// Wheel turn; `delta` is the hook's signed wheel value (WHEEL_DELTA per notch).
static void line_wheel(Line *l, short delta, double at, double now, LONG x, LONG y) {
    put(l, "{\"e\":\"s\",\"dy\":"); put_fixed3(l, (double)delta / WHEEL_DELTA);
    put(l, ",\"at\":"); put_fixed3(l, at);
    put(l, ",\"now\":"); put_fixed3(l, now);
    put(l, ",\"gx\":"); put_int(l, x);
    put(l, ",\"gy\":"); put_int(l, y);
    put(l, "}");
}

static void line_window(Line *l, double at, double now, const RECT *r) {
    put(l, "{\"type\":\"window\",\"at\":"); put_fixed3(l, at);
    put(l, ",\"now\":"); put_fixed3(l, now);
    put(l, ",\"gx\":"); put_int(l, r->left);
    put(l, ",\"gy\":"); put_int(l, r->top);
    put(l, ",\"w\":"); put_int(l, (long long)r->right - r->left);
    put(l, ",\"h\":"); put_int(l, (long long)r->bottom - r->top);
    put(l, "}");
}

static void line_input_ready(Line *l, double now) {
    put(l, "{\"type\":\"ready\",\"now\":"); put_fixed3(l, now); put(l, "}");
}

/// --input could not start (`code`: "hook", "stdin-watch"), with GetLastError's value.
static void line_input_error(Line *l, const char *code, DWORD win32) {
    put(l, "{\"type\":\"error\",\"code\":\""); put(l, code); put(l, "\",\"win32\":"); put_int(l, win32); put(l, "}");
}

/// --extract-audio's answer. `codec`/`error` NULL, `rate` 0 and `ms` < 0 leave their fields out.
static void line_audio(Line *l, int audio, int converted, const char *codec, const char *error, UINT32 rate, UINT32 channels, LONGLONG ms) {
    put(l, "{\"type\":\"audio\",\"audio\":"); put(l, audio ? "true" : "false");
    put(l, ",\"converted\":"); put(l, converted ? "true" : "false");
    if (codec) { put(l, ",\"codec\":\""); put(l, codec); put(l, "\",\"from\":\""); put(l, codec); put(l, "\""); }
    if (rate) { put(l, ",\"sampleRate\":"); put_int(l, rate); put(l, ",\"channels\":"); put_int(l, channels); }
    if (ms >= 0) { put(l, ",\"durationMs\":"); put_int(l, ms); }
    if (error) { put(l, ",\"error\":\""); put(l, error); put(l, "\""); }
    put(l, "}");
}

static void line_encode_error(Line *l, const char *stage, HRESULT hr) {
    put(l, "{\"type\":\"error\",\"stage\":\""); put(l, stage); put(l, "\",\"hr\":\""); put_hex(l, (DWORD)hr); put(l, "\"}");
}

static void line_encode_ready(Line *l, const char *profile) {
    put(l, "{\"type\":\"ready\",\"profile\":\""); put(l, profile); put(l, "\"}");
}

static void line_encode_done(Line *l, long long frames, const char *profile) {
    put(l, "{\"type\":\"done\",\"frames\":"); put_int(l, frames); put(l, ",\"profile\":\""); put(l, profile); put(l, "\"}");
}

#define HELPER_VERSION "0.1.0"

static void line_version(Line *l) { put(l, "{\"type\":\"version\",\"version\":\"" HELPER_VERSION "\"}"); }

// ─── clocks ──────────────────────────────────────────────────────────────────

/// A low-level hook's event time is GetTickCount() (32-bit ms, wraps every 49.7 days); this
/// widens it with the 64-bit clock read now. An event is never later than now and never more
/// than 24.8 days old; a time outside that (injected input may carry any time stamp) is taken
/// as now, so a bad stamp cannot turn into a time years away.
static ULONGLONG widen_tick(ULONGLONG now64, DWORD t32) {
    DWORD back = (DWORD)now64 - t32;  // wraps correctly
    if (back > 0x7FFFFFFFu || back > now64) return now64;
    return now64 - back;
}

// ─── command line ────────────────────────────────────────────────────────────

static int wide_eq(const WCHAR *a, const WCHAR *b) {
    while (*a && *a == *b) { a++; b++; }
    return *a == *b;
}

static int ascii_eq(const char *a, const char *b) {
    while (*a && *a == *b) { a++; b++; }
    return *a == *b;
}

/// A window handle written in decimal, as in the app's capture source id ("window:<HWND>:0").
/// NULL for anything else (also 0, an empty string and values that do not fit).
static HWND parse_hwnd(const WCHAR *s) {
    ULONGLONG v = 0;
    if (!s || !*s) return NULL;
    for (; *s; s++) {
        if (*s < L'0' || *s > L'9' || v > 0xFFFFFFFFFFFFFFFULL) return NULL;
        v = v * 10 + (ULONGLONG)(*s - L'0');
    }
    return (HWND)(UINT_PTR)v;
}

/// A decimal number from 0 to 1 000 000 000; -1 for anything else.
static long long parse_int(const WCHAR *s) {
    long long v = 0;
    if (!s || !*s) return -1;
    for (; *s; s++) { if (*s < '0' || *s > '9') return -1; v = v * 10 + (*s - '0'); if (v > 1000000000LL) return -1; }
    return v;
}

typedef enum { CMD_USAGE, CMD_INPUT, CMD_EXTRACT, CMD_ENCODE, CMD_PROBE, CMD_VERSION } Command;

typedef struct {
    Command cmd;
    HWND window;              // --input --window <HWND>
    const WCHAR *in, *out;    // --extract-audio <in> <out>; --encode-mp4 / --encode-probe <out>
    UINT32 width, height, fps, bitrate;
    int audio;
} Args;

#define EXIT_USAGE 64

/// The helper's command line (see the top of zeyvola-win.c). CMD_USAGE (exit 64) for anything
/// it does not know; extra arguments after a complete command are ignored.
static Args parse_args(int argc, WCHAR **argv) {
    Args a = { CMD_USAGE, NULL, NULL, NULL, 0, 0, 0, 0, 0 };
    if (!argv || argc < 2) return a;
    if (wide_eq(argv[1], L"--input")) {
        if (argc >= 4 && wide_eq(argv[2], L"--window") && !(a.window = parse_hwnd(argv[3]))) return a;
        a.cmd = CMD_INPUT;
    } else if (wide_eq(argv[1], L"--extract-audio") && argc >= 4) {
        a.cmd = CMD_EXTRACT; a.in = argv[2]; a.out = argv[3];
    } else if (wide_eq(argv[1], L"--encode-mp4") && argc >= 8) {
        long long w = parse_int(argv[3]), h = parse_int(argv[4]), fps = parse_int(argv[5]), bitrate = parse_int(argv[6]), audio = parse_int(argv[7]);
        if (w < 16 || h < 16 || w > 8192 || h > 8192 || (w & 1) || (h & 1) || fps < 1 || fps > 240 || bitrate < 1 || (audio != 0 && audio != 1)) return a;
        a.cmd = CMD_ENCODE; a.out = argv[2];
        a.width = (UINT32)w; a.height = (UINT32)h; a.fps = (UINT32)fps; a.bitrate = (UINT32)bitrate; a.audio = (int)audio;
    } else if (wide_eq(argv[1], L"--encode-probe") && argc >= 3) {
        a.cmd = CMD_PROBE; a.out = argv[2];
    } else if (wide_eq(argv[1], L"--version")) {
        a.cmd = CMD_VERSION;
    }
    return a;
}

// ─── --input: stdin watch ────────────────────────────────────────────────────

/// Finds a line that is exactly "stop" in stdin's bytes, across reads. "\n" or "\r\n" end a line.
typedef struct { char last[8]; int len; } StopScan;

static int stop_scan(StopScan *s, const char *buf, DWORD n) {
    for (DWORD i = 0; i < n; i++) {
        if (buf[i] == '\n' || buf[i] == '\r') {
            if (s->len == 4 && s->last[0] == 's' && s->last[1] == 't' && s->last[2] == 'o' && s->last[3] == 'p') return 1;
            s->len = 0;
        } else if (s->len < 7) s->last[s->len++] = buf[i];
    }
    return 0;
}

/// One read of stdin: 1 with the bytes read in *got (0 bytes: stdin has ended), or 0 if the read failed.
typedef int (*ReadFn)(void *ctx, char *buf, DWORD cap, DWORD *got);

typedef enum { WATCH_STOP, WATCH_EOF, WATCH_ERROR } WatchEnd;

/// Blocks until the app wants the helper to stop. Loop contract: one blocking read per turn
/// (anonymous pipes have no overlapped reads, so this runs on its own thread); it ends on
///   WATCH_STOP   a "stop" line
///   WATCH_EOF    stdin closed: the app closed it or exited (also when it crashed)
///   WATCH_ERROR  the read failed (a broken pipe also ends up here)
/// Every way out means the same to the caller: end the message loop and exit.
static WatchEnd watch_stdin(ReadFn read, void *ctx) {
    StopScan scan = { {0}, 0 };
    char buf[64];
    for (;;) {
        DWORD n = 0;
        if (!read(ctx, buf, sizeof buf, &n)) return WATCH_ERROR;
        if (n == 0) return WATCH_EOF;
        if (stop_scan(&scan, buf, n)) return WATCH_STOP;
    }
}

// ─── --extract-audio ─────────────────────────────────────────────────────────

/// Short name of an audio subtype, as in the answer's "codec".
static const char *codec_name(const GUID *g) {
    if (IsEqualGUID(g, &MFAudioFormat_AAC)) return "aac";
    if (IsEqualGUID(g, &MFAudioFormat_MP3)) return "mp3";
    if (IsEqualGUID(g, &MFAudioFormat_PCM)) return "pcm";
    if (IsEqualGUID(g, &MFAudioFormat_Float)) return "pcm-float";
    if (IsEqualGUID(g, &MFAudioFormat_Dolby_AC3)) return "ac3";
    if (IsEqualGUID(g, &MFAudioFormat_WMAudioV8) || IsEqualGUID(g, &MFAudioFormat_WMAudioV9)) return "wma";
    if (IsEqualGUID(g, &MFAudioFormat_ALAC)) return "alac";
    if (IsEqualGUID(g, &MFAudioFormat_FLAC)) return "flac";
    if (IsEqualGUID(g, &MFAudioFormat_Opus)) return "opus";
    return "other";
}

/// Formats the app's media library plays itself: nothing to convert.
static int codec_plays_in_app(const char *codec) {
    return ascii_eq(codec, "opus") || ascii_eq(codec, "flac") || ascii_eq(codec, "mp3") || ascii_eq(codec, "pcm");
}

static void le32(unsigned char *p, DWORD v) { p[0] = (unsigned char)v; p[1] = (unsigned char)(v >> 8); p[2] = (unsigned char)(v >> 16); p[3] = (unsigned char)(v >> 24); }
static void le16(unsigned char *p, WORD v) { p[0] = (unsigned char)v; p[1] = (unsigned char)(v >> 8); }
static void tag4(unsigned char *p, const char *s) { for (int i = 0; i < 4; i++) p[i] = (unsigned char)s[i]; }

/// 16-bit PCM WAV header (44 bytes) for `data_bytes` of samples.
static void wav_header(unsigned char h[44], UINT32 rate, UINT32 channels, DWORD data_bytes) {
    tag4(h, "RIFF"); le32(h + 4, 36 + data_bytes); tag4(h + 8, "WAVE"); tag4(h + 12, "fmt ");
    le32(h + 16, 16); le16(h + 20, 1); le16(h + 22, (WORD)channels); le32(h + 24, rate);
    le32(h + 28, rate * channels * 2); le16(h + 32, (WORD)(channels * 2)); le16(h + 34, 16);
    tag4(h + 36, "data"); le32(h + 40, data_bytes);
}

/// Most sample bytes one WAV holds (its size fields are 32-bit): about 6 h of 48 kHz stereo.
#define WAV_MAX_DATA (0xFFFFFFF0ULL - 44)

/// Bytes of silence that put a first sample at `time` (100 ns units) in place; more than
/// WAV_MAX_DATA (saturated, never wrapped) when the time is too far out for one WAV.
static unsigned long long silence_bytes(LONGLONG time, UINT32 rate, UINT32 channels) {
    if (time <= 0 || !rate || !channels) return 0;
    unsigned long long t = (unsigned long long)time, frame = (unsigned long long)channels * 2;
    // floor(t * rate / 10^7) without the overflow of t * rate.
    unsigned long long frames = t / 10000000ULL * rate + t % 10000000ULL * rate / 10000000ULL;
    if (frames > (WAV_MAX_DATA + 1) / frame) return WAV_MAX_DATA + 1;
    return frames * frame;
}

static LONGLONG pcm_duration_ms(unsigned long long bytes, UINT32 rate, UINT32 channels) {
    if (!rate || !channels) return 0;
    return (LONGLONG)(bytes / ((unsigned long long)channels * 2) * 1000 / rate);
}

/// The decoder, seen through the calls copy_pcm needs (Media Foundation in zeyvola-win.c,
/// scripted fakes in the tests).
typedef struct {
    /// One IMFSourceReader::ReadSample: its result, the reader's flags, the time (100 ns) and the
    /// sample, or NULL when this read brought none.
    HRESULT (*read)(void *ctx, DWORD *flags, LONGLONG *time, void **sample);
    /// Appends the sample's PCM to the file and releases the sample. 1: written (bytes in *len,
    /// 0 when the buffer could not be locked); 0: the file write failed.
    int (*write_sample)(void *ctx, void *sample, unsigned long long *len);
    void (*release)(void *ctx, void *sample);
    /// Appends `bytes` of silence. 1: written; 0: the file write failed.
    int (*write_silence)(void *ctx, unsigned long long bytes);
    /// After a CURRENTMEDIATYPECHANGED flag: 0 if the decoder now gives another sample rate or
    /// channel count than the WAV header says, 1 otherwise.
    int (*same_format)(void *ctx);
} PcmSource;

typedef enum { PCM_DONE, PCM_DECODE, PCM_TOO_LONG, PCM_WRITE, PCM_FORMAT } PcmEnd;

/// The answer's "error" for a copy_pcm result (NULL for PCM_DONE).
static const char *pcm_error_code(PcmEnd end) {
    switch (end) {
    case PCM_DONE: return NULL;
    case PCM_DECODE: return "decode";
    case PCM_TOO_LONG: return "too-long";
    case PCM_WRITE: return "write";
    case PCM_FORMAT: return "format";
    }
    return "decode";
}

/// A run of reads without a sample longer than this is taken as a stuck decoder.
#define PCM_MAX_EMPTY_READS 100000

/// Decodes the audio stream into the open WAV file. *bytes counts the PCM written (silence included).
///
/// Loop contract: ReadSample is synchronous (one sample per call, blocking until decoded), so
/// the loop is a plain read-write sequence; Media Foundation's asynchronous mode would need a
/// COM callback object and gives nothing here. Every turn ends in exactly one of: write and go
/// on, go on without a sample (stream tick, gap), or leave with
///   PCM_DONE      end of stream
///   PCM_DECODE    ReadSample failed, the reader set its error flag (no further calls are allowed
///                 then), or PCM_MAX_EMPTY_READS reads in a row brought no sample
///   PCM_FORMAT    the decoder switched to another rate or channel count than the header's
///   PCM_TOO_LONG  the WAV would pass WAV_MAX_DATA (leading silence is checked before writing)
///   PCM_WRITE     the file could not be written (disk full, …)
/// A sample returned with any exit is released.
static PcmEnd copy_pcm(const PcmSource *src, void *ctx, UINT32 rate, UINT32 channels, unsigned long long *bytes) {
    int first = 1;
    long empty = 0;
    *bytes = 0;
    for (;;) {
        DWORD flags = 0;
        LONGLONG time = 0;
        void *sample = NULL;
        HRESULT hr = src->read(ctx, &flags, &time, &sample);
        PcmEnd end = PCM_DONE;
        int leave = 1;
        if (FAILED(hr) || (flags & MF_SOURCE_READERF_ERROR)) end = PCM_DECODE;
        else if (flags & MF_SOURCE_READERF_ENDOFSTREAM) end = PCM_DONE;
        else if ((flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED) && !src->same_format(ctx)) end = PCM_FORMAT;
        else leave = 0;
        if (leave) {
            if (sample) src->release(ctx, sample);
            return end;
        }
        if (!sample) {
            if (++empty >= PCM_MAX_EMPTY_READS) return PCM_DECODE;
            continue;
        }
        empty = 0;
        if (first) {
            // Sound that starts after the video: keep the delay as silence so it stays in sync.
            first = 0;
            unsigned long long pad = silence_bytes(time, rate, channels);
            if (pad > WAV_MAX_DATA) { src->release(ctx, sample); return PCM_TOO_LONG; }
            if (pad && !src->write_silence(ctx, pad)) { src->release(ctx, sample); return PCM_WRITE; }
            *bytes += pad;
        }
        unsigned long long len = 0;
        if (!src->write_sample(ctx, sample, &len)) return PCM_WRITE;
        *bytes += len;
        if (*bytes > WAV_MAX_DATA) return PCM_TOO_LONG;
    }
}

// ─── --encode-mp4: packets on stdin ──────────────────────────────────────────

#define PACKET_HEADER 24
#define PACKET_VIDEO 1u
#define PACKET_AUDIO 2u
#define PACKET_END 3u
#define ENCODE_SAMPLE_RATE 48000u
#define ENCODE_CHANNELS 2u

/// u32 kind · u32 length · i64 time · i64 duration, little-endian (100 ns units).
typedef struct { DWORD kind, len; LONGLONG time, duration; } Packet;

static DWORD rd32(const BYTE *p) { return (DWORD)p[0] | ((DWORD)p[1] << 8) | ((DWORD)p[2] << 16) | ((DWORD)p[3] << 24); }
static LONGLONG rd64(const BYTE *p) { return (LONGLONG)((ULONGLONG)rd32(p) | ((ULONGLONG)rd32(p + 4) << 32)); }

static Packet packet_parse(const BYTE h[PACKET_HEADER]) {
    Packet p = { rd32(h), rd32(h + 4), rd64(h + 8), rd64(h + 16) };
    return p;
}

/// One NV12 frame: width × height luma bytes and half as many chroma bytes.
static DWORD frame_bytes(UINT32 width, UINT32 height) { return width * height * 3 / 2; }

/// Video: exactly one frame. Audio (only when the file has sound): whole 16-bit stereo frames,
/// at most one second. End: any length (ignored). Any other kind is invalid.
static int packet_valid(const Packet *p, DWORD frame_len, int audio) {
    if (p->kind == PACKET_VIDEO) return p->len == frame_len;
    if (p->kind == PACKET_AUDIO) return audio && p->len != 0 && p->len % 4 == 0 && p->len <= 4u * ENCODE_SAMPLE_RATE;
    return p->kind == PACKET_END;
}

typedef struct {
    /// Reads exactly `len` bytes; 1, or 0 when stdin ended first.
    int (*read_exact)(void *ctx, BYTE *dst, DWORD len);
    /// Reads the packet's `len` data bytes (through read_exact) and encodes them: 0 done,
    /// 1 encoder failure (already reported), 2 stdin ended inside the packet.
    int (*write_sample)(void *ctx, int audio, DWORD len, LONGLONG time, LONGLONG duration);
} PacketIO;

typedef enum { PACKETS_END, PACKETS_CANCELLED, PACKETS_BAD, PACKETS_FAILED } PacketsEnd;

/// Reads packets until the export ends. Loop contract: the pipe is the protocol (one packet per
/// turn, read blocking; the app waits for the pipe to drain, so a slow encoder slows the export
/// instead of filling memory), and every turn leaves with one of
///   PACKETS_END        an end packet: finish the file
///   PACKETS_CANCELLED  stdin ended between or inside packets: export cancelled (or the app died)
///   PACKETS_BAD        a packet that breaks the protocol (unknown kind, wrong length)
///   PACKETS_FAILED     the encoder failed (write_sample reported it)
/// or goes on after one video or audio packet. *frames counts the video packets written.
static PacketsEnd read_packets(const PacketIO *io, void *ctx, DWORD frame_len, int audio, long long *frames) {
    *frames = 0;
    for (;;) {
        BYTE head[PACKET_HEADER];
        if (!io->read_exact(ctx, head, sizeof head)) return PACKETS_CANCELLED;
        Packet p = packet_parse(head);
        if (p.kind == PACKET_END) return PACKETS_END;
        if (!packet_valid(&p, frame_len, audio)) return PACKETS_BAD;
        int r = io->write_sample(ctx, p.kind == PACKET_AUDIO, p.len, p.time, p.duration);
        if (r == 2) return PACKETS_CANCELLED;
        if (r) return PACKETS_FAILED;
        if (p.kind == PACKET_VIDEO) (*frames)++;
    }
}

#endif
