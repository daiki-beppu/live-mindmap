import AVFoundation
import CoreAudio
import Synchronization

func bufferHasFrames(_ buffer: AVAudioPCMBuffer) -> Bool {
    buffer.frameLength > 0
}

public enum ProcessTapError: Error, CustomStringConvertible {
    case backlogExceeded(limit: Int)
    case configurationChanged

    public var description: String {
        switch self {
        case .backlogExceeded(let limit): return "音声の処理が取得に追いつかず、未消費のバッファが上限（\(limit) 個）を超えた"
        case .configurationChanged: return "出力機器の音声形式が変わった（Bluetooth の通話モードの切り替えなど）ため、取り込みを止めた。起動し直すと新しい形式で取り込む"
        }
    }
}

func processTapSampleRate(tapRate: Double, aggregateNominalRate: Double?) -> Double {
    guard let aggregateNominalRate, aggregateNominalRate.isFinite, aggregateNominalRate > 0 else { return tapRate }
    return aggregateNominalRate
}

public final class ProcessTap {

    private struct Lifecycle {
        var stopRequested = false
        var tapID = AudioObjectID(kAudioObjectUnknown)
        var aggregateID = AudioObjectID(kAudioObjectUnknown)
        var ioProcID: AudioDeviceIOProcID?
        var deviceStarted = false
        var continuation: AsyncThrowingStream<CapturedAudio, Error>.Continuation?
        var sampleRateListenerObject = AudioObjectID(kAudioObjectUnknown)
        var sampleRateListener: AudioObjectPropertyListenerBlock?
    }

    private struct IOProcObservations {
        var mainSubDeviceUID: String?
    }

    private let lifecycle = Mutex(Lifecycle())
    private let observations = Mutex(IOProcObservations())
    private let receivedFrames = Atomic(false)
    private let targets: [AudioProcess]
    private let queue = DispatchQueue(label: "live-mindmap.process-tap")
    private let sampleRateQueue = DispatchQueue(label: "live-mindmap.process-tap.sample-rate")

    public init(targets: [AudioProcess]) {
        self.targets = targets
    }

    public var aggregateMainSubDeviceUID: String? {
        observations.withLock { $0.mainSubDeviceUID }
    }

    public var hasReceivedFrames: Bool {
        receivedFrames.load(ordering: .acquiring)
    }

    private func markFramesReceived() {
        if !receivedFrames.load(ordering: .relaxed) {
            receivedFrames.store(true, ordering: .releasing)
        }
    }

    public func start() throws -> AsyncThrowingStream<CapturedAudio, Error> {
        try lifecycle.withLock { state in
            if state.stopRequested {
                let (stream, continuation) = AsyncThrowingStream.makeStream(of: CapturedAudio.self, throwing: Error.self)
                continuation.finish()
                return stream
            }
            do {
                return try startUnchecked(&state)
            } catch {
                releaseResources(&state)
                throw error
            }
        }
    }

    private func startUnchecked(_ state: inout Lifecycle) throws -> AsyncThrowingStream<CapturedAudio, Error> {
        let description = CATapDescription(stereoMixdownOfProcesses: targets.map(\.objectID))
        description.uuid = UUID()
        description.name = "live-mindmap-helper"
        description.muteBehavior = .unmuted
        var status = AudioHardwareCreateProcessTap(description, &state.tapID)
        guard status == noErr else { throw CoreAudioError.status("プロセスタップの作成", status) }

        var asbd = try audioProperty(state.tapID, kAudioTapPropertyFormat, default: AudioStreamBasicDescription())

        let outputDevice = try audioProperty(
            AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultSystemOutputDevice,
            default: AudioObjectID(kAudioObjectUnknown))
        let outputUID = try audioProperty(outputDevice, kAudioDevicePropertyDeviceUID, default: "" as CFString) as String

        observations.withLock { $0.mainSubDeviceUID = outputUID }

        let aggregate: [String: Any] = [
            kAudioAggregateDeviceNameKey: "live-mindmap-helper tap",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceMainSubDeviceKey: outputUID,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
            kAudioAggregateDeviceTapListKey: [[
                kAudioSubTapDriftCompensationKey: true,
                kAudioSubTapUIDKey: description.uuid.uuidString,
            ]],
        ]
        status = AudioHardwareCreateAggregateDevice(aggregate as CFDictionary, &state.aggregateID)
        guard status == noErr else { throw CoreAudioError.status("集約デバイスの作成", status) }

        let limit = downstreamBacklogLimit
        let (stream, continuation) = AsyncThrowingStream.makeStream(
            of: CapturedAudio.self, throwing: Error.self, bufferingPolicy: .bufferingOldest(limit))
        state.continuation = continuation

        let sampleRateListener: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            self?.finishAfterOutputSampleRateChange()
        }
        var sampleRateAddress = audioAddress(kAudioDevicePropertyNominalSampleRate)
        status = AudioObjectAddPropertyListenerBlock(outputDevice, &sampleRateAddress, sampleRateQueue, sampleRateListener)
        guard status == noErr else { throw CoreAudioError.status("出力機器の音声形式の監視", status) }
        state.sampleRateListenerObject = outputDevice
        state.sampleRateListener = sampleRateListener

