import AVFoundation
import Foundation

// The few pieces of the recording helper that AudioExtract.swift uses.

enum Output {
    /// One JSON line on stdout. A closed stdout (the app is gone) is ignored: main.swift ignores
    /// SIGPIPE, and the throwing write reports the failure instead of raising an exception.
    static func send(_ object: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(object),
              var data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return }
        data.append(0x0A)
        try? FileHandle.standardOutput.write(contentsOf: data)
    }
}

struct RecorderError: Error, CustomStringConvertible {
    let code: String
    let message: String
    init(_ code: String, _ message: String) {
        self.code = code
        self.message = message
    }
    var description: String { "\(code): \(message)" }
}

/// Audio output settings: Opus, or 16-bit PCM where this macOS cannot write Opus.
enum TrackWriter {
    static func opusSettings(sampleRate: Double, channels: Int, bitrate: Int) -> [String: Any] {
        [AVFormatIDKey: kAudioFormatOpus, AVSampleRateKey: sampleRate, AVNumberOfChannelsKey: channels, AVEncoderBitRateKey: bitrate]
    }

    static func pcmSettings(sampleRate: Double, channels: Int) -> [String: Any] {
        [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: sampleRate, AVNumberOfChannelsKey: channels,
         AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false]
    }
}
