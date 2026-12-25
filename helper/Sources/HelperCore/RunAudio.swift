import AVFoundation
import CoreAudio
import Foundation

final class RunAudio {
    typealias AudioStream = AsyncThrowingStream<CapturedAudio, Error>
    typealias ResultStream = AsyncThrowingStream<TranscriptionResult, Error>
    typealias Recording = (Track, AudioStream, UInt64) throws -> (stream: AudioStream, finished: Task<Void, Error>)

    struct Meeting {
        let start: (UInt64) throws -> AudioStream
        let stop: () -> Void
        let makeDiarizer: () -> SpeakerDiarizer?
    }

    struct Room {
        let makeDiarizer: () -> SpeakerDiarizer?
    }

    enum Partner {
        case meeting(Meeting)
        case solo
        case room(Room)
    }

    private let requestMicrophonePermission: () async throws -> Void
    private let makeTranscriber: (Track) -> Transcriber
    private let startMicrophone: (UInt64) throws -> AudioStream
    private let stopMicrophone: () -> Void
    private let partner: Partner
    private let recording: Recording?
    private let splitAudio: (AudioStream) -> (AudioStream, AudioStream)
    private let echoCancelled: (AudioStream, AudioStream) throws -> AudioStream
    private let emitSpeaker: (HelperEvent) -> Void
    private let now: () -> UInt64
    private var diarizer: SpeakerDiarizer?
    private var diarizerFailure: SpeakerOffReason?
    private var theirTranscriber: Transcriber?
    private var myTranscriber: Transcriber?
    private var recordings: [Task<Void, Error>] = []
    private let selfPause: SelfPause
    private let reframeVoice: ReframeVoice

    init(
        requestMicrophonePermission: @escaping () async throws -> Void,
        makeTranscriber: @escaping (Track) -> Transcriber,
        startMicrophone: @escaping (UInt64) throws -> AudioStream,
        stopMicrophone: @escaping () -> Void,
        partner: Partner,
        recording: Recording?,
        splitAudio: @escaping (AudioStream) -> (AudioStream, AudioStream),
        echoCancelled: @escaping (AudioStream, AudioStream) throws -> AudioStream,
        selfPause: SelfPause,
        reframeVoice: ReframeVoice = ReframeVoice(),
        emitSpeaker: @escaping (HelperEvent) -> Void,
        now: @escaping () -> UInt64 = { AudioGetCurrentHostTime() }
    ) {
        self.requestMicrophonePermission = requestMicrophonePermission
        self.makeTranscriber = makeTranscriber
        self.startMicrophone = startMicrophone
        self.stopMicrophone = stopMicrophone
        self.partner = partner
        self.recording = recording
        self.splitAudio = splitAudio
        self.echoCancelled = echoCancelled
        self.selfPause = selfPause
        self.reframeVoice = reframeVoice
        self.emitSpeaker = emitSpeaker
        self.now = now
    }

    func prepare() async throws {
        switch partner {
        case .solo:
            try await requestMicrophonePermission()
            let mine = makeTranscriber(.自分)
            try await mine.prepare()
            myTranscriber = mine
        case .room(let room):
            try await requestMicrophonePermission()
            let theirs = makeTranscriber(.相手)
            try await theirs.prepare()
            theirTranscriber = theirs
            await prepareDiarizer(room.makeDiarizer)
        case .meeting(let meeting):
            var microphoneAllowed = true
            do { try await requestMicrophonePermission() }
            catch MicrophoneError.permissionDenied { microphoneAllowed = false }
            let their = makeTranscriber(.相手)
            try await their.prepare()
            theirTranscriber = their
            if microphoneAllowed {
                let mine = makeTranscriber(.自分)
                try await mine.prepare()
                myTranscriber = mine
            }
            await prepareDiarizer(meeting.makeDiarizer)
        }
    }

