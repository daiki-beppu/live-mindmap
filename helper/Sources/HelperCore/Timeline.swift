import AVFoundation
import CoreAudio

/// AVAudioPCMBuffer は可変で Sendable ではない。producer は再利用する入力をコピーしてから
/// 渡し、公開後は producer・consumer ともにサンプルと frameLength を変更しない。
/// ownedCopy() は確保失敗時に元の値を返すため、その結果も読み取り専用として扱う。
public struct CapturedAudio: @unchecked Sendable {
    public let buffer: AVAudioPCMBuffer
    public let hostTime: UInt64

    public init(buffer: AVAudioPCMBuffer, hostTime: UInt64) {
        self.buffer = buffer
        self.hostTime = hostTime
    }

    func ownedCopy() -> CapturedAudio {
        let source = buffer
        guard let copy = AVAudioPCMBuffer(pcmFormat: source.format, frameCapacity: max(source.frameLength, 1)) else { return self }
        copy.frameLength = source.frameLength
        let from = UnsafeMutableAudioBufferListPointer(source.mutableAudioBufferList)
        let to = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
        for index in 0..<min(from.count, to.count) {
            guard let fromData = from[index].mData, let toData = to[index].mData else { continue }
            memcpy(toData, fromData, Int(min(from[index].mDataByteSize, to[index].mDataByteSize)))
        }
        return CapturedAudio(buffer: copy, hostTime: hostTime)
    }
}

public func offsetSeconds(from origin: UInt64, to hostTime: UInt64) -> Double {
    guard hostTime > origin else { return 0 }
    return Double(AudioConvertHostTimeToNanos(hostTime - origin)) / 1_000_000_000
}

private let captureGapToleranceSeconds = 0.005
private let silenceChunksPerGap = 64

func gapFilled(_ upstream: AsyncThrowingStream<CapturedAudio, Error>) -> AsyncThrowingStream<CapturedAudio, Error> {
    let (stream, continuation) = AsyncThrowingStream.makeStream(
        of: CapturedAudio.self, throwing: Error.self, bufferingPolicy: .bufferingOldest(downstreamBacklogLimit))
    let task = Task {
        do {
            var expected: UInt64?
            for try await audio in upstream {
                let format = audio.buffer.format
                if let expected, offsetSeconds(from: expected, to: audio.hostTime) > captureGapToleranceSeconds {
                    for chunk in try silence(from: expected, to: audio.hostTime, format: format) {
                        try send(chunk, to: continuation)
                    }
                }
                try send(audio, to: continuation)
                expected = audio.hostTime &+ hostTicks(frames: Int(audio.buffer.frameLength), sampleRate: format.sampleRate)
            }
            continuation.finish()
        } catch {
            continuation.finish(throwing: error)
        }
    }
    continuation.onTermination = { _ in task.cancel() }
    return stream
}

private func send(_ audio: CapturedAudio, to continuation: AsyncThrowingStream<CapturedAudio, Error>.Continuation) throws {
    if case .dropped = continuation.yield(audio) {
        throw TranscriberError.backlogExceeded(limit: downstreamBacklogLimit)
    }
}

private func silence(from start: UInt64, to end: UInt64, format: AVAudioFormat) throws -> [CapturedAudio] {
    let frames = Int((offsetSeconds(from: start, to: end) * format.sampleRate).rounded())
    let chunk = max(Int(format.sampleRate), (frames + silenceChunksPerGap - 1) / silenceChunksPerGap)
    let full = try silentBuffer(frames: min(chunk, frames), format: format)
    return try stride(from: 0, to: frames, by: chunk).map { offset in
        let length = min(chunk, frames - offset)
        let buffer = length == Int(full.frameLength) ? full : try silentBuffer(frames: length, format: format)
        return CapturedAudio(buffer: buffer, hostTime: start &+ hostTicks(frames: offset, sampleRate: format.sampleRate))
    }
}

