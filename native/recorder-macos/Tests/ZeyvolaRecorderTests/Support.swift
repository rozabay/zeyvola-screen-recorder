import AVFoundation
import CoreMedia
import CoreVideo
import Foundation
import HelperTesting
@preconcurrency @testable import ZeyvolaRecorder

// Shared by the tests: waiting with a time limit, and scripted stand-ins for the capture
// sources. Temporary folders, synthetic media and the process runner are in ../../../test-support.

/// Starts something that answers through a callback and waits for the answer, at most
/// `seconds`: nil when it never comes (the hang the test is looking for).
func answer<T>(within seconds: Double = 15, _ start: (@escaping (T) -> Void) -> Void) async -> T? {
    await withCheckedContinuation { (c: CheckedContinuation<T?, Never>) in
        let once = Once()
        DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { if once.claim() { c.resume(returning: nil) } }
        start { value in if once.claim() { c.resume(returning: value) } }
    }
}

/// FileProbe.probe and AudioExtract.extract, run off the shared task threads: both wait for a
/// Swift task with a semaphore (see offThePool).
func probe(_ url: URL) async -> [String: Any] { await offThePool { FileProbe.probe(url) } }
func extract(input: URL, output: URL) async -> [String: Any] { await offThePool { AudioExtract.extract(input: input, output: output) } }

/// The lines of a JSON-lines file, parsed.
func jsonLines(_ url: URL) -> [[String: Any]] {
    let text = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
    return text.split(separator: "\n").compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
}

/// Thread-safe list of what a session or controller sent.
final class Sent {
    private let lock = NSLock()
    private var items: [[String: Any]] = []
    func add(_ o: [String: Any]) { lock.lock(); items.append(o); lock.unlock() }
    var all: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return items }
    var types: [String] { all.map { $0["type"] as? String ?? "?" } }
    func first(_ type: String) -> [String: Any]? { all.first { $0["type"] as? String == type } }
}

// MARK: - Stand-ins for the capture sources

/// ScreenCaptureKit's part, scripted: prepare answers with `prepareError`, frames are delivered
/// by the test (on the video queue, like the real stream), stop answers unless told not to.
final class FakeScreen: ScreenCapture {
    let videoQueue = DispatchQueue(label: "test.screen")
    let audioQueue = DispatchQueue(label: "test.system-audio")
    var pixelSize = (width: 64, height: 64)
    var windowFrame: CGRect?
    var onVideo: ((CVPixelBuffer, Double) -> Void)?
    var onAudio: ((CMSampleBuffer, Double) -> Void)?
    var onInterrupted: ((Error) -> Void)?
    var prepareError: Error?
    /// false: stop never calls back, as ScreenCaptureKit sometimes does.
    var answersStop = true
    private let lock = NSLock()
    private var _stops = 0
    var stops: Int { lock.lock(); defer { lock.unlock() }; return _stops }
    private(set) var preparedWith: CaptureTarget?

    func prepare(target: CaptureTarget, fps: Int, quality: String, systemAudio: Bool, excludeOwnAudio: Bool, excludePid: pid_t?,
                 completion: @escaping (Error?) -> Void) {
        preparedWith = target
        let e = prepareError
        DispatchQueue.global().async { completion(e) }
    }

    func stop(completion: @escaping () -> Void) {
        lock.lock(); _stops += 1; lock.unlock()
        if answersStop { DispatchQueue.global().async(execute: completion) }
    }

    /// A frame captured now (host seconds), delivered the way the stream delivers it.
    func deliver(_ frame: CVPixelBuffer, host: Double = SessionClock.hostNow()) {
        videoQueue.sync { onVideo?(frame, host) }
    }
}

final class FakeCamera: CameraCapture {
    let queue = DispatchQueue(label: "test.camera")
    var deviceName = "Test Camera"
    var onFrame: ((CVPixelBuffer, Double) -> Void)?
    var prepareError: Error?
    private(set) var label: String?
    private(set) var stops = 0
    func prepare(label: String?, quality: String, completion: @escaping (Error?) -> Void) {
        self.label = label
        let e = prepareError
        DispatchQueue.global().async { completion(e) }
    }
    func stop() { stops += 1 }
    func deliver(_ frame: CVPixelBuffer, host: Double = SessionClock.hostNow()) { queue.sync { onFrame?(frame, host) } }
}

final class FakeMic: MicCapture {
    let queue = DispatchQueue(label: "test.mic")
    var deviceName = "Test Microphone"
    var level: Float = 0.25
    var onAudio: ((CMSampleBuffer, Double) -> Void)?
    var prepareError: Error?
    private(set) var stops = 0
    func prepare(label: String?, completion: @escaping (Error?) -> Void) {
        let e = prepareError
        DispatchQueue.global().async { completion(e) }
    }
    func stop() { stops += 1 }
    func deliver(_ sample: CMSampleBuffer, host: Double = SessionClock.hostNow()) { queue.sync { onAudio?(sample, host) } }
}

/// One set of stand-ins, and the CaptureSources that hands them out.
final class FakeDevices {
    let screen = FakeScreen()
    let camera = FakeCamera()
    let mic = FakeMic()
    var sources: CaptureSources {
        CaptureSources(screen: { self.screen }, camera: { self.camera }, mic: { self.mic })
    }
}

/// A "prepare" command for a display recording into `dir`.
func prepareCommand(_ dir: URL, extra: [String: Any] = [:]) -> [String: Any] {
    var cmd: [String: Any] = [
        "cmd": "prepare", "outDir": dir.path, "display": 1, "fps": 30, "quality": "standard",
        "bounds": ["x": 0.0, "y": 0.0, "w": 640.0, "h": 400.0],
    ]
    for (k, v) in extra { cmd[k] = v }
    return cmd
}