    private func prepareDiarizer(_ makeDiarizer: () -> SpeakerDiarizer?) async {
        guard let candidate = makeDiarizer() else { return }
        do {
            try await candidate.prepare()
            diarizer = candidate
        } catch {
            diarizerFailure = speakerOffReason(for: error)
            FileHandle.standardError.write(Data("speaker diarization: 使えない（認識は続ける）: \(error)\n".utf8))
        }
    }

    func run(
        origin: UInt64, marksDuplicates: Bool,
        relay: ([(Track, ResultStream)], Bool) async throws -> Void
    ) async throws {
        switch partner {
        case .solo:
            try await runMicrophoneOnly(origin: origin, marksDuplicates: marksDuplicates, relay: relay)
            return
        case .room:
            try await runRoom(origin: origin, marksDuplicates: marksDuplicates, relay: relay)
            return
        case .meeting:
            break
        }
        guard case .meeting(let meeting) = partner else { preconditionFailure("meeting must remain after solo and room") }
        guard let theirTranscriber else { preconditionFailure("prepare must complete before run") }
        // AirPods をマイクに使うと出力は通話モードのレートへ切り替わる。tap より先にマイクを動かし、
        // 切り替わったあとの出力機器を clock にして tap を作る。
        var myAudio: AudioStream?
        if myTranscriber != nil {
            myAudio = gapFilled(try startMicrophone(origin))
        }
        var theirAudio = gapFilled(try meeting.start(origin))
        if marksDuplicates, let microphone = myAudio {
            let (theirs, reference) = splitAudio(theirAudio)
            theirAudio = theirs
            myAudio = try echoCancelled(microphone, reference)
        }
        if let recording {
            let their = try recording(.相手, theirAudio, origin)
            recordings.append(their.finished)
            theirAudio = their.stream
        }
        let diarizerTask = await startDiarizer(on: &theirAudio, origin: origin)
        var tracks: [(Track, ResultStream)] = []
        do {
            tracks.append((.相手, try await theirTranscriber.transcribe(theirAudio, origin: origin)))
            if let myTranscriber, let myAudio {
                let gated = try startGatedRecording(origin: origin)
                tracks.append((.自分, mySegmentedResults(
                    microphone: myAudio, first: myTranscriber,
                    recording: gated?.input, recordingOutput: gated?.output, origin: origin)))
            }
            try await relay(tracks, marksDuplicates)
        } catch {
            stop()
            diarizerTask?.cancel()
            await diarizerTask?.value
            throw error
        }
        await diarizerTask?.value
    }

    private func runMicrophoneOnly(
        origin: UInt64, marksDuplicates: Bool,
        relay: ([(Track, ResultStream)], Bool) async throws -> Void
    ) async throws {
        guard let myTranscriber else { preconditionFailure("prepare must complete before run") }
        let microphone = gapFilled(try startMicrophone(origin))
        do {
            let gated = try startGatedRecording(origin: origin)
            let tracks: [(Track, ResultStream)] = [(.自分, mySegmentedResults(
                microphone: microphone, first: myTranscriber,
                recording: gated?.input, recordingOutput: gated?.output, origin: origin))]
            try await relay(tracks, marksDuplicates)
        } catch {
            stop()
            throw error
        }
    }

    private func runRoom(
        origin: UInt64, marksDuplicates: Bool,
        relay: ([(Track, ResultStream)], Bool) async throws -> Void
    ) async throws {
        guard let theirTranscriber else { preconditionFailure("prepare must complete before run") }
        var roomAudio = gapFilled(try startMicrophone(origin))
        if let recording {
            let recorded = try recording(.相手, roomAudio, origin)
            recordings.append(recorded.finished)
            roomAudio = recorded.stream
        }
        let diarizerTask = await startDiarizer(on: &roomAudio, origin: origin)
        do {
            let tracks: [(Track, ResultStream)] = [(.相手, try await theirTranscriber.transcribe(roomAudio, origin: origin))]
            try await relay(tracks, marksDuplicates)
        } catch {
            stop()
            diarizerTask?.cancel()
            await diarizerTask?.value
            throw error
        }
        await diarizerTask?.value
    }

