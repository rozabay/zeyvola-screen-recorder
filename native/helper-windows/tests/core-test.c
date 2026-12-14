// Tests of helper-core.h: everything in the Windows helper that does not call Windows. Runs on the
// host (built with `zig cc`, under UBSan, and with clang's AddressSanitizer where available) and
// as a Windows program (16-bit WCHAR, LLP64), from tests/run.mjs. The read loops are driven by
// scripted fakes in place of stdin and Media Foundation, so every way out of each loop is taken.
#include "../win-api.h"
#include "../helper-core.h"
#include "test.h"

/// The line as a C string (put() always leaves room for the terminator).
static const char *text(Line *l) { l->buf[l->len] = 0; return l->buf; }

// ─── output lines ────────────────────────────────────────────────────────────

static const char *int_text(long long v) { static Line l; l.len = 0; put_int(&l, v); return text(&l); }
static const char *fixed_text(double v) { static Line l; l.len = 0; put_fixed3(&l, v); return text(&l); }
static const char *hex_text(DWORD v) { static Line l; l.len = 0; put_hex(&l, v); return text(&l); }

static void put_int_writes_every_value(void) {
    CHECK_STR(int_text(0), "0");
    CHECK_STR(int_text(7), "7");
    CHECK_STR(int_text(-7), "-7");
    CHECK_STR(int_text(1234567890), "1234567890");
    CHECK_STR(int_text(9223372036854775807LL), "9223372036854775807");
    // The most negative value: negating it overflows (undefined behaviour, UBSan stops here).
    CHECK_STR(int_text(-9223372036854775807LL - 1), "-9223372036854775808");
}

static void put_fixed3_rounds_to_milliseconds(void) {
    CHECK_STR(fixed_text(0), "0.000");
    CHECK_STR(fixed_text(0.25), "0.250");
    CHECK_STR(fixed_text(-0.25), "-0.250");
    CHECK_STR(fixed_text(2), "2.000");
    CHECK_STR(fixed_text(0.0004), "0.000");
    CHECK_STR(fixed_text(-0.0004), "0.000");
    CHECK_STR(fixed_text(-1.0), "-1.000");
    CHECK_STR(fixed_text(123456.75), "123456.750");
    CHECK_STR(fixed_text(4294967.296), "4294967.296");  // 2^32 ms: GetTickCount's wrap
}

static void put_fixed3_never_converts_out_of_range(void) {
    // No time or notch count gets here, but a bad clock value must not reach a float → integer
    // conversion that does not fit (undefined behaviour): clamped, and NaN written as 0.
    double zero = 0;
    CHECK_STR(fixed_text(zero / zero), "0.000");
    CHECK_STR(fixed_text(1 / zero), "9000000000000000.000");
    CHECK_STR(fixed_text(-1 / zero), "-9000000000000000.000");
    CHECK_STR(fixed_text(1e300), "9000000000000000.000");
    CHECK_STR(fixed_text(1.8446744073709552e16), "9000000000000000.000");
}

static void put_hex_writes_hresults(void) {
    CHECK_STR(hex_text(0), "0x00000000");
    CHECK_STR(hex_text(0x80070057u), "0x80070057");
    CHECK_STR(hex_text((DWORD)(HRESULT)0xC00D36B4), "0xc00d36b4");
}

static void line_is_cut_before_the_newline(void) {
    Line l = { {0}, 0 };
    char a[700];
    for (int i = 0; i < 699; i++) a[i] = 'a';
    a[699] = 0;
    put(&l, a);
    CHECK_INT(l.len, 510);
    put(&l, "more");
    CHECK_INT(l.len, 510);
    CHECK_INT(line_end(&l), 511);
    CHECK(l.buf[510] == '\n');
}

static void lines_have_the_documented_format(void) {
    Line l = { {0}, 0 };
    line_button(&l, 1, 1, 12.5, 12.516, -1920, 40);
    CHECK_STR(text(&l), "{\"e\":\"d\",\"b\":\"l\",\"at\":12.500,\"now\":12.516,\"gx\":-1920,\"gy\":40}");
    l.len = 0; line_button(&l, 2, 0, 1, 1, 0, 0);
    CHECK_STR(text(&l), "{\"e\":\"u\",\"b\":\"r\",\"at\":1.000,\"now\":1.000,\"gx\":0,\"gy\":0}");
    l.len = 0; line_button(&l, 4, 1, 1, 1, 0, 0);
    CHECK_STR(text(&l), "{\"e\":\"d\",\"b\":\"o\",\"at\":1.000,\"now\":1.000,\"gx\":0,\"gy\":0}");
    l.len = 0; line_wheel(&l, -120, 3, 3.25, 5, 6);
    CHECK_STR(text(&l), "{\"e\":\"s\",\"dy\":-1.000,\"at\":3.000,\"now\":3.250,\"gx\":5,\"gy\":6}");
    l.len = 0; line_wheel(&l, 60, 3, 3, 5, 6);
    CHECK_STR(text(&l), "{\"e\":\"s\",\"dy\":0.500,\"at\":3.000,\"now\":3.000,\"gx\":5,\"gy\":6}");
    RECT r = { -8, 100, 1272, 820 };
    l.len = 0; line_window(&l, 2, 2.016, &r);
    CHECK_STR(text(&l), "{\"type\":\"window\",\"at\":2.000,\"now\":2.016,\"gx\":-8,\"gy\":100,\"w\":1280,\"h\":720}");
    l.len = 0; line_input_ready(&l, 99.5);
    CHECK_STR(text(&l), "{\"type\":\"ready\",\"now\":99.500}");
    l.len = 0; line_input_error(&l, "hook", 5);
    CHECK_STR(text(&l), "{\"type\":\"error\",\"code\":\"hook\",\"win32\":5}");
    l.len = 0; line_audio(&l, 0, 0, NULL, NULL, 0, 0, -1);
    CHECK_STR(text(&l), "{\"type\":\"audio\",\"audio\":false,\"converted\":false}");
    l.len = 0; line_audio(&l, 1, 0, "opus", NULL, 0, 0, -1);
    CHECK_STR(text(&l), "{\"type\":\"audio\",\"audio\":true,\"converted\":false,\"codec\":\"opus\",\"from\":\"opus\"}");
    l.len = 0; line_audio(&l, 1, 1, "aac", NULL, 48000, 2, 1500);
    CHECK_STR(text(&l), "{\"type\":\"audio\",\"audio\":true,\"converted\":true,\"codec\":\"aac\",\"from\":\"aac\",\"sampleRate\":48000,\"channels\":2,\"durationMs\":1500}");
    l.len = 0; line_audio(&l, 1, 0, "aac", "decode", 44100, 1, -1);
    CHECK_STR(text(&l), "{\"type\":\"audio\",\"audio\":true,\"converted\":false,\"codec\":\"aac\",\"from\":\"aac\",\"sampleRate\":44100,\"channels\":1,\"error\":\"decode\"}");
    l.len = 0; line_encode_error(&l, "packet", (HRESULT)0x80070057);
    CHECK_STR(text(&l), "{\"type\":\"error\",\"stage\":\"packet\",\"hr\":\"0x80070057\"}");
    l.len = 0; line_encode_ready(&l, "high");
    CHECK_STR(text(&l), "{\"type\":\"ready\",\"profile\":\"high\"}");
    l.len = 0; line_encode_done(&l, 1800, "baseline");
    CHECK_STR(text(&l), "{\"type\":\"done\",\"frames\":1800,\"profile\":\"baseline\"}");
    l.len = 0; line_version(&l);
    CHECK_STR(text(&l), "{\"type\":\"version\",\"version\":\"" HELPER_VERSION "\"}");
}

