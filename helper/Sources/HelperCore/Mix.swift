import AVFoundation
import Foundation

// 32 kbps の AAC を受け付けるサンプルレートとして 24 kHz を使う（mixRecordings のテストで実際の出力を確かめる）。
private let mixSampleRate = 24_000.0
private let mixBitRate = 32_000
private let mixChannelCount = 1

public struct MixError: Error, Equatable, CustomStringConvertible {
    public let message: String
    public init(_ message: String) { self.message = message }
    public var description: String { message }
}

public func mixInputs(inSession session: URL, track: Track?) throws -> [URL] {
    var isDirectory: ObjCBool = false
    guard FileManager.default.fileExists(atPath: session.path, isDirectory: &isDirectory), isDirectory.boolValue else {
        throw MixError("セッションのフォルダが無い: \(session.path)")
    }
    let names = Set(try FileManager.default.contentsOfDirectory(atPath: session.path))
    let tracks = track.map { [$0] } ?? [.相手, .自分]
    var selected: [String] = []
    for track in tracks {
        for name in names {
            if isRecordingName(name, track: track) { selected.append(name) }
        }
    }
    guard !selected.isEmpty else {
        let scope = track.map { "\($0.rawValue) の" } ?? ""
        throw MixError("混ぜる\(scope)録音が無い: \(session.path)")
    }
    return selected.sorted().map { session.appendingPathComponent($0) }
}


// mix の状態更新と reader / writer の寿命管理は serial queue に揃える。`Provider.next()` /
// `Receiver.append()` の blocking 待ちは actor の再入で並び得るので、同時実行数は
// AVMediaBlockingLimiter 側で絞る。
@globalActor
actor MixExecutionActor {
    static let shared = MixExecutionActor()

    private static let queue = DispatchSerialQueue(label: "live-mindmap.mix")
    nonisolated var unownedExecutor: UnownedSerialExecutor { Self.queue.asUnownedSerialExecutor() }

    private init() {}
}

private func isRecordingName(_ name: String, track: Track) -> Bool {
    if name == recordingFileName(track: track, attempt: 1) { return true }
    let prefix = "\(track.rawValue)-"
    let suffix = ".m4a"
    guard name.hasPrefix(prefix), name.hasSuffix(suffix), name.count > prefix.count + suffix.count else { return false }
    let number = name.dropFirst(prefix.count).dropLast(suffix.count)
    guard let attempt = Int(number), attempt >= 2 else { return false }
    return name == recordingFileName(track: track, attempt: attempt)
}

/// キャンセルされたときは部分出力を消し、`CancellationError` を投げる。
/// 正常完了とキャンセルが競合したときは、pump 後の最終キャンセル確認を通過したら writer の終了結果を採用する。
public func mixRecordings(
    _ inputs: [URL],
    to output: URL,
    reportSkipped: (String) -> Void = { message in
        FileHandle.standardError.write(Data((message + "\n").utf8))
    }
) async throws {
    try await mixRecordings(inputs, to: output, reportSkipped: reportSkipped, pumpStarted: nil)
}

