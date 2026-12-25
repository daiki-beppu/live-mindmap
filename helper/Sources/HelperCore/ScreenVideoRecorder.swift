import AVFoundation
import CoreGraphics
import CoreVideo
import Foundation
import ImageIO

enum ScreenVideoRecorderFailure: LocalizedError {
    case cannotAddInput
    case cannotCreatePixelBuffer
    case cannotStartWriting
    case appendFailed
    case finishFailed

    var errorDescription: String? {
        switch self {
        case .cannotAddInput: return "映像の入力を書き出し器へ足せない"
        case .cannotCreatePixelBuffer: return "映像のフレームを作れない"
        case .cannotStartWriting: return "映像の書き出しを始められない"
        case .appendFailed: return "映像のフレームを書けない"
        case .finishFailed: return "映像を閉じられない"
        }
    }
}

final class ScreenVideoRecorder: @unchecked Sendable {
    private let url: URL
    private let frameRate: Int
    private let queue = DispatchQueue(label: "live-mindmap.screen-video-recorder")

    private var writer: AVAssetWriter?
    private var input: AVAssetWriterInput?
    private var adaptor: AVAssetWriterInputPixelBufferAdaptor?
    private var width = 0
    private var height = 0
    private var started = false
    private var finishing = false
    private var lastTimestamp: CMTime?
    private var lastImage: CGImage?
    private var wroteFrame = false
    private var provisionalTitle: String?
    // タブ確定まで（最長60秒）、覚え直し後も残すMeetと黒画面の境界を保持する。
    private var meetFrames: [(time: Double, jpeg: Data?)] = []
    private var failure: Error?

    init(url: URL, frameRate: Int = screenFramesPerSecond) {
        self.url = url
        self.frameRate = frameRate
    }

    func write(image: CGImage, at seconds: Double, provisionalTitle: String? = nil, isMeet: Bool = false) {
        queue.sync {
            self.writeOnQueue(image: image, at: seconds, provisionalTitle: provisionalTitle, isMeet: isMeet)
        }
    }

    func writeBlack(at seconds: Double, provisionalTitle: String? = nil) {
        queue.sync { self.writeOnQueue(image: nil, at: seconds, provisionalTitle: provisionalTitle) }
    }

    func writeEnd(at seconds: Double) {
        queue.sync {
            guard wroteFrame, !finishing, failure == nil else { return }
            appendOnQueue(image: lastImage, at: seconds)
        }
    }

    func finish() async throws {
        try await withCheckedThrowingContinuation { continuation in
            queue.async { self.finishOnQueue(continuation) }
        }
    }

    private static func even(_ value: Int) -> Int {
        max(2, value / 2 * 2)
    }

    private func writeOnQueue(image: CGImage?, at seconds: Double, provisionalTitle title: String?, isMeet: Bool = false) {
        guard !finishing, failure == nil else { return }
        if let title {
            if let previous = provisionalTitle, previous != title, !screenTitleIsMeeting(previous) {
                discardWriterOnQueue()
                for frame in meetFrames {
                    let restored = frame.jpeg.flatMap { data in
                        CGImageSourceCreateWithData(data as CFData, nil).flatMap {
                            CGImageSourceCreateImageAtIndex($0, 0, nil)
                        }
                    }
                    appendOnQueue(image: restored, at: frame.time)
                    if failure != nil { return }
                }
            }
            if let image, isMeet || screenTitleIsMeeting(title) {
                meetFrames.append((seconds, jpegData(of: image)))
            } else if meetFrames.last?.jpeg != nil {
                meetFrames.append((seconds, nil))
            }
        } else {
            meetFrames.removeAll()
        }
        provisionalTitle = title
        appendOnQueue(image: image, at: seconds)
    }