    private func startGatedRecording(origin: UInt64) throws -> (input: AudioStream.Continuation, output: AudioStream)? {
        guard let recording else { return nil }
        let (accepted, input) = AudioStream.makeStream(
            of: CapturedAudio.self, throwing: Error.self, bufferingPolicy: .bufferingOldest(downstreamBacklogLimit))
        let mine = try recording(.自分, accepted, origin)
        recordings.append(mine.finished)
        return (input, mine.stream)
    }

    private func startDiarizer(on audio: inout AudioStream, origin: UInt64) async -> Task<Void, Never>? {
        func emitOff(_ reason: SpeakerOffReason) {
            emitSpeaker(.speakerOff(start: offsetSeconds(from: origin, to: now()), reason: reason))
        }
        if let diarizerFailure {
            emitOff(diarizerFailure)
            return nil
        }
        guard let diarizer else { return nil }
        let (transcribed, diarized) = splitAudio(audio)
        do {
            let segments = try await diarizer.diarize(diarized, origin: origin)
            audio = transcribed
            let emit = emitSpeaker
            return Task {
                do {
                    for try await item in segments { emit(event(from: item, track: .相手)) }
                } catch {
                    FileHandle.standardError.write(Data("speaker diarization: 途中で停止（認識は続ける）: \(error)\n".utf8))
                    emitOff(.途中で停止)
                }
            }
        } catch {
            audio = transcribed
            FileHandle.standardError.write(Data("speaker diarization: 開始できない（認識は続ける）: \(error)\n".utf8))
            emitOff(.読み込みに失敗)
            return nil
        }
    }

    private static func silence(like item: CapturedAudio) throws -> CapturedAudio {
        CapturedAudio(buffer: try silentBuffer(frames: Int(item.buffer.frameLength), format: item.buffer.format), hostTime: item.hostTime)
    }


    static func combinedInstruction(_ finals: [TranscriptionResult], fallback: TranscriptionResult?) -> TranscriptionResult? {
        guard let first = finals.first else {
            guard var fallback else { return nil }
            fallback.isFinal = true
            fallback.instruction = true
            return fallback
        }
        var text = ""
        var wordTimes: [WordTime] = []
        var utf16Offset = 0
        for result in finals {
            text += result.text
            wordTimes.append(contentsOf: result.wordTimes.map {
                WordTime(utf16Offset: $0.utf16Offset + utf16Offset, utf16Length: $0.utf16Length, start: $0.start, end: $0.end)
            })
            utf16Offset += result.text.utf16.count
        }
        return TranscriptionResult(
            text: text, isFinal: true, start: first.start, end: finals.last?.end ?? first.end,
            wordTimes: wordTimes, instruction: true)
    }


    private func pieces(of item: CapturedAudio) throws -> [CapturedAudio] {
        var pieces: [CapturedAudio] = []
        var current = item
        while true {
            let end = current.hostTime &+ hostTicks(frames: Int(current.buffer.frameLength), sampleRate: current.buffer.format.sampleRate)
            let boundaries = [
                selfPause.nextBoundary(after: current.hostTime, before: end),
                reframeVoice.nextBoundary(after: current.hostTime, before: end),
            ].compactMap { $0 }
            guard let boundary = boundaries.min(), let (before, after) = try splitCapturedAudio(current, at: boundary) else {
                pieces.append(current)
                return pieces
            }
            pieces.append(before)
            current = after
        }
    }