static void longest_lines_are_not_cut(void) {
    // Extreme values in every field still leave the closing brace in place.
    Line l = { {0}, 0 };
    RECT r = { -2147483647 - 1, -2147483647 - 1, 2147483647, 2147483647 };
    line_window(&l, 1e300, -1e300, &r);
    line_end(&l);
    CHECK(l.len < 200);
    CHECK(l.buf[l.len - 2] == '}');
    l.len = 0;
    line_audio(&l, 1, 1, "pcm-float", "too-long", 4294967295u, 4294967295u, 9223372036854775807LL);
    line_end(&l);
    CHECK(l.buf[l.len - 2] == '}');
}

// ─── clocks ──────────────────────────────────────────────────────────────────

static void widen_tick_restores_the_64_bit_time(void) {
    CHECK_INT(widen_tick(100000, 99990), 99990);
    CHECK_INT(widen_tick(100000, 100000), 100000);
    // Across GetTickCount's wrap (49.7 days): the event before the wrap, now just after it.
    CHECK_INT(widen_tick(0x100000010ULL, 0xFFFFFFF0u), 0xFFFFFFF0ULL);
    CHECK_INT(widen_tick(0x500000123ULL, 0x00000100u), 0x500000100ULL);
}

static void widen_tick_takes_impossible_stamps_as_now(void) {
    // Injected input (SendInput) may carry any time stamp. One 16 ms in the future, two hours
    // after Windows started: without the check, now - back wraps below zero and the event lands
    // about 584 million years away.
    CHECK_INT(widen_tick(7200000, 7200000 + 16), 7200000);
    // Same, later in the uptime: it would land 49.7 days in the past.
    CHECK_INT(widen_tick(0x200000000ULL, 0x00000010u), 0x200000000ULL);
    // Older than 24.8 days: not a live event either.
    CHECK_INT(widen_tick(0x100000000ULL, 0x00000001u), 0x100000000ULL);
}

// ─── command line ────────────────────────────────────────────────────────────

static void parse_hwnd_takes_decimal_handles_only(void) {
    CHECK(parse_hwnd(L"123") == (HWND)(UINT_PTR)123);
    CHECK(parse_hwnd(L"4294967296") == (HWND)(UINT_PTR)4294967296ULL);
    CHECK(parse_hwnd(L"0") == NULL);
    CHECK(parse_hwnd(L"") == NULL);
    CHECK(parse_hwnd(NULL) == NULL);
    CHECK(parse_hwnd(L"12a") == NULL);
    CHECK(parse_hwnd(L"-5") == NULL);
    CHECK(parse_hwnd(L"0x10") == NULL);
    CHECK(parse_hwnd(L"18446744073709551615") == NULL);  // would overflow
    CHECK(parse_hwnd(L"99999999999999999999999") == NULL);
}

static void parse_int_takes_0_to_a_billion(void) {
    CHECK_INT(parse_int(L"0"), 0);
    CHECK_INT(parse_int(L"1920"), 1920);
    CHECK_INT(parse_int(L"1000000000"), 1000000000);
    CHECK_INT(parse_int(L"1000000001"), -1);
    CHECK_INT(parse_int(L"99999999999999999999"), -1);
    CHECK_INT(parse_int(L""), -1);
    CHECK_INT(parse_int(NULL), -1);
    CHECK_INT(parse_int(L"+1"), -1);
    CHECK_INT(parse_int(L"-1"), -1);
    CHECK_INT(parse_int(L"1 "), -1);
}

#define ARGS(...) parse_args((int)(sizeof (WCHAR *[]){ __VA_ARGS__ } / sizeof(WCHAR *)), (WCHAR *[]){ __VA_ARGS__ })

