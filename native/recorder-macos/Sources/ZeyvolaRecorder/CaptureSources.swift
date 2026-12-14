import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation

// What a recording needs from its sources. The real ones (ScreenSource: ScreenCaptureKit,
// CameraSource and MicSource: AVFoundation) need the user's permission and real devices; the
// tests give RecordingSession and Controller scripted stand-ins with the same contract instead.
//
// Contract shared by all three:
// - prepare calls its completion exactly once, on any queue: nil when the source runs, else the
//   error to show (permission, device missing, busy, …).
// - Samples arrive on the source's own queue (videoQueue, audioQueue, queue), stamped in host
//   seconds; RecordingSession's TrackWriters rely on that queue to keep appends in order.
// - stop may be called whether or not prepare succeeded; after it no samples follow.

protocol ScreenCapture: AnyObject {
    var videoQueue: DispatchQueue { get }
    var audioQueue: DispatchQueue { get }
    /// Size of the captured frames, known once prepare succeeded.
    var pixelSize: (width: Int, height: Int) { get }
    /// Window frame in global top-left points at start (window recording).
    var windowFrame: CGRect? { get }
    var onVideo: ((CVPixelBuffer, Double) -> Void)? { get set }
    var onAudio: ((CMSampleBuffer, Double) -> Void)? { get set }
    /// The capture ended by itself (permission withdrawn, display removed, …).
    var onInterrupted: ((Error) -> Void)? { get set }
    func prepare(target: CaptureTarget, fps: Int, quality: String, systemAudio: Bool, excludeOwnAudio: Bool, excludePid: pid_t?,
                 completion: @escaping (Error?) -> Void)
    /// Calls back once capture has stopped. ScreenCaptureKit may never answer; RecordingSession
    /// does not wait for it forever (see RecordingSession.screenStopTimeout).
    func stop(completion: @escaping () -> Void)
}

protocol CameraCapture: AnyObject {
    var queue: DispatchQueue { get }
    var deviceName: String { get }
    var onFrame: ((CVPixelBuffer, Double) -> Void)? { get set }
    func prepare(label: String?, quality: String, completion: @escaping (Error?) -> Void)
    /// Returns once no more frames will be delivered.
    func stop()
}

protocol MicCapture: AnyObject {
    var queue: DispatchQueue { get }
    var deviceName: String { get }
    /// 0…1, for the level meter in "status".
    var level: Float { get }
    var onAudio: ((CMSampleBuffer, Double) -> Void)? { get set }
    func prepare(label: String?, completion: @escaping (Error?) -> Void)
    /// Returns once no more samples will be delivered.
    func stop()
}

/// Makes the sources for one recording.
struct CaptureSources {
    var screen: () -> ScreenCapture
    var camera: () -> CameraCapture
    var mic: () -> MicCapture

    static let system = CaptureSources(screen: { ScreenSource() }, camera: { CameraSource() }, mic: { MicSource() })
}

extension ScreenSource: ScreenCapture {}
extension CameraSource: CameraCapture {}
extension MicSource: MicCapture {}

/// Starts `work` and calls `then` exactly once: when `work` reports that it is done
/// (timedOut false), or after `seconds` on `queue` if it has not by then (timedOut true).
func withDeadline(_ seconds: Double, queue: DispatchQueue = .main, _ work: (@escaping () -> Void) -> Void,
                  then: @escaping (_ timedOut: Bool) -> Void) {
    let once = Once()
    queue.asyncAfter(deadline: .now() + seconds) {
        if once.claim() { then(true) }
    }
    work {
        if once.claim() { then(false) }
    }
}
