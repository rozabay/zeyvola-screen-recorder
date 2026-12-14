// Zeyvola Windows helper. Four modes, all started by the Zeyvola app:
//
//   zeyvola-win.exe --input [--window <HWND>]
//     Reports mouse buttons and the wheel while a screen recording runs (automatic zoom), through
//     Windows' low-level mouse hook (WH_MOUSE_LL). The keyboard is never hooked or read. Nothing
//     is written to disk and nothing is sent over the network. With --window (a window recording,
//     the handle in decimal) it also reports where that window is, so the app can make positions
//     relative to it: its visible frame (DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS;
//     GetWindowRect if that fails), read about 30 times a second and written when it changes.
//     Nothing else about the window is read. stdout, one JSON object per line:
//       {"type":"window","at":<s>,"now":<s>,"gx":<px>,"gy":<px>,"w":<px>,"h":<px>}   (--window)
//       {"type":"ready","now":<s>}
//       {"e":"d"|"u","b":"l"|"r"|"o","at":<s>,"now":<s>,"gx":<px>,"gy":<px>}   button down / up
//       {"e":"s","dy":<notches>,"at":<s>,"now":<s>,"gx":<px>,"gy":<px>}       wheel
//     at = event time, now = time of writing; both in seconds since Windows started
//     (GetTickCount64 clock, ~16 ms steps). gx/gy are physical pixels in virtual-screen
//     coordinates (the process is per-monitor DPI aware); the app converts them to its own
//     coordinates. Exits when stdin closes or a "stop" line arrives.
//
//   zeyvola-win.exe --extract-audio <video> <out.wav>
//     Decodes the first audio track with Windows' own Media Foundation decoders (for example AAC,
//     which the app's media library does not include) and writes 16-bit PCM WAV. Answers one line:
//       {"type":"audio","audio":true|false,"converted":true|false,"codec":"aac",...,"error":"..."}
//
//   zeyvola-win.exe --encode-mp4 <out.mp4> <width> <height> <fps> <bitrate> <audio 0|1>
//     Writes an MP4 with Windows' own Media Foundation encoders through the Sink Writer: H.264 video
//     and, with audio 1, AAC sound (48 kHz stereo). The Sink Writer is created without
//     MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, so it uses Windows' software encoders ("H264 Encoder
//     MFT", "Microsoft AAC Audio Encoder MFT"); the app only comes here when no hardware H.264
//     encoder is available to it. The file name must end in .mp4 (the Sink Writer picks the
//     container from it). H.264 High profile, or Baseline if the encoder refuses High; AAC at
//     192 kbit/s. Answers {"type":"ready","profile":"high"|"baseline"} once the encoders are set up, then reads packets
//     from stdin, each a 24-byte little-endian header and its data:
//       u32 kind (1 video, 2 audio, 3 end) · u32 length · i64 time · i64 duration (100 ns units)
//       video: one NV12 frame (width × height × 3 / 2 bytes) · audio: 16-bit stereo PCM, interleaved
//     After "end" it finishes the file and answers {"type":"done","frames":<n>,"profile":…}. Any failure:
//       {"type":"error","stage":"<step>","hr":"0x…"} and exit code 1; the app deletes the file.
//     stdin closing without "end" (export cancelled, or the app gone) leaves the file unfinished
//     and exits with 2.
//
//   zeyvola-win.exe --encode-probe <out.mp4>
//     The same set-up at 320×180, two frames and 0.1 s of sound, finished and deleted: tells the
//     app before an export whether this Windows can write MP4 this way ({"type":"done"} or error).
//
// When the app goes away its pipes close: --input and --encode-mp4 see stdin end and exit, and a
// line written to a closed stdout is dropped (never an error that stops the helper).
//
// Built without any C runtime or third-party headers: win-api.h declares the Windows functions
// used, and only Windows system DLLs are linked (import definitions in imports/*.def). The parts
// that do not call Windows are in helper-core.h, where tests/ runs them on any machine.
#include "win-api.h"

// ─── tiny runtime (no CRT) ───────────────────────────────────────────────────

// The compiler may emit calls to these for struct initialisation and copies.
void *memset(void *d, int c, size_t n) { unsigned char *p = d; while (n--) *p++ = (unsigned char)c; return d; }
void *memcpy(void *d, const void *s, size_t n) { unsigned char *a = d; const unsigned char *b = s; while (n--) *a++ = *b++; return d; }

