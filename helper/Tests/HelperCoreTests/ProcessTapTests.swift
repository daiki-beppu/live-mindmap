import Testing
@testable import HelperCore

@Suite("プロセスタップの開始と停止", .timeLimit(.minutes(1)))
struct ProcessTapTests {
    @Test("start より前に stop が呼ばれたら、start は何も作らず、要素のない終わった流れを返す")
    func stopBeforeStartYieldsFinishedStream() async throws {
        let tap = ProcessTap(targets: [])
        tap.stop()
        let stream = try tap.start()
        var count = 0
        for try await _ in stream { count += 1 }
        #expect(count == 0)
    }

    @Test("タップの申告が 48 kHz でも、集約デバイスの実レートが 24 kHz なら配送レートとして 24 kHz を使う")
    func sampleRateFollowsAggregateClock() {
        #expect(processTapSampleRate(tapRate: 48_000, aggregateNominalRate: 24_000) == 24_000)
        #expect(processTapSampleRate(tapRate: 48_000, aggregateNominalRate: 16_000) == 16_000)
    }

    @Test("集約デバイスのレートが読めない・不正ならタップの申告を使う")
    func invalidAggregateRateKeepsTapClaim() {
        #expect(processTapSampleRate(tapRate: 48_000, aggregateNominalRate: nil) == 48_000)
        #expect(processTapSampleRate(tapRate: 48_000, aggregateNominalRate: 0) == 48_000)
        #expect(processTapSampleRate(tapRate: 48_000, aggregateNominalRate: -24_000) == 48_000)
        #expect(processTapSampleRate(tapRate: 48_000, aggregateNominalRate: .nan) == 48_000)
    }

    @Test("stop は何度呼んでもよい")
    func stopIsIdempotent() {
        let tap = ProcessTap(targets: [])
        tap.stop()
        tap.stop()
    }
}