static void parse_args_reads_every_command(void) {
    Args a = ARGS(L"zeyvola-win.exe", L"--input");
    CHECK_INT(a.cmd, CMD_INPUT);
    CHECK(a.window == NULL);
    a = ARGS(L"zeyvola-win.exe", L"--input", L"--window", L"263508");
    CHECK_INT(a.cmd, CMD_INPUT);
    CHECK(a.window == (HWND)(UINT_PTR)263508);
    a = ARGS(L"zeyvola-win.exe", L"--extract-audio", L"in.mp4", L"out.wav");
    CHECK_INT(a.cmd, CMD_EXTRACT);
    CHECK(a.in && a.in[0] == L'i' && a.out && a.out[0] == L'o');
    a = ARGS(L"zeyvola-win.exe", L"--encode-mp4", L"o.mp4", L"1920", L"1080", L"60", L"8000000", L"1");
    CHECK_INT(a.cmd, CMD_ENCODE);
    CHECK_INT(a.width, 1920);
    CHECK_INT(a.height, 1080);
    CHECK_INT(a.fps, 60);
    CHECK_INT(a.bitrate, 8000000);
    CHECK_INT(a.audio, 1);
    a = ARGS(L"zeyvola-win.exe", L"--encode-mp4", L"o.mp4", L"16", L"16", L"1", L"1", L"0");
    CHECK_INT(a.cmd, CMD_ENCODE);
    CHECK_INT(a.audio, 0);
    a = ARGS(L"zeyvola-win.exe", L"--encode-mp4", L"o.mp4", L"8192", L"8192", L"240", L"1000000000", L"0");
    CHECK_INT(a.cmd, CMD_ENCODE);
    a = ARGS(L"zeyvola-win.exe", L"--encode-probe", L"p.mp4");
    CHECK_INT(a.cmd, CMD_PROBE);
    a = ARGS(L"zeyvola-win.exe", L"--version");
    CHECK_INT(a.cmd, CMD_VERSION);
}

static void parse_args_refuses_what_it_does_not_know(void) {
    CHECK_INT(parse_args(0, NULL).cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"zeyvola-win.exe").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"zeyvola-win.exe", L"--inputs").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"zeyvola-win.exe", L"--INPUT").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"zeyvola-win.exe", L"").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"zeyvola-win.exe", L"--input", L"--window", L"0").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"zeyvola-win.exe", L"--input", L"--window", L"abc").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"zeyvola-win.exe", L"--extract-audio", L"in.mp4").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"zeyvola-win.exe", L"--encode-probe").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"zeyvola-win.exe", L"--encode-mp4", L"o.mp4", L"1920", L"1080", L"30", L"1").cmd, CMD_USAGE);
    // Sizes: 16 to 8192, even; fps 1 to 240; bit rate at least 1; audio 0 or 1.
    CHECK_INT(ARGS(L"z", L"--encode-mp4", L"o.mp4", L"14", L"16", L"30", L"1", L"0").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"z", L"--encode-mp4", L"o.mp4", L"8194", L"16", L"30", L"1", L"0").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"z", L"--encode-mp4", L"o.mp4", L"17", L"16", L"30", L"1", L"0").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"z", L"--encode-mp4", L"o.mp4", L"16", L"15", L"30", L"1", L"0").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"z", L"--encode-mp4", L"o.mp4", L"16", L"16", L"0", L"1", L"0").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"z", L"--encode-mp4", L"o.mp4", L"16", L"16", L"241", L"1", L"0").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"z", L"--encode-mp4", L"o.mp4", L"16", L"16", L"30", L"0", L"0").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"z", L"--encode-mp4", L"o.mp4", L"16", L"16", L"30", L"1", L"2").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"z", L"--encode-mp4", L"o.mp4", L"16", L"16", L"30", L"1", L"-1").cmd, CMD_USAGE);
    CHECK_INT(ARGS(L"z", L"--encode-mp4", L"o.mp4", L"1e3", L"16", L"30", L"1", L"0").cmd, CMD_USAGE);
}

static void parse_args_keeps_its_old_leniency(void) {
    // Unchanged on purpose: "--window" without a value records without a window, and extra
    // arguments after a complete command are ignored (the app never sends either).
    CHECK_INT(ARGS(L"zeyvola-win.exe", L"--input", L"--window").cmd, CMD_INPUT);
    CHECK_INT(ARGS(L"zeyvola-win.exe", L"--version", L"extra").cmd, CMD_VERSION);
}

// ─── --input: stdin watch ────────────────────────────────────────────────────

static int scan(StopScan *s, const char *t) { return stop_scan(s, t, (DWORD)test_len(t)); }

static void stop_scan_finds_a_stop_line(void) {
    StopScan s = { {0}, 0 };
    CHECK(scan(&s, "stop\n"));
    StopScan s2 = { {0}, 0 };
    CHECK(scan(&s2, "stop\r\n"));
    StopScan s3 = { {0}, 0 };
    CHECK(!scan(&s3, "st"));
    CHECK(!scan(&s3, "o"));
    CHECK(scan(&s3, "p\n"));
    StopScan s4 = { {0}, 0 };
    CHECK(scan(&s4, "hello\nstop\n"));
    StopScan s5 = { {0}, 0 };
    CHECK(scan(&s5, "a line much longer than eight bytes\nstop\n"));
    StopScan s6 = { {0}, 0 };
    CHECK(scan(&s6, "\n\n\nstop\n"));
}

static void stop_scan_ignores_other_lines(void) {
    StopScan s = { {0}, 0 };
    CHECK(!scan(&s, "stopp\n"));
    CHECK(!scan(&s, " stop\n"));
    CHECK(!scan(&s, "STOP\n"));
    CHECK(!scan(&s, "stopstop\n"));
    CHECK(!scan(&s, "sto\n"));
    CHECK(!scan(&s, "stop"));  // not a line until its newline
}

typedef struct { const char *chunks[8]; int count, next, fail_at, reads; } FakeStdin;

