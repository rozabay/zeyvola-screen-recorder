import AVFoundation
import Foundation
import HelperTesting
import Testing
@preconcurrency @testable import ZeyvolaRecorder

// What the helper writes and reads on disk: the crash-recovery log, the track files (also cut
// short, as a crash leaves them), the probe that measures them, and the sound extraction.
// Files are synthetic, made by macOS's own encoders in a temporary folder.

@Suite struct SessionLogTests {
    @Test func linesInOrderOnlyBetweenBeginAndClose() throws {
        let dir = try TempDir()
        let log = SessionLog(directory: dir.url)
        log.write(["e": "mark", "t": 1]) // before begin: ignored
        try log.begin(["e": "session", "v": 1])
        log.write(["e": "track", "kind": "screen", "name": "screen.mp4", "startOffsetMs": 12.5])
        log.write(["e": "mark", "t": SessionClock.ticks(1)])
        log.close()
        log.write(["e": "end"]) // after close: ignored
        let text = try String(contentsOf: dir.file(SessionLog.fileName), encoding: .utf8)
        let lines = jsonLines(dir.file(SessionLog.fileName))
        #expect(lines.map { $0["e"] as? String ?? "" } == ["session", "track", "mark"])
        #expect(text.hasSuffix("\n"), "whole lines only")
        #expect(lines[1]["startOffsetMs"] as? Double == 12.5)
        #expect(lines[2]["t"] as? Int64 == 705_600_000)
    }

    /// The point of the log: what was written is on disk before the call returns, so a helper
    /// killed right after (no close, no flush) leaves every line behind.
    @Test func everyLineIsOnDiskBeforeClose() throws {
        let dir = try TempDir()
        let log = SessionLog(directory: dir.url)
        try log.begin(["e": "session", "v": 1])
        log.write(["e": "track", "kind": "mic"])
        // Read by another file handle while the log is still open, as recovery would after a crash.
        let lines = jsonLines(dir.file(SessionLog.fileName))
        #expect(lines.map { $0["e"] as? String ?? "" } == ["session", "track"])
        log.close()
    }

    @Test func aSecondBeginChangesNothing() throws {
        let dir = try TempDir()
        let log = SessionLog(directory: dir.url)
        try log.begin(["e": "session", "v": 1])
        try log.begin(["e": "session", "v": 2])
        log.close()
        try log.begin(["e": "session", "v": 3]) // closed: no new file either
        #expect(jsonLines(dir.file(SessionLog.fileName)).map { $0["v"] as? Int } == [1])
    }

    @Test func aMissingFolderIsAnError() {
        let log = SessionLog(directory: URL(fileURLWithPath: "/nonexistent-\(UUID().uuidString)"))
        #expect { try log.begin(["e": "session"]) } throws: { ($0 as? RecorderError)?.code == "session-file" }
        log.write(["e": "mark"]) // no file: nothing happens
        log.close()
    }

    @Test func aLineThatIsNotJSONIsSkipped() throws {
        let dir = try TempDir()
        let log = SessionLog(directory: dir.url)
        try log.begin(["e": "session"])
        log.write(["e": "status", "x": Double.nan])
        log.write(["e": "mark", "t": 2])
        log.close()
        #expect(jsonLines(dir.file(SessionLog.fileName)).map { $0["e"] as? String } == ["session", "mark"])
    }

    @Test func linesFromManyQueuesStayWhole() async throws {
        let dir = try TempDir()
        let log = SessionLog(directory: dir.url)
        try log.begin(["e": "session"])
        await withTaskGroup(of: Void.self) { group in
            for k in 0..<8 { group.addTask { for n in 0..<25 { log.write(["e": "mark", "q": k, "n": n]) } } }
        }
        log.close()
        let text = try String(contentsOf: dir.file(SessionLog.fileName), encoding: .utf8)
        #expect(text.split(separator: "\n").count == 201)
        #expect(jsonLines(dir.file(SessionLog.fileName)).count == 201, "every line parses")
    }
}

@Suite struct FileProbeTests {
    @Test func measuresAFinishedVideo() async throws {
        let dir = try TempDir()
        let video = dir.file("probe.mp4")
        try #require(await writeTestVideo(video, frames: 30, fps: 30), "test video written")
        let p = await probe(video)
        #expect(p["error"] == nil)
        #expect(p["kind"] as? String == "video" && p["width"] as? Int == 64 && p["height"] as? Int == 64)
        #expect(p["samples"] as? Int == 30, "every frame")
        #expect(abs((p["durationMs"] as? Double ?? 0) - 1000) < 40, "30 frames at 30 fps")
        #expect(p["firstMs"] as? Double == 0)
    }

