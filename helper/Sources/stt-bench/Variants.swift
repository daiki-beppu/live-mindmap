import AVFoundation
import CoreMedia
import Foundation
import HelperCore
import Speech

struct Variant {
    var name: String
    var detail: String
    var reporting: Set<SpeechTranscriber.ReportingOption> = [.volatileResults, .fastResults]
    var attributes: Set<SpeechTranscriber.ResultAttributeOption> = [.audioTimeRange]
    var preset: SpeechTranscriber.Preset?
    var detector: SpeechDetector.SensitivityLevel?
    var finalizeAfterQuiet: Double?
    var priority: TaskPriority?
    var prepareBeforeAnalyze = false
    var ignoresResourceLimits = false
    var usesVocabulary = false
    var contextAtInit = false
    var dictation = false
}

struct Vocabulary {
    var strings: [String]
    var at: Double
}

let variants: [Variant] = [
    Variant(name: "baseline", detail: "本番の設定（volatile + fast, audioTimeRange）"),
    Variant(name: "no-fast", detail: "volatileResults のみ（fastResults なし）", reporting: [.volatileResults]),
    Variant(name: "final-only", detail: "途中結果なし（fastResults のみ）", reporting: [.fastResults]),
    Variant(name: "alternatives", detail: "volatile + fast + alternativeTranscriptions", reporting: [.volatileResults, .fastResults, .alternativeTranscriptions]),
    Variant(name: "confidence", detail: "attributeOptions に transcriptionConfidence を足す", attributes: [.audioTimeRange, .transcriptionConfidence]),
    Variant(name: "preset-progressive", detail: "Preset.timeIndexedProgressiveTranscription", preset: .timeIndexedProgressiveTranscription),
    Variant(name: "detector-low", detail: "SpeechDetector（感度 low）を足す", detector: .low),
    Variant(name: "detector-medium", detail: "SpeechDetector（感度 medium）を足す", detector: .medium),
    Variant(name: "detector-high", detail: "SpeechDetector（感度 high）を足す", detector: .high),
    Variant(name: "finalize-1s", detail: "1 秒更新がなければ finalize(through:)", finalizeAfterQuiet: 1),
    Variant(name: "finalize-2s", detail: "2 秒更新がなければ finalize(through:)", finalizeAfterQuiet: 2),
    Variant(name: "finalize-3s", detail: "3 秒更新がなければ finalize(through:)", finalizeAfterQuiet: 3),
    Variant(name: "priority", detail: "Options(priority: .userInitiated, modelRetention: .processLifetime)", priority: .userInitiated),
    Variant(name: "prepare", detail: "入力を始める前に prepareToAnalyze(in:)", prepareBeforeAnalyze: true),
    Variant(name: "ignore-limits", detail: "ignoresResourceLimits（macOS 27 以降）", priority: .userInitiated, ignoresResourceLimits: true),
    Variant(name: "vocab", detail: "本番の設定 + --vocab の語彙を contextualStrings（.general）に渡す", usesVocabulary: true),
    Variant(name: "vocab-init", detail: "vocab と同じ。語彙は SpeechAnalyzer の init の analysisContext で渡す", usesVocabulary: true, contextAtInit: true),
    Variant(name: "dictation", detail: "DictationTranscriber（progressiveLongDictation）", dictation: true),
    Variant(name: "dictation-vocab", detail: "dictation + --vocab の語彙を contextualStrings（.general）に渡す", usesVocabulary: true, dictation: true),
]

func makeTranscriber(_ variant: Variant, vocabulary: Vocabulary? = nil) -> any Transcriber {
    variant.name == "baseline" ? SpeechAnalyzerTranscriber() : BenchTranscriber(variant, vocabulary: vocabulary)
}

