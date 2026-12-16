import Testing
@testable import HelperCore

private func probabilities(_ activity: [Set<Int>]) -> [Float] {
    activity.flatMap { active in (0..<8).map { active.contains($0) ? Float(1) : Float(0) } }
}

private func streamed(_ updates: [SpeakerSegmentUpdate], shift: Double) async throws -> [SpeakerDiarization] {
    let stream = AsyncThrowingStream<SpeakerDiarization, Error> { continuation in
        for update in updates { Nemotron3SpeakerDiarizer.yield(update, shift: shift, to: continuation) }
        continuation.finish()
    }
    var received: [SpeakerDiarization] = []
    for try await element in stream { received.append(element) }
    return received
}

@Suite("確定済みの位置")
struct SettledPositionTests {
    @Test("8 枠の 10 ms の活動を、閾値 0.5 で余白・最短長の除去なしに返す")
    func shortActivityInAllEightSlots() {
        var timeline = SpeakerSegmentTimeline()
        let update = timeline.append(probabilities: Array(repeating: Float(0.49), count: 8)
            + Array(repeating: Float(0.51), count: 8) + Array(repeating: Float(0.5), count: 8), frameCount: 3)
        let expected = (0..<8).map { SpeakerSegment(start: 0.01, end: 0.02, slot: $0, isFinal: true) }
        #expect(update.segments == expected)
        #expect(update.embeddingWindows.isEmpty)
        #expect(update.settled == 0.03)
        #expect(update.audioRetainedFrom == 0.03)
    }

    @Test("塊をまたいで続く活動は塊ごとの確定区間をすぐに出して位置を進め、短い発話は閉じた時に通しの埋め込み窓として返す")
    func openSegmentAdvancesSettledAndRetainsAudioUntilClosed() {
        var timeline = SpeakerSegmentTimeline()
        let first = timeline.append(probabilities: probabilities([[], [7], [7]]), frameCount: 3)
        #expect(first.segments == [SpeakerSegment(start: 0.01, end: 0.03, slot: 7, isFinal: true)])
        #expect(first.settled == 0.03)
        #expect(first.embeddingWindows.isEmpty)
        #expect(first.audioRetainedFrom == 0.01)

        let second = timeline.append(probabilities: probabilities([[7], [7]]), frameCount: 2)
        #expect(second.segments == [SpeakerSegment(start: 0.03, end: 0.05, slot: 7, isFinal: true)])
        #expect(second.settled == 0.05)
        #expect(second.embeddingWindows.isEmpty)
        #expect(second.audioRetainedFrom == 0.01)

        let closed = timeline.append(probabilities: probabilities([[]]), frameCount: 1)
        #expect(closed.segments.isEmpty)
        #expect(closed.settled == 0.06)
        #expect(closed.embeddingWindows == [SpeakerSegment(start: 0.01, end: 0.05, slot: 7, isFinal: true)])
        #expect(closed.audioRetainedFrom == 0.06)
    }

