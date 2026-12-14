import CoreGraphics
import Foundation

// The pointer helper's logic, apart from AppKit (main.swift): the lines it writes, which button
// changes count, its arguments and when it stops. Tested in ../Tests.

/// The mouse buttons known to be down. A change is reported once: the global monitor may see
/// the same press twice (an event and a later state), and only the first one counts.
struct ButtonState {
    private(set) var bits = 0

    /// Records the state of one button (1 left, 2 right, 4 other); true if it changed.
    mutating func set(_ bit: Int, down: Bool) -> Bool {
        guard (bits & bit != 0) != down else { return false }
        bits = down ? bits | bit : bits & ~bit
        return true
    }
}

/// The lines on stdout, one JSON object each (formats: main.swift). Times are seconds since the
/// Mac started; positions are global top-left points.
enum Line {
    static func button(_ bit: Int, down: Bool, at: Double, now: Double, x: Double, y: Double) -> String {
        let code = bit == 1 ? "l" : bit == 2 ? "r" : "o"
        return String(format: "{\"e\":\"%@\",\"b\":\"%@\",\"at\":%.6f,\"now\":%.6f,\"gx\":%.2f,\"gy\":%.2f}",
                      down ? "d" : "u", code, finite(at), finite(now), finite(x), finite(y))
    }

    static func scroll(dy: Double, at: Double, now: Double, x: Double, y: Double) -> String {
        String(format: "{\"e\":\"s\",\"dy\":%.3f,\"at\":%.6f,\"now\":%.6f,\"gx\":%.2f,\"gy\":%.2f}",
               finite(dy), finite(at), finite(now), finite(x), finite(y))
    }

    static func window(_ r: CGRect, at: Double, now: Double) -> String {
        String(format: "{\"type\":\"window\",\"at\":%.6f,\"now\":%.6f,\"gx\":%.2f,\"gy\":%.2f,\"w\":%.2f,\"h\":%.2f}",
               finite(at), finite(now), finite(r.minX), finite(r.minY), finite(r.width), finite(r.height))
    }

    static func ready(now: Double) -> String {
        String(format: "{\"type\":\"ready\",\"now\":%.6f}", finite(now))
    }

    static let monitorError = "{\"type\":\"error\",\"code\":\"monitor\"}"

    /// "%f" writes nan and inf, which are not JSON; such a value is written as 0.
    private static func finite(_ v: Double) -> Double { v.isFinite ? v : 0 }
}

/// The window to follow, from `--window <CGWindowID>`; nil without it or for an id that is not
/// a positive 32-bit number.
func windowArgument(_ args: [String]) -> CGWindowID? {
    guard let i = args.firstIndex(of: "--window"), i + 1 < args.count, let id = UInt32(args[i + 1]), id != 0 else { return nil }
    return CGWindowID(id)
}

/// Whether a stdin line asks the helper to stop.
func isStop(_ line: String) -> Bool {
    line.trimmingCharacters(in: .whitespaces) == "stop"
}

/// Writes one line to stdout. False when nobody reads any more (the app is gone): main.swift
/// ignores SIGPIPE, so this reports the failed write instead of the process being killed.
func writeLine(_ line: String, to handle: FileHandle = .standardOutput) -> Bool {
    (try? handle.write(contentsOf: Data((line + "\n").utf8))) != nil
}