    private func appendOnQueue(image: CGImage?, at seconds: Double) {
        do {
            let time = CMTime(seconds: max(0, seconds), preferredTimescale: 600)
            if writer == nil {
                guard let image else { return }
                try startWriter(width: Self.even(image.width), height: Self.even(image.height))
            }
            guard let writer, let input, let adaptor else { return }
            if !started {
                guard writer.startWriting() else {
                    throw writer.error ?? ScreenVideoRecorderFailure.cannotStartWriting
                }
                writer.startSession(atSourceTime: .zero)
                started = true
                if CMTimeCompare(time, .zero) > 0 {
                    guard let black = makePixelBuffer(image: nil, adaptor: adaptor) else {
                        throw ScreenVideoRecorderFailure.cannotCreatePixelBuffer
                    }
                    guard adaptor.append(black, withPresentationTime: .zero) else {
                        throw writer.error ?? ScreenVideoRecorderFailure.appendFailed
                    }
                    lastTimestamp = .zero
                    lastImage = nil
                    wroteFrame = true
                }
            }
            if let lastTimestamp, CMTimeCompare(time, lastTimestamp) <= 0 { return }
            guard waitUntilReady(input) else { throw writer.error ?? ScreenVideoRecorderFailure.appendFailed }
            guard let buffer = makePixelBuffer(image: image, adaptor: adaptor) else {
                throw ScreenVideoRecorderFailure.cannotCreatePixelBuffer
            }
            guard adaptor.append(buffer, withPresentationTime: time) else {
                throw writer.error ?? ScreenVideoRecorderFailure.appendFailed
            }
            lastTimestamp = time
            lastImage = image
            wroteFrame = true
        } catch {
            failure = error
            writer?.cancelWriting()
        }
    }

    private func discardWriterOnQueue() {
        guard let active = writer else { return }
        active.cancelWriting()
        writer = nil
        input = nil
        adaptor = nil
        width = 0
        height = 0
        started = false
        finishing = false
        lastTimestamp = nil
        lastImage = nil
        wroteFrame = false
        try? FileManager.default.removeItem(at: url)
    }

    private func waitUntilReady(_ input: AVAssetWriterInput) -> Bool {
        let deadline = ProcessInfo.processInfo.systemUptime + 0.5
        while !input.isReadyForMoreMediaData, ProcessInfo.processInfo.systemUptime < deadline {
            Thread.sleep(forTimeInterval: 0.005)
        }
        return input.isReadyForMoreMediaData
    }

    private func startWriter(width: Int, height: Int) throws {
        guard !FileManager.default.fileExists(atPath: url.path) else {
            throw CocoaError(.fileWriteFileExists)
        }
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 1_000_000,
                AVVideoExpectedSourceFrameRateKey: frameRate,
                AVVideoMaxKeyFrameIntervalKey: frameRate * 5,
            ],
        ])
        input.expectsMediaDataInRealTime = true
        guard writer.canAdd(input) else { throw ScreenVideoRecorderFailure.cannotAddInput }
        writer.add(input)
        adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: width,
            kCVPixelBufferHeightKey as String: height,
        ])
        self.writer = writer
        self.input = input
        self.width = width
        self.height = height
    }

    private func makePixelBuffer(image: CGImage?, adaptor: AVAssetWriterInputPixelBufferAdaptor) -> CVPixelBuffer? {
        guard let pool = adaptor.pixelBufferPool else { return nil }
        var created: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &created) == kCVReturnSuccess, let buffer = created else { return nil }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard
            let context = CGContext(
                data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height,
                bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
            )
        else { return nil }
        let bounds = CGRect(x: 0, y: 0, width: width, height: height)
        context.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1))
        context.fill(bounds)
        guard let image else { return buffer }
        let scale = min(CGFloat(width) / CGFloat(image.width), CGFloat(height) / CGFloat(image.height))
        let size = CGSize(width: CGFloat(image.width) * scale, height: CGFloat(image.height) * scale)
        let rect = CGRect(x: (CGFloat(width) - size.width) / 2, y: (CGFloat(height) - size.height) / 2, width: size.width, height: size.height)
        context.interpolationQuality = .high
        context.draw(image, in: rect)
        return buffer
    }

    private func finishOnQueue(_ continuation: CheckedContinuation<Void, Error>) {
        if let failure {
            continuation.resume(throwing: failure)
            return
        }
        guard writer != nil else {
            continuation.resume(returning: ())
            return
        }
        guard !finishing else {
            continuation.resume(throwing: ScreenVideoRecorderFailure.finishFailed)
            return
        }
        finishing = true
        input?.markAsFinished()
        Task { [self] in
            guard let writer = self.writer else {
                continuation.resume(throwing: ScreenVideoRecorderFailure.finishFailed)
                return
            }
            await writer.finishWriting()
            if writer.status == .completed {
                continuation.resume(returning: ())
            } else {
                continuation.resume(throwing: writer.error ?? ScreenVideoRecorderFailure.finishFailed)
            }
        }
    }
}
