import CoreGraphics
import Foundation
import HelperTesting
import Testing
@preconcurrency @testable import ZeyvolaRecorder

// The helper's pure logic: recording clock, capture size and bitrate, device names, command
// parsing and the output line format. No capture, no files, no permissions.

private func near(_ a: Double?, _ b: Double, _ eps: Double = 1e-9) -> Bool { a.map { abs($0 - b) < eps } ?? false }

@Suite struct ClockTests {
    @Test func pausesAreCutOut() {
        let c = SessionClock()
        #expect(c.sessionSeconds(host: 100) == nil, "before start")
        #expect(!c.isStarted && !c.isRecording)
        c.start(at: 100)
        #expect(c.isRecording)
        #expect(near(c.sessionSeconds(host: 101.5), 1.5))
        c.pause(at: 102)
        #expect(!c.isRecording)
        #expect(c.sessionSeconds(host: 102.5) == nil, "during the pause")
        c.resume(at: 105)
        #expect(c.sessionSeconds(host: 103) == nil, "a late sample from the pause")
        #expect(near(c.sessionSeconds(host: 106), 3))
        #expect(near(c.elapsed(at: 107), 4))
        c.stop(at: 108)
        #expect(c.sessionSeconds(host: 108.5) == nil, "after stop")
        #expect(near(c.elapsed(at: 200), 5), "elapsed stops at stop")
    }

    @Test func pausesAddUp() {
        let c = SessionClock()
        c.start(at: 0)
        c.pause(at: 1); c.resume(at: 2)
        c.pause(at: 3); c.resume(at: 6)
        #expect(near(c.sessionSeconds(host: 7), 3))
        #expect(near(c.elapsed(at: 7), 3))
        #expect(c.sessionSeconds(host: 2.5) == 1.5, "between the pauses")
        #expect(c.sessionSeconds(host: 4) == nil, "inside the second pause")
    }

    @Test func outOfOrderCallsChangeNothing() {
        let c = SessionClock()
        c.pause(at: 1)               // not started: ignored
        c.resume(at: 2)
        #expect(c.elapsed(at: 10) == 0)
        c.start(at: 10)
        c.resume(at: 11)             // not paused: ignored
        c.pause(at: 12); c.pause(at: 13)  // the second pause changes nothing
        c.resume(at: 14)
        #expect(near(c.elapsed(at: 15), 3))
        c.stop(at: 16); c.stop(at: 20)    // the first stop counts
        #expect(near(c.elapsed(at: 30), 4))
        #expect(c.elapsed(at: 9) == 0, "never below zero")
    }

    @Test func ticksAreTheAppsUnit() {
        #expect(SessionClock.ticks(1) == 705_600_000)
        #expect(SessionClock.ticks(1.0 / 60) == 11_760_000)
        #expect(SessionClock.ticks(1.0 / 48_000) == 14_700)
        #expect(SessionClock.ticks(0) == 0)
    }
}

@Suite struct CaptureSizeTests {
    @Test func nativeResolutionWithinLimits() {
        let s1 = capturePixelSize(points: CGSize(width: 1512, height: 982), scale: 2, quality: "high")
        #expect(s1.width == 3024 && s1.height == 1964, "a 14-inch Retina display stays native")
        let s2 = capturePixelSize(points: CGSize(width: 2560, height: 1440), scale: 2, quality: "high")
        #expect(s2.width <= 3840 && s2.height <= 2400, "5K is capped")
        #expect(abs(Double(s2.width) / Double(s2.height) - 16.0 / 9.0) < 0.01, "aspect kept")
        let s3 = capturePixelSize(points: CGSize(width: 1920, height: 1080), scale: 1, quality: "standard")
        #expect(s3.width == 1920 && s3.height == 1080)
        let s4 = capturePixelSize(points: CGSize(width: 1512, height: 982), scale: 2, quality: "standard")
        #expect(s4.width <= 1920 && s4.height <= 1200, "standard is at most 1080p-class")
    }

    @Test(arguments: [
        CGSize(width: 1513, height: 983), CGSize(width: 3, height: 3), CGSize(width: 0, height: 0), CGSize(width: 801.5, height: 601.25),
    ])
    func sidesAreEvenAndNeverZero(points: CGSize) {
        for quality in ["standard", "high", "max"] {
            let s = capturePixelSize(points: points, scale: 1, quality: quality)
            #expect(s.width % 2 == 0 && s.height % 2 == 0)
            #expect(s.width >= 2 && s.height >= 2)
        }
    }