static int fake_stdin_read(void *ctx, char *buf, DWORD cap, DWORD *got) {
    FakeStdin *f = ctx;
    f->reads++;
    if (f->fail_at && f->reads == f->fail_at) { *got = 0; return 0; }
    if (f->next >= f->count) { *got = 0; return 1; }  // end of stdin
    const char *c = f->chunks[f->next++];
    DWORD n = (DWORD)test_len(c);
    if (n > cap) n = cap;
    for (DWORD i = 0; i < n; i++) buf[i] = c[i];
    *got = n;
    return 1;
}

static void watch_stdin_ends_on_every_way_out(void) {
    FakeStdin stop = { { "stop\n" }, 1, 0, 0, 0 };
    CHECK_INT(watch_stdin(fake_stdin_read, &stop), WATCH_STOP);
    CHECK_INT(stop.reads, 1);
    FakeStdin split = { { "noise\nst", "op", "\r\n", "never read\n" }, 4, 0, 0, 0 };
    CHECK_INT(watch_stdin(fake_stdin_read, &split), WATCH_STOP);
    CHECK_INT(split.reads, 3);
    FakeStdin eof = { { "hello\n", "stop" }, 2, 0, 0, 0 };  // closed before the newline
    CHECK_INT(watch_stdin(fake_stdin_read, &eof), WATCH_EOF);
    FakeStdin empty = { { 0 }, 0, 0, 0, 0 };  // the app closed stdin at once
    CHECK_INT(watch_stdin(fake_stdin_read, &empty), WATCH_EOF);
    FakeStdin broken = { { "hello\n", "more" }, 2, 0, 2, 0 };  // broken pipe: the app died
    CHECK_INT(watch_stdin(fake_stdin_read, &broken), WATCH_ERROR);
}

// ─── --extract-audio ─────────────────────────────────────────────────────────

static void codec_names_and_what_the_app_plays(void) {
    CHECK_STR(codec_name(&MFAudioFormat_AAC), "aac");
    CHECK_STR(codec_name(&MFAudioFormat_MP3), "mp3");
    CHECK_STR(codec_name(&MFAudioFormat_PCM), "pcm");
    CHECK_STR(codec_name(&MFAudioFormat_Float), "pcm-float");
    CHECK_STR(codec_name(&MFAudioFormat_Dolby_AC3), "ac3");
    CHECK_STR(codec_name(&MFAudioFormat_WMAudioV8), "wma");
    CHECK_STR(codec_name(&MFAudioFormat_WMAudioV9), "wma");
    CHECK_STR(codec_name(&MFAudioFormat_ALAC), "alac");
    CHECK_STR(codec_name(&MFAudioFormat_FLAC), "flac");
    CHECK_STR(codec_name(&MFAudioFormat_Opus), "opus");
    CHECK_STR(codec_name(&MFVideoFormat_H264), "other");
    CHECK(codec_plays_in_app("opus") && codec_plays_in_app("flac") && codec_plays_in_app("mp3") && codec_plays_in_app("pcm"));
    CHECK(!codec_plays_in_app("aac") && !codec_plays_in_app("pcm-float") && !codec_plays_in_app("other") && !codec_plays_in_app("op"));
}

static DWORD le32_at(const unsigned char *p) { return (DWORD)p[0] | ((DWORD)p[1] << 8) | ((DWORD)p[2] << 16) | ((DWORD)p[3] << 24); }
static int tag_at(const unsigned char *p, const char *t) { return p[0] == t[0] && p[1] == t[1] && p[2] == t[2] && p[3] == t[3]; }

static void wav_header_is_16_bit_pcm(void) {
    unsigned char h[44];
    wav_header(h, 48000, 2, 1000);
    CHECK(tag_at(h, "RIFF") && tag_at(h + 8, "WAVE") && tag_at(h + 12, "fmt ") && tag_at(h + 36, "data"));
    CHECK_INT(le32_at(h + 4), 1036);
    CHECK_INT(le32_at(h + 16), 16);
    CHECK_INT(h[20] | h[21] << 8, 1);     // PCM
    CHECK_INT(h[22] | h[23] << 8, 2);     // channels
    CHECK_INT(le32_at(h + 24), 48000);
    CHECK_INT(le32_at(h + 28), 192000);   // bytes per second
    CHECK_INT(h[32] | h[33] << 8, 4);     // block align
    CHECK_INT(h[34] | h[35] << 8, 16);    // bits
    CHECK_INT(le32_at(h + 40), 1000);
    wav_header(h, 44100, 1, (DWORD)WAV_MAX_DATA);
    CHECK_INT(le32_at(h + 4), 0xFFFFFFF0u - 8);
    CHECK_INT(le32_at(h + 28), 88200);
}

static void silence_keeps_late_sound_in_sync(void) {
    CHECK_INT(silence_bytes(0, 48000, 2), 0);
    CHECK_INT(silence_bytes(-5, 48000, 2), 0);
    CHECK_INT(silence_bytes(10000000, 48000, 2), 192000);       // 1 s
    CHECK_INT(silence_bytes(5000000, 44100, 1), 44100);         // 0.5 s mono
    CHECK_INT(silence_bytes(10000001, 48000, 2), 192000);       // whole frames only
    CHECK_INT(silence_bytes(10000000, 0, 2), 0);
    CHECK_INT(silence_bytes(10000000, 48000, 0), 0);
}

static void silence_too_long_for_a_wav_is_saturated(void) {
    // A broken file can put its first sound days out; t * rate must neither wrap nor ask for
    // terabytes of silence.
    CHECK(silence_bytes(864000000000LL, 48000, 2) > WAV_MAX_DATA);                   // 1 day
    CHECK(silence_bytes(9223372036854775807LL, 48000, 2) > WAV_MAX_DATA);           // the largest time
    CHECK(silence_bytes(9223372036854775807LL, 4294967295u, 4294967295u) > WAV_MAX_DATA);
    CHECK_INT(silence_bytes(9223372036854775807LL, 48000, 2), WAV_MAX_DATA + 1);
}

