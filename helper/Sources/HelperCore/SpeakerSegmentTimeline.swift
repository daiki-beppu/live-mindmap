struct SpeakerSegmentUpdate {
    let segments: [SpeakerSegment]
    let settled: Double
    let embeddingWindows: [SpeakerSegment]
    let audioRetainedFrom: Double
}

struct SpeakerSegmentTimeline {
    private struct OpenSolo {
        var slot: Int
        var start: Int
        var embeddedThrough: Int
    }

    private var processedFrames = 0
    // Why: WeSpeaker embeds clips with an all-ones mask, so embedding windows use only single-speaker frames.
    private var openSolo: OpenSolo?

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
        var embeddingWindows: [SpeakerSegment] = []
        for frame in 0..<frameCount {
            let position = processedFrames + frame
            let solo = soloActiveSlot(probabilities: probabilities, frame: frame)
            if let open = openSolo, open.slot != solo {
                if position > open.embeddedThrough {
                    embeddingWindows.append(segment(slot: open.slot, start: open.embeddedThrough, end: position, isFinal: true))
                }
                openSolo = nil
            }
            if let solo {
                if openSolo == nil {
                    openSolo = OpenSolo(slot: solo, start: position, embeddedThrough: position)
                }
                if var open = openSolo, open.slot == solo {
                    let length = open.embeddedThrough == open.start ? Self.firstWindowFrames : Self.laterWindowFrames
                    let end = position + 1
                    if end - open.embeddedThrough >= length {
                        let windowEnd = open.embeddedThrough + length
                        embeddingWindows.append(segment(slot: open.slot, start: open.embeddedThrough, end: windowEnd, isFinal: true))
                        open.embeddedThrough = windowEnd
                        openSolo = open
                    }
                }
            }
        }
        processedFrames = chunkEnd
        let retainedFrame: Int
        if let open = openSolo {
            retainedFrame = open.embeddedThrough
        } else {
            retainedFrame = processedFrames
        }
        return SpeakerSegmentUpdate(
            segments: segments,
            settled: Double(processedFrames) / 100,
            embeddingWindows: embeddingWindows,
            audioRetainedFrom: Double(retainedFrame) / 100
        )
    }

    mutating func finish() -> SpeakerSegmentUpdate {
        let remaining: [SpeakerSegment]
        if let open = openSolo, processedFrames > open.embeddedThrough {
            remaining = [segment(slot: open.slot, start: open.embeddedThrough, end: processedFrames, isFinal: true)]
        } else {
            remaining = []
        }
        openSolo = nil
        let end = Double(processedFrames) / 100
        return SpeakerSegmentUpdate(
            segments: [],
            settled: end,
            embeddingWindows: remaining,
            audioRetainedFrom: end
        )
    }

    private static let firstWindowFrames = Int(SlotMixCriteria.minSegmentSeconds * 100)
    private static let laterWindowFrames = Int(SlotMixCriteria.maxSegmentSeconds * 100)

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