func silentBuffer(frames: Int, format: AVAudioFormat) throws -> AVAudioPCMBuffer {
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else {
        throw TranscriberError.conversionFailed("無音のバッファを作れない")
    }
    buffer.frameLength = AVAudioFrameCount(frames)
    for audioBuffer in UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList) {
        if let data = audioBuffer.mData { memset(data, 0, Int(audioBuffer.mDataByteSize)) }
    }
    return buffer
}

func hostTicks(frames: Int, sampleRate: Double) -> UInt64 {
    AudioConvertNanosToHostTime(UInt64((Double(frames) / sampleRate * 1_000_000_000).rounded()))
}


func sliceBuffer(_ source: AVAudioPCMBuffer, from start: Int, count: Int) throws -> AVAudioPCMBuffer {
    guard start >= 0, count > 0, start + count <= Int(source.frameLength), source.frameCapacity > 0 else {
        throw TranscriberError.conversionFailed("音声バッファの切り出し範囲が不正")
    }
    guard let output = AVAudioPCMBuffer(pcmFormat: source.format, frameCapacity: AVAudioFrameCount(count)) else {
        throw TranscriberError.conversionFailed("音声バッファを切り出せない")
    }
    output.frameLength = AVAudioFrameCount(count)
    let from = UnsafeMutableAudioBufferListPointer(source.mutableAudioBufferList)
    let to = UnsafeMutableAudioBufferListPointer(output.mutableAudioBufferList)
    for index in 0..<min(from.count, to.count) {
        guard let fromData = from[index].mData, let toData = to[index].mData else { continue }
        let bytesPerFrame = Int(from[index].mDataByteSize) / Int(source.frameLength)
        memcpy(toData, fromData.advanced(by: start * bytesPerFrame), count * bytesPerFrame)
    }
    return output
}

func splitCapturedAudio(_ audio: CapturedAudio, at boundary: UInt64) throws -> (before: CapturedAudio, after: CapturedAudio)? {
    let frames = Int(audio.buffer.frameLength)
    guard frames > 1 else { return nil }
    let end = audio.hostTime &+ hostTicks(frames: frames, sampleRate: audio.buffer.format.sampleRate)
    guard boundary > audio.hostTime, boundary < end else { return nil }
    let beforeFrames = Int((offsetSeconds(from: audio.hostTime, to: boundary) * audio.buffer.format.sampleRate).rounded(.up))
    guard beforeFrames > 0, beforeFrames < frames else { return nil }
    let before = CapturedAudio(buffer: try sliceBuffer(audio.buffer, from: 0, count: beforeFrames), hostTime: audio.hostTime)
    let after = CapturedAudio(
        buffer: try sliceBuffer(audio.buffer, from: beforeFrames, count: frames - beforeFrames),
        hostTime: audio.hostTime &+ hostTicks(frames: beforeFrames, sampleRate: audio.buffer.format.sampleRate))
    return (before, after)
}

final class TrackTimeline: @unchecked Sendable {
    private let origin: UInt64
    private let lock = NSLock()
    private var seconds: Double?

    init(origin: UInt64) {
        self.origin = origin
    }

    func record(_ audio: CapturedAudio) {
        lock.lock()
        defer { lock.unlock() }
        if seconds == nil { seconds = offsetSeconds(from: origin, to: audio.hostTime) }
    }

    func align(_ result: TranscriptionResult) -> TranscriptionResult {
        lock.lock()
        let shift = seconds ?? 0
        lock.unlock()
        return result.shifted(by: shift)
    }
}

extension TranscriptionResult {
    func shifted(by seconds: Double) -> TranscriptionResult {
        TranscriptionResult(
            text: text, isFinal: isFinal, start: start + seconds, end: end + seconds,
            wordTimes: wordTimes.map {
                WordTime(utf16Offset: $0.utf16Offset, utf16Length: $0.utf16Length, start: $0.start + seconds, end: $0.end + seconds)
            },
            instruction: instruction)
    }
}
