// Windows tests of the built helper: win-test.exe <path to zeyvola-win.exe>
//
// Starts zeyvola-win.exe the way the app does (stdin, stdout and stderr on pipes) and checks what
// it answers, which files it leaves and how it exits, also when the app's side misbehaves: stdin
// closed early or in the middle of a packet, stdout closed, broken packets, missing or unreadable
// files. Media Foundation does real work here (H.264 and AAC encoding, AAC decoding), so this
// needs a real Windows; the inputs are made by the tests themselves (synthetic frames and tones).
// Every wait has a time limit: a helper that hangs fails its test and is terminated.
#include "../win-api.h"
#include "win-test-api.h"
#include "test.h"

static const WCHAR *helper;
static WCHAR temp_dir[300];

// ─── small string helpers (no C runtime) ─────────────────────────────────────

static int wlen(const WCHAR *s) { int n = 0; while (s[n]) n++; return n; }

static void wcat(WCHAR *dst, int cap, const WCHAR *src) {
    int n = wlen(dst);
    while (*src && n < cap - 1) dst[n++] = *src++;
    dst[n] = 0;
}

static void wcat_ascii(WCHAR *dst, int cap, const char *src) {
    int n = wlen(dst);
    while (*src && n < cap - 1) dst[n++] = (WCHAR)(unsigned char)*src++;
    dst[n] = 0;
}

static void wcat_uint(WCHAR *dst, int cap, unsigned long long v) {
    char t[24]; int n = 0;
    do { t[n++] = (char)('0' + v % 10); v /= 10; } while (v);
    char s[24]; int k = 0;
    while (n) s[k++] = t[--n];
    s[k] = 0;
    wcat_ascii(dst, cap, s);
}

/// A file name in the temp folder, unique to this run.
static void temp_file(WCHAR *out, int cap, const char *name) {
    out[0] = 0;
    wcat(out, cap, temp_dir);
    wcat_ascii(out, cap, "zeyvola-win-test-");
    wcat_uint(out, cap, GetCurrentProcessId());
    wcat_ascii(out, cap, "-");
    wcat_ascii(out, cap, name);
}

static int contains(const char *s, const char *part) {
    for (; *s; s++) {
        int i = 0;
        while (part[i] && s[i] == part[i]) i++;
        if (!part[i]) return 1;
    }
    return !*part;
}

/// The integer after `"key":` in a JSON line, or -1.
static long long json_int(const char *line, const char *key) {
    char pat[64]; int n = 0;
    pat[n++] = '"';
    for (int i = 0; key[i] && n < 60; i++) pat[n++] = key[i];
    pat[n++] = '"'; pat[n++] = ':'; pat[n] = 0;
    for (const char *s = line; *s; s++) {
        int i = 0;
        while (pat[i] && s[i] == pat[i]) i++;
        if (pat[i]) continue;
        long long v = 0;
        const char *d = s + i;
        if (*d < '0' || *d > '9') return -1;
        while (*d >= '0' && *d <= '9') v = v * 10 + (*d++ - '0');
        return v;
    }
    return -1;
}

static int file_exists(const WCHAR *path) { return GetFileAttributesW(path) != INVALID_FILE_ATTRIBUTES; }

/// The first `n` bytes of a file and its size; -1 if it cannot be opened.
static LONGLONG read_head(const WCHAR *path, BYTE *head, DWORD n) {
    HANDLE f = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (f == INVALID_HANDLE_VALUE) return -1;
    LONGLONG size = -1;
    DWORD got = 0;
    if (!GetFileSizeEx(f, &size) || !ReadFile(f, head, n, &got, NULL) || got != n) size = -1;
    CloseHandle(f);
    return size;
}

