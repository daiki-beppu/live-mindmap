struct SpeakerSegmentUpdate {
    let segments: [SpeakerSegment]
    let settled: Double
    let closedUtterances: [SpeakerSegment]
    let audioRetainedFrom: Double
}

struct SpeakerSegmentTimeline {
    private var processedFrames = 0
    private var openStarts: [Int?] = Array(repeating: nil, count: 8)

    mutating func append(probabilities: [Float], frameCount: Int) -> SpeakerSegmentUpdate {
        precondition(probabilities.count == frameCount * 8)
        let chunkEnd = processedFrames + frameCount
        var segments: [SpeakerSegment] = []
        var closedUtterances: [SpeakerSegment] = []
        for slot in 0..<8 {
            var sliceStart: Int?
            for frame in 0..<frameCount {
                let position = processedFrames + frame
                if probabilities[frame * 8 + slot] > 0.5 {
                    if sliceStart == nil { sliceStart = position }
                    if openStarts[slot] == nil { openStarts[slot] = position }
                } else {
                    if let start = sliceStart {
                        segments.append(segment(slot: slot, start: start, end: position, isFinal: true))
                        sliceStart = nil
                    }
                    if let openStart = openStarts[slot] {
                        closedUtterances.append(segment(slot: slot, start: openStart, end: position, isFinal: true))
                        openStarts[slot] = nil
                    }
                }
            }
            if let start = sliceStart {
                segments.append(segment(slot: slot, start: start, end: chunkEnd, isFinal: true))
            }
        }
        processedFrames = chunkEnd
        let retainedFrame = openStarts.compactMap { $0 }.min() ?? processedFrames
        return SpeakerSegmentUpdate(
            segments: segments,
            settled: Double(processedFrames) / 100,
            closedUtterances: closedUtterances,
            audioRetainedFrom: Double(retainedFrame) / 100
        )
    }

    mutating func finish() -> SpeakerSegmentUpdate {
        let remaining = openStarts.enumerated().compactMap { slot, start in
            start.map { segment(slot: slot, start: $0, end: processedFrames, isFinal: true) }
        }
        openStarts = Array(repeating: nil, count: 8)
        let end = Double(processedFrames) / 100
        return SpeakerSegmentUpdate(
            segments: [],
            settled: end,
            closedUtterances: remaining,
            audioRetainedFrom: end
        )
    }

    private func segment(slot: Int, start: Int, end: Int, isFinal: Bool) -> SpeakerSegment {
        SpeakerSegment(start: Double(start) / 100, end: Double(end) / 100, slot: slot, isFinal: isFinal)
    }
}