        // Bluetooth が通話モードへ切り替わっても tap の申告レートは変わらず、配送だけが aggregate の clock に従う。
        let aggregateNominalRate = try? audioProperty(state.aggregateID, kAudioDevicePropertyNominalSampleRate, default: Double(0))
        asbd.mSampleRate = processTapSampleRate(tapRate: asbd.mSampleRate, aggregateNominalRate: aggregateNominalRate)
        guard let format = AVAudioFormat(streamDescription: &asbd) else {
            throw CoreAudioError.status("タップの音声形式の解釈", -1)
        }

        status = AudioDeviceCreateIOProcIDWithBlock(&state.ioProcID, state.aggregateID, queue) { [weak self] _, input, inputTime, _, _ in
            guard let copy = Self.copyBuffer(input, format: format) else { return }
            if bufferHasFrames(copy) { self?.markFramesReceived() }
            let hostTime = inputTime.pointee.mFlags.contains(.hostTimeValid) ? inputTime.pointee.mHostTime : AudioGetCurrentHostTime()
            let captured = CapturedAudio(buffer: copy, hostTime: hostTime)
            if case .dropped = continuation.yield(captured) {
                continuation.finish(throwing: ProcessTapError.backlogExceeded(limit: limit))
            }
        }
        guard status == noErr else { throw CoreAudioError.status("IOProc の作成", status) }

        status = AudioDeviceStart(state.aggregateID, state.ioProcID)
        guard status == noErr else { throw CoreAudioError.status("音声取得の開始", status) }
        state.deviceStarted = true
        return stream
    }

    /// IOProc のバッファは再利用されるので、コピーして流す。consumer が `AVAudioPCMBuffer` の解放を
    /// 通知する契約はないため、reuse ring では読み出し中の音声を上書きし得る。backlog は黙って捨てず
    /// error にする現行契約を崩さない限り、計測で deadline 超過が出るまでは copy を維持する。
    private static func copyBuffer(_ list: UnsafePointer<AudioBufferList>, format: AVAudioFormat) -> AVAudioPCMBuffer? {
        let source = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: list))
        guard let first = source.first, first.mDataByteSize > 0 else { return nil }
        let bytesPerFrame = format.streamDescription.pointee.mBytesPerFrame
        let frames = AVAudioFrameCount(first.mDataByteSize / bytesPerFrame)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { return nil }
        buffer.frameLength = frames
        let destination = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
        for index in 0..<min(source.count, destination.count) {
            guard let from = source[index].mData, let to = destination[index].mData else { continue }
            memcpy(to, from, Int(min(source[index].mDataByteSize, destination[index].mDataByteSize)))
        }
        return buffer
    }

    private func finishAfterOutputSampleRateChange() {
        lifecycle.withLock { state in
            state.continuation?.finish(throwing: ProcessTapError.configurationChanged)
        }
    }

    public func stop() {
        lifecycle.withLock { state in
            state.stopRequested = true
            releaseResources(&state)
        }
    }

    private func releaseResources(_ state: inout Lifecycle) {
        if let listener = state.sampleRateListener, state.sampleRateListenerObject != kAudioObjectUnknown {
            var address = audioAddress(kAudioDevicePropertyNominalSampleRate)
            AudioObjectRemovePropertyListenerBlock(state.sampleRateListenerObject, &address, sampleRateQueue, listener)
            state.sampleRateListener = nil
            state.sampleRateListenerObject = AudioObjectID(kAudioObjectUnknown)
        }
        if state.deviceStarted, let ioProcID = state.ioProcID {
            AudioDeviceStop(state.aggregateID, ioProcID)
            state.deviceStarted = false
        }
        if let ioProcID = state.ioProcID {
            AudioDeviceDestroyIOProcID(state.aggregateID, ioProcID)
            state.ioProcID = nil
        }
        if state.aggregateID != kAudioObjectUnknown {
            AudioHardwareDestroyAggregateDevice(state.aggregateID)
            state.aggregateID = AudioObjectID(kAudioObjectUnknown)
        }
        if state.tapID != kAudioObjectUnknown {
            AudioHardwareDestroyProcessTap(state.tapID)
            state.tapID = AudioObjectID(kAudioObjectUnknown)
        }
        state.continuation?.finish()
        state.continuation = nil
    }
}