    @Test func bitrateStaysInBounds() {
        let b = videoBitrate(width: 1920, height: 1080, fps: 30, quality: "standard")
        #expect(b >= 2_000_000 && b <= 10_000_000)
        #expect(videoBitrate(width: 3840, height: 2160, fps: 60, quality: "max") <= 80_000_000)
        #expect(videoBitrate(width: 2, height: 2, fps: 30, quality: "max") == 2_000_000, "floor")
        #expect(videoBitrate(width: 3840, height: 2160, fps: 240, quality: "max") == videoBitrate(width: 3840, height: 2160, fps: 60, quality: "max"),
                "fps above 60 counts as 60")
        #expect(videoBitrate(width: 1920, height: 1080, fps: 30, quality: "max") > videoBitrate(width: 1920, height: 1080, fps: 30, quality: "high"))
    }
}

@Suite struct DeviceNameTests {
    let items = [(1, "FaceTime HD Camera"), (2, "External USB Camera")]

    @Test func browserNamesFindTheDevice() {
        #expect(matchName(items, label: "FaceTime HD Camera") == 1)
        #expect(matchName(items, label: "facetime hd camera") == 1, "case")
        #expect(matchName(items, label: "External USB Camera (046d:085e)") == 2, "browser suffix")
        #expect(matchName(items, label: "USB Camera") == 2, "part of the name")
        #expect(matchName(items, label: "Bilinmeyen") == nil)
        #expect(matchName([(Int, String)](), label: "x") == nil)
    }

    @Test func anExactNameWinsOverAPrefix() {
        let list = [(1, "Mic"), (2, "Mic Pro")]
        #expect(matchName(list, label: "Mic Pro") == 2)
        #expect(matchName(list, label: "Mic") == 1)
    }
}

@Suite struct OptionsTests {
    @Test func readsADisplayRecording() throws {
        let o = try RecordingOptions([
            "outDir": "/tmp/rec", "display": 69_734_208, "fps": 60, "quality": "max", "systemAudio": true, "excludeOwnAudio": false,
            "excludePid": 4242, "region": ["x": 10.0, "y": 20.0, "w": 300.0, "h": 200.0], "bounds": ["x": 0.0, "y": 0.0, "w": 1512.0, "h": 982.0],
            "camera": ["label": "FaceTime HD Camera"], "mic": [String: Any](), "meta": ["id": "rec_1", "n": 2],
        ])
        #expect(o.outDir.path == "/tmp/rec")
        #expect(o.target.kind == .display && o.target.displayID == 69_734_208 && o.target.windowID == nil)
        #expect(o.target.region == CGRect(x: 10, y: 20, width: 300, height: 200))
        #expect(o.bounds == CGRect(x: 0, y: 0, width: 1512, height: 982))
        #expect(o.fps == 60 && o.quality == "max" && o.systemAudio && !o.excludeOwnAudio && o.excludePid == 4242)
        #expect(o.camera?.label == "FaceTime HD Camera")
        #expect(o.mic != nil && o.mic?.label == nil, "a microphone without a name: the default one")
        #expect(o.meta?["id"] as? String == "rec_1")
    }

    @Test func readsAWindowRecordingWithDefaults() throws {
        let o = try RecordingOptions(["outDir": "/tmp/rec", "window": 1234])
        #expect(o.target.kind == .window && o.target.windowID == 1234 && o.target.region == nil)
        #expect(o.fps == 30 && o.quality == "high" && !o.systemAudio && o.excludeOwnAudio && o.excludePid == nil)
        #expect(o.camera == nil && o.mic == nil && o.meta == nil && o.bounds == .zero)
    }