static void write_text_file(const WCHAR *path, const char *text) {
    HANDLE f = CreateFileW(path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (f == INVALID_HANDLE_VALUE) return;
    DWORD done;
    WriteFile(f, text, (DWORD)test_len(text), &done, NULL);
    CloseHandle(f);
}

// ─── the helper as a child process ───────────────────────────────────────────

typedef struct {
    HANDLE proc, in, out;
    char buf[4096];
    int len;
    char line[1024];
} Child;

/// Starts the helper with `args` (each one quoted). Its stdin and stdout are pipes held only by
/// this process, so closing our end is exactly what the app's exit does to the helper.
static int start(Child *c, const char *const *args, int count) {
    static WCHAR cmd[4096];
    cmd[0] = 0;
    wcat_ascii(cmd, 4096, "\"");
    wcat(cmd, 4096, helper);
    wcat_ascii(cmd, 4096, "\"");
    for (int i = 0; i < count; i++) {
        wcat_ascii(cmd, 4096, " \"");
        if (args[i][0] == '@') {  // "@name": a file in the temp folder
            WCHAR path[400];
            temp_file(path, 400, args[i] + 1);
            wcat(cmd, 4096, path);
        } else {
            wcat_ascii(cmd, 4096, args[i]);
        }
        wcat_ascii(cmd, 4096, "\"");
    }
    SECURITY_ATTRIBUTES sa = { sizeof sa, NULL, TRUE };
    HANDLE in_read, in_write, out_read, out_write;
    if (!CreatePipe(&in_read, &in_write, &sa, 0)) return 0;
    if (!CreatePipe(&out_read, &out_write, &sa, 0)) return 0;
    // Our ends stay here: the helper must not inherit them, or it would keep its own stdin open.
    SetHandleInformation(in_write, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(out_read, HANDLE_FLAG_INHERIT, 0);
    STARTUPINFOW si = { 0 };
    si.cb = sizeof si;
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = in_read;
    si.hStdOutput = out_write;
    si.hStdError = out_write;
    PROCESS_INFORMATION pi = { 0 };
    BOOL ok = CreateProcessW(NULL, cmd, NULL, NULL, TRUE, 0, NULL, NULL, &si, &pi);
    CloseHandle(in_read);
    CloseHandle(out_write);
    if (!ok) { CloseHandle(in_write); CloseHandle(out_read); return 0; }
    CloseHandle(pi.hThread);
    c->proc = pi.hProcess;
    c->in = in_write;
    c->out = out_read;
    c->len = 0;
    return 1;
}

static int child_write(Child *c, const void *data, DWORD n) {
    const char *p = data;
    while (n > 0) {
        DWORD done = 0;
        if (!WriteFile(c->in, p, n, &done, NULL) || done == 0) return 0;
        p += done; n -= done;
    }
    return 1;
}

static void close_stdin(Child *c) { if (c->in) { CloseHandle(c->in); c->in = NULL; } }
static void close_stdout(Child *c) { if (c->out) { CloseHandle(c->out); c->out = NULL; } }

/// Next stdout line into c->line (without its newline); 0 on time-out or when stdout ended.
static int read_line(Child *c, DWORD timeout_ms) {
    ULONGLONG until = GetTickCount64() + timeout_ms;
    for (;;) {
        for (int i = 0; i < c->len; i++) {
            if (c->buf[i] != '\n') continue;
            int n = i < (int)sizeof c->line - 1 ? i : (int)sizeof c->line - 1;
            for (int k = 0; k < n; k++) c->line[k] = c->buf[k];
            if (n > 0 && c->line[n - 1] == '\r') n--;
            c->line[n] = 0;
            for (int k = i + 1; k < c->len; k++) c->buf[k - i - 1] = c->buf[k];
            c->len -= i + 1;
            return 1;
        }
        if (!c->out) return 0;
        DWORD avail = 0;
        if (!PeekNamedPipe(c->out, NULL, 0, NULL, &avail, NULL)) return 0;  // helper gone, nothing left
        if (avail > 0 && c->len < (int)sizeof c->buf) {
            DWORD room = (DWORD)sizeof c->buf - (DWORD)c->len, got = 0;
            if (!ReadFile(c->out, c->buf + c->len, avail < room ? avail : room, &got, NULL)) return 0;
            c->len += (int)got;
            continue;
        }
        if (GetTickCount64() > until) return 0;
        Sleep(5);
    }
}

/// The helper's exit code, or -1 if it is still running after `timeout_ms` (it is then terminated).
static long long finish(Child *c, DWORD timeout_ms) {
    long long code = -1;
    if (WaitForSingleObject(c->proc, timeout_ms) == WAIT_OBJECT_0) {
        DWORD e = 0;
        if (GetExitCodeProcess(c->proc, &e)) code = e;
    } else {
        TerminateProcess(c->proc, 99);
        WaitForSingleObject(c->proc, 5000);
    }
    close_stdin(c);
    close_stdout(c);
    CloseHandle(c->proc);
    return code;
}

/// Runs the helper with no stdin, returns its exit code and its first line (in *c).
static long long run_once(Child *c, const char *const *args, int count, DWORD timeout_ms) {
    c->line[0] = 0;
    if (!start(c, args, count)) return -2;
    close_stdin(c);
    if (!read_line(c, timeout_ms)) c->line[0] = 0;
    return finish(c, timeout_ms);
}

#define RUN_ONCE(c, timeout, ...) run_once((c), (const char *const[]){ __VA_ARGS__ }, (int)(sizeof (const char *[]){ __VA_ARGS__ } / sizeof(char *)), (timeout))
#define START(c, ...) start((c), (const char *const[]){ __VA_ARGS__ }, (int)(sizeof (const char *[]){ __VA_ARGS__ } / sizeof(char *)))

// ─── packets for --encode-mp4 ────────────────────────────────────────────────

#define VW 64
#define VH 64
#define VFRAME (VW * VH * 3 / 2)
#define AUDIO_10TH (48000 / 10 * 4)  // 0.1 s of 16-bit stereo

static BYTE frame_data[VFRAME];
static BYTE audio_data[AUDIO_10TH];

static void make_media(int n) {
    for (DWORD i = 0; i < VFRAME; i++) frame_data[i] = i < VW * VH ? (BYTE)((i % VW) * 4 + n * 8) : 128;
    // A 750 Hz square wave: 64 samples per period at 48 kHz.
    for (DWORD i = 0; i < AUDIO_10TH; i += 4) {
        short v = ((i / 4) % 64) < 32 ? 6000 : -6000;
        audio_data[i] = audio_data[i + 2] = (BYTE)v;
        audio_data[i + 1] = audio_data[i + 3] = (BYTE)((unsigned short)v >> 8);
    }
}

static void header(BYTE *h, DWORD kind, DWORD len, LONGLONG time, LONGLONG duration) {
    for (int i = 0; i < 4; i++) { h[i] = (BYTE)(kind >> (8 * i)); h[4 + i] = (BYTE)(len >> (8 * i)); }
    for (int i = 0; i < 8; i++) { h[8 + i] = (BYTE)((ULONGLONG)time >> (8 * i)); h[16 + i] = (BYTE)((ULONGLONG)duration >> (8 * i)); }
}

static int send_packet(Child *c, DWORD kind, DWORD len, LONGLONG time, LONGLONG duration, const BYTE *data, DWORD data_len) {
    BYTE h[24];
    header(h, kind, len, time, duration);
    return child_write(c, h, 24) && (data_len == 0 || child_write(c, data, data_len));
}

/// An MP4 of `frames` 64×64 frames at 30 fps, with 0.1 s audio packets alongside when `audio`.
/// Returns the helper's exit code; its last line in c->line.
static long long encode_file(Child *c, const char *name, int frames, int audio) {
    if (!START(c, "--encode-mp4", name, "64", "64", "30", "500000", audio ? "1" : "0")) return -2;
    if (!read_line(c, 30000) || !contains(c->line, "\"type\":\"ready\"")) return finish(c, 5000) == -1 ? -1 : -3;
    for (int i = 0; i < frames; i++) {
        make_media(i);
        send_packet(c, 1, VFRAME, (LONGLONG)i * 333333, 333333, frame_data, VFRAME);
        if (audio && i % 3 == 0) send_packet(c, 2, AUDIO_10TH, (LONGLONG)i * 333333, 1000000, audio_data, AUDIO_10TH);
    }
    send_packet(c, 3, 0, 0, 0, NULL, 0);
    close_stdin(c);
    if (!read_line(c, 30000)) c->line[0] = 0;
    return finish(c, 30000);
}

// ─── tests ───────────────────────────────────────────────────────────────────

static Child c;

static void version_and_usage(void) {
    CHECK_INT(RUN_ONCE(&c, 10000, "--version"), 0);
    CHECK_STR(c.line, "{\"type\":\"version\",\"version\":\"0.1.0\"}");
    CHECK_INT(run_once(&c, NULL, 0, 10000), 64);
    CHECK_INT(RUN_ONCE(&c, 10000, "--bogus"), 64);
    CHECK_INT(RUN_ONCE(&c, 10000, "--encode-mp4", "x.mp4", "15", "16", "30", "1", "0"), 64);
    CHECK_INT(RUN_ONCE(&c, 10000, "--input", "--window", "x"), 64);
    CHECK_INT(RUN_ONCE(&c, 10000, "--extract-audio", "only-one"), 64);
}

static void input_stops_on_a_stop_line(void) {
    CHECK(START(&c, "--input"));
    CHECK(read_line(&c, 10000));
    CHECK(contains(c.line, "{\"type\":\"ready\",\"now\":"));
    CHECK(child_write(&c, "stop\n", 5));
    CHECK_INT(finish(&c, 10000), 0);
}

static void input_exits_when_stdin_closes(void) {
    CHECK(START(&c, "--input"));
    CHECK(read_line(&c, 10000));
    CHECK(contains(c.line, "\"type\":\"ready\""));
    close_stdin(&c);  // the app quit or crashed
    CHECK_INT(finish(&c, 10000), 0);
}

static void input_survives_a_closed_stdout(void) {
    // The app's end of stdout gone first: "ready" goes nowhere, the helper must not stop or hang
    // on it, and still leave when stdin closes.
    CHECK(START(&c, "--input"));
    close_stdout(&c);
    Sleep(500);
    DWORD still = WaitForSingleObject(c.proc, 0);
    CHECK_INT(still, WAIT_TIMEOUT);
    close_stdin(&c);
    CHECK_INT(finish(&c, 10000), 0);
}

static void input_with_a_window_that_is_not_there(void) {
    CHECK(START(&c, "--input", "--window", "12345678"));
    CHECK(read_line(&c, 10000));
    CHECK(contains(c.line, "\"type\":\"ready\""));  // no window line first: the handle is no window
    CHECK(child_write(&c, "\r\nstop\r\n", 8));
    CHECK_INT(finish(&c, 10000), 0);
}

static void encode_probe_writes_and_deletes(void) {
    WCHAR path[400];
    temp_file(path, 400, "probe.mp4");
    CHECK_INT(RUN_ONCE(&c, 60000, "--encode-probe", "@probe.mp4"), 0);
    CHECK(contains(c.line, "{\"type\":\"done\",\"frames\":2,\"profile\":\""));
    CHECK(!file_exists(path));
}

static void encode_and_extract_round_trip(void) {
    WCHAR mp4[400], wav[400];
    temp_file(mp4, 400, "av.mp4");
    temp_file(wav, 400, "av.wav");
    CHECK_INT(encode_file(&c, "@av.mp4", 15, 1), 0);
    CHECK(contains(c.line, "{\"type\":\"done\",\"frames\":15,"));
    BYTE head[12];
    LONGLONG size = read_head(mp4, head, sizeof head);
    CHECK(size > 1000);
    CHECK(head[4] == 'f' && head[5] == 't' && head[6] == 'y' && head[7] == 'p');

    // Its AAC sound back through the decoder: a 16-bit PCM WAV whose sizes match the file.
    CHECK_INT(RUN_ONCE(&c, 60000, "--extract-audio", "@av.mp4", "@av.wav"), 0);
    CHECK(contains(c.line, "\"audio\":true,\"converted\":true,\"codec\":\"aac\""));
    CHECK_INT(json_int(c.line, "sampleRate"), 48000);
    CHECK_INT(json_int(c.line, "channels"), 2);
    long long ms = json_int(c.line, "durationMs");
    CHECK(ms >= 400 && ms <= 700);  // 0.5 s sent; AAC adds a little priming
    BYTE w[44];
    LONGLONG wsize = read_head(wav, w, sizeof w);
    CHECK(wsize > 44);
    CHECK(w[0] == 'R' && w[1] == 'I' && w[2] == 'F' && w[3] == 'F' && w[8] == 'W' && w[36] == 'd');
    DWORD riff = (DWORD)w[4] | (DWORD)w[5] << 8 | (DWORD)w[6] << 16 | (DWORD)w[7] << 24;
    DWORD data = (DWORD)w[40] | (DWORD)w[41] << 8 | (DWORD)w[42] << 16 | (DWORD)w[43] << 24;
    CHECK_INT(riff, wsize - 8);
    CHECK_INT(data, wsize - 44);
    CHECK_INT(data / 4 * 1000 / 48000, ms);
    DeleteFileW(mp4);
    DeleteFileW(wav);
}

static void extract_reports_what_it_cannot_do(void) {
    WCHAR mp4[400], text[400];
    temp_file(mp4, 400, "silent.mp4");
    temp_file(text, 400, "not-media.mp4");
    CHECK_INT(encode_file(&c, "@silent.mp4", 3, 0), 0);
    CHECK_INT(RUN_ONCE(&c, 30000, "--extract-audio", "@silent.mp4", "@silent.wav"), 0);
    CHECK_STR(c.line, "{\"type\":\"audio\",\"audio\":false,\"converted\":false}");

    CHECK_INT(RUN_ONCE(&c, 30000, "--extract-audio", "@missing.mp4", "@missing.wav"), 1);
    CHECK(contains(c.line, "\"error\":\"open\""));

    write_text_file(text, "this is not a video\n");
    long long code = RUN_ONCE(&c, 30000, "--extract-audio", "@not-media.mp4", "@not-media.wav");
    CHECK(code == 0 || code == 1);  // an answer and an exit, whatever Media Foundation makes of it
    CHECK(contains(c.line, "{\"type\":\"audio\""));

    // The WAV cannot be created: reported, nothing left behind.
    WCHAR av[400];
    temp_file(av, 400, "av2.mp4");
    CHECK_INT(encode_file(&c, "@av2.mp4", 6, 1), 0);
    CHECK_INT(RUN_ONCE(&c, 30000, "--extract-audio", "@av2.mp4", "Z:\\no-such-folder\\zeyvola\\out.wav"), 1);
    CHECK(contains(c.line, "\"error\":\"write\""));
    DeleteFileW(mp4);
    DeleteFileW(text);
    DeleteFileW(av);
}

/// --encode-mp4 started and ready; the caller then does something to it.
static int encoder_ready(int audio) {
    if (!START(&c, "--encode-mp4", "@cut.mp4", "64", "64", "30", "500000", audio ? "1" : "0")) return 0;
    return read_line(&c, 30000) && contains(c.line, "\"type\":\"ready\"");
}

static void encode_cancelled_when_stdin_closes(void) {
    // Between packets, inside a header, inside a frame: exit code 2 each time, at once.
    CHECK(encoder_ready(1));
    make_media(0);
    CHECK(send_packet(&c, 1, VFRAME, 0, 333333, frame_data, VFRAME));
    close_stdin(&c);
    CHECK_INT(finish(&c, 15000), 2);

    CHECK(encoder_ready(1));
    CHECK(child_write(&c, "\x01\x00\x00\x00\x00\x18", 6));
    close_stdin(&c);
    CHECK_INT(finish(&c, 15000), 2);

    CHECK(encoder_ready(1));
    BYTE h[24];
    header(h, 1, VFRAME, 0, 333333);
    CHECK(child_write(&c, h, 24));
    CHECK(child_write(&c, frame_data, VFRAME / 2));
    close_stdin(&c);
    CHECK_INT(finish(&c, 15000), 2);

    // The app gone altogether: stdout closed too.
    CHECK(encoder_ready(0));
    close_stdout(&c);
    CHECK(send_packet(&c, 1, VFRAME, 0, 333333, frame_data, VFRAME));
    close_stdin(&c);
    CHECK_INT(finish(&c, 15000), 2);
    WCHAR path[400];
    temp_file(path, 400, "cut.mp4");
    DeleteFileW(path);
}

static void encode_refuses_broken_packets(void) {
    CHECK(encoder_ready(1));
    CHECK(send_packet(&c, 1, VFRAME - 2, 0, 1, frame_data, 0));
    CHECK(read_line(&c, 15000));
    CHECK_STR(c.line, "{\"type\":\"error\",\"stage\":\"packet\",\"hr\":\"0x80070057\"}");
    CHECK_INT(finish(&c, 15000), 1);

    CHECK(encoder_ready(1));
    CHECK(send_packet(&c, 9, 0, 0, 0, NULL, 0));
    CHECK(read_line(&c, 15000));
    CHECK(contains(c.line, "\"stage\":\"packet\""));
    CHECK_INT(finish(&c, 15000), 1);

    CHECK(encoder_ready(0));  // sound into a file without sound
    CHECK(send_packet(&c, 2, AUDIO_10TH, 0, 1000000, audio_data, 0));
    CHECK(read_line(&c, 15000));
    CHECK(contains(c.line, "\"stage\":\"packet\""));
    CHECK_INT(finish(&c, 15000), 1);

    CHECK(encoder_ready(1));  // a length that would need gigabytes
    CHECK(send_packet(&c, 2, 0xFFFFFFF0u, 0, 1, NULL, 0));
    CHECK(read_line(&c, 15000));
    CHECK(contains(c.line, "\"stage\":\"packet\""));
    CHECK_INT(finish(&c, 15000), 1);
    WCHAR path[400];
    temp_file(path, 400, "cut.mp4");
    DeleteFileW(path);
}

static void encode_end_without_frames_answers(void) {
    // Nothing to finish: Media Foundation may refuse; either way one answer and a prompt exit.
    CHECK(encoder_ready(1));
    CHECK(send_packet(&c, 3, 0, 0, 0, NULL, 0));
    close_stdin(&c);
    CHECK(read_line(&c, 15000));
    CHECK(contains(c.line, "\"type\":\"done\"") || contains(c.line, "\"stage\":\"finalize\""));
    long long code = finish(&c, 15000);
    CHECK(code == 0 || code == 1);
    WCHAR path[400];
    temp_file(path, 400, "cut.mp4");
    DeleteFileW(path);
}

static int run_tests(void) {
    int argc = 0;
    WCHAR **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (!argv || argc < 2 || !file_exists(argv[1])) {
        test_print("usage: win-test.exe <path to zeyvola-win.exe>\n");
        return 2;
    }
    helper = argv[1];
    if (!GetTempPathW(sizeof temp_dir / sizeof temp_dir[0], temp_dir)) return 2;
    RUN(version_and_usage);
    RUN(input_stops_on_a_stop_line);
    RUN(input_exits_when_stdin_closes);
    RUN(input_survives_a_closed_stdout);
    RUN(input_with_a_window_that_is_not_there);
    RUN(encode_probe_writes_and_deletes);
    RUN(encode_and_extract_round_trip);
    RUN(extract_reports_what_it_cannot_do);
    RUN(encode_cancelled_when_stdin_closes);
    RUN(encode_refuses_broken_packets);
    RUN(encode_end_without_frames_answers);
    return test_summary();
}

void *memset(void *d, int v, size_t n) { unsigned char *p = d; while (n--) *p++ = (unsigned char)v; return d; }
void *memcpy(void *d, const void *s, size_t n) { unsigned char *a = d; const unsigned char *b = s; while (n--) *a++ = *b++; return d; }
void mainCRTStartup(void) { ExitProcess((UINT)run_tests()); }