static void pcm_duration_in_milliseconds(void) {
    CHECK_INT(pcm_duration_ms(192000, 48000, 2), 1000);
    CHECK_INT(pcm_duration_ms(96000, 48000, 1), 1000);
    CHECK_INT(pcm_duration_ms(WAV_MAX_DATA, 48000, 2), 22369621);
    CHECK_INT(pcm_duration_ms(100, 0, 2), 0);
}

static void pcm_errors_name_the_answer_codes(void) {
    CHECK(pcm_error_code(PCM_DONE) == NULL);
    CHECK_STR(pcm_error_code(PCM_DECODE), "decode");
    CHECK_STR(pcm_error_code(PCM_TOO_LONG), "too-long");
    CHECK_STR(pcm_error_code(PCM_WRITE), "write");
    CHECK_STR(pcm_error_code(PCM_FORMAT), "format");
}

/// A decoder that plays a script of ReadSample results, then repeats `after`.
typedef struct { HRESULT hr; DWORD flags; LONGLONG time; int sample; unsigned long long len; } Read;

typedef struct {
    const Read *script;
    int count, next;
    Read after;
    long reads;
    long limit;                 // past this many reads: end of stream, so a loop that would never leave still ends
    int hit_limit;
    int outstanding;            // samples handed out, not yet written or released (never below 0)
    int written, released;
    unsigned long long pending, pcm;
    int fail_write_at;          // the n-th sample write fails (0: none)
    int fail_silence;
    int same;
    int format_checks;
    int silence_calls;
    unsigned long long silence;
} FakePcm;

static HRESULT fake_read(void *ctx, DWORD *flags, LONGLONG *time, void **sample) {
    FakePcm *f = ctx;
    f->reads++;
    if (f->limit && f->reads > f->limit) { f->hit_limit = 1; *flags = MF_SOURCE_READERF_ENDOFSTREAM; *sample = NULL; return 0; }
    const Read *r = f->next < f->count ? &f->script[f->next++] : &f->after;
    *flags = r->flags;
    *time = r->time;
    *sample = NULL;
    if (r->sample) { f->outstanding++; f->pending = r->len; *sample = (void *)(UINT_PTR)f->reads; }
    return r->hr;
}

static int fake_write_sample(void *ctx, void *sample, unsigned long long *len) {
    FakePcm *f = ctx;
    (void)sample;
    f->outstanding--;
    f->written++;
    if (f->fail_write_at && f->written == f->fail_write_at) { *len = 0; return 0; }
    *len = f->pending;
    f->pcm += f->pending;
    return 1;
}

static void fake_release(void *ctx, void *sample) { FakePcm *f = ctx; (void)sample; f->outstanding--; f->released++; }

static int fake_silence(void *ctx, unsigned long long bytes) {
    FakePcm *f = ctx;
    f->silence_calls++;
    if (f->fail_silence) return 0;
    f->silence += bytes;
    return 1;
}

static int fake_same(void *ctx) { FakePcm *f = ctx; f->format_checks++; return f->same; }

static const PcmSource fake_pcm = { fake_read, fake_write_sample, fake_release, fake_silence, fake_same };

#define EOS { 0, MF_SOURCE_READERF_ENDOFSTREAM, 0, 0, 0 }
#define SAMPLE(t, n) { 0, 0, (t), 1, (n) }

static PcmEnd copy(FakePcm *f, unsigned long long *bytes) {
    if (!f->limit) f->limit = 3L * PCM_MAX_EMPTY_READS;
    PcmEnd end = copy_pcm(&fake_pcm, f, 48000, 2, bytes);
    CHECK_INT(f->outstanding, 0);  // every sample written or released, exactly once
    return end;
}

static void copy_pcm_ends_at_end_of_stream(void) {
    Read none[] = { EOS };
    FakePcm a = { .script = none, .count = 1, .after = EOS };
    unsigned long long bytes = 99;
    CHECK_INT(copy(&a, &bytes), PCM_DONE);
    CHECK_INT(bytes, 0);
    CHECK_INT(a.written, 0);

    Read three[] = { SAMPLE(0, 4096), SAMPLE(213333, 4096), SAMPLE(426666, 100), EOS };
    FakePcm b = { .script = three, .count = 4, .after = EOS };
    CHECK_INT(copy(&b, &bytes), PCM_DONE);
    CHECK_INT(bytes, 8292);
    CHECK_INT(b.written, 3);
    CHECK_INT(b.silence_calls, 0);

    // A sample that comes with the end-of-stream flag is released, not written.
    Read last[] = { SAMPLE(0, 64), { 0, MF_SOURCE_READERF_ENDOFSTREAM, 0, 1, 64 } };
    FakePcm c = { .script = last, .count = 2, .after = EOS };
    CHECK_INT(copy(&c, &bytes), PCM_DONE);
    CHECK_INT(c.written, 1);
    CHECK_INT(c.released, 1);
}

static void copy_pcm_puts_late_sound_after_silence(void) {
    Read late[] = { SAMPLE(10000000, 400), SAMPLE(10020833, 400), EOS };
    FakePcm f = { .script = late, .count = 3, .after = EOS };
    unsigned long long bytes = 0;
    CHECK_INT(copy(&f, &bytes), PCM_DONE);
    CHECK_INT(f.silence, 192000);
    CHECK_INT(f.silence_calls, 1);
    CHECK_INT(bytes, 192800);
}

