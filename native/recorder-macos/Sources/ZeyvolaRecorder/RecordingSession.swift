import AppKit
import CoreMedia
import Foundation

/// What the app asked for in "prepare" / "start". Parsing only: nothing is opened here.
struct RecordingOptions {
    let outDir: URL
    let target: CaptureTarget
    /// The recorded area in global top-left points (display bounds, or the region on it).
    let bounds: CGRect
    /// 30 or 60; anything else is 30.
    let fps: Int
    let quality: String
    let systemAudio: Bool
    let excludeOwnAudio: Bool
    let excludePid: pid_t?
    /// nil: no camera. The label is the device name the user picked in the app, if any.
    let camera: Device?
    let mic: Device?
    /// The app's description of the recording, kept in the session log for recovery.
    let meta: [String: Any]?

    struct Device { let label: String? }

    init(_ cmd: [String: Any]) throws {
        guard let dir = cmd["outDir"] as? String, !dir.isEmpty else { throw RecorderError("bad-command", "outDir eksik") }
        outDir = URL(fileURLWithPath: dir, isDirectory: true)
        let rect = { (v: Any?) -> CGRect? in
            guard let d = v as? [String: Any], let x = d["x"] as? Double, let y = d["y"] as? Double,
                  let w = d["w"] as? Double, let h = d["h"] as? Double, w > 0, h > 0 else { return nil }
            return CGRect(x: x, y: y, width: w, height: h)
        }
        if let w = cmd["window"] as? NSNumber {
            target = CaptureTarget(kind: .window, displayID: nil, windowID: CGWindowID(w.uint32Value), region: nil)
        } else if let d = cmd["display"] as? NSNumber {
            target = CaptureTarget(kind: .display, displayID: CGDirectDisplayID(d.uint32Value), windowID: nil, region: rect(cmd["region"]))
        } else {
            throw RecorderError("bad-command", "Ekran veya pencere seçilmedi")
        }
        bounds = rect(cmd["bounds"]) ?? .zero
        fps = (cmd["fps"] as? Int) == 60 ? 60 : 30
        quality = (cmd["quality"] as? String) ?? "high"
        systemAudio = (cmd["systemAudio"] as? Bool) ?? false
        excludeOwnAudio = (cmd["excludeOwnAudio"] as? Bool) ?? true
        excludePid = (cmd["excludePid"] as? NSNumber).map { pid_t($0.int32Value) }
        camera = (cmd["camera"] as? [String: Any]).map { Device(label: $0["label"] as? String) }
        mic = (cmd["mic"] as? [String: Any]).map { Device(label: $0["label"] as? String) }
        meta = (cmd["meta"] as? [String: Any]).flatMap { JSONSerialization.isValidJSONObject($0) ? $0 : nil }
    }
}

/// One recording, started by the user from the Zeyvola app. Sources open and warm up during
/// the countdown ("prepare"); "go" starts the shared clock, after which every source writes
/// its own file. Stopping (or losing the app) always finishes the files so they stay playable.
/// Everything needed to rebuild the recording after a crash goes into the session log as it
/// happens (see SessionLog).
final class RecordingSession {
    private let clock = SessionClock()
    private let options: RecordingOptions
    private var outDir: URL { options.outDir }
    private var fps: Int { options.fps }
    private var quality: String { options.quality }
    private let log: SessionLog
    private let sources: CaptureSources
    private let send: ([String: Any]) -> Void

    private let screen: ScreenCapture
    private var camera: CameraCapture?
    private var mic: MicCapture?
    private var writers: [TrackWriter] = []
    private var input: InputRecorder?
    private var markers: [Int64] = []
    private var statusTimer: Timer?
    /// Latest screen frame from the warm-up, used as the first frame when the screen is still
    /// at "go" (ScreenCaptureKit only delivers new frames when something on screen changes).
    private final class FrameBox { var frame: CVPixelBuffer? }
    private let warmup = FrameBox()
    private(set) var started = false
    /// Set by stop and teardown: from then on nothing new is recorded.
    private var stopping = false
    /// Everyone waiting for the end of the running stop (the app's "stop", the app going away).
    private var stopWaiters: [([String: Any]) -> Void]?
    /// The answer of a finished stop; a later stop gets it again at once.
    private var stopResult: [String: Any]?
    /// How long stop waits for ScreenCaptureKit to confirm before finishing the files anyway.
    var screenStopTimeout: Double = 5

