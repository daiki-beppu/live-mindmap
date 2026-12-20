import Testing
import HelperCore

@Suite("room の引数解釈（parseRoomArguments）")
struct RoomArgumentsTests {
    private let deadline = ["--close-deadline-ms", "3000"]

    @Test("--app なしで解析でき、既定値は port=8765・audioDir=nil・origin=nil・audioIndex=1")
    func parsesWithoutApp() throws {
        let args = try parseRoomArguments(deadline).get()
        #expect(args.port == 8765)
        #expect(args.closeDeadline == .milliseconds(3000))
        #expect(args.audioDir == nil)
        #expect(args.origin == nil)
        #expect(args.audioIndex == 1)
    }

    @Test("--port・--audio-dir・--origin・--audio-index を読む")
    func readsSharedOptions() throws {
        let args = try parseRoomArguments(deadline + [
            "--port", "12345", "--audio-dir", "/tmp/session", "--origin", "9007199254740993", "--audio-index", "3",
        ]).get()
        #expect(args.port == 12345)
        #expect(args.audioDir == "/tmp/session")
        #expect(args.origin == 9_007_199_254_740_993)
        #expect(args.audioIndex == 3)
    }

    @Test("自分の休止の引数は room では受け付けない", arguments: [
        ["--self-manual", "pause"], ["--self-basis", "using"], ["--self-last-known", "idle"], ["--self-idle-for", "1.5"],
    ])
    func selfPauseArgumentsAreRejected(flag: [String]) {
        guard case .failure = parseRoomArguments(deadline + flag) else {
            Issue.record("\(flag) を受け付けた")
            return
        }
    }

    @Test("--app と --no-screen は不明な引数として拒否される", arguments: [
        ["--app", "us.zoom.xos"], ["--no-screen"],
    ])
    func meetingArgumentsAreRejected(flag: [String]) {
        guard case .failure = parseRoomArguments(deadline + flag) else {
            Issue.record("\(flag) を受け付けた")
            return
        }
    }

    @Test("--close-deadline-ms がないと拒否される")
    func missingCloseDeadline() {
        #expect(throws: RunArgumentsError.self) { try parseRoomArguments(["--port", "1234"]).get() }
    }
}
