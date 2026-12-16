import Foundation
import Testing
import HelperCore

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
        { "name": "apple", "route": "apple", "local": true }
      ],
      "judges": [
        { "name": "jev", "timeoutMs": 1000 },
        { "name": "off" }
      ]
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

@Suite("設定サーバーのクライアント")
struct SettingsClientTests {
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
        #expect(status.models.map(\.name) == ["claude", "apple"])
        #expect(status.judges.map(\.name) == ["jev", "off"])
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

@Suite("settings の引数解釈")
struct SettingsArgumentsTests {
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