    /// `send` is where "started", "status" and "interrupted" go (stdout, or a test's list).
    init(_ options: RecordingOptions, sources: CaptureSources = .system, send: @escaping ([String: Any]) -> Void = Output.send) {
        self.options = options
        self.sources = sources
        self.send = send
        screen = sources.screen()
        log = SessionLog(directory: options.outDir)
    }

    func prepare(completion: @escaping (Error?) -> Void) {
        do {
            try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
        } catch {
            completion(RecorderError("out-dir", "Kayıt klasörü oluşturulamadı: \(error.localizedDescription)"))
            return
        }
        let group = DispatchGroup()
        let lock = NSLock()
        var firstError: Error?
        let done: (Error?) -> Void = { e in
            if let e = e { lock.lock(); if firstError == nil { firstError = e }; lock.unlock() }
            group.leave()
        }
        group.enter()
        screen.prepare(target: options.target, fps: fps, quality: quality, systemAudio: options.systemAudio,
                       excludeOwnAudio: options.excludeOwnAudio, excludePid: options.excludePid, completion: done)
        if let wanted = options.camera {
            let c = sources.camera()
            camera = c
            group.enter()
            c.prepare(label: wanted.label, quality: quality, completion: done)
        }
        if let wanted = options.mic {
            let m = sources.mic()
            mic = m
            group.enter()
            m.prepare(label: wanted.label, completion: done)
        }
        group.notify(queue: .main) { [self] in
            if let e = firstError {
                teardown()
                completion(e)
                return
            }
            wire()
            completion(nil)
        }
    }

    /// Facts about the opened sources, sent with "ready".
    var info: [String: Any] {
        var i: [String: Any] = ["screenWidth": screen.pixelSize.width, "screenHeight": screen.pixelSize.height]
        if let c = camera { i["camera"] = c.deviceName }
        if let m = mic { i["mic"] = m.deviceName }
        return i
    }

    private func wire() {
        let clock = self.clock
        let log = self.log
        let sw = TrackWriter(source: "screen", fileName: "screen.mp4", mime: "video/mp4", directory: outDir,
                             kind: .video(fps: fps, quality: quality), queue: screen.videoQueue, log: log)
        writers.append(sw)
        let warmup = self.warmup
        screen.onVideo = { pixelBuffer, host in
            guard let t = clock.sessionSeconds(host: host) else {
                if !clock.isStarted { warmup.frame = pixelBuffer }
                return
            }
            warmup.frame = nil
            sw.appendVideo(pixelBuffer, at: t)
        }
        if options.systemAudio {
            let aw = TrackWriter(source: "system", fileName: "system.m4a", mime: "audio/mp4", directory: outDir,
                                 kind: .audio(sampleRate: 48_000, channels: 2, bitrate: 160_000), queue: screen.audioQueue, log: log)
            writers.append(aw)
            screen.onAudio = { sample, host in
                guard let t = clock.sessionSeconds(host: host) else { return }
                aw.appendAudio(sample, at: t)
            }
        }
        screen.onInterrupted = { [weak self] error in
            DispatchQueue.main.async { self?.interrupted(error) }
        }
        if let c = camera {
            let cw = TrackWriter(source: "camera", fileName: "camera.mp4", mime: "video/mp4", directory: outDir,
                                 kind: .video(fps: 30, quality: quality), queue: c.queue, log: log)
            writers.append(cw)
            c.onFrame = { pixelBuffer, host in
                guard let t = clock.sessionSeconds(host: host) else { return }
                cw.appendVideo(pixelBuffer, at: t)
            }
        }
        if let m = mic {
            let mw = TrackWriter(source: "mic", fileName: "mic.m4a", mime: "audio/mp4", directory: outDir,
                                 kind: .audio(sampleRate: 48_000, channels: 1, bitrate: 128_000), queue: m.queue, log: log)
            writers.append(mw)
            m.onAudio = { sample, host in
                guard let t = clock.sessionSeconds(host: host) else { return }
                mw.appendAudio(sample, at: t)
            }
        }
    }