#include "helper-core.h"

static HANDLE out_handle;

/// Writes all `n` bytes; 0 as soon as the handle takes no more (closed pipe, full disk).
static int write_all(HANDLE h, const char *s, DWORD n) {
    while (n > 0) {
        DWORD done = 0;
        if (!WriteFile(h, s, n, &done, NULL) || done == 0) return 0;
        s += done; n -= done;
    }
    return 1;
}

/// Writes the line to stdout. If the app has gone (stdout closed) the line is lost; the helper
/// goes on until stdin tells it to stop.
static void emit(Line *l) {
    int n = line_end(l);
    write_all(out_handle, l->buf, (DWORD)n);
}

static double now_s(void) { return (double)GetTickCount64() / 1000.0; }

// ─── --input ─────────────────────────────────────────────────────────────────

static DWORD main_thread;
static int buttons;
static HWND window;  // --window, or NULL
static RECT last_window;

/// Hook message time is GetTickCount() (32-bit ms); widen it with the 64-bit clock.
static double event_s(DWORD t32) { return (double)widen_tick(GetTickCount64(), t32) / 1000.0; }

static void report_button(int bit, int down, const MSLLHOOKSTRUCT *m) {
    if (((buttons & bit) != 0) == (down != 0)) return;  // each change once
    buttons = down ? (buttons | bit) : (buttons & ~bit);
    Line l = { {0}, 0 };
    line_button(&l, bit, down, event_s(m->time), now_s(), m->pt.x, m->pt.y);
    emit(&l);
}

static LRESULT mouse_proc(int code, WPARAM w, LPARAM lp) {
    if (code == HC_ACTION) {
        const MSLLHOOKSTRUCT *m = (const MSLLHOOKSTRUCT *)lp;
        switch (w) {
        case WM_LBUTTONDOWN: report_button(1, 1, m); break;
        case WM_LBUTTONUP: report_button(1, 0, m); break;
        case WM_RBUTTONDOWN: report_button(2, 1, m); break;
        case WM_RBUTTONUP: report_button(2, 0, m); break;
        case WM_MBUTTONDOWN: case WM_XBUTTONDOWN: report_button(4, 1, m); break;
        case WM_MBUTTONUP: case WM_XBUTTONUP: report_button(4, 0, m); break;
        case WM_MOUSEWHEEL: {
            Line l = { {0}, 0 };
            line_wheel(&l, (short)HIWORD(m->mouseData), event_s(m->time), now_s(), m->pt.x, m->pt.y);
            emit(&l);
            break;
        }
        default: break;
        }
    }
    // Never swallow input: the event always goes on to the other applications.
    return CallNextHookEx(NULL, code, w, lp);
}

/// Writes the window's bounds when they changed. Minimized or closed windows keep their last bounds.
static void report_window(void) {
    if (!window || !IsWindow(window) || IsIconic(window)) return;
    double at = now_s();
    RECT r;
    if (FAILED(DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &r, sizeof r)) && !GetWindowRect(window, &r)) return;
    if (r.right <= r.left || r.bottom <= r.top) return;
    if (r.left == last_window.left && r.top == last_window.top && r.right == last_window.right && r.bottom == last_window.bottom) return;
    last_window = r;
    Line l = { {0}, 0 };
    line_window(&l, at, now_s(), &r);
    emit(&l);
}

static int read_handle(void *ctx, char *buf, DWORD cap, DWORD *got) { return ReadFile((HANDLE)ctx, buf, cap, got, NULL) != 0; }

/// Waits for "stop" or the end of stdin (watch_stdin: every way out ends the helper), then ends
/// the message loop.
static DWORD stdin_watch(void *arg) {
    (void)arg;
    watch_stdin(read_handle, GetStdHandle(STD_INPUT_HANDLE));
    PostThreadMessageW(main_thread, WM_QUIT, 0, 0);
    return 0;
}

static int input_fail(const char *code, DWORD win32) {
    Line l = { {0}, 0 };
    line_input_error(&l, code, win32);
    emit(&l);
    return 2;
}

