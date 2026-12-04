struct SpeakerSegmentUpdate {
    let segments: [SpeakerSegment]
    let settled: Double
    let closedUtterances: [SpeakerSegment]
    let audioRetainedFrom: Double
}

struct SpeakerSegmentTimeline {
    private var processedFrames = 0
    // Why: WeSpeaker embeds clips with an all-ones mask, so closedUtterances tracks only single-speaker frames.
    private var openSolo: (slot: Int, start: Int)?

    mutating func append(probabilities: [Float], frameCount: Int) -> SpeakerSegmentUpdate {
        precondition(probabilities.count == frameCount * 8)
        let chunkEnd = processedFrames + frameCount
        var segments: [SpeakerSegment] = []
        for slot in 0..<8 {
            var sliceStart: Int?
            for frame in 0..<frameCount {
                let position = processedFrames + frame
                if probabilities[frame * 8 + slot] > 0.5 {
                    if sliceStart == nil { sliceStart = position }
                } else if let start = sliceStart {
                    segments.append(segment(slot: slot, start: start, end: position, isFinal: true))
                    sliceStart = nil
                }
            }
            if let start = sliceStart {
                segments.append(segment(slot: slot, start: start, end: chunkEnd, isFinal: true))
            }
        }
        var closedUtterances: [SpeakerSegment] = []
        for frame in 0..<frameCount {
            let position = processedFrames + frame
            let solo = soloActiveSlot(probabilities: probabilities, frame: frame)
            if let open = openSolo, open.slot != solo {
                closedUtterances.append(segment(slot: open.slot, start: open.start, end: position, isFinal: true))
                openSolo = nil
            }
            if let solo, openSolo == nil {
                openSolo = (slot: solo, start: position)
            }
        }
        processedFrames = chunkEnd
        let retainedFrame = openSolo?.start ?? processedFrames
        return SpeakerSegmentUpdate(
            segments: segments,
            settled: Double(processedFrames) / 100,
            closedUtterances: closedUtterances,
            audioRetainedFrom: Double(retainedFrame) / 100
        )
    }

    mutating func finish() -> SpeakerSegmentUpdate {
        let remaining = openSolo.map { [segment(slot: $0.slot, start: $0.start, end: processedFrames, isFinal: true)] } ?? []
        openSolo = nil
        let end = Double(processedFrames) / 100
        return SpeakerSegmentUpdate(
            segments: [],
            settled: end,
            closedUtterances: remaining,
            audioRetainedFrom: end
        )
    }

    private func soloActiveSlot(probabilities: [Float], frame: Int) -> Int? {
        var found: Int?
        for slot in 0..<8 where probabilities[frame * 8 + slot] > 0.5 {
            if found != nil { return nil }
            found = slot
        }
        return found
    }

    private func segment(slot: Int, start: Int, end: Int, isFinal: Bool) -> SpeakerSegment {
        SpeakerSegment(start: Double(start) / 100, end: Double(end) / 100, slot: slot, isFinal: isFinal)
    }
}
