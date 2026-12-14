import AVFoundation
import Foundation
import HelperTesting
import Testing
@preconcurrency @testable import ZeyvolaRecorder

// A whole recording with scripted sources (FakeScreen, FakeCamera, FakeMic) in place of
// ScreenCaptureKit and AVFoundation capture: everything after the devices is the real code
// (clock, TrackWriters and their encoders, session log, cursor file, stop and its answers).
// Runs on the main actor, like the Controller that drives a session in the helper.

@MainActor
@Suite struct RecordingSessionTests {
    private func session(_ dir: TempDir, _ devices: FakeDevices, _ sent: Sent, extra: [String: Any] = [:]) throws -> RecordingSession {
        RecordingSession(try RecordingOptions(prepareCommand(dir.url, extra: extra)), sources: devices.sources, send: sent.add)
    }

    private func prepared(_ s: RecordingSession) async throws {
        let e: Error?? = await answer { s.prepare(completion: $0) }
        try #require(e != nil, "prepare answered")
        if let e = e! { throw e }
    }

    @Test func aFailingSourceReleasesTheOthers() async throws {
        let dir = try TempDir(), devices = FakeDevices(), sent = Sent()
        devices.mic.prepareError = RecorderError("mic-permission", "Mikrofon izni verilmedi.")
        let s = try session(dir, devices, sent, extra: ["camera": ["label": "Cam"], "mic": [String: Any]()])
        let e: Error?? = await answer { s.prepare(completion: $0) }
        #expect((e ?? nil) as? RecorderError != nil)
        #expect(((e ?? nil) as? RecorderError)?.code == "mic-permission")
        #expect(devices.screen.stops == 1 && devices.camera.stops == 1 && devices.mic.stops == 1, "everything opened is closed again")
        #expect(devices.camera.label == "Cam", "the device the user picked was asked for")
        #expect(!FileManager.default.fileExists(atPath: dir.file(SessionLog.fileName).path), "no session log for a recording that never started")
    }

    @Test func recordsFinishesAndLogsEverything() async throws {
        let dir = try TempDir(), devices = FakeDevices(), sent = Sent()
        let s = try session(dir, devices, sent, extra: ["camera": [String: Any](), "mic": ["label": "Test"], "meta": ["id": "rec_1"]])
        try await prepared(s)
        #expect(s.info["screenWidth"] as? Int == 64 && s.info["camera"] as? String == "Test Camera" && s.info["mic"] as? String == "Test Microphone")
        try s.go()
        #expect(s.started)
        #expect(sent.types == ["started"])
        let header = try #require(jsonLines(dir.file(SessionLog.fileName)).first)
        #expect(header["e"] as? String == "session" && header["helper"] as? String == "zeyvola-recorder" && header["version"] as? String == version)
        #expect(header["platform"] as? String == "macos" && header["fps"] as? Int == 30 && header["cursor"] as? String == "cursor.jsonl")
        #expect((header["meta"] as? [String: Any])?["id"] as? String == "rec_1")

        // About a second of screen, camera and microphone, delivered live.
        for n in 0..<30 {
            devices.screen.deliver(testFrame(UInt8(n * 8)))
            if n % 2 == 0 { devices.camera.deliver(testFrame(UInt8(255 - n))) }
            devices.mic.deliver(testTone(start: n * 1600, count: 1600))
            if n == 10 { s.mark() }
            try await Task.sleep(nanoseconds: 33_000_000)
        }
        let result = try #require(await answer { s.stop(completion: $0) })
        #expect(result["type"] as? String == "stopped")
        #expect((result["durationMs"] as? Double ?? 0) > 500)
        #expect((result["markers"] as? [Int64])?.count == 1)
        #expect(result["cursor"] as? String == "cursor.jsonl" && result["hasClicks"] as? Bool == true)
        let files = result["files"] as? [[String: Any]] ?? []
        #expect(Set(files.compactMap { $0["kind"] as? String }) == ["screen", "camera", "mic"])
        for f in files {
            #expect(f["error"] == nil, "\(f)")
            #expect((f["samples"] as? Int ?? 0) > 0, "\(f)")
            let p = await probe(dir.file(f["name"] as? String ?? "?"))
            #expect(p["error"] == nil && p["samples"] != nil, "\(p)")
        }
        #expect(await audioFormat(dir.file("mic.m4a")) == kAudioFormatOpus)

        let log = jsonLines(dir.file(SessionLog.fileName)).map { $0["e"] as? String ?? "?" }
        #expect(log.first == "session" && log.last == "end")
        #expect(log.filter { $0 == "track" }.count == 3 && log.contains("mark"))
        #expect(jsonLines(dir.file("cursor.jsonl")).contains { $0["e"] as? String == "k" }, "the marker is in the cursor file")
        #expect(devices.screen.stops == 1 && devices.camera.stops == 1 && devices.mic.stops == 1)
    }

