import AVFoundation
import Foundation
import HelperTesting
import Testing

// zeyvola-audio as the app runs it (import-audio.ts): arguments, the one JSON answer, exit codes
// and what is left on disk. The input files are synthetic, written here by macOS's encoders.

/// bin/zeyvola-audio from build.sh, or $ZEYVOLA_AUDIO.
private let audio: URL = {
    if let path = ProcessInfo.processInfo.environment["ZEYVOLA_AUDIO"], !path.isEmpty { return URL(fileURLWithPath: path) }
    return URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("bin/zeyvola-audio")
}()

private func run(_ arguments: [String], readsStdout: Bool = true) async throws -> (HelperProcess.Exit?, [String: Any]?) {
    try #require(FileManager.default.isExecutableFile(atPath: audio.path), "\(audio.path) missing: bash native/audio-macos/build.sh")
    let p = try HelperProcess(audio, arguments, readsStdout: readsStdout)
    let exit = await p.waitForExit(30)
    return (exit, p.objects.first)
}

@Suite struct AudioHelperTests {
    @Test func version() async throws {
        let (exit, answer) = try await run(["--version"])
        #expect(exit == .clean)
        #expect(answer?["type"] as? String == "version" && answer?["version"] as? String == "0.1.0")
    }

    @Test func usage() async throws {
        let (none, a) = try await run([])
        #expect(none == .code(64) && a?["code"] as? String == "usage")
        for args in [["--extract-audio"], ["--extract-audio", "/tmp/in.mp4"]] {
            let (exit, b) = try await run(args)
            #expect(exit == .code(2) && (b?["error"] as? String)?.hasPrefix("usage:") == true, "\(args)")
        }
    }

    @Test func aacIsConvertedToOpus() async throws {
        let dir = try TempDir()
        try #require(await writeTestSound(dir.file("phone.m4a"), seconds: 1, format: kAudioFormatMPEG4AAC))
        let (exit, a) = try await run(["--extract-audio", dir.file("phone.m4a").path, dir.file("sound.m4a").path])
        #expect(exit == .clean)
        #expect(a?["audio"] as? Bool == true && a?["converted"] as? Bool == true && a?["from"] as? String == "aac")
        #expect(abs((a?["durationMs"] as? Double ?? 0) - 1000) < 60)
        #expect(await audioFormat(dir.file("sound.m4a")) == kAudioFormatOpus)
    }

    @Test func soundTheAppPlaysIsLeftAlone() async throws {
        let dir = try TempDir()
        try #require(await writeTestSound(dir.file("opus.mp4"), seconds: 0.5, format: kAudioFormatOpus))
        let (exit, a) = try await run(["--extract-audio", dir.file("opus.mp4").path, dir.file("sound.m4a").path])
        #expect(exit == .clean && a?["converted"] as? Bool == false && a?["codec"] as? String == "opus")
        #expect(!FileManager.default.fileExists(atPath: dir.file("sound.m4a").path))
    }

    @Test func noSound() async throws {
        let dir = try TempDir()
        try #require(await writeTestVideo(dir.file("silent.mp4"), frames: 5, fps: 30))
        try Data("text".utf8).write(to: dir.file("notes.mp4"))
        for name in ["silent.mp4", "notes.mp4", "missing.mp4"] {
            let (exit, a) = try await run(["--extract-audio", dir.file(name).path, dir.file("sound.m4a").path])
            #expect(exit == .clean && a?["audio"] as? Bool == false, "\(name)")
        }
    }

    @Test func aFailedConversionLeavesNoFile() async throws {
        let dir = try TempDir()
        try #require(await writeTestSound(dir.file("phone.m4a"), seconds: 0.3, format: kAudioFormatMPEG4AAC))
        let out = dir.file("no-such-folder/sound.m4a")
        let (exit, a) = try await run(["--extract-audio", dir.file("phone.m4a").path, out.path])
        #expect(exit == .code(1) && a?["error"] != nil)
        #expect(!FileManager.default.fileExists(atPath: out.path))
    }

    /// The app went away before the answer: the conversion still finishes and the helper ends
    /// normally. It used to be killed by SIGPIPE on its answer.
    @Test func aClosedStdoutIsNotFatal() async throws {
        let dir = try TempDir()
        try #require(await writeTestSound(dir.file("phone.m4a"), seconds: 0.3, format: kAudioFormatMPEG4AAC))
        let (exit, _) = try await run(["--extract-audio", dir.file("phone.m4a").path, dir.file("sound.m4a").path], readsStdout: false)
        #expect(exit == .clean, "\(exit.map(String.init(describing:)) ?? "still running")")
        #expect(FileManager.default.fileExists(atPath: dir.file("sound.m4a").path))
    }
}