final class BenchTranscriber: Transcriber, @unchecked Sendable {
    private let variant: Variant
    private let locale = Locale(identifier: "ja-JP")
    private let transcriber: SpeechTranscriber?
    private let dictation: DictationTranscriber?
    private let detector: SpeechDetector?
    private let vocabulary: Vocabulary?
    private var analyzerFormat: AVAudioFormat?

    init(_ variant: Variant, vocabulary: Vocabulary? = nil) {
        self.variant = variant
        self.vocabulary = variant.usesVocabulary ? vocabulary : nil
        if variant.dictation {
            transcriber = nil
            dictation = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
        } else if let preset = variant.preset {
            dictation = nil
            transcriber = SpeechTranscriber(locale: locale, preset: preset)
        } else {
            dictation = nil
            transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: variant.reporting, attributeOptions: variant.attributes)
        }
        detector = variant.detector.map { SpeechDetector(detectionOptions: .init(sensitivityLevel: $0), reportResults: false) }
    }

    private var modules: [any SpeechModule] {
        let main: any SpeechModule = transcriber ?? dictation!
        return detector.map { [main, $0] } ?? [main]
    }

    private var options: SpeechAnalyzer.Options? {
        guard let priority = variant.priority else { return nil }
        #if compiler(>=6.4)
        if variant.ignoresResourceLimits, #available(macOS 27, *) {
            return SpeechAnalyzer.Options(priority: priority, modelRetention: .processLifetime, ignoresResourceLimits: true)
        }
        #endif
        return SpeechAnalyzer.Options(priority: priority, modelRetention: .processLifetime)
    }

    func prepare() async throws {
        guard await SpeechTranscriber.supportedLocale(equivalentTo: locale) != nil else {
            throw TranscriberError.unsupportedLocale(locale.identifier)
        }
        if let request = try await AssetInventory.assetInstallationRequest(supporting: modules) {
            try await request.downloadAndInstall()
        }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: modules) else {
            throw TranscriberError.noCompatibleFormat
        }
        analyzerFormat = format
    }

    func transcribe(_ audio: AsyncThrowingStream<CapturedAudio, Error>, origin: UInt64) async throws -> AsyncThrowingStream<TranscriptionResult, Error> {
        guard let format = analyzerFormat else { throw TranscriberError.noCompatibleFormat }
        let (inputs, inputBuilder) = AsyncStream.makeStream(of: AnalyzerInput.self)
        let context = vocabulary.map { vocabulary in
            let context = AnalysisContext()
            context.contextualStrings[.general] = vocabulary.strings
            return (context, at: vocabulary.at)
        }
        let analyzer: SpeechAnalyzer
        if variant.contextAtInit, let context, context.at <= 0 {
            analyzer = SpeechAnalyzer(inputSequence: inputs, modules: modules, options: options, analysisContext: context.0)
        } else {
            analyzer = SpeechAnalyzer(modules: modules, options: options)
            if let context, context.at <= 0 { try await analyzer.setContext(context.0) }
            if variant.prepareBeforeAnalyze { try await analyzer.prepareToAnalyze(in: format) }
            try await analyzer.start(inputSequence: inputs)
        }
        if context != nil {
            logToStderr("context: \(await analyzer.context.contextualStrings[.general]?.count ?? 0) 語")
        }

        let results = resultStream()
        let quiet = variant.finalizeAfterQuiet
        let progress = ResultProgress()
        return AsyncThrowingStream { continuation in
            let feeder = Task {
                var converter: AVAudioConverter?
                var fed = 0.0
                var pendingContext = context.flatMap { $0.at > 0 ? $0 : nil }
                do {
                    for try await captured in audio {
                        let buffer = captured.buffer
                        if let pending = pendingContext, fed >= pending.at {
                            try await analyzer.setContext(pending.0)
                            logToStderr("setContext at \(fed)s")
                            pendingContext = nil
                        }
                        fed += Double(buffer.frameLength) / buffer.format.sampleRate
                        if converter == nil { converter = AVAudioConverter(from: buffer.format, to: format) }
                        guard let converter else { throw TranscriberError.conversionFailed("\(buffer.format) → \(format)") }
                        inputBuilder.yield(AnalyzerInput(buffer: try SpeechAnalyzerTranscriber.convert(buffer, with: converter, to: format)))
                    }
                    inputBuilder.finish()
                    try await analyzer.finalizeAndFinishThroughEndOfInput()
                } catch {
                    inputBuilder.finish()
                    continuation.finish(throwing: error)
                    await analyzer.cancelAndFinishNow()
                }
            }
            let collector = Task {
                do {
                    for try await result in results {
                        if !result.isFinal { progress.record(volatileEnd: result.end) } else { progress.recordFinal(through: result.end) }
                        continuation.yield(result)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            let watchdog = quiet.map { quiet in
                Task {
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .milliseconds(100))
                        let outcome = await finalizeStep(progress: progress, quiet: quiet) { end in
                            try await analyzer.finalize(through: CMTime(seconds: end, preferredTimescale: 600))
                        }
                        switch outcome {
                        case .idle: break
                        case let .finalized(end): logToStderr("finalize(through: \(end)) ok")
                        case let .failed(end, message): logToStderr("finalize(through: \(end)) failed: \(message)")
                        }
                    }
                }
            }
            continuation.onTermination = { _ in
                feeder.cancel()
                collector.cancel()
                watchdog?.cancel()
            }
        }
    }
}

