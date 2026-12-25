import Foundation
import HelperCore
import Testing
@testable import live_mindmap_helper

private let settingsEndpoint = URL(string: "http://127.0.0.1:4319/settings/config")!
private let missingAppGuidance = "会議アプリを選んでください"

private final class CheckRequestRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var bodies: [String] = []

    func append(_ request: URLRequest) {
        let body = request.httpBody.flatMap { String(data: $0, encoding: .utf8) } ?? ""
        lock.lock()
        bodies.append(body)
        lock.unlock()
    }

    func all() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return bodies
    }
}

private func response(_ request: URLRequest, statusCode: Int = 200) -> HTTPURLResponse {
    HTTPURLResponse(url: request.url ?? settingsEndpoint, statusCode: statusCode, httpVersion: nil, headerFields: nil)!
}

private func jsonData(_ object: [String: Any]) -> Data {
    try! JSONSerialization.data(withJSONObject: object)
}

private func status(startApp: String? = nil) -> SettingsStatus {
    SettingsStatus(
        path: "/tmp/config.json",
        exists: false,
        valid: true,
        error: nil,
        defaultName: "claude",
        judge: "off",
        start: SettingsStart(app: startApp, audio: true, screen: true),
        envModel: nil,
        envJudge: nil,
        models: [SettingsModelChoice(name: "claude", route: "claude", local: false)],
        judges: [SettingsJudgeChoice(name: "off")],
        modelDefinitions: [],
        judgeDefinitions: []
    )
}

private func makeClient(
    status: SettingsStatus,
    recorder: CheckRequestRecorder,
    checkStatusCode: Int = 200,
    checkError: String? = nil,
    startError: String? = nil
) -> SettingsClient {
    SettingsClient(endpoint: settingsEndpoint) { request in
        if request.url?.absoluteString.hasSuffix("/check") == true {
            recorder.append(request)
            if let checkError {
                return (jsonData(["error": checkError]), response(request, statusCode: checkStatusCode))
            }
            return (jsonData(["valid": true]), response(request))
        }
        if request.url?.lastPathComponent == "start-configured", let startError {
            return (jsonData(["error": startError]), response(request, statusCode: 400))
        }
        return (try JSONEncoder().encode(status), response(request))
    }
}

private func jsonObject(_ body: String) throws -> [String: Any] {
    try #require(JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])
}

@MainActor
private func waitUntil(_ condition: @MainActor () -> Bool) async -> Bool {
    for _ in 0..<100 {
        if condition() { return true }
        try? await Task.sleep(for: .milliseconds(50))
    }
    return condition()
}

@Suite("開始画面の空の会議アプリ")
@MainActor
struct StartViewModelTests {
    @Test("空のあいだは app を送らず日本語で案内し、選ぶと案内が消える")
    func emptyAppIsOmittedAndSelectionClearsGuidance() async throws {
        let recorder = CheckRequestRecorder()
        let model = StartViewModel(client: makeClient(status: status(), recorder: recorder))

        model.start()
        #expect(await waitUntil { !model.validating && model.validationError != nil })
        #expect(model.validationError == missingAppGuidance)
        #expect(!model.canStart)

        let firstBody = try jsonObject(try #require(recorder.all().first))
        #expect(!firstBody.keys.contains("app"))

        model.selectedApp = "us.zoom.xos"
        model.fieldChanged()
        #expect(model.validationError == nil)
        #expect(await waitUntil { !model.validating && model.validationError == nil && recorder.all().count == 2 })
        #expect(model.canStart)
        let selectedBody = try jsonObject(try #require(recorder.all().last))
        #expect(selectedBody["app"] as? String == "us.zoom.xos")
    }

    @Test("サーバーの未指定エラーは画面の案内と二重に出さない")
    func serverMissingAppErrorBecomesGuidance() async {
        let recorder = CheckRequestRecorder()
        let client = makeClient(
            status: status(),
            recorder: recorder,
            checkStatusCode: 400,
            checkError: "会議アプリの bundle id がありません\n開始画面で指定するか、設定ファイルの start.app に書いてください"
        )
        let model = StartViewModel(client: client)

        model.start()
        #expect(await waitUntil { !model.validating && model.validationError != nil })
        #expect(model.validationError == missingAppGuidance)
    }

    @Test("空のあいだもほかの欄の確認結果を残す")
    func otherValidationStillRunsWhileAppIsEmpty() async {
        let recorder = CheckRequestRecorder()
        let agendaError = "議題: 1 行目は `目的: …` にしてください"
        let client = makeClient(status: status(), recorder: recorder, checkStatusCode: 400, checkError: agendaError)
        let model = StartViewModel(client: client)

        model.start()
        #expect(await waitUntil { !model.validating && model.validationError != nil })
        #expect(model.validationError == "\(missingAppGuidance)\n\(agendaError)")
        #expect(recorder.all().count == 1)

        model.selectedApp = "us.zoom.xos"
        model.fieldChanged()
        #expect(model.validationError == agendaError)
    }

    @Test("英語の検証エラーはそのまま画面に出さない")
    func schemaErrorIsNotShownInEnglish() async {
        let recorder = CheckRequestRecorder()
        let schemaError = "Expected a value with a length of at least 1\n  at [\"app\"]"
        let client = makeClient(status: status(startApp: "us.zoom.xos"), recorder: recorder, checkStatusCode: 400, checkError: schemaError)
        let model = StartViewModel(client: client)

        model.start()
        #expect(await waitUntil { !model.validating && model.validationError != nil })
        #expect(model.validationError == "開始前の確認の入力がサーバーと合いません\nサーバーとアプリを同じ版に更新してください")
        #expect(model.validationError?.contains("Expected") == false)
    }

    @Test("入力を空白に戻すと確認待ちの間も案内し、再入力した値は前後の空白を除いて送る")
    func editingAppUpdatesGuidanceImmediately() async throws {
        let recorder = CheckRequestRecorder()
        let model = StartViewModel(client: makeClient(status: status(startApp: "us.zoom.xos"), recorder: recorder))
        model.start()
        try #require(await waitUntil { model.canStart })

        model.selectedApp = "  \t"
        model.fieldChanged()
        #expect(model.validationError == missingAppGuidance)
        #expect(!model.canStart)
        try #require(await waitUntil { !model.validating })
        let empty = try jsonObject(try #require(recorder.all().last))
        #expect(!empty.keys.contains("app"))

        model.selectedApp = " com.example.meeting "
        model.fieldChanged()
        #expect(model.validationError == nil)
        try #require(await waitUntil { model.canStart })
        let edited = try jsonObject(try #require(recorder.all().last))
        #expect(edited["app"] as? String == "com.example.meeting")
    }

    @Test("確認を通過しても開始時の英語の検証エラーをそのまま出さない")
    func schemaErrorOnStartIsLocalized() async throws {
        let client = makeClient(
            status: status(startApp: "us.zoom.xos"),
            recorder: CheckRequestRecorder(),
            startError: "Expected a string at [\"app\"]"
        )
        let model = StartViewModel(client: client)
        model.start()
        try #require(await waitUntil { model.canStart })
        model.startTapped()
        try #require(await waitUntil { model.errorMessage != nil })
        #expect(model.errorMessage == "会議開始の入力がサーバーと合いません\nサーバーとアプリを同じ版に更新してください")
        #expect(!model.didStartMeeting)
    }
}