    /// A crash leaves a fragmented file without its end, often in the middle of a fragment. The
    /// probe counts what can be read: the complete fragments, never more than was written.
    @Test func measuresAVideoCutShortByACrash() async throws {
        let dir = try TempDir()
        let crashed = dir.file("crashed.mp4")
        try #require(await writeTestVideo(dir.file("full.mp4"), frames: 90, fps: 30, crashCopy: crashed), "test video written")
        let whole = await probe(crashed)
        #expect(whole["error"] == nil, "\(whole)")
        let samples = whole["samples"] as? Int ?? 0
        #expect(samples > 0 && samples <= 90)

        // The last fragment only half on disk.
        let data = try Data(contentsOf: crashed)
        let cut = dir.file("cut.mp4")
        try data.prefix(data.count - 600).write(to: cut)
        let p = await probe(cut)
        #expect(p["error"] == nil, "\(p)")
        let left = p["samples"] as? Int ?? 0
        #expect(left > 0 && left < samples, "\(left) of \(samples)")
        #expect((p["durationMs"] as? Double ?? 0) < (whole["durationMs"] as? Double ?? 0))

        // Nothing but the header: no samples, an error instead of a length.
        try data.prefix(200).write(to: cut)
        #expect(await probe(cut)["error"] != nil)
    }

    @Test func reportsWhatItCannotRead() async throws {
        let dir = try TempDir()
        try Data("not a movie".utf8).write(to: dir.file("broken.mp4"))
        try Data().write(to: dir.file("empty.m4a"))
        #expect(await probe(dir.file("broken.mp4"))["error"] != nil)
        #expect(await probe(dir.file("empty.m4a"))["error"] != nil)
        #expect(await probe(dir.file("missing.mp4"))["error"] != nil)
        #expect(await probe(dir.file("missing.mp4"))["name"] as? String == "missing.mp4")
    }

    @Test func runListsMediaFilesOnly() async throws {
        let dir = try TempDir()
        try #require(await writeTestVideo(dir.file("screen.mp4"), frames: 3, fps: 30))
        try Data("{}".utf8).write(to: dir.file("session.jsonl"))
        try Data("x".utf8).write(to: dir.file("B.MOV"))
        let listed = await offThePool { FileProbe.run(directory: dir.url.path) }
        let missing = await offThePool { FileProbe.run(directory: dir.file("nope").path) }
        #expect(listed && !missing)
    }
}

@Suite struct TrackWriterTests {
    /// The microphone path: float PCM at 44.1 kHz in, Opus at 48 kHz out (royalty-free, and the
    /// app's Chromium decodes it without proprietary codecs).
    @Test func micBecomesOpus() async throws {
        let dir = try TempDir()
        let queue = DispatchQueue(label: "test.mic")
        let w = TrackWriter(source: "mic", fileName: "mic.m4a", mime: "audio/mp4", directory: dir.url,
                            kind: .audio(sampleRate: 48_000, channels: 1, bitrate: 128_000), queue: queue)
        let rate = 44_100.0
        let total = Int(2 * rate)
        var done = 0
        while done < total {
            let n = min(1024, total - done)
            queue.sync { w.appendAudio(testTone(start: done, count: n, rate: rate), at: 0.001 + Double(done) / rate) }
            done += n
            try await Task.sleep(nanoseconds: 1_000_000) // a live source's pace, roughly
        }
        let info: [String: Any]?? = await answer { reply in queue.async { w.finish(end: 2.001, completion: reply) } }
        let i = try #require(info ?? nil)
        #expect(i["error"] == nil)
        #expect(i["kind"] as? String == "mic" && i["sampleRate"] as? Double == 48_000 && i["channels"] as? Int == 1)
        #expect(abs((i["startOffsetMs"] as? Double ?? 0) - 1) < 0.01)
        #expect((i["samples"] as? Int ?? 0) + (i["dropped"] as? Int ?? 0) == (total + 1023) / 1024)
        let p = await probe(dir.file("mic.m4a"))
        #expect(p["error"] == nil && p["kind"] as? String == "audio")
        #expect(abs((p["durationMs"] as? Double ?? 0) - 2000) < 100)
        #expect(await audioFormat(dir.file("mic.m4a")) == kAudioFormatOpus)
    }

    /// The crash case: a screen file that was never finished (the helper died) still plays up to
    /// its last 2-second fragment. Its bytes are copied while the writer is still open.
    @Test func anUnfinishedFileKeepsItsFragments() async throws {
        let dir = try TempDir()
        let queue = DispatchQueue(label: "test.screen")
        let w = TrackWriter(source: "screen", fileName: "screen.mp4", mime: "video/mp4", directory: dir.url,
                            kind: .video(fps: 30, quality: "standard"), queue: queue)
        let frames = 30 * 7
        for n in 0..<frames {
            queue.sync { w.appendVideo(testFrame(UInt8(n % 256)), at: Double(n) / 30) }
            try await Task.sleep(nanoseconds: 3_000_000)
        }
        try await Task.sleep(nanoseconds: 500_000_000)
        let crashed = dir.file("crashed.mp4")
        try FileManager.default.copyItem(at: dir.file("screen.mp4"), to: crashed)
        let p = await probe(crashed)
        #expect(p["error"] == nil, "\(p)")
        let ms = p["durationMs"] as? Double ?? 0
        #expect(ms >= 1900 && ms < 7000, "at least the first fragment, never more than was written: \(ms)")

        let info: [String: Any]?? = await answer { reply in queue.async { w.finish(end: 7, completion: reply) } }
        let i = try #require(info ?? nil)
        #expect(i["error"] == nil && i["width"] as? Int == 64)
        let full = await probe(dir.file("screen.mp4"))
        #expect(full["samples"] as? Int == i["samples"] as? Int)
        #expect((full["durationMs"] as? Double ?? 0) > ms)
    }

