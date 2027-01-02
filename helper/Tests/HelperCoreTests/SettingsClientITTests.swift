import Foundation
import Testing
@testable import HelperCore

private let settingsEndpoint = URL(string: "http://127.0.0.1:4319/settings/config")!

private func settingsJSON(defaultName: String = "claude", judge: String = "jev") -> Data {
    Data("""
    {
      "path": "/tmp/config.json",
      "exists": true,
      "valid": true,
      "default": "\(defaultName)",
      "judge": "\(judge)",
      "start": { "app": "us.zoom.xos", "vocab": "港南店\\nZendesk", "criteria": "運用負荷", "audio": false, "screen": false },
      "envModel": "careful",
      "models": [
        { "name": "claude", "route": "claude", "local": false },
        { "name": "apple", "route": "apple", "local": true },
        { "name": "chatgpt", "route": "chatgpt", "local": false },
        { "name": "antigravity", "route": "antigravity", "local": false },
        { "name": "devin", "route": "devin", "local": false }
      ],
      "judges": [
        { "name": "jev", "timeoutMs": 1000 },
        { "name": "off" }
      ],
      "modelDefinitions": [
        { "name": "claude", "route": "claude", "builtIn": true, "editable": false, "local": false, "model": "claude-sonnet-5-5" },
        { "name": "apple", "route": "apple", "builtIn": true, "editable": false, "local": true },
        { "name": "chatgpt", "route": "chatgpt", "builtIn": true, "editable": false, "local": false, "model": "gpt-6-luna" },
        { "name": "antigravity", "route": "antigravity", "builtIn": true, "editable": false, "local": false, "model": "gemini-4-neon-medium", "efforts": ["low", "medium", "high", "xhigh"] },
        { "name": "devin", "route": "devin", "builtIn": true, "editable": false, "local": false, "model": "swe" }
      ],
      "judgeDefinitions": [
        { "name": "jev", "route": "system-one", "builtIn": true, "editable": false, "apiKeyEnv": "TYPESAFE_AI_API_KEY", "timeoutMs": 1000 },
        { "name": "off", "builtIn": true, "editable": false }
      ],
      "modelTransferTokenPath": "/tmp/live-mindmap-test.token"
    }
    """.utf8)
}

private func response(_ statusCode: Int) -> HTTPURLResponse {
    HTTPURLResponse(url: settingsEndpoint, statusCode: statusCode, httpVersion: nil, headerFields: nil)!
}

private final class RequestRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: [URLRequest] = []

    func append(_ request: URLRequest) {
        lock.lock()
        recorded.append(request)
        lock.unlock()
    }

    func all() -> [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return recorded
    }
}

private func makeTransferTokenFile(_ token: String) throws -> (root: URL, path: String) {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let directory = root.appendingPathComponent("sessions.model-transfer")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let path = directory.appendingPathComponent("4319.token").path
    try Data(token.utf8).write(to: URL(fileURLWithPath: path))
    return (root, path)
}

@Suite("設定サーバーのクライアント", .timeLimit(.minutes(1)))
struct SettingsClientITTests {

    @Test("モデル転送の合図はサーバーが示すファイルからその都度読む")
    func readModelTransferToken() throws {
        let tokenFile = try makeTransferTokenFile("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n")
        defer { try? FileManager.default.removeItem(at: tokenFile.root) }

        #expect(SettingsClient.readModelTransferToken(atPath: tokenFile.path) == "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        #expect(SettingsClient.readModelTransferToken(atPath: tokenFile.root.appendingPathComponent("missing").path) == nil)
        try Data("not-a-transfer-token".utf8).write(to: URL(fileURLWithPath: tokenFile.path))
        #expect(SettingsClient.readModelTransferToken(atPath: tokenFile.path) == nil)
    }

    @Test("GET は設定・選択肢・環境変数の表示を読む")
    func readStatus() async throws {
        let client = SettingsClient(endpoint: settingsEndpoint) { _ in
            (settingsJSON(), response(200))
        }
        let status = try await client.status()
        #expect(status.path == "/tmp/config.json")
        #expect(status.`default` == "claude")
        #expect(status.judge == "jev")
        #expect(status.start == SettingsStart(app: "us.zoom.xos", vocab: "港南店\nZendesk", criteria: "運用負荷", audio: false, screen: false))
        #expect(status.envModel == "careful")
        #expect(status.envJudge == nil)
        #expect(status.models.map(\.name) == ["claude", "apple", "chatgpt", "antigravity", "devin"])
        #expect(status.judges.map(\.name) == ["jev", "off"])
        #expect(status.modelDefinitions.first { $0.name == "antigravity" }?.efforts == ["low", "medium", "high", "xhigh"])
        #expect(status.modelTransferTokenPath == "/tmp/live-mindmap-test.token")
    }

