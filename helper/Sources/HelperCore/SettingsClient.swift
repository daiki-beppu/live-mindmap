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

public struct SettingsModelDefinition: Codable, Equatable, Sendable, Identifiable {
    public let name: String
    public let route: String
    public let builtIn: Bool
    public let editable: Bool
    public let local: Bool
    public let label: String?
    public let model: String?
    public let url: String?
    public let apiKeyEnv: String?
    public let effort: String?
    public let efforts: [String]?
    public let images: Bool?
    public let maxTokens: Int?

    public var id: String { name }

    public init(
        name: String, route: String, builtIn: Bool, editable: Bool, local: Bool,
        label: String? = nil, model: String? = nil, url: String? = nil, apiKeyEnv: String? = nil,
        effort: String? = nil, efforts: [String]? = nil, images: Bool? = nil, maxTokens: Int? = nil
    ) {
        self.name = name
        self.route = route
        self.builtIn = builtIn
        self.editable = editable
        self.local = local
        self.label = label
        self.model = model
        self.url = url
        self.apiKeyEnv = apiKeyEnv
        self.effort = effort
        self.efforts = efforts
        self.images = images
        self.maxTokens = maxTokens
    }
}

public struct SettingsJudgeDefinition: Codable, Equatable, Sendable, Identifiable {
    public let name: String
    public let route: String?
    public let builtIn: Bool
    public let editable: Bool
    public let apiKeyEnv: String?
    public let model: String?
    public let url: String?
    public let timeoutMs: Int?

    public var id: String { name }