    @Test func nothingWrittenMeansNoFile() async throws {
        let dir = try TempDir()
        let queue = DispatchQueue(label: "test.empty")
        let w = TrackWriter(source: "camera", fileName: "camera.mp4", mime: "video/mp4", directory: dir.url,
                            kind: .video(fps: 30, quality: "high"), queue: queue)
        let info: [String: Any]?? = await answer { reply in queue.async { w.finish(end: 3, completion: reply) } }
        #expect(info != nil, "answers")
        #expect(info! == nil, "no file to report")
        #expect(!FileManager.default.fileExists(atPath: dir.file("camera.mp4").path))
    }

    @Test func aFileThatCannotBeOpenedTakesNoSamples() async throws {
        let dir = URL(fileURLWithPath: "/nonexistent-\(UUID().uuidString)")
        let queue = DispatchQueue(label: "test.fail")
        let w = TrackWriter(source: "screen", fileName: "screen.mp4", mime: "video/mp4", directory: dir,
                            kind: .video(fps: 30, quality: "high"), queue: queue)
        queue.sync {
            w.appendVideo(testFrame(1), at: 0)
            w.appendVideo(testFrame(2), at: 0.1)
        }
        #expect(w.failure != nil && w.appended == 0)
        let info: [String: Any]?? = await answer { reply in queue.async { w.finish(end: 1, completion: reply) } }
        #expect(info! == nil)
    }

    @Test func samplesOutOfOrderAreSkipped() async throws {
        let dir = try TempDir()
        let queue = DispatchQueue(label: "test.order")
        let w = TrackWriter(source: "camera", fileName: "camera.mp4", mime: "video/mp4", directory: dir.url,
                            kind: .video(fps: 30, quality: "standard"), queue: queue)
        for t in [0.0, 0.1, 0.1, 0.05, 0.2] {
            queue.sync { w.appendVideo(testFrame(9), at: t) }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        #expect(w.appended + w.dropped <= 3)
        let info: [String: Any]?? = await answer { reply in queue.async { w.finish(end: 0.3, completion: reply) } }
        #expect((info ?? nil)?["error"] == nil)
    }
}

@Suite struct AudioExtractTests {
    @Test func aacBecomesOpusAndKeepsItsLength() async throws {
        let dir = try TempDir()
        let aac = dir.file("aac.m4a")
        try #require(await writeTestSound(aac, seconds: 1.5, format: kAudioFormatMPEG4AAC), "AAC test file written")
        let out = dir.file("aac-sound.m4a")
        let r = await extract(input: aac, output: out)
        #expect(r["error"] == nil)
        #expect(r["audio"] as? Bool == true && r["converted"] as? Bool == true && r["from"] as? String == "aac")
        #expect(r["file"] as? String == out.path)
        #expect(abs((r["durationMs"] as? Double ?? 0) - 1500) < 60)
        #expect(await audioFormat(out) == kAudioFormatOpus)

        let again = await extract(input: out, output: dir.file("x.m4a"))
        #expect(again["converted"] as? Bool == false && again["codec"] as? String == "opus", "Opus is left alone")
        #expect(!FileManager.default.fileExists(atPath: dir.file("x.m4a").path))
    }

    @Test func noSoundNoFile() async throws {
        let dir = try TempDir()
        try #require(await writeTestVideo(dir.file("silent.mp4"), frames: 10, fps: 30))
        try Data("text".utf8).write(to: dir.file("notes.mp4"))
        for name in ["silent.mp4", "notes.mp4", "missing.mp4"] {
            let r = await extract(input: dir.file(name), output: dir.file("out.m4a"))
            #expect(r["audio"] as? Bool == false && r["error"] == nil, "\(name)")
        }
        #expect(!FileManager.default.fileExists(atPath: dir.file("out.m4a").path))
    }

    /// A conversion that fails leaves no half-written file behind.
    @Test func aFailedConversionLeavesNothing() async throws {
        let dir = try TempDir()
        let aac = dir.file("aac.m4a")
        try #require(await writeTestSound(aac, seconds: 0.5, format: kAudioFormatMPEG4AAC))
        let out = dir.file("no-such-folder/sound.m4a")
        let r = await extract(input: aac, output: out)
        #expect(r["error"] != nil && r["converted"] == nil)
        #expect(!FileManager.default.fileExists(atPath: out.path))
    }
}
