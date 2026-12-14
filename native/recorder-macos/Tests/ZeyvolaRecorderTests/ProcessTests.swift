import AVFoundation
import Foundation
import HelperTesting
import Testing
@preconcurrency @testable import ZeyvolaRecorder

// The built helper, started through pipes like the app starts it: command-line modes, the
// command loop without a recording, and how it ends when the app closes stdin or stops
// reading stdout. Nothing here records (no permission is asked).
//
// The program is SwiftPM's build of the helper (`swift test` builds it), or $ZEYVOLA_RECORDER,
// for example the universal binary from build.sh.

private final class Anchor {}
private let recorder = helperProgram("zeyvola-recorder", variable: "ZEYVOLA_RECORDER", anchor: Anchor.self)

@Suite struct RecorderProcessTests {
    @Test func printsItsVersion() async throws {
        let p = try HelperProcess(recorder, ["--version"])
        #expect(await p.waitForExit() == .clean)
        #expect(p.lines == [version])
    }

    @Test func endsWhenStdinCloses() async throws {
        let p = try HelperProcess(recorder)
        let hello = await p.waitFor(type: "hello")
        #expect(hello?["version"] as? String == version)
        p.closeStdin()
        #expect(await p.waitForExit(5) == .clean)
    }

    @Test func answersCommandsWithoutARecording() async throws {
        let p = try HelperProcess(recorder)
        #expect(await p.waitFor(type: "hello") != nil)
        for line in ["not json", "[1,2]", #"{"nocmd":1}"#, #"{"cmd":5}"#, "",
                     #"{"cmd":"pause"}"#, #"{"cmd":"resume"}"#, #"{"cmd":"mark"}"#,
                     #"{"cmd":"go"}"#, #"{"cmd":"stop"}"#, #"{"cmd":"bogus"}"#,
                     #"{"cmd":"prepare"}"#, #"{"cmd":"prepare","outDir":"/tmp/zeyvola-test-unused"}"#,
                     #"{"cmd":"pad","x":""# + String(repeating: "a", count: 1 << 20) + #""}"#] {
            p.send(line)
        }
        _ = await p.waitForObject { $0["message"] as? String == "Bilinmeyen komut: pad" }
        p.closeStdin()
        #expect(await p.waitForExit(5) == .clean)
        let answers = p.objects.dropFirst().map { "\($0["type"] ?? "-") \($0["code"] ?? "-")" }
        #expect(answers == ["error no-session", "error no-session", "error unknown-command",
                            "error bad-command", "error bad-command", "error unknown-command"])
    }

    /// The app stops reading (it crashed, or closed the pipe) while the helper still has
    /// something to say. Writing used to raise SIGPIPE and kill the helper on the spot, in
    /// the middle of a recording that it should have been finishing.
    @Test func aClosedStdoutDoesNotKillIt() async throws {
        let p = try HelperProcess(recorder)
        #expect(await p.waitFor(type: "hello") != nil)
        p.closeStdout()
        for _ in 0..<3 { p.send(#"{"cmd":"bogus"}"#) }
        let alive = await p.stillRunning(after: 0.5)
        p.closeStdin()
        let exit = await p.waitForExit(5)
        #expect(alive, "still running after writing to a closed pipe")
        #expect(exit == .clean, "\(exit.map(String.init(describing:)) ?? "still running")")
    }

    @Test func cancelWithoutARecordingEnds() async throws {
        let p = try HelperProcess(recorder)
        p.send(#"{"cmd":"cancel"}"#)
        #expect(await p.waitFor(type: "cancelled") != nil)
        #expect(await p.waitForExit(5) == .clean)
    }

    @Test func probeFiles() async throws {
        let dir = try TempDir()
        try #require(await writeTestVideo(dir.file("screen.mp4"), frames: 15, fps: 30))
        try Data("x".utf8).write(to: dir.file("session.jsonl"))
        let p = try HelperProcess(recorder, ["--probe-files", dir.url.path])
        #expect(await p.waitForExit() == .clean)
        let files = p.objects.first?["files"] as? [[String: Any]]
        #expect(files?.count == 1 && files?.first?["name"] as? String == "screen.mp4" && files?.first?["samples"] as? Int == 15)

        let missing = try HelperProcess(recorder, ["--probe-files", dir.file("nope").path])
        #expect(await missing.waitForExit() == .code(1))
        #expect(missing.objects.first?["error"] != nil)
    }

    @Test(arguments: [["--probe-files"], ["--extract-audio"], ["--extract-audio", "/tmp/in.mp4"]])
    func usageErrors(arguments: [String]) async throws {
        let p = try HelperProcess(recorder, arguments)
        #expect(await p.waitForExit() == .code(2))
        #expect((p.objects.first?["error"] as? String)?.hasPrefix("usage:") == true)
    }

    @Test func extractsSoundFromTheCommandLine() async throws {
        let dir = try TempDir()
        try #require(await writeTestSound(dir.file("in.m4a"), seconds: 0.5, format: kAudioFormatMPEG4AAC))
        let p = try HelperProcess(recorder, ["--extract-audio", dir.file("in.m4a").path, dir.file("out.m4a").path])
        #expect(await p.waitForExit() == .clean)
        #expect(p.objects.first?["converted"] as? Bool == true)
        #expect(FileManager.default.fileExists(atPath: dir.file("out.m4a").path))
    }
}