    @Test("重なりが起きると単独発話を閉じて重なりを除外しつつ、確定区間には両方の枠を残す")
    func overlapClosesSoloUtteranceWhileSegmentsKeepBothSlots() {
        var timeline = SpeakerSegmentTimeline()
        let first = timeline.append(probabilities: probabilities([[], [7], [0, 7]]), frameCount: 3)
        #expect(first.segments == [
            SpeakerSegment(start: 0.02, end: 0.03, slot: 0, isFinal: true),
            SpeakerSegment(start: 0.01, end: 0.03, slot: 7, isFinal: true),
        ])
        #expect(first.settled == 0.03)
        #expect(first.embeddingWindows == [SpeakerSegment(start: 0.01, end: 0.02, slot: 7, isFinal: true)])
        #expect(first.audioRetainedFrom == 0.03)

        let next = timeline.append(probabilities: probabilities([[0]]), frameCount: 1)
        #expect(next.segments == [SpeakerSegment(start: 0.03, end: 0.04, slot: 0, isFinal: true)])
        #expect(next.settled == 0.04)
        #expect(next.embeddingWindows.isEmpty)
        #expect(next.audioRetainedFrom == 0.03)

        let ended = timeline.finish()
        #expect(ended.embeddingWindows == [SpeakerSegment(start: 0.03, end: 0.04, slot: 0, isFinal: true)])
        #expect(ended.audioRetainedFrom == 0.04)
    }

    @Test("発話の途中に重なりが入ると、重なりを除外して前後の単独区間を別の embeddingWindows として返す")
    func overlapInMiddleSplitsSoloUtterances() {
        var timeline = SpeakerSegmentTimeline()
        let update = timeline.append(
            probabilities: probabilities([[2], [2], [2, 5], [2, 5], [2], [2], []]),
            frameCount: 7
        )
        #expect(update.segments == [
            SpeakerSegment(start: 0, end: 0.06, slot: 2, isFinal: true),
            SpeakerSegment(start: 0.02, end: 0.04, slot: 5, isFinal: true),
        ])
        #expect(update.embeddingWindows == [
            SpeakerSegment(start: 0, end: 0.02, slot: 2, isFinal: true),
            SpeakerSegment(start: 0.04, end: 0.06, slot: 2, isFinal: true),
        ])
        #expect(update.settled == 0.07)
        #expect(update.audioRetainedFrom == 0.07)
    }

    @Test("単独発話が続いても、2 秒で最初の埋め込み窓を出し、それ以降は 10 秒ごとに区切る")
    func continuousSoloYieldsEmbeddingWindowsBeforeSilence() {
        var timeline = SpeakerSegmentTimeline()
        let first = timeline.append(probabilities: probabilities(Array(repeating: [2], count: 100)), frameCount: 100)
        #expect(first.embeddingWindows.isEmpty)
        #expect(first.audioRetainedFrom == 0)

        let second = timeline.append(probabilities: probabilities(Array(repeating: [2], count: 100)), frameCount: 100)
        #expect(second.embeddingWindows == [SpeakerSegment(start: 0, end: 2, slot: 2, isFinal: true)])
        #expect(second.audioRetainedFrom == 2)

        let continued = timeline.append(probabilities: probabilities(Array(repeating: [2], count: 500)), frameCount: 500)
        #expect(continued.embeddingWindows.isEmpty)
        #expect(continued.audioRetainedFrom == 2)

        let closed = timeline.append(probabilities: probabilities([[]]), frameCount: 1)
        #expect(closed.embeddingWindows == [SpeakerSegment(start: 2, end: 7, slot: 2, isFinal: true)])
        #expect(closed.audioRetainedFrom == 7.01)
    }

    @Test("12 秒の単独発話では、埋め込み窓が重ならず、終了時に同じ音声を二度出さない")
    func longSoloEmbeddingWindowsDoNotOverlap() {
        var timeline = SpeakerSegmentTimeline()
        let update = timeline.append(probabilities: probabilities(Array(repeating: [2], count: 1200)), frameCount: 1200)

        #expect(update.embeddingWindows == [
            SpeakerSegment(start: 0, end: 2, slot: 2, isFinal: true),
            SpeakerSegment(start: 2, end: 12, slot: 2, isFinal: true),
        ])
        #expect(update.audioRetainedFrom == 12)
        #expect(timeline.finish().embeddingWindows.isEmpty)
    }

    @Test("無音の塊でも処理した末尾まで位置が進む")
    func positionAdvancesDuringSilence() {
        var timeline = SpeakerSegmentTimeline()
        for count in 1...3 {
            let update = timeline.append(probabilities: probabilities(Array(repeating: [], count: 10)), frameCount: 10)
            #expect(update.segments.isEmpty)
            #expect(update.embeddingWindows.isEmpty)
            #expect(update.settled == Double(count) / 10)
            #expect(update.audioRetainedFrom == Double(count) / 10)
        }
    }

    @Test("終了時は未閉鎖区間を embeddingWindows として返し、segments は重複させない。再度終了しても空")
    func trailingUtterancesCloseAtTheEndWithoutDuplicatingSegments() {
        var timeline = SpeakerSegmentTimeline()
        let first = timeline.append(probabilities: probabilities([[2], [2], [2]]), frameCount: 3)
        #expect(first.segments == [SpeakerSegment(start: 0, end: 0.03, slot: 2, isFinal: true)])
        #expect(first.embeddingWindows.isEmpty)
        #expect(first.audioRetainedFrom == 0)

        let empty = timeline.append(probabilities: [], frameCount: 0)
        #expect(empty.segments.isEmpty)
        #expect(empty.embeddingWindows.isEmpty)

        let ended = timeline.finish()
        #expect(ended.segments.isEmpty)
        #expect(ended.embeddingWindows == [SpeakerSegment(start: 0, end: 0.03, slot: 2, isFinal: true)])
        #expect(ended.settled == 0.03)
        #expect(ended.audioRetainedFrom == 0.03)

        let again = timeline.finish()
        #expect(again.segments.isEmpty)
        #expect(again.embeddingWindows.isEmpty)
    }

    @Test("入力なしで終了しても区間を作らない")
    func emptyStreamHasNoSegments() {
        var timeline = SpeakerSegmentTimeline()
        let ended = timeline.finish()
        #expect(ended.segments.isEmpty)
        #expect(ended.embeddingWindows.isEmpty)
        #expect(ended.settled == 0)
        #expect(ended.audioRetainedFrom == 0)
    }

    @Test("同じ更新では確定区間・位置の順に出し、すべての時刻に同じ補正を足す")
    func yieldEmitsSegmentsThenPosition() async throws {
        var timeline = SpeakerSegmentTimeline()
        let update = timeline.append(probabilities: probabilities([[0], [0, 7], [7]]), frameCount: 3)
        let received = try await streamed([update], shift: 1.5)
        #expect(received == [.segment(SpeakerSegment(start: 1.5, end: 1.52, slot: 0, isFinal: true)),
            .segment(SpeakerSegment(start: 1.51, end: 1.53, slot: 7, isFinal: true)), .settled(to: 1.53)])
    }

    @Test("連続した塊と終了のどの段でも、位置の後にその位置より前で始まる確定区間を出さず、活動を落とさない", arguments: [1, 2, 3, 5])
    func yieldNeverEmitsFinalSegmentBehindPosition(seed: Int) async throws {
        var random = UInt64(seed)
        var timeline = SpeakerSegmentTimeline()
        var updates: [SpeakerSegmentUpdate] = []
        var activeFrameCount = 0
        for _ in 0..<40 {
            var activity: [Set<Int>] = []
            for _ in 0..<7 {
                random = random &* 6_364_136_223_846_793_005 &+ 1
                let active = Set((0..<8).filter { (random >> $0) & 1 == 1 })
                activeFrameCount += active.count
                activity.append(active)
            }
            updates.append(timeline.append(probabilities: probabilities(activity), frameCount: 7))
        }
        updates.append(timeline.finish())
        let received = try await streamed(updates, shift: 1.5)
        var position = -Double.infinity
        var finalFrameCount = 0
        for element in received {
            switch element {
            case .settled(let to):
                #expect(to >= position)
                position = to
            case .segment(let segment) where segment.isFinal:
                #expect(segment.start >= position - 1e-9)
                finalFrameCount += Int(((segment.end - segment.start) * 100).rounded())
            case .segment, .mixed, .centroid: break
            }
        }
        #expect(finalFrameCount == activeFrameCount)
        #expect(position == 4.3)
    }
}