static void copy_pcm_goes_past_reads_without_a_sample(void) {
    // Stream ticks and gaps: S_OK, no sample. A buffer that cannot be locked writes nothing.
    Read gaps[] = { { 0, 0x100, 0, 0, 0 }, { 0, 0, 0, 0, 0 }, SAMPLE(0, 10), SAMPLE(1, 0), SAMPLE(2, 10), EOS };
    FakePcm f = { .script = gaps, .count = 6, .after = EOS };
    unsigned long long bytes = 0;
    CHECK_INT(copy(&f, &bytes), PCM_DONE);
    CHECK_INT(bytes, 20);
    CHECK_INT(f.written, 3);
}

static void copy_pcm_stops_when_the_decoder_fails(void) {
    Read fails[] = { SAMPLE(0, 10), { (HRESULT)0xC00D36B4, 0, 0, 0, 0 }, SAMPLE(1, 10), EOS };
    FakePcm a = { .script = fails, .count = 4, .after = EOS };
    unsigned long long bytes = 0;
    CHECK_INT(copy(&a, &bytes), PCM_DECODE);
    CHECK_INT(a.written, 1);

    // A failing read that still hands out a sample: released.
    Read fails_with_sample[] = { { (HRESULT)0x80004005, 0, 0, 1, 10 } };
    FakePcm b = { .script = fails_with_sample, .count = 1, .after = EOS };
    CHECK_INT(copy(&b, &bytes), PCM_DECODE);
    CHECK_INT(b.released, 1);
}

static void copy_pcm_stops_on_the_readers_error_flag(void) {
    // MF_SOURCE_READERF_ERROR comes with S_OK; after it no further reader calls are allowed.
    // The loop used to read again, forever (100% CPU until the app's 10-minute timeout).
    Read error[] = { SAMPLE(0, 10) };
    FakePcm a = { .script = error, .count = 1, .after = { 0, MF_SOURCE_READERF_ERROR, 0, 0, 0 } };
    unsigned long long bytes = 0;
    CHECK_INT(copy(&a, &bytes), PCM_DECODE);
    CHECK_INT(a.reads, 2);
    CHECK(!a.hit_limit);

    Read error_with_sample[] = { { 0, MF_SOURCE_READERF_ERROR, 0, 1, 10 } };
    FakePcm b = { .script = error_with_sample, .count = 1, .after = EOS };
    CHECK_INT(copy(&b, &bytes), PCM_DECODE);
    CHECK_INT(b.released, 1);
    CHECK_INT(b.written, 0);
}

static void copy_pcm_gives_up_on_a_decoder_that_brings_nothing(void) {
    FakePcm f = { .script = NULL, .count = 0, .after = { 0, 0, 0, 0, 0 } };
    unsigned long long bytes = 0;
    CHECK_INT(copy(&f, &bytes), PCM_DECODE);
    CHECK_INT(f.reads, PCM_MAX_EMPTY_READS);
    CHECK(!f.hit_limit);
}

static void copy_pcm_checks_a_format_change(void) {
    Read changed[] = { SAMPLE(0, 10), { 0, MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED, 1, 1, 10 }, SAMPLE(2, 10), EOS };
    FakePcm same = { .script = changed, .count = 4, .after = EOS };
    same.same = 1;
    unsigned long long bytes = 0;
    CHECK_INT(copy(&same, &bytes), PCM_DONE);
    CHECK_INT(same.format_checks, 1);
    CHECK_INT(bytes, 30);

    FakePcm other = { .script = changed, .count = 4, .after = EOS };
    other.same = 0;
    CHECK_INT(copy(&other, &bytes), PCM_FORMAT);
    CHECK_INT(other.written, 1);
    CHECK_INT(other.released, 1);
}

static void copy_pcm_reports_a_failed_write(void) {
    // Disk full: the WAV would claim samples it does not hold. Used to be ignored ("converted").
    Read three[] = { SAMPLE(0, 10), SAMPLE(1, 10), SAMPLE(2, 10), EOS };
    FakePcm a = { .script = three, .count = 4, .after = EOS };
    a.fail_write_at = 2;
    unsigned long long bytes = 0;
    CHECK_INT(copy(&a, &bytes), PCM_WRITE);
    CHECK_INT(a.reads, 2);

    Read late[] = { SAMPLE(10000000, 10), EOS };
    FakePcm b = { .script = late, .count = 2, .after = EOS };
    b.fail_silence = 1;
    CHECK_INT(copy(&b, &bytes), PCM_WRITE);
    CHECK_INT(b.released, 1);
    CHECK_INT(b.written, 0);
}

static void copy_pcm_refuses_silence_beyond_a_wav(void) {
    // First sound ten days in: about 166 GB of silence. Refused before anything is written.
    Read far[] = { SAMPLE(8640000000000LL, 10), EOS };
    FakePcm f = { .script = far, .count = 2, .after = EOS };
    unsigned long long bytes = 0;
    CHECK_INT(copy(&f, &bytes), PCM_TOO_LONG);
    CHECK_INT(f.silence, 0);
    CHECK_INT(f.written, 0);
    CHECK_INT(f.released, 1);
}

static void copy_pcm_stops_at_the_wav_size_limit(void) {
    FakePcm f = { .script = NULL, .count = 0, .after = SAMPLE(0, 1ULL << 30) };
    unsigned long long bytes = 0;
    CHECK_INT(copy(&f, &bytes), PCM_TOO_LONG);
    CHECK_INT(f.written, 4);
    CHECK(bytes > WAV_MAX_DATA);
}

// ─── --encode-mp4: packets on stdin ──────────────────────────────────────────

static void put32(BYTE *p, DWORD v) { for (int i = 0; i < 4; i++) p[i] = (BYTE)(v >> (8 * i)); }
static void put64(BYTE *p, LONGLONG v) { for (int i = 0; i < 8; i++) p[i] = (BYTE)((ULONGLONG)v >> (8 * i)); }

