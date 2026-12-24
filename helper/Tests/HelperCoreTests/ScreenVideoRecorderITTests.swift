import AVFoundation
import CoreGraphics
import Foundation
import Testing
@testable import HelperCore

private func solidImage(width: Int = 64, height: Int = 64, red: CGFloat) throws -> CGImage {
    let context = try #require(CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ))
    context.setFillColor(CGColor(red: red, green: 0, blue: 0, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    return try #require(context.makeImage())
}

private func onVideoValidationQueue<T: Sendable>(_ body: @escaping @Sendable () throws -> T) async throws -> T {
    let queue = DispatchQueue(label: "live-mindmap.screen-video-validation")
    return try await withCheckedThrowingContinuation { continuation in
        queue.async {
            do { continuation.resume(returning: try body()) }
            catch { continuation.resume(throwing: error) }
        }
    }
}

private func sampleTimes(asset: AVAsset, track: AVAssetTrack) async throws -> [Double] {
    try await onVideoValidationQueue { () throws -> [Double] in
        let reader = try AVAssetReader(asset: asset)
        defer { reader.cancelReading() }
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
        reader.add(output)
        try #require(reader.startReading())
        var times: [Double] = []
        while let sample = output.copyNextSampleBuffer() {
            times.append(CMSampleBufferGetPresentationTimeStamp(sample).seconds)
        }
        return times
    }
}

@Suite("共有画面の録画ファイル", .timeLimit(.minutes(1)))
struct ScreenVideoRecorderITTests {
    @Test("会議の時刻で書いたフレームを mp4 から読める")
    func writesReadableMovie() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("live-mindmap-screen-video-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent(screenRecordingFileName(attempt: 1))
        let recorder = ScreenVideoRecorder(url: url)

        recorder.write(image: try solidImage(red: 0.2), at: 1.25, provisionalTitle: "Meet - abc")
        try await Task.sleep(for: .milliseconds(260))
        recorder.write(image: try solidImage(red: 0.6), at: 1.5, provisionalTitle: "Meet - abc")
        try await Task.sleep(for: .milliseconds(260))
        recorder.writeBlack(at: 1.75, provisionalTitle: "Meet - abc")
        try await Task.sleep(for: .milliseconds(260))
        recorder.write(image: try solidImage(red: 0.8), at: 1.9)
        try await Task.sleep(for: .milliseconds(260))
        recorder.writeEnd(at: 2)
        try await recorder.finish()

        let asset = AVURLAsset(url: url)
        let track = try #require(try await asset.loadTracks(withMediaType: .video).first)
        #expect(try await asset.load(.duration).seconds >= 2)
        #expect(try await track.load(.naturalSize).width > 0)

        let times = try await sampleTimes(asset: asset, track: track)
        #expect(times.sorted() == [0, 1.25, 1.5, 1.75, 1.9, 2])
    }

    @Test("会議タブを覚え直したら確定前の映像を残さない")
    func retargetDiscardsProvisionalMovie() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("live-mindmap-screen-video-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent(screenRecordingFileName(attempt: 1))
        let recorder = ScreenVideoRecorder(url: url)

        recorder.write(image: try solidImage(red: 0.2), at: 1.25, provisionalTitle: "Gmail - Inbox")
        try await Task.sleep(for: .milliseconds(260))
        recorder.write(image: try solidImage(red: 0.6), at: 1.5, provisionalTitle: "Gmail - Inbox")
        try await Task.sleep(for: .milliseconds(260))
        recorder.write(image: try solidImage(red: 0.2), at: 2, provisionalTitle: "配信 - YouTube")
        try await Task.sleep(for: .milliseconds(260))
        recorder.writeEnd(at: 2.25)
        try await recorder.finish()

        let asset = AVURLAsset(url: url)
        let track = try #require(try await asset.loadTracks(withMediaType: .video).first)
        let times = try await sampleTimes(asset: asset, track: track)
        #expect(times.sorted() == [0, 2, 2.25])
    }

    @Test("Meetの仮映像はタブを覚え直しても残す")
    func retargetKeepsMeetMovie() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("live-mindmap-screen-video-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent(screenRecordingFileName(attempt: 1))
        let recorder = ScreenVideoRecorder(url: url)

        recorder.write(image: try solidImage(red: 0.2), at: 1.25, provisionalTitle: "Meet - abc")
        try await Task.sleep(for: .milliseconds(260))
        recorder.write(image: try solidImage(red: 0.6), at: 1.5, provisionalTitle: "Meet - abc")
        try await Task.sleep(for: .milliseconds(260))
        recorder.writeBlack(at: 1.75, provisionalTitle: "Meet - abc")
        try await Task.sleep(for: .milliseconds(260))
        recorder.write(image: try solidImage(red: 0.2), at: 2, provisionalTitle: "配信 - YouTube")
        try await Task.sleep(for: .milliseconds(260))
        recorder.writeEnd(at: 2.25)
        try await recorder.finish()

        let asset = AVURLAsset(url: url)
        let track = try #require(try await asset.loadTracks(withMediaType: .video).first)
        let times = try await sampleTimes(asset: asset, track: track)
        #expect(times.sorted() == [0, 1.25, 1.5, 1.75, 2, 2.25])
    }

    @Test("仮タブを複数回覚え直しても途中のMeetと黒画面の境界を残す")
    func keepsMeetAcrossRetargets() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: url) }
        let recorder = ScreenVideoRecorder(url: url)
        let image = try solidImage(red: 1)
        recorder.write(image: image, at: 1, provisionalTitle: "A")
        recorder.write(image: image, at: 2, provisionalTitle: "A", isMeet: true)
        recorder.writeBlack(at: 3, provisionalTitle: "A")
        recorder.write(image: image, at: 13, provisionalTitle: "B")
        recorder.writeBlack(at: 14, provisionalTitle: "B")
        recorder.write(image: image, at: 24, provisionalTitle: "C")
        recorder.writeEnd(at: 25)
        try await recorder.finish()

        let asset = AVURLAsset(url: url)
        let track = try #require(try await asset.loadTracks(withMediaType: .video).first)
        let times = try await sampleTimes(asset: asset, track: track)
        #expect(times.sorted() == [0, 2, 3, 24, 25])
    }

    @Test("既存ファイルを消さずに書き出し器の初期化失敗を伝える")
    func reportsStartFailure() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: url) }
        let original = Data([1, 2, 3])
        try original.write(to: url)
        let recorder = ScreenVideoRecorder(url: url)
        recorder.write(image: try solidImage(red: 1), at: 1)
        await #expect(throws: (any Error).self) { try await recorder.finish() }
        #expect(try Data(contentsOf: url) == original)
    }
}