    /// A still screen sends no frames after "go": the last warm-up frame becomes frame one.
    @Test func theWarmUpFrameStartsAStillScreen() async throws {
        let dir = try TempDir(), devices = FakeDevices(), sent = Sent()
        let s = try session(dir, devices, sent)
        try await prepared(s)
        devices.screen.deliver(testFrame(10))
        devices.screen.deliver(testFrame(20))
        try s.go()
        try await Task.sleep(nanoseconds: 300_000_000)
        let result = try #require(await answer { s.stop(completion: $0) })
        let screen = try #require((result["files"] as? [[String: Any]])?.first)
        #expect(screen["samples"] as? Int == 1 && screen["startOffsetMs"] as? Double == 0)
    }

    @Test func pausedTimeIsNotRecorded() async throws {
        let dir = try TempDir(), devices = FakeDevices(), sent = Sent()
        let s = try session(dir, devices, sent)
        try await prepared(s)
        try s.go()
        devices.screen.deliver(testFrame(1))
        s.pause()
        for _ in 0..<5 { devices.screen.deliver(testFrame(2)); try await Task.sleep(nanoseconds: 20_000_000) }
        s.resume()
        try await Task.sleep(nanoseconds: 20_000_000)
        devices.screen.deliver(testFrame(3))
        let result = try #require(await answer { s.stop(completion: $0) })
        let screen = try #require((result["files"] as? [[String: Any]])?.first)
        #expect(screen["samples"] as? Int == 2, "frames from the pause are dropped")
        let events: [String] = jsonLines(dir.file(SessionLog.fileName)).compactMap { $0["e"] as? String }
        let pauses = events.filter { $0 == "pause" || $0 == "resume" }
        #expect(pauses == ["pause", "resume"])
    }

    /// The app's "stop", then the app going away before the answer: both get it. Before, the
    /// second caller waited forever, and the helper never exited.
    @Test func everyStopGetsTheAnswer() async throws {
        let dir = try TempDir(), devices = FakeDevices(), sent = Sent()
        let s = try session(dir, devices, sent)
        try await prepared(s)
        try s.go()
        devices.screen.deliver(testFrame(1))
        var first: [String: Any]?
        s.stop { first = $0 }
        let second = await answer(within: 10) { s.stop(completion: $0) }
        #expect(first?["type"] as? String == "stopped")
        #expect(second?["type"] as? String == "stopped", "the second caller is answered too")
        let third = await answer(within: 1) { s.stop(completion: $0) }
        #expect(third?["durationMs"] as? Double == first?["durationMs"] as? Double, "a later stop gets the same answer at once")
        #expect(jsonLines(dir.file(SessionLog.fileName)).filter { $0["e"] as? String == "end" }.count == 1, "files finished once")
    }

