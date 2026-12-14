import AVFoundation
import CoreMedia
import CoreVideo
import Foundation

// Synthetic media for the tests, made here by macOS's own encoders: nothing is read from outside
// the test, no file is shipped.

/// A 64×64 frame of one grey level, like the frames ScreenCaptureKit and the camera deliver.
public func testFrame(_ shade: UInt8, width: Int = 64, height: Int = 64) -> CVPixelBuffer {
    var buffer: CVPixelBuffer?
    CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA,
                        [kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()] as CFDictionary, &buffer)
    let b = buffer!
    CVPixelBufferLockBaseAddress(b, [])
    if let base = CVPixelBufferGetBaseAddress(b) { memset(base, Int32(shade), CVPixelBufferGetDataSize(b)) }
    CVPixelBufferUnlockBaseAddress(b, [])
    return b
}

/// `count` frames of a 1 kHz tone as float PCM, stamped at frame `start` of `rate`.
public func testTone(start: Int, count: Int, rate: Double = 48_000, channels: Int = 1) -> CMSampleBuffer {
    var asbd = AudioStreamBasicDescription(mSampleRate: rate, mFormatID: kAudioFormatLinearPCM, mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
                                           mBytesPerPacket: UInt32(4 * channels), mFramesPerPacket: 1, mBytesPerFrame: UInt32(4 * channels),
                                           mChannelsPerFrame: UInt32(channels), mBitsPerChannel: 32, mReserved: 0)
    var format: CMAudioFormatDescription?
    CMAudioFormatDescriptionCreate(allocator: nil, asbd: &asbd, layoutSize: 0, layout: nil, magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &format)
    var pcm = [Float](repeating: 0, count: count * channels)
    for k in 0..<count {
        let v = Float(sin(2 * Double.pi * 1000 * Double(start + k) / rate) * 0.3)
        for c in 0..<channels { pcm[k * channels + c] = v }
    }
    let bytes = pcm.count * 4
    var block: CMBlockBuffer?
    CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: bytes, blockAllocator: nil, customBlockSource: nil,
                                       offsetToData: 0, dataLength: bytes, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block)
    _ = pcm.withUnsafeBytes { CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block!, offsetIntoDestination: 0, dataLength: bytes) }
    var sample: CMSampleBuffer?
    CMAudioSampleBufferCreateReadyWithPacketDescriptions(allocator: nil, dataBuffer: block!, formatDescription: format!, sampleCount: count,
                                                         presentationTimeStamp: CMTime(value: CMTimeValue(start), timescale: CMTimeScale(rate)),
                                                         packetDescriptions: nil, sampleBufferOut: &sample)
    return sample!
}

/// A small H.264 file (grey frames, fragmented every 0.5 s like a recording). With `crashCopy`,
/// the file is also copied there while still being written (all frames appended, writer not
/// finished): what a helper that died at that moment leaves on disk.
public func writeTestVideo(_ url: URL, frames: Int, fps: Int, crashCopy: URL? = nil) async -> Bool {
    await offThePool { writeVideo(url, frames: frames, fps: fps, crashCopy: crashCopy) }
}

private func writeVideo(_ url: URL, frames: Int, fps: Int, crashCopy: URL?) -> Bool {
    guard let writer = try? AVAssetWriter(outputURL: url, fileType: .mp4) else { return false }
    writer.movieFragmentInterval = CMTime(seconds: 0.5, preferredTimescale: 600)
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 64, AVVideoHeightKey: 64,
    ])
    input.expectsMediaDataInRealTime = false
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
    guard writer.canAdd(input) else { return false }
    writer.add(input)
    guard writer.startWriting() else { return false }
    writer.startSession(atSourceTime: .zero)
    for n in 0..<frames {
        guard ready(input, of: writer) else { return false }
        guard adaptor.append(testFrame(UInt8(n * 8 % 256)), withPresentationTime: CMTime(value: CMTimeValue(n), timescale: CMTimeScale(fps))) else { return false }
    }
    if let copy = crashCopy {
        Thread.sleep(forTimeInterval: 0.5) // let the encoder catch up and write its fragments
        guard (try? FileManager.default.copyItem(at: url, to: copy)) != nil else { return false }
    }
    input.markAsFinished()
    writer.endSession(atSourceTime: CMTime(value: CMTimeValue(frames), timescale: CMTimeScale(fps)))
    return finish(writer)
}

/// `seconds` of stereo tone encoded by macOS in `format` (AAC stands in for a phone video's sound).
public func writeTestSound(_ url: URL, seconds: Double, format: AudioFormatID) async -> Bool {
    await offThePool { writeSound(url, seconds: seconds, format: format) }
}

private func writeSound(_ url: URL, seconds: Double, format: AudioFormatID) -> Bool {
    guard let w = try? AVAssetWriter(outputURL: url, fileType: format == kAudioFormatMPEG4AAC ? .m4a : .mp4) else { return false }
    let input = AVAssetWriterInput(mediaType: .audio, outputSettings: [AVFormatIDKey: format, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 128_000])
    input.expectsMediaDataInRealTime = false
    guard w.canAdd(input) else { return false }
    w.add(input)
    guard w.startWriting() else { return false }
    w.startSession(atSourceTime: .zero)
    let total = Int(seconds * 48_000)
    var done = 0
    while done < total {
        let n = min(4800, total - done)
        guard ready(input, of: w) else { return false }
        guard input.append(testTone(start: done, count: n, channels: 2)) else { return false }
        done += n
    }
    input.markAsFinished()
    return finish(w)
}

/// Waits until `input` takes more data: false if the writer failed (then it never will) or
/// nothing moved for 10 s.
private func ready(_ input: AVAssetWriterInput, of writer: AVAssetWriter) -> Bool {
    let end = Date().addingTimeInterval(10)
    while !input.isReadyForMoreMediaData {
        if writer.status != .writing || Date() > end { return false }
        Thread.sleep(forTimeInterval: 0.002)
    }
    return true
}

/// Finishes the file, waiting at most 30 s; true if it is complete.
private func finish(_ writer: AVAssetWriter) -> Bool {
    let done = DispatchSemaphore(value: 0)
    writer.finishWriting { done.signal() }
    return done.wait(timeout: .now() + 30) == .success && writer.status == .completed
}

/// The codec of a file's first audio track.
public func audioFormat(_ url: URL) async -> AudioFormatID? {
    let asset = AVURLAsset(url: url)
    guard let track = try? await asset.loadTracks(withMediaType: .audio).first,
          let desc = try? await track.load(.formatDescriptions).first else { return nil }
    return CMFormatDescriptionGetMediaSubType(desc)
}

