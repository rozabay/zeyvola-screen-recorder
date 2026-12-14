import CoreGraphics
import Foundation
import HelperTesting
import Testing
@testable import ZeyvolaInput

// The pointer helper: its line formats and rules, then the built program started through
// pipes like the app starts it (ready, stop, end of stdin, a closed stdout, --window).
// Real clicks cannot be made here: posting mouse events needs the Accessibility permission,
// which a test (and the CI machine) does not have. The monitor's events go through
// ButtonState and Line, tested below.

private func json(_ line: String) -> [String: Any]? {
    try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
}

@Suite struct PointerLogicTests {
    @Test func eachButtonChangeCountsOnce() {
        var b = ButtonState()
        let steps: [(Int, Bool)] = [(1, true), (1, true), (2, true), (1, false), (1, false), (4, false)]
        var changed: [Bool] = []
        for (bit, down) in steps { changed.append(b.set(bit, down: down)) }
        // A press seen twice and a release without a press do not count.
        #expect(changed == [true, false, true, true, false, false])
        #expect(b.bits == 2, "right button still down")
    }

    @Test func linesAreTheDocumentedJSON() throws {
        let d = try #require(json(Line.button(2, down: true, at: 100.5, now: 100.51, x: -20.25, y: 30)))
        #expect(d["e"] as? String == "d" && d["b"] as? String == "r")
        #expect(d["at"] as? Double == 100.5 && d["gx"] as? Double == -20.25 && d["gy"] as? Double == 30)
        let u = try #require(json(Line.button(4, down: false, at: 1, now: 1, x: 0, y: 0)))
        #expect(u["e"] as? String == "u" && u["b"] as? String == "o")
        let s = try #require(json(Line.scroll(dy: -2.5, at: 1, now: 2, x: 3, y: 4)))
        #expect(s["e"] as? String == "s" && s["dy"] as? Double == -2.5)
        let w = try #require(json(Line.window(CGRect(x: -1440, y: 25, width: 800, height: 600), at: 5, now: 5.001)))
        #expect(w["type"] as? String == "window" && w["gx"] as? Double == -1440 && w["w"] as? Double == 800 && w["h"] as? Double == 600)
        #expect(json(Line.ready(now: 12.5))?["now"] as? Double == 12.5)
        #expect(json(Line.monitorError)?["code"] as? String == "monitor")
    }

    @Test func nothingButFiniteNumbers() throws {
        let lines = [
            Line.button(1, down: true, at: .nan, now: .infinity, x: -.infinity, y: .nan),
            Line.scroll(dy: .nan, at: 1, now: 1, x: 1, y: 1),
            Line.window(CGRect(x: CGFloat.nan, y: 0, width: 1, height: 1), at: 1, now: 1),
            Line.ready(now: .nan),
        ]
        for l in lines { #expect(json(l) != nil, "\(l)") }
    }

    @Test func windowArgument() {
        #expect(ZeyvolaInput.windowArgument(["zeyvola-input", "--window", "34769"]) == 34_769)
        #expect(ZeyvolaInput.windowArgument(["zeyvola-input", "--window", "4294967295"]) == 4_294_967_295)
        for args in [["x"], ["x", "--window"], ["x", "--window", "0"], ["x", "--window", "abc"], ["x", "--window", "-1"], ["x", "--window", "4294967296"]] {
            #expect(ZeyvolaInput.windowArgument(args) == nil, "\(args)")
        }
    }

    @Test func stopLines() {
        #expect(isStop("stop") && isStop("  stop\t"))
        #expect(!isStop("STOP") && !isStop("stopp") && !isStop("") && !isStop("{\"cmd\":\"stop\"}"))
    }

    @Test func aClosedPipeIsReportedNotFatal() throws {
        signal(SIGPIPE, SIG_IGN)
        let pipe = Pipe()
        #expect(writeLine("first", to: pipe.fileHandleForWriting))
        try pipe.fileHandleForReading.close()
        #expect(!writeLine("second", to: pipe.fileHandleForWriting))
    }
}

private final class Anchor {}
private let input = helperProgram("zeyvola-input", variable: "ZEYVOLA_INPUT", anchor: Anchor.self)

/// A window on screen now (the Dock, the menu bar, …), if this Mac has one.
private func someWindow() -> (id: CGWindowID, bounds: CGRect)? {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    for w in list {
        guard let id = w[kCGWindowNumber as String] as? NSNumber, let b = w[kCGWindowBounds as String] as? NSDictionary,
              let r = CGRect(dictionaryRepresentation: b as CFDictionary), r.width > 0, r.height > 0 else { continue }
        return (CGWindowID(id.uint32Value), r)
    }
    return nil
}

@Suite struct InputProcessTests {
    @Test func readyThenStop() async throws {
        let p = try HelperProcess(input)
        let ready = await p.waitFor(type: "ready")
        #expect((ready?["now"] as? Double ?? 0) > 0)
        p.send("hello")
        p.send("  stop  ")
        #expect(await p.waitForExit(5) == .clean)
    }

    @Test func endsWhenStdinCloses() async throws {
        let p = try HelperProcess(input)
        #expect(await p.waitFor(type: "ready") != nil)
        p.send("not stop")
        #expect(await p.stillRunning(after: 0.2))
        p.closeStdin()
        #expect(await p.waitForExit(5) == .clean)
    }

    /// The app is already gone when the helper starts writing. It used to be killed by SIGPIPE.
    @Test func aClosedStdoutEndsItCleanly() async throws {
        let p = try HelperProcess(input, readsStdout: false)
        let exit = await p.waitForExit(5)
        #expect(exit == .clean, "\(exit.map(String.init(describing:)) ?? "still running")")
    }

    @Test(.enabled(if: someWindow() != nil, "no window on screen"))
    func reportsTheWindowBeforeReady() async throws {
        let w = try #require(someWindow())
        let p = try HelperProcess(input, ["--window", String(w.id)])
        #expect(await p.waitFor(type: "ready") != nil)
        let types = p.objects.compactMap { $0["type"] as? String }
        #expect(types.first == "window" && types.contains("ready"))
        let first = try #require(p.objects.first)
        #expect(first["gx"] as? Double == Double(w.bounds.minX) && first["w"] as? Double == Double(w.bounds.width))
        p.closeStdin()
        #expect(await p.waitForExit(5) == .clean)
    }

    @Test(arguments: ["4294967294", "0", "abc"])
    func aWindowThatIsNotThere(id: String) async throws {
        let p = try HelperProcess(input, ["--window", id])
        #expect(await p.waitFor(type: "ready") != nil)
        await settle(0.2)
        #expect(p.objects.compactMap { $0["type"] as? String } == ["ready"])
        p.send("stop")
        #expect(await p.waitForExit(5) == .clean)
    }
}