extension BenchTranscriber {
    fileprivate func resultStream() -> AsyncThrowingStream<TranscriptionResult, Error> {
        func convert(text: AttributedString, isFinal: Bool, range: CMTimeRange) -> TranscriptionResult {
            TranscriptionResult(
                text: String(text.characters),
                isFinal: isFinal,
                start: range.start.isNumeric ? range.start.seconds : 0,
                end: range.end.isNumeric ? range.end.seconds : 0
            )
        }
        let transcriber = self.transcriber
        let dictation = self.dictation
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    if let transcriber {
                        for try await r in transcriber.results { continuation.yield(convert(text: r.text, isFinal: r.isFinal, range: r.range)) }
                    } else if let dictation {
                        for try await r in dictation.results { continuation.yield(convert(text: r.text, isFinal: r.isFinal, range: r.range)) }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}

private func logToStderr(_ line: String) {
    FileHandle.standardError.write(Data((line + "\n").utf8))
}

enum FinalizeOutcome: Equatable {
    case idle
    case finalized(through: Double)
    case failed(through: Double, message: String)
}

func finalizeStep(progress: ResultProgress, quiet: Double, finalize: (Double) async throws -> Void) async -> FinalizeOutcome {
    guard let end = progress.quietEnd(for: quiet) else { return .idle }
    do {
        try await finalize(end)
        progress.markFinalized(through: end)
        return .finalized(through: end)
    } catch {
        return .failed(through: end, message: "\(error)")
    }
}

final class ResultProgress: @unchecked Sendable {
    private let lock = NSLock()
    private var lastUpdate: ContinuousClock.Instant?
    private var volatileEnd = 0.0
    private var finalizedThrough = 0.0

    func record(volatileEnd end: Double) {
        lock.lock()
        defer { lock.unlock() }
        lastUpdate = .now
        volatileEnd = max(volatileEnd, end)
    }

    func recordFinal(through end: Double) {
        lock.lock()
        defer { lock.unlock() }
        finalizedThrough = max(finalizedThrough, end)
    }

    func quietEnd(for quiet: Double) -> Double? {
        lock.lock()
        defer { lock.unlock() }
        guard let lastUpdate, volatileEnd > finalizedThrough, lastUpdate.duration(to: .now) >= .seconds(quiet) else { return nil }
        return volatileEnd
    }

    func markFinalized(through end: Double) {
        lock.lock()
        defer { lock.unlock() }
        finalizedThrough = max(finalizedThrough, end)
    }
}