    @Test("POST は default・judge・会議開始の既定を JSON で送り、保存後の設定を読む")
    func saveStatus() async throws {
        let recorder = RequestRecorder()
        let client = SettingsClient(endpoint: settingsEndpoint) { request in
            recorder.append(request)
            return (settingsJSON(defaultName: "apple", judge: "off"), response(200))
        }
        let start = SettingsStartPatch(app: "us.zoom.xos", vocab: "港南店\nZendesk", audio: false, screen: true)
        let saved = try await client.save(defaultName: "apple", judge: "off", start: start)
        #expect(saved.`default` == "apple")
        #expect(saved.judge == "off")

        let request = try #require(recorder.all().first)
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let posted = try JSONDecoder().decode(SettingsSaveBody.self, from: try #require(request.httpBody))
        #expect(posted == SettingsSaveBody(defaultName: "apple", judge: "off", start: start))

        let bodyData = try #require(request.httpBody)
        let raw = try #require(String(data: bodyData, encoding: .utf8))
        #expect(!raw.contains("criteria"))
    }

    @Test("変えない default・judge は POST 本体に入れない")
    func omitsUnchangedModels() async throws {
        let recorder = RequestRecorder()
        let client = SettingsClient(endpoint: settingsEndpoint) { request in
            recorder.append(request)
            return (settingsJSON(), response(200))
        }
        _ = try await client.save(defaultName: nil, judge: nil, start: SettingsStartPatch(audio: false))

        let bodyData = try #require(recorder.all().first?.httpBody)
        let raw = try #require(String(data: bodyData, encoding: .utf8))
        #expect(!raw.contains("\"default\""))
        #expect(!raw.contains("\"judge\""))
        #expect(raw.contains("\"audio\":false"))
    }

    @Test("カスタム定義の追加・削除を POST 本体に入れる")
    func saveDefinitions() async throws {
        let recorder = RequestRecorder()
        let tokenFile = try makeTransferTokenFile("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        defer { try? FileManager.default.removeItem(at: tokenFile.root) }
        let client = SettingsClient(endpoint: settingsEndpoint) { request in
            recorder.append(request)
            return (settingsJSON(), response(200))
        }
        let models = SettingsModelsPatch(upsert: [SettingsModelDefinitionPatch(name: "my-runtime", route: "openai-compatible", model: "qwen", url: "http://127.0.0.1:11434/v1", apiKeyEnv: "MY_RUNTIME_KEY", images: false, maxTokens: 900)])
        let judges = SettingsJudgesPatch(remove: ["old-judge"])
        _ = try await client.save(defaultName: nil, judge: nil, start: nil, models: models, judges: judges, modelTransferTokenPath: tokenFile.path)

        let bodyData = try #require(recorder.all().first?.httpBody)
        let posted = try JSONDecoder().decode(SettingsSaveBody.self, from: bodyData)
        #expect(posted.models == models)
        #expect(posted.judges == judges)
        #expect(recorder.all().first?.value(forHTTPHeaderField: "x-live-mindmap-model-token") == "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        let raw = try #require(String(data: bodyData, encoding: .utf8))
        #expect(raw.contains("MY_RUNTIME_KEY"))
        #expect(!raw.contains("secret"))

        try Data("fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210".utf8).write(to: URL(fileURLWithPath: tokenFile.path))
        _ = try await client.save(defaultName: nil, judge: nil, start: nil, models: models, judges: judges, modelTransferTokenPath: tokenFile.path)
        #expect(recorder.all().last?.value(forHTTPHeaderField: "x-live-mindmap-model-token") == "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210")

        let arbitraryPath = tokenFile.root.appendingPathComponent("arbitrary").path
        try Data("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".utf8).write(to: URL(fileURLWithPath: arbitraryPath))
        _ = try await client.save(defaultName: nil, judge: nil, start: nil, models: models, judges: judges, modelTransferTokenPath: arbitraryPath)
        #expect(recorder.all().last?.value(forHTTPHeaderField: "x-live-mindmap-model-token") == nil)
    }

    @Test("開始前の確認と会議開始は名前解決の経路へ POST する")
    func startMeeting() async throws {
        let recorder = RequestRecorder()
        let tokenFile = try makeTransferTokenFile("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        defer { try? FileManager.default.removeItem(at: tokenFile.root) }
        let client = SettingsClient(endpoint: settingsEndpoint) { request in
            recorder.append(request)
            if request.url?.absoluteString.hasSuffix("/check") == true {
                return (Data(#"{"valid":true}"#.utf8), response(200))
            }
            return (Data(#"{"dir":"/tmp/session","warnings":["警告"]}"#.utf8), response(200))
        }
        let start = ConfiguredMeetingStart(app: "us.zoom.xos", title: "週次", model: "antigravity", judge: "off", effort: "high", vocab: "港南店", criteria: "品質", agenda: "目的: 決める\n1. 現状", audio: false, screen: false, screenPicker: true)
        let check = try await client.checkMeeting(start)
        #expect(check.valid)
        let started = try await client.startMeeting(start, modelTransferTokenPath: tokenFile.path)
        #expect(started.dir == "/tmp/session")
        #expect(started.warnings == ["警告"])

        let requests = recorder.all()
        #expect(requests.map { $0.url!.absoluteString } == [
            "http://127.0.0.1:4319/session/start-configured/check",
            "http://127.0.0.1:4319/session/start-configured",
        ])
        #expect(requests[0].value(forHTTPHeaderField: "x-live-mindmap-model-token") == nil)
        #expect(requests[1].value(forHTTPHeaderField: "x-live-mindmap-model-token") == "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        let posted = try JSONDecoder().decode(ConfiguredMeetingStart.self, from: try #require(requests.last?.httpBody))
        #expect(posted == start)
    }

    @Test("サーバーの error 本文を利用者へ返す")
    func serverError() async throws {
        let client = SettingsClient(endpoint: settingsEndpoint) { _ in
            (Data("{\"error\":\"設定ファイルが不正です\"}".utf8), response(409))
        }
        do {
            _ = try await client.status()
            Issue.record("サーバーのエラーが返されませんでした")
        } catch let error as SettingsClientError {
            #expect(error.message == "設定ファイルが不正です")
        }
    }

    @Test("接続できないときは接続先を示す")
    func unreachable() async throws {
        let client = SettingsClient(endpoint: settingsEndpoint) { _ in
            throw URLError(.cannotConnectToHost)
        }
        do {
            _ = try await client.status()
            Issue.record("接続エラーが返されませんでした")
        } catch let error as SettingsClientError {
            #expect(error.message.contains("設定サーバーに接続できません"))
            #expect(error.message.contains(settingsEndpoint.absoluteString))
        }
    }
}

@Suite("settings の引数解釈", .timeLimit(.minutes(1)))
struct SettingsArgumentsITTests {
    @Test("既定では live-mindmap のサーバーポート 4319 を使う")
    func defaultPort() throws {
        #expect(try parseSettingsArguments([], environment: [:]).get().port == 4319)
    }

    @Test("LIVE_MINDMAP_PORT を使い、--port が優先される")
    func portPriority() throws {
        #expect(try parseSettingsArguments([], environment: ["LIVE_MINDMAP_PORT": "5000"]).get().port == 5000)
        #expect(try parseSettingsArguments(["--port", "5001"], environment: ["LIVE_MINDMAP_PORT": "5000"]).get().port == 5001)
    }

    @Test("不正なポートと不明な引数を拒否する")
    func invalid() {
        #expect(throws: (any Error).self) { try parseSettingsArguments([], environment: ["LIVE_MINDMAP_PORT": "0"]).get() }
        #expect(throws: (any Error).self) { try parseSettingsArguments(["--port", "abc"], environment: [:]).get() }
        #expect(throws: (any Error).self) { try parseSettingsArguments(["--write"], environment: [:]).get() }
    }
}

@Test func settingsTextChangesDistinguishNoOpFromRemoval() {
    let app = " us.zoom.xos "
    #expect(SettingsStartPatch.appChange(app, saved: app) == nil)
    #expect(SettingsStartPatch.appChange(app, saved: "us.zoom.xos") == nil)
    #expect(SettingsStartPatch.appChange(app, saved: nil) == "us.zoom.xos")
    #expect(SettingsStartPatch.appChange(" ", saved: app) == "")
    #expect(SettingsStartPatch.multilineChange(" \n", saved: nil) == nil)
    #expect(SettingsStartPatch.multilineChange(" \n", saved: "旧") == "")
    let text = " 港南店\tこうなんてん\n"
    #expect(SettingsStartPatch.multilineChange(text, saved: nil) == text)
}