    func go() throws {
        guard !started else { return }
        let area = options.target.kind == .window ? (screen.windowFrame ?? options.bounds) : options.bounds
        let recorder = try InputRecorder(clock: clock, file: outDir.appendingPathComponent("cursor.jsonl"), bounds: area, windowID: options.target.windowID)
        // Written before the clock starts, so it precedes every track line.
        var header: [String: Any] = [
            "e": "session", "v": 1, "startedAtMs": Date().timeIntervalSince1970 * 1000,
            "pid": Int(ProcessInfo.processInfo.processIdentifier), "helper": "zeyvola-recorder", "version": version,
            "platform": "macos", "fps": fps, "cursor": "cursor.jsonl",
        ]
        if let meta = options.meta { header["meta"] = meta }
        try log.begin(header)
        clock.start()
        recorder.start()
        if let sw = writers.first(where: { $0.source == "screen" }) {
            let warmup = self.warmup
            screen.videoQueue.async {
                if sw.appended == 0, let frame = warmup.frame { sw.appendVideo(frame, at: 0) }
                warmup.frame = nil
            }
        }
        input = recorder
        started = true
        let t = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in self?.sendStatus() }
        RunLoop.main.add(t, forMode: .common)
        statusTimer = t
        send(["type": "started", "startedAtMs": Date().timeIntervalSince1970 * 1000])
    }

    private func sendStatus() {
        let dropped = writers.reduce(0) { $0 + $1.dropped }
        send(["type": "status", "elapsedMs": clock.elapsed() * 1000, "micLevel": Double(mic?.level ?? 0), "dropped": dropped])
    }

    func pause() {
        clock.pause()
        if started { log.write(["e": "pause", "t": SessionClock.ticks(clock.elapsed()), "atMs": Date().timeIntervalSince1970 * 1000]) }
    }

    func resume() {
        clock.resume()
        if started { log.write(["e": "resume", "t": SessionClock.ticks(clock.elapsed()), "atMs": Date().timeIntervalSince1970 * 1000]) }
    }

    func mark() {
        // Not once stopping: the cursor file is closed by then.
        guard started, !stopping else { return }
        let s = clock.elapsed()
        markers.append(SessionClock.ticks(s))
        input?.marker(at: s)
        log.write(["e": "mark", "t": SessionClock.ticks(s)])
    }

    /// The screen stream stopped by itself (permission withdrawn, display removed, …).
    /// The app is told and stops the recording, which keeps everything captured so far.
    private func interrupted(_ error: Error) {
        guard !stopping else { return }
        send(["type": "interrupted", "code": "screen-stopped", "message": "Ekran kaydı sistem tarafından durduruldu: \(error.localizedDescription)"])
    }

    /// Finishes every file and answers with "stopped". Several callers may ask (the app's "stop",
    /// then the app going away before the answer): each gets the same answer once the files are
    /// closed, and a stop after that gets it at once. After teardown it answers "cancelled".
    func stop(completion: @escaping ([String: Any]) -> Void) {
        if let result = stopResult { completion(result); return }
        if stopWaiters != nil { stopWaiters?.append(completion); return }
        guard !stopping else { completion(["type": "cancelled"]); return }
        stopping = true
        stopWaiters = [completion]
        let end = clock.elapsed()
        clock.stop()
        statusTimer?.invalidate()
        input?.stop()
        camera?.stop()
        mic?.stop()
        // The clock is stopped, so frames that still arrive are not written; if ScreenCaptureKit
        // never confirms, the files are finished anyway instead of the helper hanging here.
        withDeadline(screenStopTimeout, { done in screen.stop(completion: done) }) { [self] timedOut in
            if timedOut { Output.log("screen: stop not confirmed after \(screenStopTimeout) s; finishing the files") }
            finishFiles(end: end)
        }
    }

    private func finishFiles(end: Double) {
        let group = DispatchGroup()
        let lock = NSLock()
        var files: [[String: Any]] = []
        for w in writers {
            group.enter()
            w.queue.async {
                w.finish(end: end) { info in
                    if let info = info { lock.lock(); files.append(info); lock.unlock() }
                    group.leave()
                }
            }
        }
        group.notify(queue: .main) { [self] in
            log.write(["e": "end", "durationMs": end * 1000])
            log.close()
            let result: [String: Any] = [
                "type": "stopped",
                "durationMs": end * 1000,
                "files": files,
                "cursor": input != nil ? "cursor.jsonl" : NSNull(),
                "markers": markers,
                "hasClicks": input != nil,
                "clicks": input?.clicks ?? 0,
                "cursorSamples": input?.samples ?? 0,
            ]
            stopResult = result
            let waiting = stopWaiters ?? []
            stopWaiters = nil
            for w in waiting { w(result) }
        }
    }

    /// Releases devices without keeping anything (failed prepare or cancel).
    func teardown() {
        if started { log.write(["e": "cancelled"]) }
        log.close()
        stopping = true
        clock.stop()
        statusTimer?.invalidate()
        input?.stop()
        camera?.stop()
        mic?.stop()
        screen.stop {}
    }
}
