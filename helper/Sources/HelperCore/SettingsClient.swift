import Foundation

public struct SettingsModelChoice: Codable, Equatable, Sendable, Identifiable {
    public let name: String
    public let route: String
    public let local: Bool

    public var id: String { name }

    public init(name: String, route: String, local: Bool) {
        self.name = name
        self.route = route
        self.local = local
    }
}

public struct SettingsJudgeChoice: Codable, Equatable, Sendable, Identifiable {
    public let name: String
    public let timeoutMs: Int?

    public var id: String { name }

    public init(name: String, timeoutMs: Int? = nil) {
        self.name = name
        self.timeoutMs = timeoutMs
    }
}

public struct SettingsStart: Codable, Equatable, Sendable {
    public let app: String?
    public let vocab: String?
    public let criteria: String?
    public let audio: Bool
    public let screen: Bool

    public init(app: String? = nil, vocab: String? = nil, criteria: String? = nil, audio: Bool, screen: Bool) {
        self.app = app
        self.vocab = vocab
        self.criteria = criteria
        self.audio = audio
        self.screen = screen
    }
}

public struct SettingsStartPatch: Codable, Equatable, Sendable {
    public let app: String?
    public let vocab: String?
    public let criteria: String?
    public let audio: Bool?
    public let screen: Bool?

    public init(app: String? = nil, vocab: String? = nil, criteria: String? = nil, audio: Bool? = nil, screen: Bool? = nil) {
        self.app = app
        self.vocab = vocab
        self.criteria = criteria
        self.audio = audio
        self.screen = screen
    }

    public static func appChange(_ selected: String, saved: String?) -> String? {
        if selected == (saved ?? "") { return nil }
        let value = selected.trimmingCharacters(in: .whitespacesAndNewlines)
        return value == (saved ?? "") ? nil : value
    }

    public static func multilineChange(_ selected: String, saved: String?) -> String? {
        if selected == (saved ?? "") { return nil }
        if selected.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return saved == nil ? nil : ""
        }
        return selected
    }

    public var hasChanges: Bool {
        app != nil || vocab != nil || criteria != nil || audio != nil || screen != nil
    }
}

public struct SettingsStatus: Codable, Equatable, Sendable {
    public let path: String
    public let exists: Bool
    public let valid: Bool
    public let error: String?
    public let `default`: String
    public let judge: String
    public let start: SettingsStart
    public let envModel: String?
    public let envJudge: String?
    public let models: [SettingsModelChoice]
    public let judges: [SettingsJudgeChoice]

    public init(
        path: String, exists: Bool, valid: Bool, error: String?, defaultName: String,
        judge: String, start: SettingsStart, envModel: String?, envJudge: String?,
        models: [SettingsModelChoice], judges: [SettingsJudgeChoice]
    ) {
        self.path = path
        self.exists = exists
        self.valid = valid
        self.error = error
        self.`default` = defaultName
        self.judge = judge
        self.start = start
        self.envModel = envModel
        self.envJudge = envJudge
        self.models = models
        self.judges = judges
    }
}

public struct SettingsSaveBody: Codable, Equatable, Sendable {
    public let `default`: String?
    public let judge: String?
    public let start: SettingsStartPatch?

    public init(defaultName: String? = nil, judge: String? = nil, start: SettingsStartPatch? = nil) {
        self.`default` = defaultName
        self.judge = judge
        self.start = start
    }
}

public struct SettingsClientError: Error, Equatable {
    public let message: String
    public init(_ message: String) { self.message = message }
}

public struct SettingsClient: Sendable {
    public typealias Transport = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    private let endpoint: URL
    private let transport: Transport

    public init(endpoint: URL, transport: @escaping Transport) {
        self.endpoint = endpoint
        self.transport = transport
    }

    public static func live(port: UInt16) -> SettingsClient {
        let endpoint = URL(string: "http://127.0.0.1:\(port)/settings/config")!
        return SettingsClient(endpoint: endpoint) { request in
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw SettingsClientError("設定サーバーの応答を読めません")
            }
            return (data, http)
        }
    }

    public func status() async throws -> SettingsStatus {
        try await send(method: "GET", body: nil)
    }

    public func save(defaultName: String?, judge: String?, start: SettingsStartPatch?) async throws -> SettingsStatus {
        try await send(method: "POST", body: SettingsSaveBody(defaultName: defaultName, judge: judge, start: start))
    }

    private func send(method: String, body: SettingsSaveBody?) async throws -> SettingsStatus {
        var request = URLRequest(url: endpoint)
        request.httpMethod = method
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            do {
                request.httpBody = try JSONEncoder().encode(body)
            } catch {
                throw SettingsClientError("保存する設定を JSON にできません")
            }
        }

        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await transport(request)
        } catch {
            if let failure = error as? SettingsClientError { throw failure }
            throw SettingsClientError("設定サーバーに接続できません: \(endpoint.absoluteString)\n\(error.localizedDescription)")
        }

        struct ErrorBody: Decodable { let error: String }
        guard response.statusCode == 200 else {
            if let serverError = try? JSONDecoder().decode(ErrorBody.self, from: data) {
                throw SettingsClientError(serverError.error)
            }
            throw SettingsClientError("設定サーバーがエラーを返しました（HTTP \(response.statusCode)）")
        }
        do {
            return try JSONDecoder().decode(SettingsStatus.self, from: data)
        } catch {
            throw SettingsClientError("設定サーバーの応答を読めません")
        }
    }
}

public struct SettingsArguments: Equatable {
    public let port: UInt16
    public init(port: UInt16) { self.port = port }
}

public func parseSettingsArguments(_ arguments: [String], environment: [String: String]) -> Result<SettingsArguments, RunArgumentsError> {
    var port = UInt16(4319)
    if let configured = environment["LIVE_MINDMAP_PORT"] {
        guard let value = UInt16(configured), value != 0 else {
            return .failure(RunArgumentsError("LIVE_MINDMAP_PORT は 1〜65535 の整数にする"))
        }
        port = value
    }
    var index = 0
    while index < arguments.count {
        switch arguments[index] {
        case "--port" where index + 1 < arguments.count:
            guard let value = UInt16(arguments[index + 1]), value != 0 else {
                return .failure(RunArgumentsError("--port は 1〜65535 の整数にする"))
            }
            port = value
            index += 2
        default:
            return .failure(RunArgumentsError("不明な引数: \(arguments[index])"))
        }
    }
    return .success(SettingsArguments(port: port))
}
