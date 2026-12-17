import Foundation
import Network

public actor AppleHTTPServer {
    private let generate: @Sendable (AppleGenerationRequest) async throws -> AppleGenerationResult
    private let queue = DispatchQueue(label: "live-mindmap.apple.http")
    private let maxConnections: Int
    private let maxConcurrentGenerations: Int
    private let receiveTimeout: TimeInterval
    private let shutdownTimeout: Duration
    private var listener: NWListener?
    private var connections: [ObjectIdentifier: NWConnection] = [:]
    private var connectionTasks: [ObjectIdentifier: Task<Void, Never>] = [:]
    private var activeGenerations = 0
    private var stopping = false
    private var stopFinished = false
    private var stopWaiters: [UUID: CheckedContinuation<Void, Never>] = [:]
    private var shutdownDeadline: Task<Void, Never>?

    public init(
        generate: @escaping @Sendable (AppleGenerationRequest) async throws -> AppleGenerationResult,
        maxConnections: Int = 8,
        maxConcurrentGenerations: Int = 1,
        receiveTimeout: TimeInterval = 10,
        shutdownTimeout: Duration = .seconds(2)
    ) {
        self.generate = generate
        self.maxConnections = maxConnections
        self.maxConcurrentGenerations = maxConcurrentGenerations
        self.receiveTimeout = receiveTimeout
        self.shutdownTimeout = shutdownTimeout
    }

    public func start() async throws -> UInt16 {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return connection.cancel() }
            Task { await self.accept(connection) }
        }
        return try await withCheckedThrowingContinuation { continuation in
            let once = HTTPResumeOnce()
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    guard once.take() else { return }
                    if let port = listener.port?.rawValue { continuation.resume(returning: port) }
                    else { continuation.resume(throwing: AppleError.invalid("待受けポートを取得できません")) }
                case .failed(let error):
                    if once.take() { continuation.resume(throwing: error) }
                case .cancelled:
                    if once.take() { continuation.resume(throwing: CancellationError()) }
                default: break
                }
            }
            listener.start(queue: queue)
        }
    }

    /// 接続と生成 Task を cancel し、終わるのを `shutdownTimeout` まで待つ。
    /// 期限を過ぎても生成が残る場合は、待たずに戻る。cancel された待機 Task だけを外し、shutdown 自体は止めない。
    public func stop() async {
        beginStopping()
        guard !stopFinished, !connectionTasks.isEmpty else { return }
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                if Task.isCancelled || stopFinished || connectionTasks.isEmpty {
                    continuation.resume()
                } else {
                    stopWaiters[id] = continuation
                }
            }
        } onCancel: {
            Task { await self.cancelStopWaiter(id) }
        }
    }

    private func beginStopping() {
        guard !stopping else { return }
        stopping = true
        listener?.cancel()
        listener = nil
        for connection in connections.values { connection.cancel() }
        for task in connectionTasks.values { task.cancel() }
        let timeout = shutdownTimeout
        shutdownDeadline = Task {
            do { try await Task.sleep(for: timeout) } catch { return }
            await self.finishStopping()
        }
        finishStoppingIfDrained()
    }

    private func cancelStopWaiter(_ id: UUID) {
        stopWaiters.removeValue(forKey: id)?.resume()
    }

    private func finishStoppingIfDrained() {
        guard stopping, connectionTasks.isEmpty else { return }
        finishStopping()
    }

    private func finishStopping() {
        guard stopping, !stopFinished else { return }
        stopFinished = true
        shutdownDeadline?.cancel()
        shutdownDeadline = nil
        let pending = stopWaiters
        stopWaiters.removeAll()
        for (_, waiter) in pending { waiter.resume() }
    }

    private func accept(_ connection: NWConnection) {
        guard listener != nil, !stopping else { return connection.cancel() }
        let overLimit = connections.count >= maxConnections
        let id = ObjectIdentifier(connection)
        let cancellation = HTTPCancellationRelay()
        connections[id] = connection
        connection.stateUpdateHandler = { state in
            switch state {
            case .failed, .cancelled: cancellation.cancel()
            default: break
            }
        }
        connection.start(queue: queue)
        let task = Task {
            do {
                if overLimit { throw HTTPRequestError(status: 429, message: "同時接続数の上限は \(maxConnections) 件です") }
                let body = try await readRequest(connection)
                let request: AppleGenerationRequest
                do {
                    request = try decodeRequest(body)
                } catch {
                    throw HTTPRequestError(status: 400, message: "構造化生成の要求が不正です: \(error)")
                }
                try Task.checkCancellation()
                guard acquireGeneration() else {
                    throw HTTPRequestError(status: 429, message: "同時に実行できる生成は \(maxConcurrentGenerations) 件までです")
                }
                defer { releaseGeneration() }
                let result = try await generate(request)
                try Task.checkCancellation()
                var object: [String: Any] = [
                    "choices": [["message": ["role": "assistant", "content": result.content], "finish_reason": "stop"]],
                ]
                if let input = result.inputTokens, let output = result.outputTokens {
                    object["usage"] = ["prompt_tokens": input, "completion_tokens": output,
                        "prompt_tokens_details": ["cached_tokens": result.cachedTokens ?? 0]]
                }
                try await reply(connection, status: 200, object: object)
            } catch is CancellationError {
                // クライアント切断または shutdown。切断済みの相手には応答せず、生成結果も破棄する。
            } catch let failure as HTTPRequestError {
                do { try await reply(connection, status: failure.status, object: ["error": failure.message]) }
                catch {
                    FileHandle.standardError.write(Data("Apple HTTP server: \(failure.status) を返せなかった: \(error)\n".utf8))
                }
            } catch {
                do { try await reply(connection, status: 500, object: ["error": String(describing: error)]) }
                catch {
                    FileHandle.standardError.write(Data("Apple HTTP server: 500 を返せなかった: \(error)\n".utf8))
                }
            }
            finishConnection(id, connection: connection)
        }
        cancellation.attach(task)
        connectionTasks[id] = task
    }

    private func acquireGeneration() -> Bool {
        guard activeGenerations < maxConcurrentGenerations else { return false }
        activeGenerations += 1
        return true
    }

    private func releaseGeneration() {
        activeGenerations -= 1
    }

    private func finishConnection(_ id: ObjectIdentifier, connection: NWConnection) {
        connection.cancel()
        connections.removeValue(forKey: id)
        connectionTasks.removeValue(forKey: id)
        finishStoppingIfDrained()
    }

    private func readRequest(_ connection: NWConnection) async throws -> Data {
        let timeout = HTTPTimeoutFlag()
        let timeoutWork = DispatchWorkItem { [weak connection] in
            timeout.fire()
            connection?.cancel()
        }
        queue.asyncAfter(deadline: .now() + receiveTimeout, execute: timeoutWork)
        defer { timeoutWork.cancel() }
        do {
            var bytes = Data()
            while true {
                try Task.checkCancellation()
                let (chunk, ended) = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<(Data, Bool), Error>) in
                    connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, ended, error in
                        if let error { continuation.resume(throwing: error) }
                        else { continuation.resume(returning: (data ?? Data(), ended)) }
                    }
                }
                bytes.append(chunk)
                guard bytes.count <= 4 * 1024 * 1024 else { throw HTTPRequestError(status: 413, message: "HTTP 要求が大きすぎます") }
                if let separator = bytes.range(of: Data("\r\n\r\n".utf8)) {
                    guard let header = String(data: bytes[..<separator.lowerBound], encoding: .utf8) else { throw HTTPRequestError(status: 400, message: "HTTP header が不正です") }
                    let lines = header.components(separatedBy: "\r\n")
                    guard lines.first == "POST /v1/chat/completions HTTP/1.1" else { throw HTTPRequestError(status: 404, message: "未対応の HTTP endpoint です") }
                    let lengths = lines.dropFirst().filter { $0.lowercased().hasPrefix("content-length:") }
                    guard lengths.count == 1, let length = Int(lengths[0].dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)),
                          length > 0, length <= 4 * 1024 * 1024,
                          !lines.contains(where: { $0.lowercased().hasPrefix("transfer-encoding:") }) else {
                        throw HTTPRequestError(status: 400, message: "Content-Length が不正です")
                    }
                    if bytes.count >= separator.upperBound + length { return bytes.subdata(in: separator.upperBound..<(separator.upperBound + length)) }
                }
                if ended { throw HTTPRequestError(status: 400, message: "HTTP 要求が不完全です") }
            }
        } catch {
            if timeout.isFired { throw HTTPRequestError(status: 408, message: "HTTP 要求の受信が期限を超えました") }
            if stopping || Task.isCancelled { throw CancellationError() }
            throw error
        }
    }

    private func decodeRequest(_ data: Data) throws -> AppleGenerationRequest {
        struct Message: Decodable { let role: String; let content: String }
        struct Format: Decodable {
            let type: String
        }
        struct Request: Decodable { let messages: [Message]; let max_tokens: Int?; let response_format: Format }
        let input = try JSONDecoder().decode(Request.self, from: data)
        guard input.response_format.type == "json_schema", input.messages.count == 2,
              input.messages[0].role == "system", input.messages[1].role == "user",
              input.max_tokens == nil || input.max_tokens! > 0 else { throw AppleError.invalid("構造化生成の要求が不正です") }
        // JSONDecoder で再直列化すると schema のプロパティ順が変わるため、元の JSON から切り出す。
        let schema = try schemaBytes(data)
        return AppleGenerationRequest(system: input.messages[0].content, prompt: input.messages[1].content,
            schema: schema, maximumResponseTokens: input.max_tokens ?? 600)
    }

    private func reply(_ connection: NWConnection, status: Int, object: [String: Any]) async throws {
        let body = try JSONSerialization.data(withJSONObject: object)
        let reason: String = switch status {
        case 200: "OK"
        case 400: "Bad Request"
        case 404: "Not Found"
        case 408: "Request Timeout"
        case 413: "Payload Too Large"
        case 429: "Too Many Requests"
        default: "Internal Server Error"
        }
        var bytes = Data("HTTP/1.1 \(status) \(reason)\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n".utf8)
        bytes.append(body)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            connection.send(content: bytes, completion: .contentProcessed { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            })
        }
    }
}

private struct HTTPRequestError: Error {
    let status: Int
    let message: String
}

private final class HTTPTimeoutFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var fired = false

    var isFired: Bool {
        lock.withLock { fired }
    }

    func fire() {
        lock.lock()
        fired = true
        lock.unlock()
    }
}

private final class HTTPCancellationRelay: @unchecked Sendable {
    private let lock = NSLock()
    private var task: Task<Void, Never>?
    private var cancelled = false

    func attach(_ task: Task<Void, Never>) {
        lock.lock()
        self.task = task
        let shouldCancel = cancelled
        lock.unlock()
        if shouldCancel { task.cancel() }
    }

    func cancel() {
        lock.lock()
        cancelled = true
        let task = self.task
        lock.unlock()
        task?.cancel()
    }
}

private final class HTTPResumeOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var resumed = false
    func take() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if resumed { return false }
        resumed = true
        return true
    }
}