/// Appends one packet (header and `len` bytes of `fill`) to a stream.
static DWORD packet(BYTE *stream, DWORD at, DWORD kind, DWORD len, LONGLONG time, LONGLONG duration, BYTE fill) {
    put32(stream + at, kind); put32(stream + at + 4, len); put64(stream + at + 8, time); put64(stream + at + 16, duration);
    for (DWORD i = 0; i < len; i++) stream[at + PACKET_HEADER + i] = fill;
    return at + PACKET_HEADER + len;
}

static void packet_header_is_little_endian(void) {
    BYTE h[PACKET_HEADER];
    put32(h, 2); put32(h + 4, 0x01020304); put64(h + 8, -333333); put64(h + 16, 0x0102030405060708LL);
    Packet p = packet_parse(h);
    CHECK_INT(p.kind, 2);
    CHECK_INT(p.len, 0x01020304);
    CHECK_INT(p.time, -333333);
    CHECK_INT(p.duration, 0x0102030405060708LL);
}

static void packets_are_checked_against_the_protocol(void) {
    DWORD frame = frame_bytes(1920, 1080);
    CHECK_INT(frame, 3110400);
    CHECK_INT(frame_bytes(8192, 8192), 100663296);  // the largest size fits in 32 bits
    Packet video = { PACKET_VIDEO, frame, 0, 0 }, short_video = { PACKET_VIDEO, frame - 1, 0, 0 };
    CHECK(packet_valid(&video, frame, 0));
    CHECK(!packet_valid(&short_video, frame, 1));
    Packet audio = { PACKET_AUDIO, 4 * 4800, 0, 0 }, second = { PACKET_AUDIO, 4 * 48000, 0, 0 };
    CHECK(packet_valid(&audio, frame, 1));
    CHECK(packet_valid(&second, frame, 1));
    CHECK(!packet_valid(&audio, frame, 0));  // the file has no sound
    Packet empty = { PACKET_AUDIO, 0, 0, 0 }, odd = { PACKET_AUDIO, 6, 0, 0 }, long_audio = { PACKET_AUDIO, 4 * 48000 + 4, 0, 0 };
    CHECK(!packet_valid(&empty, frame, 1));
    CHECK(!packet_valid(&odd, frame, 1));
    CHECK(!packet_valid(&long_audio, frame, 1));
    Packet end = { PACKET_END, 12345, 0, 0 }, zero = { 0, 0, 0, 0 }, four = { 4, 0, 0, 0 }, huge = { 0xFFFFFFFFu, 0, 0, 0 };
    CHECK(packet_valid(&end, frame, 0));
    CHECK(!packet_valid(&zero, frame, 1));
    CHECK(!packet_valid(&four, frame, 1));
    CHECK(!packet_valid(&huge, frame, 1));
}

/// stdin as a byte array (EOF after `len`), and an encoder that reads each packet's data from it.
typedef struct {
    const BYTE *data;
    DWORD len, pos;
    int writes, audio_writes, fail_at;
    LONGLONG times[8];
    BYTE first_byte[8];
} FakeEncode;

static int fake_read_exact(void *ctx, BYTE *dst, DWORD len) {
    FakeEncode *f = ctx;
    if (f->len - f->pos < len) { f->pos = f->len; return 0; }
    for (DWORD i = 0; i < len; i++) dst[i] = f->data[f->pos + i];
    f->pos += len;
    return 1;
}

static int fake_encode(void *ctx, int audio, DWORD len, LONGLONG time, LONGLONG duration) {
    FakeEncode *f = ctx;
    static BYTE data[4096];
    (void)duration;
    if (len > sizeof data || !fake_read_exact(f, data, len)) return 2;
    if (f->writes < 8) { f->times[f->writes] = time; f->first_byte[f->writes] = data[0]; }
    f->writes++;
    if (audio) f->audio_writes++;
    if (f->fail_at && f->writes == f->fail_at) return 1;
    return 0;
}

static const PacketIO fake_io = { fake_read_exact, fake_encode };

#define W 16
#define H 16
#define FRAME (W * H * 3 / 2)
#define STREAM 8192  // room for a few test packets

static PacketsEnd packets(FakeEncode *f, int audio, long long *frames) { return read_packets(&fake_io, f, FRAME, audio, frames); }

static void read_packets_finishes_on_end(void) {
    static BYTE s[STREAM];
    DWORD n = packet(s, 0, PACKET_VIDEO, FRAME, 0, 333333, 0x10);
    n = packet(s, n, PACKET_AUDIO, 1920, 0, 100000, 0x20);
    n = packet(s, n, PACKET_VIDEO, FRAME, 333333, 333333, 0x11);
    n = packet(s, n, PACKET_END, 0, 0, 0, 0);
    FakeEncode f = { .data = s, .len = n + 100 };  // bytes after "end" are not read
    long long frames = -1;
    CHECK_INT(packets(&f, 1, &frames), PACKETS_END);
    CHECK_INT(frames, 2);
    CHECK_INT(f.writes, 3);
    CHECK_INT(f.audio_writes, 1);
    CHECK_INT(f.times[2], 333333);
    CHECK_INT(f.first_byte[0], 0x10);
    CHECK_INT(f.first_byte[1], 0x20);
    CHECK_INT(f.pos, n);

    BYTE only_end[PACKET_HEADER];
    packet(only_end, 0, PACKET_END, 0, 0, 0, 0);
    FakeEncode g = { .data = only_end, .len = sizeof only_end };
    CHECK_INT(packets(&g, 0, &frames), PACKETS_END);
    CHECK_INT(frames, 0);
}