    /// helper-client.ts sends the fields it does not use as null.
    @Test func readsTheAppsNulls() throws {
        let d = try RecordingOptions(["outDir": "/x", "display": 7, "window": NSNull(), "region": NSNull(), "camera": NSNull(), "mic": NSNull()])
        #expect(d.target.kind == .display && d.target.displayID == 7 && d.target.region == nil && d.camera == nil && d.mic == nil)
        let w = try RecordingOptions(["outDir": "/x", "display": NSNull(), "window": 34_769, "region": NSNull()])
        #expect(w.target.kind == .window && w.target.windowID == 34_769)
        let parsed = try #require(Controller.command(#"{"cmd":"prepare","outDir":"/x","display":7,"window":null,"region":null}"#))
        #expect(try RecordingOptions(parsed.1).target.displayID == 7)
    }

    @Test func onlyThirtyOrSixtyFps() throws {
        for fps in [0, 24, 59, 61, 120] {
            #expect(try RecordingOptions(["outDir": "/x", "display": 1, "fps": fps]).fps == 30)
        }
        #expect(try RecordingOptions(["outDir": "/x", "display": 1, "fps": "60"]).fps == 30, "a string is not a number")
    }

    @Test func refusesWhatItCannotRecord() {
        func code(_ cmd: [String: Any]) -> String? {
            do { _ = try RecordingOptions(cmd); return nil } catch { return (error as? RecorderError)?.code }
        }
        #expect(code([:]) == "bad-command", "no outDir")
        #expect(code(["outDir": ""]) == "bad-command")
        #expect(code(["outDir": 5, "display": 1]) == "bad-command")
        #expect(code(["outDir": "/x"]) == "bad-command", "neither display nor window")
        #expect(code(["outDir": "/x", "display": "1"]) == "bad-command", "display as a string")
    }

    @Test func ignoresBrokenRectsAndMeta() throws {
        let o = try RecordingOptions(["outDir": "/x", "display": 1, "region": ["x": 0.0, "y": 0.0, "w": 0.0, "h": 10.0],
                                      "bounds": ["x": "0"], "meta": "not an object"])
        #expect(o.target.region == nil, "zero width")
        #expect(o.bounds == .zero)
        #expect(o.meta == nil)
    }
}

@Suite struct ProtocolTests {
    @Test func commandsAreJSONObjectsWithACmd() {
        #expect(Controller.command(#"{"cmd":"stop"}"#)?.0 == "stop")
        #expect(Controller.command(#"{"cmd":"prepare","outDir":"/x"}"#)?.1["outDir"] as? String == "/x")
        for line in ["", "stop", "{", #"{"cmd":5}"#, #"{"nocmd":"x"}"#, #"["cmd"]"#, "null", #""cmd""#, "{\"cmd\":\"x\"", "\u{0}"] {
            #expect(Controller.command(line) == nil, "\(line.debugDescription)")
        }
        let long = #"{"cmd":"mark","pad":""# + String(repeating: "a", count: 1 << 20) + #""}"#
        #expect(Controller.command(long)?.0 == "mark", "a 1 MB line")
    }

    @Test func outputIsOneSortedLine() throws {
        let data = try #require(Output.line(["type": "status", "b": 2, "a": "x\ny"]))
        #expect(String(decoding: data, as: UTF8.self) == "{\"a\":\"x\\ny\",\"b\":2,\"type\":\"status\"}\n")
        #expect(Output.line(["type": "status", "elapsedMs": Double.nan]) == nil, "NaN is not JSON: nothing is sent")
        #expect(Output.line(["type": "x", "v": Double.infinity]) == nil)
    }
}

@Suite struct DeadlineTests {
    @Test func answersOnceWhenWorkFinishes() async {
        let timedOut: Bool? = await answer { reply in
            withDeadline(2, queue: .global(), { done in DispatchQueue.global().async { done(); done() } }, then: reply)
        }
        #expect(timedOut == false)
    }

    @Test func answersOnceWhenWorkNeverFinishes() async {
        var calls = 0
        let timedOut: Bool? = await answer { reply in
            withDeadline(0.1, queue: .global(), { _ in }, then: { calls += 1; reply($0) })
        }
        #expect(timedOut == true)
        await settle(0.2)
        #expect(calls == 1)
    }

    @Test func lateWorkIsIgnored() async {
        var late: (() -> Void)?
        var calls = 0
        let timedOut: Bool? = await answer { reply in
            withDeadline(0.05, queue: .global(), { done in late = done }, then: { calls += 1; reply($0) })
        }
        late?()
        #expect(timedOut == true && calls == 1)
    }
}