/// Event based: the hook and the window timer arrive as messages; the loop ends with WM_QUIT,
/// which the stdin watcher posts when the app says "stop" or goes away.
static int run_input(HWND target) {
    // Physical pixels everywhere (Windows 10 1703+); older systems keep their default.
    HMODULE user32 = GetModuleHandleW(L"user32.dll");
    typedef BOOL (*SetCtx)(HANDLE);
    SetCtx set_ctx = user32 ? (SetCtx)(void *)GetProcAddress(user32, "SetProcessDpiAwarenessContext") : NULL;
    if (set_ctx) set_ctx((HANDLE)-4 /* DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 */);

    main_thread = GetCurrentThreadId();
    MSG msg;
    PeekMessageW(&msg, NULL, WM_USER, WM_USER, PM_NOREMOVE);  // create the message queue
    HHOOK hook = SetWindowsHookExW(WH_MOUSE_LL, mouse_proc, GetModuleHandleW(NULL), 0);
    if (!hook) return input_fail("hook", GetLastError());
    // Without the watcher nothing would end the helper once the app is gone: started before
    // "ready", and no "ready" without it.
    HANDLE t = CreateThread(NULL, 0, stdin_watch, NULL, 0, NULL);
    if (!t) {
        DWORD e = GetLastError();
        UnhookWindowsHookEx(hook);
        return input_fail("stdin-watch", e);
    }
    CloseHandle(t);
    // The window's bounds go out before "ready", so the app knows them when recording starts.
    window = target;
    report_window();
    UINT_PTR timer = window ? SetTimer(NULL, 0, 33, NULL) : 0;
    Line r = { {0}, 0 };
    line_input_ready(&r, now_s());
    emit(&r);
    while (GetMessageW(&msg, NULL, 0, 0) > 0) {
        if (msg.message == WM_TIMER && msg.hwnd == NULL) { report_window(); continue; }
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    if (timer) KillTimer(NULL, timer);
    UnhookWindowsHookEx(hook);
    return 0;
}

// ─── --extract-audio ─────────────────────────────────────────────────────────

static void answer_audio(int audio, int converted, const char *codec, const char *error, UINT32 rate, UINT32 channels, LONGLONG ms) {
    Line l = { {0}, 0 };
    line_audio(&l, audio, converted, codec, error, rate, channels, ms);
    emit(&l);
}

/// copy_pcm's decoder and file: the Source Reader's audio stream and the open WAV file.
typedef struct { IMFSourceReader *reader; DWORD stream; HANDLE file; UINT32 rate, channels; } MfPcm;

static HRESULT mf_read(void *ctx, DWORD *flags, LONGLONG *time, void **sample) {
    MfPcm *m = ctx;
    IMFSample *s = NULL;
    HRESULT hr = COM_CALL(m->reader, ReadSample, m->stream, 0, NULL, flags, time, &s);
    *sample = s;
    return hr;
}

static void mf_release(void *ctx, void *sample) {
    (void)ctx;
    IMFSample *s = sample;
    COM_CALL(s, Release);
}

static int mf_write_sample(void *ctx, void *sample, unsigned long long *len) {
    MfPcm *m = ctx;
    IMFSample *s = sample;
    IMFMediaBuffer *buf = NULL;
    int ok = 1;
    *len = 0;
    if (SUCCEEDED(COM_CALL(s, ConvertToContiguousBuffer, &buf))) {
        BYTE *data = NULL;
        DWORD n = 0;
        if (SUCCEEDED(COM_CALL(buf, Lock, &data, NULL, &n))) {
            ok = write_all(m->file, (const char *)data, n);
            if (ok) *len = n;
            COM_CALL(buf, Unlock);
        }
        COM_CALL(buf, Release);
    }
    COM_CALL(s, Release);
    return ok;
}

static int mf_write_silence(void *ctx, unsigned long long bytes) {
    MfPcm *m = ctx;
    static char zeros[4096];
    while (bytes > 0) {
        DWORD n = bytes > sizeof zeros ? (DWORD)sizeof zeros : (DWORD)bytes;
        if (!write_all(m->file, zeros, n)) return 0;
        bytes -= n;
    }
    return 1;
}

static int mf_same_format(void *ctx) {
    MfPcm *m = ctx;
    IMFMediaType *t = NULL;
    UINT32 rate = 0, channels = 0;
    if (FAILED(COM_CALL(m->reader, GetCurrentMediaType, m->stream, &t))) return 1;  // unknown: go on as before
    COM_CALL(t, GetUINT32, &MF_MT_AUDIO_SAMPLES_PER_SECOND, &rate);
    COM_CALL(t, GetUINT32, &MF_MT_AUDIO_NUM_CHANNELS, &channels);
    COM_CALL(t, Release);
    return (!rate || rate == m->rate) && (!channels || channels == m->channels);
}

static int run_extract(const WCHAR *in, const WCHAR *outPath) {
    HRESULT hr = CoInitializeEx(NULL, COINIT_MULTITHREADED);
    if (FAILED(hr)) { answer_audio(0, 0, NULL, "com", 0, 0, -1); return 1; }
    hr = MFStartup(MF_VERSION, MFSTARTUP_LITE);
    if (FAILED(hr)) { answer_audio(0, 0, NULL, "mfstartup", 0, 0, -1); return 1; }
    IMFSourceReader *reader = NULL;
    hr = MFCreateSourceReaderFromURL(in, NULL, &reader);
    if (FAILED(hr)) { answer_audio(0, 0, NULL, "open", 0, 0, -1); return 1; }
    DWORD audio_stream = (DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM;
    COM_CALL(reader, SetStreamSelection, (DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);
    hr = COM_CALL(reader, SetStreamSelection, audio_stream, TRUE);
    if (FAILED(hr)) { answer_audio(0, 0, NULL, NULL, 0, 0, -1); return 0; }  // no audio track

    const char *codec = "other";
    IMFMediaType *native = NULL;
    if (SUCCEEDED(COM_CALL(reader, GetNativeMediaType, audio_stream, 0, &native))) {
        GUID sub;
        if (SUCCEEDED(COM_CALL(native, GetGUID, &MF_MT_SUBTYPE, &sub))) codec = codec_name(&sub);
        COM_CALL(native, Release);
    }

    if (codec_plays_in_app(codec)) {
        answer_audio(1, 0, codec, NULL, 0, 0, -1);
        COM_CALL(reader, Release);
        MFShutdown();
        return 0;
    }

    IMFMediaType *want = NULL;
    hr = MFCreateMediaType(&want);
    if (SUCCEEDED(hr)) {
        COM_CALL(want, SetGUID, &MF_MT_MAJOR_TYPE, &MFMediaType_Audio);
        COM_CALL(want, SetGUID, &MF_MT_SUBTYPE, &MFAudioFormat_PCM);
        COM_CALL(want, SetUINT32, &MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
        hr = COM_CALL(reader, SetCurrentMediaType, audio_stream, NULL, want);
        COM_CALL(want, Release);
    }
    if (FAILED(hr)) { answer_audio(1, 0, codec, "no-decoder", 0, 0, -1); return 0; }
    IMFMediaType *got = NULL;
    UINT32 rate = 0, channels = 0;
    if (SUCCEEDED(COM_CALL(reader, GetCurrentMediaType, audio_stream, &got))) {
        COM_CALL(got, GetUINT32, &MF_MT_AUDIO_SAMPLES_PER_SECOND, &rate);
        COM_CALL(got, GetUINT32, &MF_MT_AUDIO_NUM_CHANNELS, &channels);
        COM_CALL(got, Release);
    }
    if (!rate || !channels) { answer_audio(1, 0, codec, "format", 0, 0, -1); return 0; }

    HANDLE f = CreateFileW(outPath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (f == INVALID_HANDLE_VALUE) { answer_audio(1, 0, codec, "write", rate, channels, -1); return 1; }
    unsigned char header[44];
    wav_header(header, rate, channels, 0);
    unsigned long long bytes = 0;
    PcmEnd end = PCM_WRITE;
    if (write_all(f, (const char *)header, 44)) {
        MfPcm m = { reader, audio_stream, f, rate, channels };
        PcmSource src = { mf_read, mf_write_sample, mf_release, mf_write_silence, mf_same_format };
        end = copy_pcm(&src, &m, rate, channels, &bytes);
    }
    if (end == PCM_DONE) {
        // Patch the sizes into the header.
        wav_header(header, rate, channels, (DWORD)bytes);
        if (SetFilePointer(f, 0, NULL, FILE_BEGIN) != 0 || !write_all(f, (const char *)header, 44)) end = PCM_WRITE;
    }
    CloseHandle(f);
    COM_CALL(reader, Release);
    MFShutdown();
    if (end != PCM_DONE) { DeleteFileW(outPath); answer_audio(1, 0, codec, pcm_error_code(end), rate, channels, -1); return 1; }
    answer_audio(1, 1, codec, NULL, rate, channels, pcm_duration_ms(bytes, rate, channels));
    return 0;
}

// ─── --encode-mp4 / --encode-probe ───────────────────────────────────────────

static int encode_fail(const char *stage, HRESULT hr) {
    Line l = { {0}, 0 };
    line_encode_error(&l, stage, hr);
    emit(&l);
    return 1;
}

typedef struct { IMFSinkWriter *writer; DWORD video, audio; int has_audio; UINT32 width, height; const char *profile; } Encoder;

static IMFMediaType *video_type(const GUID *subtype, UINT32 w, UINT32 h, UINT32 fps, UINT32 bitrate, UINT32 profile) {
    IMFMediaType *t = NULL;
    if (FAILED(MFCreateMediaType(&t))) return NULL;
    COM_CALL(t, SetGUID, &MF_MT_MAJOR_TYPE, &MFMediaType_Video);
    COM_CALL(t, SetGUID, &MF_MT_SUBTYPE, subtype);
    if (bitrate) COM_CALL(t, SetUINT32, &MF_MT_AVG_BITRATE, bitrate);
    if (profile) COM_CALL(t, SetUINT32, &MF_MT_MPEG2_PROFILE, profile);
    COM_CALL(t, SetUINT32, &MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    COM_CALL(t, SetUINT64, &MF_MT_FRAME_SIZE, ((ULONGLONG)w << 32) | h);
    COM_CALL(t, SetUINT64, &MF_MT_FRAME_RATE, ((ULONGLONG)fps << 32) | 1u);
    COM_CALL(t, SetUINT64, &MF_MT_PIXEL_ASPECT_RATIO, (1ull << 32) | 1u);
    return t;
}

// AAC encoder (Microsoft Learn, "AAC Encoder"): input 16-bit PCM at 44.1 or 48 kHz, 1, 2 or 6
// channels; output AAC with the same rate and channels, at 12000, 16000, 20000 or 24000 bytes/s.
// 24000 bytes/s (192 kbit/s) matches the app's other AAC and Opus exports.
static IMFMediaType *audio_type(const GUID *subtype) {
    IMFMediaType *t = NULL;
    if (FAILED(MFCreateMediaType(&t))) return NULL;
    COM_CALL(t, SetGUID, &MF_MT_MAJOR_TYPE, &MFMediaType_Audio);
    COM_CALL(t, SetGUID, &MF_MT_SUBTYPE, subtype);
    COM_CALL(t, SetUINT32, &MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
    COM_CALL(t, SetUINT32, &MF_MT_AUDIO_SAMPLES_PER_SECOND, ENCODE_SAMPLE_RATE);
    COM_CALL(t, SetUINT32, &MF_MT_AUDIO_NUM_CHANNELS, ENCODE_CHANNELS);
    if (IsEqualGUID(subtype, &MFAudioFormat_AAC)) COM_CALL(t, SetUINT32, &MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 24000);
    return t;
}

/// Releases the Sink Writer (and with it the output file), on every way out.
static void encoder_close(Encoder *e) {
    if (e->writer) { COM_CALL(e->writer, Release); e->writer = NULL; }
}

/// Creates the Sink Writer with its H.264 stream; 0 or the failing step's HRESULT in *hr.
static const char *open_video(Encoder *e, const WCHAR *path, UINT32 w, UINT32 h, UINT32 fps, UINT32 bitrate, UINT32 profile, HRESULT *hr) {
    *hr = MFCreateSinkWriterFromURL(path, NULL, NULL, &e->writer);
    if (FAILED(*hr)) { e->writer = NULL; return "create"; }
    IMFMediaType *out = video_type(&MFVideoFormat_H264, w, h, fps, bitrate, profile);
    if (!out) { *hr = (HRESULT)0x80004005; return "video-type"; }
    *hr = COM_CALL(e->writer, AddStream, out, &e->video);
    COM_CALL(out, Release);
    if (FAILED(*hr)) return "video-stream";
    IMFMediaType *in = video_type(&MFVideoFormat_NV12, w, h, fps, 0, 0);
    if (!in) { *hr = (HRESULT)0x80004005; return "video-type"; }
    *hr = COM_CALL(e->writer, SetInputMediaType, e->video, in, NULL);
    COM_CALL(in, Release);
    if (FAILED(*hr)) return "video-encoder";
    return NULL;
}

static int open_fail(Encoder *e, const char *stage, HRESULT hr) {
    encoder_close(e);
    return encode_fail(stage, hr);
}

/// Sets up the Sink Writer; returns 0 or reports the failing step (the writer is then released).
/// H.264 High profile first (better picture at the same bit rate); if the encoder refuses it,
/// the documented default (Baseline).
static int encoder_open(Encoder *e, const WCHAR *path, UINT32 w, UINT32 h, UINT32 fps, UINT32 bitrate, int audio) {
    HRESULT hr = CoInitializeEx(NULL, COINIT_MULTITHREADED);
    if (FAILED(hr)) return encode_fail("com", hr);
    hr = MFStartup(MF_VERSION, 0);
    if (FAILED(hr)) return encode_fail("mfstartup", hr);
    e->width = w; e->height = h; e->has_audio = audio;
    const char *stage = open_video(e, path, w, h, fps, bitrate, eAVEncH264VProfile_High, &hr);
    e->profile = "high";
    if (stage && !ascii_eq(stage, "create")) {
        encoder_close(e);
        DeleteFileW(path);
        stage = open_video(e, path, w, h, fps, bitrate, 0, &hr);
        e->profile = "baseline";
    }
    if (stage) return open_fail(e, stage, hr);
    if (audio) {
        IMFMediaType *aout = audio_type(&MFAudioFormat_AAC);
        if (!aout) return open_fail(e, "audio-type", (HRESULT)0x80004005);
        hr = COM_CALL(e->writer, AddStream, aout, &e->audio);
        COM_CALL(aout, Release);
        if (FAILED(hr)) return open_fail(e, "audio-stream", hr);
        IMFMediaType *ain = audio_type(&MFAudioFormat_PCM);
        if (!ain) return open_fail(e, "audio-type", (HRESULT)0x80004005);
        hr = COM_CALL(e->writer, SetInputMediaType, e->audio, ain, NULL);
        COM_CALL(ain, Release);
        if (FAILED(hr)) return open_fail(e, "audio-encoder", hr);
    }
    hr = COM_CALL(e->writer, BeginWriting);
    if (FAILED(hr)) return open_fail(e, "begin", hr);
    return 0;
}

/// One sample from `len` bytes; `fill` copies them into the buffer (from stdin, or test data).
typedef int (*FillFn)(BYTE *dst, DWORD len, void *ctx);

static int encoder_write(Encoder *e, int audio, DWORD len, LONGLONG time, LONGLONG duration, FillFn fill, void *ctx) {
    IMFMediaBuffer *buf = NULL;
    IMFSample *sample = NULL;
    HRESULT hr = MFCreateMemoryBuffer(len, &buf);
    if (FAILED(hr)) return encode_fail("buffer", hr);
    BYTE *data = NULL;
    hr = COM_CALL(buf, Lock, &data, NULL, NULL);
    if (FAILED(hr)) { COM_CALL(buf, Release); return encode_fail("buffer", hr); }
    int ok = fill(data, len, ctx);
    COM_CALL(buf, Unlock);
    if (!ok) { COM_CALL(buf, Release); return 2; }  // stdin closed in the middle of a packet
    COM_CALL(buf, SetCurrentLength, len);
    hr = MFCreateSample(&sample);
    if (FAILED(hr)) { COM_CALL(buf, Release); return encode_fail("sample", hr); }
    COM_CALL(sample, AddBuffer, buf);
    COM_CALL(sample, SetSampleTime, time);
    COM_CALL(sample, SetSampleDuration, duration > 0 ? duration : 1);  // never zero (AAC encoder note)
    hr = COM_CALL(e->writer, WriteSample, audio ? e->audio : e->video, sample);
    COM_CALL(sample, Release);
    COM_CALL(buf, Release);
    if (FAILED(hr)) return encode_fail(audio ? "audio-write" : "video-write", hr);
    return 0;
}

static HANDLE in_handle;

/// Reads exactly `len` bytes of stdin; 0 if it ended (or failed) first.
static int read_exact(BYTE *dst, DWORD len, void *ctx) {
    (void)ctx;
    while (len > 0) {
        DWORD got = 0;
        if (!ReadFile(in_handle, dst, len, &got, NULL) || got == 0) return 0;
        dst += got; len -= got;
    }
    return 1;
}

static int packet_read(void *ctx, BYTE *dst, DWORD len) { (void)ctx; return read_exact(dst, len, NULL); }

static int packet_encode(void *ctx, int audio, DWORD len, LONGLONG time, LONGLONG duration) {
    return encoder_write((Encoder *)ctx, audio, len, time, duration, read_exact, NULL);
}

static int run_encode(const WCHAR *path, UINT32 w, UINT32 h, UINT32 fps, UINT32 bitrate, int audio) {
    in_handle = GetStdHandle(STD_INPUT_HANDLE);
    Encoder e = { 0 };
    if (encoder_open(&e, path, w, h, fps, bitrate, audio)) return 1;
    { Line l = { {0}, 0 }; line_encode_ready(&l, e.profile); emit(&l); }
    PacketIO io = { packet_read, packet_encode };
    long long frames = 0;
    PacketsEnd end = read_packets(&io, &e, frame_bytes(w, h), audio, &frames);
    if (end != PACKETS_END) {
        // The file stays unfinished; the app deletes it.
        encoder_close(&e);
        if (end == PACKETS_CANCELLED) return 2;
        if (end == PACKETS_BAD) return encode_fail("packet", (HRESULT)0x80070057);
        return 1;  // PACKETS_FAILED: encoder_write reported it
    }
    HRESULT hr = COM_CALL(e.writer, Finalize);
    encoder_close(&e);
    MFShutdown();
    if (FAILED(hr)) return encode_fail("finalize", hr);
    Line l = { {0}, 0 };
    line_encode_done(&l, frames, e.profile);
    emit(&l);
    return 0;
}

typedef struct { int frame; UINT32 w, h; } ProbeFill;

static int probe_video(BYTE *dst, DWORD len, void *ctx) {
    ProbeFill *p = ctx;
    DWORD luma = p->w * p->h;
    for (DWORD i = 0; i < len; i++) dst[i] = i < luma ? (BYTE)(((i % p->w) + (DWORD)p->frame * 16) & 0xff) : 128;
    return 1;
}

static int probe_audio(BYTE *dst, DWORD len, void *ctx) {
    (void)ctx;
    for (DWORD i = 0; i < len; i++) dst[i] = (BYTE)((i & 64) ? 0x10 : 0xf0);
    return 1;
}

static int probe_fail(Encoder *e, const WCHAR *path) {
    encoder_close(e);  // first, or the open file could not be deleted
    DeleteFileW(path);
    return 1;
}

static int run_encode_probe(const WCHAR *path) {
    Encoder e = { 0 };
    const UINT32 w = 320, h = 180, fps = 30;
    if (encoder_open(&e, path, w, h, fps, 1000000, 1)) return probe_fail(&e, path);
    ProbeFill pf = { 0, w, h };
    for (int i = 0; i < 2; i++) {
        pf.frame = i;
        if (encoder_write(&e, 0, frame_bytes(w, h), (LONGLONG)i * 10000000 / fps, 10000000 / fps, probe_video, &pf)) return probe_fail(&e, path);
    }
    const DWORD pcm = ENCODE_SAMPLE_RATE / 10 * ENCODE_CHANNELS * 2;  // 0.1 s
    if (encoder_write(&e, 1, pcm, 0, 1000000, probe_audio, NULL)) return probe_fail(&e, path);
    HRESULT hr = COM_CALL(e.writer, Finalize);
    encoder_close(&e);
    MFShutdown();
    DeleteFileW(path);
    if (FAILED(hr)) return encode_fail("finalize", hr);
    Line l = { {0}, 0 };
    line_encode_done(&l, 2, e.profile);
    emit(&l);
    return 0;
}

// ─── entry ───────────────────────────────────────────────────────────────────

static int run(void) {
    out_handle = GetStdHandle(STD_OUTPUT_HANDLE);
    int argc = 0;
    WCHAR **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    Args a = parse_args(argc, argv);
    switch (a.cmd) {
    case CMD_INPUT: return run_input(a.window);
    case CMD_EXTRACT: return run_extract(a.in, a.out);
    case CMD_ENCODE: return run_encode(a.out, a.width, a.height, a.fps, a.bitrate, a.audio);
    case CMD_PROBE: return run_encode_probe(a.out);
    case CMD_VERSION: { Line l = { {0}, 0 }; line_version(&l); emit(&l); return 0; }
    case CMD_USAGE: break;
    }
    return EXIT_USAGE;
}

void mainCRTStartup(void) { ExitProcess((UINT)run()); }
