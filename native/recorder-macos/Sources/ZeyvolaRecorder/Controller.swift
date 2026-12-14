import AppKit
import AVFoundation
import CoreGraphics
import Foundation

/// Reads commands from the Zeyvola app (one JSON object per line on stdin):
///   prepare {outDir, display|window, region?, bounds, fps, quality, camera?, mic?, systemAudio, excludePid}
///   go | start (prepare + go) | pause | resume | mark | stop | cancel
///   request-access {screen?, camera?, mic?}  (system permission dialogs only)
/// If the app goes away (stdin closes), a running recording is finished and saved first.
///
/// Every way out of the helper, in one place:
/// - stdin closes, no recording running: exit(0) at once.
/// - stdin closes during a recording, or while a "stop" is still finishing: the files are
///   finished, "stopped" is sent (if anyone still reads it), then exit(0).
/// - "cancel": devices released, nothing kept, "cancelled", exit(0) shortly after.
/// A closed stdout never ends the helper (see Output). Lines that are not a JSON object with
/// a "cmd" are ignored; an unknown command gets an error and the helper goes on.
final class Controller {
    private var session: RecordingSession?
    /// The app asked for "stop" for the current session (its answer goes out once).
    private var stopAsked = false
    private let sources: CaptureSources
    private let send: ([String: Any]) -> Void
    private let exit: (Int32) -> Void

    /// The tests pass stand-ins for the capture sources, stdout and exit().
    init(sources: CaptureSources = .system, send: @escaping ([String: Any]) -> Void = Output.send,
         exit: @escaping (Int32) -> Void = { Foundation.exit($0) }) {
        self.sources = sources
        self.send = send
        self.exit = exit
    }

    /// Reads stdin on its own thread until it closes; commands run on the main queue in order.
    func run() {
        Thread.detachNewThread { [self] in
            while let line = readLine(strippingNewline: true) {
                guard let (cmd, object) = Controller.command(line) else { continue }
                DispatchQueue.main.async { self.handle(cmd, object) }
            }
            DispatchQueue.main.async { self.parentGone() }
        }
    }

    /// The command of one stdin line, or nil for anything that is not a JSON object with a
    /// string "cmd".
    static func command(_ line: String) -> (String, [String: Any])? {
        guard let data = line.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let cmd = object["cmd"] as? String else { return nil }
        return (cmd, object)
    }

    private func error(_ code: String, _ message: String, fatal: Bool) {
        send(["type": "error", "code": code, "message": message, "fatal": fatal])
    }

    private func fail(_ e: Error, fatal: Bool) {
        if let e = e as? RecorderError { error(e.code, e.message, fatal: fatal) }
        else { error("internal", "\(e)", fatal: fatal) }
    }

    private func prepare(_ object: [String: Any], then go: Bool) {
        guard session == nil else { error("busy", "Zaten bir kayıt hazırlanıyor.", fatal: false); return }
        do {
            let s = RecordingSession(try RecordingOptions(object), sources: sources, send: send)
            session = s
            s.prepare { [self] e in
                if let e = e {
                    if session === s { session = nil }
                    fail(e, fatal: true)
                    return
                }
                var ready: [String: Any] = ["type": "ready"]
                for (k, v) in s.info { ready[k] = v }
                send(ready)
                if go {
                    do { try s.go() } catch { fail(error, fatal: true) }
                }
            }
        } catch {
            session = nil
            fail(error, fatal: true)
        }
    }

    /// One command from the app; runs on the main queue.
    func handle(_ cmd: String, _ object: [String: Any]) {
        switch cmd {
        case "prepare": prepare(object, then: false)
        case "start": prepare(object, then: true)
        case "go":
            guard let s = session else { error("no-session", "Hazırlanmış kayıt yok.", fatal: true); return }
            do { try s.go() } catch { fail(error, fatal: true) }
        case "request-access": requestAccessAll(object)
        case "pause": session?.pause()
        case "resume": session?.resume()
        case "mark": session?.mark()
        case "stop":
            guard let s = session else { error("no-session", "Kayıt yok.", fatal: true); return }
            stopAsked = true
            s.stop { [self] result in
                send(result)
                // Finished: closing stdin now simply ends the helper.
                if session === s { session = nil; stopAsked = false }
            }
        case "cancel":
            session?.teardown()
            session = nil
            send(["type": "cancelled"])
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [exit] in exit(0) }
        default:
            error("unknown-command", "Bilinmeyen komut: \(cmd)", fatal: false)
        }
    }

    /// Shows macOS's own permission dialogs for what the app asks for (nothing is captured).
    /// Screen recording takes effect after Zeyvola restarts; macOS says so in its dialog.
    private func requestAccessAll(_ object: [String: Any]) {
        var result: [String: Any] = ["type": "access"]
        if (object["screen"] as? Bool) == true {
            result["screen"] = CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() ? "granted" : "not-granted"
        }
        let group = DispatchGroup()
        let lock = NSLock()
        for (key, type) in [("camera", AVMediaType.video), ("mic", AVMediaType.audio)] where (object[key] as? Bool) == true {
            group.enter()
            requestAccess(type) { ok in
                lock.lock(); result[key] = ok ? "granted" : authorization(type); lock.unlock()
                group.leave()
            }
        }
        group.notify(queue: .main) { [self] in send(result) }
    }

    /// stdin closed: the app quit or crashed. A recording that has started (or is stopping
    /// already) is finished first, so its files stay playable; then the helper exits.
    func parentGone() {
        guard let s = session, s.started else { exit(0); return }
        let answered = stopAsked
        s.stop { [self] result in
            if !answered { send(result) }
            exit(0)
        }
    }
}
