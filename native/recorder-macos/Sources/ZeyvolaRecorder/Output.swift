import Foundation

/// One JSON object per line on stdout; the Electron main process reads these.
///
/// When the app has gone away its end of the pipe is closed. Writing then fails with EPIPE
/// (main.swift ignores SIGPIPE), and the failure is ignored here: the helper must go on
/// finishing a recording's files, which matter more than messages nobody reads any more.
enum Output {
    private static let queue = DispatchQueue(label: "zeyvola.output")

    static func send(_ object: [String: Any]) {
        guard let data = line(object) else { return }
        queue.sync { write(data, to: .standardOutput) }
    }

    /// The object as one line of JSON (sorted keys, newline at the end); nil if it is not
    /// valid JSON (a NaN, for example), in which case nothing is sent.
    static func line(_ object: [String: Any]) -> Data? {
        guard JSONSerialization.isValidJSONObject(object),
              var data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return nil }
        data.append(0x0A)
        return data
    }

    static func error(_ code: String, _ message: String, fatal: Bool) {
        send(["type": "error", "code": code, "message": message, "fatal": fatal])
    }

    /// Diagnostics go to stderr; the app keeps the last lines for error reports.
    static func log(_ message: String) {
        write(Data("\(message)\n".utf8), to: .standardError)
    }

    /// Never raises: FileHandle.write(_: Data) throws an Objective-C exception on a closed pipe
    /// or a full disk, which would end the process; the throwing variant reports it instead.
    static func write(_ data: Data, to handle: FileHandle) {
        try? handle.write(contentsOf: data)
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
