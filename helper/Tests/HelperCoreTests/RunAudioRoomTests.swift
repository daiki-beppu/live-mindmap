import AVFoundation
import Foundation
import Testing
@testable import HelperCore

private typealias AudioStream = AsyncThrowingStream<CapturedAudio, Error>
private typealias ResultStream = AsyncThrowingStream<TranscriptionResult, Error>

private enum Observation: Equatable {
    case permission, created(Track), prepared(Track), microphoneStarted, microphoneStopped
    case heard(Track, Float), forwarded(Track, String), duplicates(Bool)
    case recordingCreated(Track), recorded(Track, Float)
    case diarizerPrepared, diarizerHeard(Float), speakerEvent(HelperEvent)
}

private final class Observations: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [Observation] = []
    var values: [Observation] { lock.withLock { entries } }
    func append(_ entry: Observation) { lock.withLock { entries.append(entry) } }
}

private struct RoomTranscriber: Transcriber {
    let track: Track
    let observations: Observations
    func prepare() async throws { observations.append(.prepared(track)) }
    func transcribe(_ audio: AudioStream, origin: UInt64) async throws -> ResultStream {
        for try await item in audio {
            observations.append(.heard(track, try #require(item.buffer.floatChannelData)[0][0]))
        }
        return ResultStream { continuation in
            continuation.yield(TranscriptionResult(text: track.rawValue, isFinal: true, start: 1, end: 2))
            continuation.finish()
        }
    }
}

private struct RoomDiarizer: SpeakerDiarizer {
    let observations: Observations
    func prepare() async throws { observations.append(.diarizerPrepared) }
    func diarize(_ audio: AudioStream, origin: UInt64) async throws -> AsyncThrowingStream<SpeakerDiarization, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await item in audio {
                        observations.append(.diarizerHeard(try #require(item.buffer.floatChannelData)[0][0]))
                    }
                    continuation.yield(.segment(SpeakerSegment(start: 0, end: 1, slot: 0, isFinal: true)))
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}

private func makeRoomAudio(
    _ observations: Observations, recording: RunAudio.Recording? = nil
) -> RunAudio {
    RunAudio(
        requestMicrophonePermission: { observations.append(.permission) },
        makeTranscriber: { track in
            observations.append(.created(track))
            return RoomTranscriber(track: track, observations: observations)
        },
        startMicrophone: { _ in
            observations.append(.microphoneStarted)
            return AudioStream { continuation in
                continuation.yield(constantAudio(value: 4, frames: 1, sampleRate: 48_000, channels: 1, interleaved: false, hostTime: 123))
                continuation.finish()
            }
        },
        stopMicrophone: { observations.append(.microphoneStopped) },
        partner: .room(RunAudio.Room(makeDiarizer: { RoomDiarizer(observations: observations) })),
        recording: recording,
        splitAudio: { split($0) },
        echoCancelled: { microphone, _ in microphone },
        selfPause: SelfPause(paused: false),
        emitSpeaker: { observations.append(.speakerEvent($0)) }
    )
}

@Suite("対面会議の音声処理（room）", .timeLimit(.minutes(1)))
struct RunAudioRoomTests {
    private func relay(_ observations: Observations) -> ([(Track, ResultStream)], Bool) async throws -> Void {
        { tracks, duplicates in
            observations.append(.duplicates(duplicates))
            for (track, results) in tracks {
                for try await result in results { observations.append(.forwarded(track, result.text)) }
            }
        }
    }

    @Test("部屋のマイク音声を相手トラックとして認識・転送し、話者分離へも同じ音声を送る")
    func transcribesMicrophoneAsTheirs() async throws {
        let observations = Observations()
        let audio = makeRoomAudio(observations)
        try await audio.prepare()
        try await audio.run(origin: 123, marksDuplicates: false, relay: relay(observations))
        audio.stop()
        try await audio.finish()
        let events = observations.values
        #expect(events.contains(.permission))
        #expect(events.contains(.prepared(.相手)))
        #expect(events.contains(.microphoneStarted))
        #expect(events.contains(.heard(.相手, 4)))
        #expect(events.contains(.forwarded(.相手, "相手")))
        #expect(events.contains(.diarizerPrepared))
        #expect(events.contains(.diarizerHeard(4)))
        #expect(events.contains(.speakerEvent(.speaker(track: .相手, start: 0, end: 1, slot: 0, isFinal: true))))
        #expect(events.contains(.microphoneStopped))
        #expect(!events.contains(.created(.自分)))
        #expect(!events.contains(.prepared(.自分)))
    }

    @Test("録音は相手トラックだけを開き、自分のトラックは作らない")
    func recordsOnlyRoomAudio() async throws {
        let observations = Observations()
        let recording: RunAudio.Recording = { track, stream, _ in
            observations.append(.recordingCreated(track))
            let (output, continuation) = AudioStream.makeStream(of: CapturedAudio.self, throwing: Error.self)
            let forwarding = Task<Void, Error> {
                do {
                    for try await item in stream {
                        observations.append(.recorded(track, item.buffer.floatChannelData?[0][0] ?? -1))
                        continuation.yield(item)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                    throw error
                }
            }
            return (stream: output, finished: forwarding)
        }
        let audio = makeRoomAudio(observations, recording: recording)
        try await audio.prepare()
        try await audio.run(origin: 123, marksDuplicates: false, relay: relay(observations))
        audio.stop()
        try await audio.finish()
        let events = observations.values
        #expect(events.contains(.recordingCreated(.相手)))
        #expect(events.contains(.recorded(.相手, 4)))
        #expect(!events.contains(.recordingCreated(.自分)))
        #expect(!events.contains { if case .recorded(.自分, _) = $0 { return true }; return false })
    }
}
