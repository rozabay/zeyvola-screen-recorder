import Foundation

/// A fresh folder of its own, removed when the value goes away.
public final class TempDir {
    public let url: URL
    public init() throws {
        url = FileManager.default.temporaryDirectory.appendingPathComponent("zeyvola-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    }
    deinit { try? FileManager.default.removeItem(at: url) }
    public func file(_ name: String) -> URL { url.appendingPathComponent(name) }
}

/// Lets queues and timers run for a while.
public func settle(_ seconds: Double = 0.1) async {
    try? await Task.sleep(nanoseconds: UInt64(seconds * 1e9))
}

/// Runs `work` on a thread of its own and waits for it without holding one of the few threads
/// Swift's tasks share. For code that blocks until a task finishes (FileProbe and AudioExtract
/// wait with a semaphore, which is right on the helper's main thread): called straight from a
/// test, it holds a shared thread the awaited task needs, and on a CI machine with few cores
/// the whole test run deadlocks.
public func offThePool<T>(_ work: @escaping () -> T) async -> T {
    await withCheckedContinuation { (c: CheckedContinuation<T, Never>) in
        Thread { c.resume(returning: work()) }.start()
    }
}

/// The helper program under test: `$<variable>` if set (for example the universal binary
/// build.sh made), else the executable product SwiftPM built next to the test bundle that
/// contains `anchor`.
public func helperProgram(_ product: String, variable: String, anchor: AnyClass) -> URL {
    if let path = ProcessInfo.processInfo.environment[variable], !path.isEmpty { return URL(fileURLWithPath: path) }
    return Bundle(for: anchor).bundleURL.deletingLastPathComponent().appendingPathComponent(product)
}

/// A helper started the way the Zeyvola app starts it: stdin, stdout and stderr are pipes.
/// stdout is collected line by line until the test closes its end.
public final class HelperProcess {
    public struct Exit: Equatable, CustomStringConvertible {
        /// The exit code, or the signal number when `signaled`.
        public let status: Int32
        public let signaled: Bool
        public init(status: Int32, signaled: Bool) {
            self.status = status
            self.signaled = signaled
        }
        public static let clean = Exit(status: 0, signaled: false)
        /// A normal exit with this code.
        public static func code(_ status: Int32) -> Exit { Exit(status: status, signaled: false) }
        public var description: String { signaled ? "killed by signal \(status)" : "exit \(status)" }
    }

    public let process = Process()
    private let stdinPipe = Pipe()
    private let stdoutPipe = Pipe()
    private let stderrPipe = Pipe()
    private let lock = NSLock()
    private var buffer = Data()
    private var _lines: [String] = []
    private var errBuffer = Data()
    /// Set once a pipe reached its end (or is not read): everything the helper wrote is in.
    private var stdoutEnded = false
    private var stderrEnded = false

    /// `readsStdout` false: stdout's reading end is closed before the helper starts, so its
    /// very first write finds nobody reading (an app that is already gone).
    public init(_ program: URL, _ arguments: [String] = [], readsStdout: Bool = true) throws {
        process.executableURL = program
        process.arguments = arguments
        process.standardInput = stdinPipe
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe
        if readsStdout {
            stdoutPipe.fileHandleForReading.readabilityHandler = { [weak self] h in
                let d = h.availableData
                if d.isEmpty { h.readabilityHandler = nil; self?.ended(stdout: true) } else { self?.received(d) }
            }
        } else {
            try? stdoutPipe.fileHandleForReading.close()
            stdoutEnded = true
        }
        stderrPipe.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            guard let self = self else { return }
            if d.isEmpty { h.readabilityHandler = nil; self.ended(stdout: false); return }
            self.lock.lock(); self.errBuffer.append(d); self.lock.unlock()
        }
        try process.run()
    }

    deinit {
        if process.isRunning { process.terminate() }
        stdoutPipe.fileHandleForReading.readabilityHandler = nil
        stderrPipe.fileHandleForReading.readabilityHandler = nil
    }

    private func ended(stdout: Bool) {
        lock.lock(); defer { lock.unlock() }
        if stdout { stdoutEnded = true } else { stderrEnded = true }
    }

    private var drained: Bool { lock.lock(); defer { lock.unlock() }; return stdoutEnded && stderrEnded }

    private func received(_ data: Data) {
        lock.lock(); defer { lock.unlock() }
        buffer.append(data)
        while let n = buffer.firstIndex(of: 0x0A) {
            _lines.append(String(decoding: buffer[buffer.startIndex..<n], as: UTF8.self))
            buffer = Data(buffer[(n + 1)...])
        }
    }

    /// Lines written to stdout so far.
    public var lines: [String] { lock.lock(); defer { lock.unlock() }; return _lines }
    /// The stdout lines that are JSON objects.
    public var objects: [[String: Any]] {
        lines.compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
    }
    public var stderr: String { lock.lock(); defer { lock.unlock() }; return String(decoding: errBuffer, as: UTF8.self) }

    /// Writes one line to the helper's stdin. Ignored once stdin is closed.
    public func send(_ line: String) {
        try? stdinPipe.fileHandleForWriting.write(contentsOf: Data((line + "\n").utf8))
    }

    /// What the app does when it quits or crashes: the helper sees end of file.
    public func closeStdin() {
        try? stdinPipe.fileHandleForWriting.close()
    }

    /// Stops reading stdout and closes this end: the helper's next write finds nobody reading.
    public func closeStdout() {
        stdoutPipe.fileHandleForReading.readabilityHandler = nil
        try? stdoutPipe.fileHandleForReading.close()
        ended(stdout: true)
    }

    /// The first stdout object that matches, waiting at most `seconds`.
    public func waitForObject(_ seconds: Double = 10, _ match: ([String: Any]) -> Bool) async -> [String: Any]? {
        let end = Date().addingTimeInterval(seconds)
        repeat {
            if let o = objects.first(where: match) { return o }
            await settle(0.02)
        } while Date() < end
        return objects.first(where: match)
    }

    /// The first stdout object of a "type", waiting at most `seconds`.
    public func waitFor(type: String, _ seconds: Double = 10) async -> [String: Any]? {
        await waitForObject(seconds) { $0["type"] as? String == type }
    }

    /// How the helper ended, waiting at most `seconds`; nil if it is still running then (it is
    /// killed, so a hanging helper fails the test instead of blocking it). Once it has exited,
    /// its last lines are read to the end of stdout and stderr before this returns: the exit
    /// can be seen before the pipe's reader has delivered them.
    public func waitForExit(_ seconds: Double = 10) async -> Exit? {
        let end = Date().addingTimeInterval(seconds)
        while process.isRunning && Date() < end { await settle(0.02) }
        if process.isRunning {
            process.terminate()
            return nil
        }
        let drainEnd = Date().addingTimeInterval(5)
        while !drained && Date() < drainEnd { await settle(0.01) }
        return Exit(status: process.terminationStatus, signaled: process.terminationReason == .uncaughtSignal)
    }

    /// Whether it is still running after `seconds`.
    public func stillRunning(after seconds: Double) async -> Bool {
        await settle(seconds)
        return process.isRunning
    }
}