    /// ScreenCaptureKit sometimes never confirms stopCapture. The files are finished anyway.
    @Test func stopDoesNotWaitForeverForTheScreen() async throws {
        let dir = try TempDir(), devices = FakeDevices(), sent = Sent()
        devices.screen.answersStop = false
        let s = try session(dir, devices, sent)
        s.screenStopTimeout = 0.3
        try await prepared(s)
        try s.go()
        devices.screen.deliver(testFrame(1))
        let result = await answer(within: 10) { s.stop(completion: $0) }
        #expect(result?["type"] as? String == "stopped")
        #expect((result?["files"] as? [[String: Any]])?.first?["samples"] as? Int == 1)
    }

    /// "mark" can arrive while stop is still finishing the files. The cursor file is closed by
    /// then; writing to it raised an exception that ended the helper with the files unfinished.
    @Test func aMarkWhileStoppingIsIgnored() async throws {
        let dir = try TempDir(), devices = FakeDevices(), sent = Sent()
        let s = try session(dir, devices, sent)
        try await prepared(s)
        try s.go()
        devices.screen.deliver(testFrame(1))
        s.mark()
        var result: [String: Any]?
        s.stop { result = $0 }
        s.mark()
        s.pause()
        s.resume()
        let again = await answer(within: 10) { s.stop(completion: $0) }
        #expect(again?["type"] as? String == "stopped" && result != nil)
        #expect((again?["markers"] as? [Int64])?.count == 1)
    }

    @Test func anInterruptedScreenIsReportedUntilStop() async throws {
        let dir = try TempDir(), devices = FakeDevices(), sent = Sent()
        let s = try session(dir, devices, sent)
        try await prepared(s)
        try s.go()
        devices.screen.onInterrupted?(RecorderError("x", "display removed"))
        await settle()
        #expect(sent.first("interrupted")?["code"] as? String == "screen-stopped")
        _ = await answer { s.stop(completion: $0) }
        devices.screen.onInterrupted?(RecorderError("x", "late"))
        await settle()
        #expect(sent.types.filter { $0 == "interrupted" }.count == 1)
    }

    @Test func afterTeardownStopAnswersCancelled() async throws {
        let dir = try TempDir(), devices = FakeDevices(), sent = Sent()
        let s = try session(dir, devices, sent)
        try await prepared(s)
        try s.go()
        s.teardown()
        let r = await answer(within: 2) { s.stop(completion: $0) }
        #expect(r?["type"] as? String == "cancelled")
        #expect(jsonLines(dir.file(SessionLog.fileName)).last?["e"] as? String == "cancelled")
    }

    @Test func statusIsSentWhileRecording() async throws {
        let dir = try TempDir(), devices = FakeDevices(), sent = Sent()
        let s = try session(dir, devices, sent, extra: ["mic": [String: Any]()])
        try await prepared(s)
        try s.go()
        await settle(1.2)
        _ = await answer { s.stop(completion: $0) }
        let status = sent.all.filter { $0["type"] as? String == "status" }
        #expect(status.count >= 1)
        #expect(status.first?["micLevel"] as? Double == 0.25 && status.first?["dropped"] as? Int == 0)
        let count = status.count
        await settle(0.7)
        #expect(sent.all.filter { $0["type"] as? String == "status" }.count == count, "no status after stop")
    }
}

@MainActor
@Suite struct InputRecorderTests {
    @Test func markersAfterStopAreDropped() throws {
        let dir = try TempDir()
        let clock = SessionClock()
        clock.start()
        let r = try InputRecorder(clock: clock, file: dir.file("cursor.jsonl"), bounds: CGRect(x: 0, y: 0, width: 100, height: 100), windowID: nil)
        r.marker(at: 1)
        r.stop()
        r.marker(at: 2)  // used to raise an exception (write to a closed file) and end the helper
        r.stop()         // twice is fine
        #expect(jsonLines(dir.file("cursor.jsonl")).map { $0["t"] as? Int64 } == [705_600_000])
    }

    @Test func anUnwritableFileIsAnError() {
        #expect { try InputRecorder(clock: SessionClock(), file: URL(fileURLWithPath: "/nonexistent-\(UUID())/cursor.jsonl"), bounds: .zero, windowID: nil) }
            throws: { ($0 as? RecorderError)?.code == "cursor-file" }
    }
}