    private func mySegmentedResults(
        microphone: AudioStream, first: Transcriber, recording: AudioStream.Continuation?, recordingOutput: AudioStream?, origin: UInt64
    ) -> ResultStream {
        let selfPause = selfPause
        let reframeVoice = reframeVoice
        let makeTranscriber = makeTranscriber
        let (results, output) = ResultStream.makeStream(of: TranscriptionResult.self, throwing: Error.self)

        let gate = Task {
            var unused: Transcriber? = first
            var previous: Task<Void, Error>?
            var segment: AudioStream.Continuation?
            func open(instruction: Bool) async throws -> AudioStream.Continuation {
                let transcriber: Transcriber
                if let ready = unused { transcriber = ready; unused = nil }
                else {
                    transcriber = makeTranscriber(.自分)
                    try await transcriber.prepare()
                }
                let (audio, continuation) = AudioStream.makeStream(of: CapturedAudio.self, throwing: Error.self, bufferingPolicy: .bufferingOldest(downstreamBacklogLimit))
                let before = previous
                let forwarded = Task {
                    do {
                        let stream = try await transcriber.transcribe(audio, origin: origin)
                        try await before?.value
                        var instructionFinals: [TranscriptionResult] = []
                        var instructionPartial: TranscriptionResult?
                        for try await result in stream {
                            var tagged = result
                            tagged.instruction = instruction
                            if instruction {
                                if tagged.isFinal { instructionFinals.append(tagged) }
                                else {
                                    instructionPartial = tagged
                                    output.yield(tagged)
                                }
                            } else {
                                output.yield(tagged)
                            }
                        }
                        if instruction, let combined = Self.combinedInstruction(instructionFinals, fallback: instructionPartial) {
                            output.yield(combined)
                        }
                    } catch {
                        output.finish(throwing: error)
                        throw error
                    }
                }
                previous = forwarded
                return continuation
            }
            do {
                for try await item in microphone {
                    for piece in try pieces(of: item) {
                        let state = selfPause.resolve(at: piece.hostTime)
                        let voice = reframeVoice.resolve(at: piece.hostTime)
                        let paused = state.paused && !voice.active
                        if (state.enteredPause && !voice.active) || voice.changed {
                            segment?.finish()
                            segment = nil
                        }
                        if paused {
                            if let recording {
                                if case .dropped = recording.yield(try Self.silence(like: piece)) {
                                    throw TranscriberError.backlogExceeded(limit: downstreamBacklogLimit)
                                }
                            }
                            continue
                        }
                        if segment == nil { segment = try await open(instruction: voice.active) }
                        let recorded = voice.active ? try Self.silence(like: piece) : piece
                        if case .dropped = recording?.yield(recorded) {
                            throw TranscriberError.backlogExceeded(limit: downstreamBacklogLimit)
                        }
                        if case .dropped = segment?.yield(piece) {
                            throw TranscriberError.backlogExceeded(limit: downstreamBacklogLimit)
                        }
                    }
                }
                segment?.finish()
                recording?.finish()
                try await previous?.value
                output.finish()
            } catch {
                segment?.finish(throwing: error)
                recording?.finish(throwing: error)
                output.finish(throwing: error)
            }
        }
        output.onTermination = { _ in gate.cancel() }
        if let recordingOutput {
            Task {
                do { for try await _ in recordingOutput {} }
                catch { output.finish(throwing: error); gate.cancel() }
            }
        }
        return results
    }

    var hasMyTrack: Bool { myTranscriber != nil }

    var isDiarizerAbsent: Bool {
        switch partner {
        case .solo: return false
        case .meeting(_), .room(_): return diarizer == nil && diarizerFailure == nil
        }
    }

    func requestSelfPause(_ paused: Bool, at hostTime: UInt64) -> Bool {
        guard hasMyTrack else { return false }
        return selfPause.request(paused, at: hostTime)
    }

    func requestReframeVoice(_ active: Bool, at hostTime: UInt64) -> Bool {
        guard hasMyTrack else { return false }
        return reframeVoice.request(active, at: hostTime)
    }

    func stop() {
        if case .meeting(let meeting) = partner { meeting.stop() }
        if myTranscriber != nil { stopMicrophone() }
        if case .room = partner, theirTranscriber != nil { stopMicrophone() }
    }

    func finish() async throws {
        var failure: Error?
        for task in recordings {
            if case .failure(let error) = await task.result, failure == nil { failure = error }
        }
        if let failure { throw failure }
    }
}