    public init(
        name: String, route: String? = nil, builtIn: Bool, editable: Bool,
        apiKeyEnv: String? = nil, model: String? = nil, url: String? = nil, timeoutMs: Int? = nil
    ) {
        self.name = name
        self.route = route
        self.builtIn = builtIn
        self.editable = editable
        self.apiKeyEnv = apiKeyEnv
        self.model = model
        self.url = url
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

public struct SettingsModelDefinitionPatch: Codable, Equatable, Sendable {
    public let name: String
    public let route: String
    public let model: String?
    public let url: String?
    public let apiKeyEnv: String?
    public let effort: String?
    public let images: Bool?
    public let maxTokens: Int?

    public init(
        name: String, route: String, model: String? = nil, url: String? = nil,
        apiKeyEnv: String? = nil, effort: String? = nil, images: Bool? = nil, maxTokens: Int? = nil
    ) {
        self.name = name
        self.route = route
        self.model = model
        self.url = url
        self.apiKeyEnv = apiKeyEnv
        self.effort = effort
        self.images = images
        self.maxTokens = maxTokens
    }
}

public struct SettingsModelsPatch: Codable, Equatable, Sendable {
    public let upsert: [SettingsModelDefinitionPatch]?
    public let remove: [String]?

    public init(upsert: [SettingsModelDefinitionPatch]? = nil, remove: [String]? = nil) {
        self.upsert = upsert
        self.remove = remove
    }
}

public struct SettingsJudgeDefinitionPatch: Codable, Equatable, Sendable {
    public let name: String
    public let apiKeyEnv: String
    public let model: String?
    public let url: String?
    public let timeoutMs: Int?

    public init(name: String, apiKeyEnv: String, model: String? = nil, url: String? = nil, timeoutMs: Int? = nil) {
        self.name = name
        self.apiKeyEnv = apiKeyEnv
        self.model = model
        self.url = url
        self.timeoutMs = timeoutMs
    }
}

public struct SettingsJudgesPatch: Codable, Equatable, Sendable {
    public let upsert: [SettingsJudgeDefinitionPatch]?
    public let remove: [String]?

    public init(upsert: [SettingsJudgeDefinitionPatch]? = nil, remove: [String]? = nil) {
        self.upsert = upsert
        self.remove = remove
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
    public let modelDefinitions: [SettingsModelDefinition]
    public let judgeDefinitions: [SettingsJudgeDefinition]
    public let modelTransferTokenPath: String?

    public init(
        path: String, exists: Bool, valid: Bool, error: String?, defaultName: String,
        judge: String, start: SettingsStart, envModel: String?, envJudge: String?,
        models: [SettingsModelChoice], judges: [SettingsJudgeChoice],
        modelDefinitions: [SettingsModelDefinition], judgeDefinitions: [SettingsJudgeDefinition],
        modelTransferTokenPath: String? = nil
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
        self.modelDefinitions = modelDefinitions
        self.judgeDefinitions = judgeDefinitions
        self.modelTransferTokenPath = modelTransferTokenPath
    }
}

public struct SettingsSaveBody: Codable, Equatable, Sendable {
    public let `default`: String?
    public let judge: String?
    public let start: SettingsStartPatch?
    public let models: SettingsModelsPatch?
    public let judges: SettingsJudgesPatch?

    public init(
        defaultName: String? = nil, judge: String? = nil, start: SettingsStartPatch? = nil,
        models: SettingsModelsPatch? = nil, judges: SettingsJudgesPatch? = nil
    ) {
        self.`default` = defaultName
        self.judge = judge
        self.start = start
        self.models = models
        self.judges = judges
    }
}

public struct ConfiguredMeetingStart: Codable, Equatable, Sendable {
    public let app: String?
    public let title: String?
    public let model: String?
    public let judge: String?
    public let effort: String?
    public let vocab: String?
    public let criteria: String?
    public let agenda: String?
    public let audio: Bool?
    public let screen: Bool?
    public let screenPicker: Bool?

    public init(
        app: String? = nil, title: String? = nil, model: String? = nil, judge: String? = nil,
        effort: String? = nil, vocab: String? = nil, criteria: String? = nil, agenda: String? = nil,
        audio: Bool? = nil, screen: Bool? = nil, screenPicker: Bool? = nil
    ) {
        self.app = app
        self.title = title
        self.model = model
        self.judge = judge
        self.effort = effort
        self.vocab = vocab
        self.criteria = criteria
        self.agenda = agenda
        self.audio = audio
        self.screen = screen
        self.screenPicker = screenPicker
    }
}

public struct StartCheck: Codable, Equatable, Sendable {
    public let valid: Bool
    public init(valid: Bool) { self.valid = valid }
}

public struct StartedMeeting: Codable, Equatable, Sendable {
    public let dir: String
    public let warnings: [String]?

    public init(dir: String, warnings: [String]? = nil) {
        self.dir = dir
        self.warnings = warnings
    }
}

public struct SettingsClientError: Error, Equatable {
    public let message: String
    public init(_ message: String) { self.message = message }
}

private struct SettingsServerErrorBody: Decodable { let error: String }

public struct SettingsClient: Sendable {
    public typealias Transport = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    private let endpoint: URL
    private let startEndpoint: URL
    private let transport: Transport

    public init(endpoint: URL, startEndpoint: URL? = nil, transport: @escaping Transport) {
        self.endpoint = endpoint
        let root = endpoint.deletingLastPathComponent().deletingLastPathComponent()
        self.startEndpoint = startEndpoint ?? root.appendingPathComponent("session").appendingPathComponent("start-configured")
        self.transport = transport
    }

    // ポートを確保した別のプロセスへ任意ファイルを送らないため、サーバーが作る場所と形式だけを使う。
    private func validModelTransferTokenPath(_ path: String) -> Bool {
        guard let port = endpoint.port, path.hasPrefix("/") else { return false }
        let pathString = path as NSString
        let directory = pathString.deletingLastPathComponent as NSString
        return pathString.lastPathComponent == "\(port).token" && directory.lastPathComponent.hasSuffix(".model-transfer")
    }

    static func readModelTransferToken(atPath path: String) -> String? {
        guard let data = FileManager.default.contents(atPath: path), let text = String(data: data, encoding: .utf8) else { return nil }
        let token = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard token.count == 64, token.allSatisfy(\.isHexDigit) else { return nil }
        return token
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
        try await send(method: "GET", body: nil as SettingsSaveBody?)
    }

    public func save(
        defaultName: String?, judge: String?, start: SettingsStartPatch?,
        models: SettingsModelsPatch? = nil, judges: SettingsJudgesPatch? = nil,
        modelTransferTokenPath: String? = nil
    ) async throws -> SettingsStatus {
        try await send(method: "POST", body: SettingsSaveBody(defaultName: defaultName, judge: judge, start: start, models: models, judges: judges), modelTransferTokenPath: modelTransferTokenPath)
    }

    public func checkMeeting(_ start: ConfiguredMeetingStart) async throws -> StartCheck {
        try await sendMeeting(start, to: startEndpoint.appendingPathComponent("check"), transferToken: false, modelTransferTokenPath: nil, decodeFailure: "開始前の確認の応答を読めません")
    }

    public func startMeeting(_ start: ConfiguredMeetingStart, modelTransferTokenPath: String? = nil) async throws -> StartedMeeting {
        try await sendMeeting(start, to: startEndpoint, transferToken: true, modelTransferTokenPath: modelTransferTokenPath, decodeFailure: "会議の開始に失敗しました")
    }

    private func sendMeeting<Response: Decodable>(_ start: ConfiguredMeetingStart, to url: URL, transferToken: Bool, modelTransferTokenPath: String?, decodeFailure: String) async throws -> Response {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            request.httpBody = try JSONEncoder().encode(start)
        } catch {
            throw SettingsClientError("開始する設定を JSON にできません")
        }
        return try await perform(request, decodeFailure: decodeFailure, transferToken: transferToken, modelTransferTokenPath: modelTransferTokenPath)
    }

    private func send(method: String, body: SettingsSaveBody?, modelTransferTokenPath: String? = nil) async throws -> SettingsStatus {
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
        return try await perform(request, decodeFailure: "設定サーバーの応答を読めません", transferToken: method == "POST", modelTransferTokenPath: modelTransferTokenPath)
    }

    private func perform<Response: Decodable>(_ request: URLRequest, decodeFailure: String, transferToken: Bool, modelTransferTokenPath: String?) async throws -> Response {
        var request = request
        if transferToken, let path = modelTransferTokenPath, validModelTransferTokenPath(path), let token = SettingsClient.readModelTransferToken(atPath: path) {
            request.setValue(token, forHTTPHeaderField: "x-live-mindmap-model-token")
        }
        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await transport(request)
        } catch {
            if let failure = error as? SettingsClientError { throw failure }
            throw SettingsClientError("設定サーバーに接続できません: \(endpoint.absoluteString)\n\(error.localizedDescription)")
        }

        guard response.statusCode == 200 else {
            if let serverError = try? JSONDecoder().decode(SettingsServerErrorBody.self, from: data) {
                throw SettingsClientError(serverError.error)
            }
            throw SettingsClientError("設定サーバーがエラーを返しました（HTTP \(response.statusCode)）")
        }
        do {
            return try JSONDecoder().decode(Response.self, from: data)
        } catch {
            throw SettingsClientError(decodeFailure)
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