@MixExecutionActor
func mixRecordings(
    _ inputs: [URL],
    to output: URL,
    reportSkipped: (String) -> Void,
    pumpStarted: (@Sendable () -> Void)?
) async throws {
    try Task.checkCancellation()
    guard !inputs.isEmpty else { throw MixError("混ぜる録音が無い") }
    guard !FileManager.default.fileExists(atPath: output.path) else {
        throw MixError("出力のファイルが既にある: \(output.path)")
    }
    var isDirectory: ObjCBool = false
    let parent = output.deletingLastPathComponent()
    guard FileManager.default.fileExists(atPath: parent.path, isDirectory: &isDirectory), isDirectory.boolValue else {
        throw MixError("出力先のフォルダが無い: \(parent.path)")
    }

    let composition = try await overlaidComposition(of: inputs, reportSkipped: reportSkipped)
    try Task.checkCancellation()
    let audioTracks = try await composition.loadTracks(withMediaType: .audio)
    let duration = try await composition.load(.duration)

    let reader = try AVAssetReader(asset: composition)
    let mixOutput = AVAssetReaderAudioMixOutput(audioTracks: audioTracks, audioSettings: [
        AVFormatIDKey: kAudioFormatLinearPCM,
        AVSampleRateKey: mixSampleRate,
        AVNumberOfChannelsKey: mixChannelCount,
        AVLinearPCMBitDepthKey: 32,
        AVLinearPCMIsFloatKey: true,
        AVLinearPCMIsBigEndianKey: false,
        AVLinearPCMIsNonInterleaved: false,
    ])
    reader.timeRange = CMTimeRange(start: .zero, duration: duration)
    guard reader.canAdd(mixOutput) else { throw MixError("混ぜた音を読み出せない") }
    let provider = reader.outputProvider(for: mixOutput)

    let writer = try AVAssetWriter(outputURL: output, fileType: .m4a)
    let outputSettings: [String: Any] = [
        AVFormatIDKey: kAudioFormatMPEG4AAC,
        AVSampleRateKey: mixSampleRate,
        AVNumberOfChannelsKey: mixChannelCount,
        AVEncoderBitRateKey: mixBitRate,
    ]
    let input = AVAssetWriterInput(mediaType: .audio, outputSettings: outputSettings)
    guard writer.canApply(outputSettings: outputSettings, forMediaType: .audio), writer.canAdd(input) else {
        throw MixError("32 kbps・24 kHz・モノラルの AAC で書けない")
    }
    let receiver = writer.inputReceiver(for: input)
    writer.shouldOptimizeForNetworkUse = true

    do {
        try reader.start()
    } catch {
        throw MixError("読み出しを始められない: \(describe(error))")
    }
    do {
        try writer.start()
    } catch {
        reader.cancelReading()
        throw MixError("書き込みを始められない: \(describe(error))")
    }
    writer.startSession(atSourceTime: .zero)

    do {
        try await withTaskCancellationHandler {
            var didReportStart = false
            while let sample = try await avMediaBlockingLimiter.withPermit { try await provider.next() } {
                try Task.checkCancellation()
                if !didReportStart {
                    didReportStart = true
                    pumpStarted?()
                }
                try await avMediaBlockingLimiter.withPermit { try await receiver.append(sample) }
            }
            receiver.finish()
        } onCancel: {
            // writer の cancel は進行中の append / finishWriting と競合し得るので、pump を抜けた後の catch に寄せる。
            reader.cancelReading()
        }
        try Task.checkCancellation()
        if reader.status == .failed { throw MixError("録音を読み出せない: \(describe(reader.error))") }
        await writer.finishWriting()
        guard writer.status == .completed else {
            throw MixError("書き込みに失敗: \(describe(writer.error))")
        }
    } catch {
        reader.cancelReading()
        writer.cancelWriting()
        try? FileManager.default.removeItem(at: output)
        if Task.isCancelled || error is CancellationError { throw CancellationError() }
        if let mixError = error as? MixError { throw mixError }
        throw MixError("書き込みに失敗: \(describe(error))")
    }
}

private func overlaidComposition(of inputs: [URL], reportSkipped: (String) -> Void) async throws -> AVMutableComposition {
    let composition = AVMutableComposition()
    var inserted = 0
    for url in inputs {
        try Task.checkCancellation()
        let asset = AVURLAsset(url: url)
        let tracks: [AVAssetTrack]
        let duration: CMTime
        do {
            tracks = try await asset.loadTracks(withMediaType: .audio)
            duration = try await asset.load(.duration)
        } catch {
            try Task.checkCancellation()
            throw MixError("録音を読めない: \(url.lastPathComponent) (\(error.localizedDescription))")
        }
        guard let source = tracks.first, duration.isNumeric, duration > .zero else {
            reportSkipped("空の録音を飛ばす: \(url.lastPathComponent)")
            continue
        }
        guard let target = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else {
            throw MixError("トラックを足せない: \(url.lastPathComponent)")
        }
        do {
            try target.insertTimeRange(CMTimeRange(start: .zero, duration: duration), of: source, at: .zero)
        } catch {
            try Task.checkCancellation()
            throw MixError("録音を重ねられない: \(url.lastPathComponent) (\(error.localizedDescription))")
        }
        inserted += 1
    }
    guard inserted > 0 else { throw MixError("混ぜる録音が無い") }
    return composition
}

private func describe(_ error: Error?) -> String {
    error.map { $0.localizedDescription } ?? "不明"
}
