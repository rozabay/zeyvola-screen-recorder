import Foundation
import HelperTesting
import Testing
@preconcurrency @testable import ZeyvolaRecorder

// The command loop: what the app's commands do and every way the helper ends, with scripted
// sources and with stdout and exit() captured.

@MainActor
@Suite struct ControllerTests {
    final class Exits {
        var codes: [Int32] = []
    }

    private func controller(_ devices: FakeDevices, _ sent: Sent, _ exits: Exits) -> Controller {
        Controller(sources: devices.sources, send: sent.add, exit: { exits.codes.append($0) })
    }

    /// Waits until `sent` has a message of `type` (commands answer on the main queue, later).
    private func wait(for type: String, in sent: Sent, seconds: Double = 10) async -> [String: Any]? {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if let m = sent.first(type) { return m }
            await settle(0.02)
        }
        return nil
    }

    @Test func commandsWithoutARecording() async {
        let devices = FakeDevices(), sent = Sent(), exits = Exits()
        let c = controller(devices, sent, exits)
        c.handle("go", [:])
        c.handle("stop", [:])
        c.handle("pause", [:])
        c.handle("resume", [:])
        c.handle("mark", [:])
        c.handle("bogus", [:])
        let errors = sent.all.map { "\($0["code"] ?? "-") \($0["fatal"] ?? "-")" }
        #expect(errors == ["no-session true", "no-session true", "unknown-command false"])
        #expect(exits.codes.isEmpty)
    }

    @Test func aBadPrepareLeavesNoSession() async throws {
        let devices = FakeDevices(), sent = Sent(), exits = Exits()
        let c = controller(devices, sent, exits)
        let dir = try TempDir()
        c.handle("prepare", ["outDir": dir.url.path]) // no display or window
        #expect(sent.first("error")?["code"] as? String == "bad-command")
        c.handle("prepare", prepareCommand(dir.url))
        #expect(await wait(for: "ready", in: sent) != nil, "not busy: the first one left nothing behind")
    }

    @Test func aFailedPrepareIsFatalAndFreesTheSlot() async throws {
        let devices = FakeDevices(), sent = Sent(), exits = Exits()
        devices.screen.prepareError = RecorderError("screen-permission", "no")
        let c = controller(devices, sent, exits)
        let dir = try TempDir()
        c.handle("prepare", prepareCommand(dir.url))
        let e = await wait(for: "error", in: sent)
        #expect(e?["code"] as? String == "screen-permission" && e?["fatal"] as? Bool == true)
        devices.screen.prepareError = nil
        c.handle("go", [:])
        #expect(sent.all.last?["code"] as? String == "no-session")
    }

    @Test func oneRecordingAtATime() async throws {
        let devices = FakeDevices(), sent = Sent(), exits = Exits()
        let c = controller(devices, sent, exits)
        let dir = try TempDir()
        c.handle("prepare", prepareCommand(dir.url))
        c.handle("prepare", prepareCommand(dir.url))
        #expect(sent.first("error")?["code"] as? String == "busy")
        #expect(sent.first("error")?["fatal"] as? Bool == false)
    }

    @Test func startStopAndStdinClosingAfterwards() async throws {
        let devices = FakeDevices(), sent = Sent(), exits = Exits()
        let c = controller(devices, sent, exits)
        let dir = try TempDir()
        c.handle("start", prepareCommand(dir.url))
        let ready = await wait(for: "ready", in: sent)
        #expect(ready?["screenWidth"] as? Int == 64)
        #expect(await wait(for: "started", in: sent) != nil)
        devices.screen.deliver(testFrame(1))
        c.handle("stop", [:])
        #expect(await wait(for: "stopped", in: sent) != nil)
        #expect(exits.codes.isEmpty, "stop alone does not end the helper")
        c.parentGone()
        #expect(exits.codes == [0])
        #expect(sent.types.filter { $0 == "stopped" }.count == 1)
    }

    /// The app quits or crashes during a recording: the files are finished, then the helper exits.
    @Test func stdinClosingDuringARecordingSavesIt() async throws {
        let devices = FakeDevices(), sent = Sent(), exits = Exits()
        let c = controller(devices, sent, exits)
        let dir = try TempDir()
        c.handle("start", prepareCommand(dir.url))
        #expect(await wait(for: "started", in: sent) != nil)
        devices.screen.deliver(testFrame(1))
        c.parentGone()
        #expect(exits.codes.isEmpty, "not before the files are finished")
        #expect(await wait(for: "stopped", in: sent) != nil)
        await settle()
        #expect(exits.codes == [0])
        #expect(jsonLines(dir.file(SessionLog.fileName)).last?["e"] as? String == "end")
    }

    /// The app sent "stop" and went away before the answer. The helper used to wait forever:
    /// its second stop was swallowed, so exit() never came (an orphaned helper).
    @Test func stdinClosingWhileAStopIsFinishingStillExits() async throws {
        let devices = FakeDevices(), sent = Sent(), exits = Exits()
        let c = controller(devices, sent, exits)
        let dir = try TempDir()
        c.handle("start", prepareCommand(dir.url))
        #expect(await wait(for: "started", in: sent) != nil)
        devices.screen.deliver(testFrame(1))
        c.handle("stop", [:])
        c.parentGone()
        #expect(await wait(for: "stopped", in: sent) != nil)
        let end = Date().addingTimeInterval(10)
        while exits.codes.isEmpty && Date() < end { await settle(0.02) }
        #expect(exits.codes == [0])
        #expect(sent.types.filter { $0 == "stopped" }.count == 1, "answered once")
    }

    @Test func stdinClosingBeforeGoJustExits() async throws {
        let devices = FakeDevices(), sent = Sent(), exits = Exits()
        let c = controller(devices, sent, exits)
        c.parentGone()
        #expect(exits.codes == [0])
        let dir = try TempDir()
        let c2 = controller(devices, sent, exits)
        c2.handle("prepare", prepareCommand(dir.url))
        #expect(await wait(for: "ready", in: sent) != nil)
        c2.parentGone()
        #expect(exits.codes == [0, 0], "prepared but not started: nothing to save")
    }

    @Test func cancelKeepsNothingAndExits() async throws {
        let devices = FakeDevices(), sent = Sent(), exits = Exits()
        let c = controller(devices, sent, exits)
        let dir = try TempDir()
        c.handle("start", prepareCommand(dir.url))
        #expect(await wait(for: "started", in: sent) != nil)
        c.handle("cancel", [:])
        #expect(sent.types.last == "cancelled")
        await settle(0.5)
        #expect(exits.codes == [0])
        #expect(devices.screen.stops == 1)
        #expect(jsonLines(dir.file(SessionLog.fileName)).last?["e"] as? String == "cancelled")
        c.handle("stop", [:])
        #expect(sent.all.last?["code"] as? String == "no-session")
    }
}