static void read_packets_takes_a_closed_stdin_as_cancel(void) {
    static BYTE s[STREAM];
    DWORD n = packet(s, 0, PACKET_VIDEO, FRAME, 0, 1, 0);
    n = packet(s, n, PACKET_VIDEO, FRAME, 1, 1, 0);
    long long frames = 0;
    FakeEncode nothing = { .data = s, .len = 0 };
    CHECK_INT(packets(&nothing, 0, &frames), PACKETS_CANCELLED);
    FakeEncode between = { .data = s, .len = PACKET_HEADER + FRAME };
    CHECK_INT(packets(&between, 0, &frames), PACKETS_CANCELLED);
    CHECK_INT(frames, 1);
    FakeEncode in_header = { .data = s, .len = PACKET_HEADER + FRAME + 10 };
    CHECK_INT(packets(&in_header, 0, &frames), PACKETS_CANCELLED);
    FakeEncode in_data = { .data = s, .len = n - 1 };
    CHECK_INT(packets(&in_data, 0, &frames), PACKETS_CANCELLED);
    CHECK_INT(frames, 1);
}

static void read_packets_refuses_a_bad_packet(void) {
    static BYTE s[STREAM];
    long long frames = 0;
    DWORD n = packet(s, 0, 7, 0, 0, 0, 0);
    FakeEncode kind = { .data = s, .len = n };
    CHECK_INT(packets(&kind, 1, &frames), PACKETS_BAD);
    n = packet(s, 0, PACKET_VIDEO, FRAME - 2, 0, 0, 0);
    FakeEncode size = { .data = s, .len = n };
    CHECK_INT(packets(&size, 1, &frames), PACKETS_BAD);
    CHECK_INT(size.writes, 0);
    n = packet(s, 0, PACKET_AUDIO, 1920, 0, 0, 0);
    FakeEncode no_sound = { .data = s, .len = n };
    CHECK_INT(packets(&no_sound, 0, &frames), PACKETS_BAD);
    // A length that would make the encoder allocate gigabytes is refused before any read.
    n = packet(s, 0, PACKET_AUDIO, 0, 0, 0, 0);
    put32(s + 4, 0xFFFFFFF0u);
    FakeEncode huge = { .data = s, .len = n };
    CHECK_INT(packets(&huge, 1, &frames), PACKETS_BAD);
    CHECK_INT(huge.pos, PACKET_HEADER);
}

static void read_packets_stops_when_the_encoder_fails(void) {
    static BYTE s[STREAM];
    DWORD n = packet(s, 0, PACKET_VIDEO, FRAME, 0, 1, 0);
    n = packet(s, n, PACKET_VIDEO, FRAME, 1, 1, 0);
    n = packet(s, n, PACKET_END, 0, 0, 0, 0);
    FakeEncode f = { .data = s, .len = n, .fail_at = 2 };
    long long frames = 0;
    CHECK_INT(packets(&f, 0, &frames), PACKETS_FAILED);
    CHECK_INT(frames, 1);
}

int run_tests(void);

int run_tests(void) {
    RUN(put_int_writes_every_value);
    RUN(put_fixed3_rounds_to_milliseconds);
    RUN(put_fixed3_never_converts_out_of_range);
    RUN(put_hex_writes_hresults);
    RUN(line_is_cut_before_the_newline);
    RUN(lines_have_the_documented_format);
    RUN(longest_lines_are_not_cut);
    RUN(widen_tick_restores_the_64_bit_time);
    RUN(widen_tick_takes_impossible_stamps_as_now);
    RUN(parse_hwnd_takes_decimal_handles_only);
    RUN(parse_int_takes_0_to_a_billion);
    RUN(parse_args_reads_every_command);
    RUN(parse_args_refuses_what_it_does_not_know);
    RUN(parse_args_keeps_its_old_leniency);
    RUN(stop_scan_finds_a_stop_line);
    RUN(stop_scan_ignores_other_lines);
    RUN(watch_stdin_ends_on_every_way_out);
    RUN(codec_names_and_what_the_app_plays);
    RUN(wav_header_is_16_bit_pcm);
    RUN(silence_keeps_late_sound_in_sync);
    RUN(silence_too_long_for_a_wav_is_saturated);
    RUN(pcm_duration_in_milliseconds);
    RUN(pcm_errors_name_the_answer_codes);
    RUN(copy_pcm_ends_at_end_of_stream);
    RUN(copy_pcm_puts_late_sound_after_silence);
    RUN(copy_pcm_goes_past_reads_without_a_sample);
    RUN(copy_pcm_stops_when_the_decoder_fails);
    RUN(copy_pcm_stops_on_the_readers_error_flag);
    RUN(copy_pcm_gives_up_on_a_decoder_that_brings_nothing);
    RUN(copy_pcm_checks_a_format_change);
    RUN(copy_pcm_reports_a_failed_write);
    RUN(copy_pcm_refuses_silence_beyond_a_wav);
    RUN(copy_pcm_stops_at_the_wav_size_limit);
    RUN(packet_header_is_little_endian);
    RUN(packets_are_checked_against_the_protocol);
    RUN(read_packets_finishes_on_end);
    RUN(read_packets_takes_a_closed_stdin_as_cancel);
    RUN(read_packets_refuses_a_bad_packet);
    RUN(read_packets_stops_when_the_encoder_fails);
    return test_summary();
}

#ifdef _WIN32
// The Windows build has no C runtime, like the helper (main() would pull in mingw's __main).
void *memset(void *d, int c, size_t n) { unsigned char *p = d; while (n--) *p++ = (unsigned char)c; return d; }
void *memcpy(void *d, const void *s, size_t n) { unsigned char *a = d; const unsigned char *b = s; while (n--) *a++ = *b++; return d; }
void mainCRTStartup(void) { ExitProcess((UINT)run_tests()); }
#else
int main(void) { return run_tests() ? 1 : 0; }
#endif
