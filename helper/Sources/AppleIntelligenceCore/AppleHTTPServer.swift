import Foundation
import Network

public actor AppleHTTPServer {
    private let generate: @Sendable (AppleGenerationRequest) async throws -> AppleGenerationResult
    private let maxConnections: Int
    private let maxConcurrentGenerations: Int
    private let receiveTimeout: TimeInterval
    private let shutdownTimeout: Duration
    private var listener: NetworkListener<TCP>?
    private var listenerTask: Task<Void, Never>?
    private var connections: Set<ObjectIdentifier> = []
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
        guard !stopping, listenerTask == nil else { throw AppleError.invalid("HTTP server は再起動できません") }
        let listener = try NetworkListener(
            using: .parameters {
                TCP()
            }
            .localEndpoint(.hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(integerLiteral: 0)))
        )
        self.listener = listener
        return try await withCheckedThrowingContinuation { continuation in
            let once = HTTPResumeOnce()
            listenerTask = Task {
                do {
                    try await listener
                        .onStateUpdate { listener, state in
                            if state == .ready, once.take() {
                                if let port = listener.port?.rawValue { continuation.resume(returning: port) }
                                else { continuation.resume(throwing: AppleError.invalid("待受けポートを取得できません")) }
                            }
                            if case .failed(let error) = state, once.take() { continuation.resume(throwing: error) }
                            if state == .cancelled, once.take() { continuation.resume(throwing: CancellationError()) }
                        }
                        .run { connection in
                            await self.handle(connection)
                        }
                    if once.take() { continuation.resume(throwing: CancellationError()) }
                } catch {
                    if once.take() { continuation.resume(throwing: error) }
                    if !(error is CancellationError) {
                        FileHandle.standardError.write(Data("Apple HTTP server listener: \(error)\n".utf8))
                    }
                }
                await self.finishListenerTask()
            }
        }
    }

    /// 接続と生成 Task を cancel し、終わるのを `shutdownTimeout` まで待つ。
    /// 期限を過ぎても生成が残る場合は、待たずに戻る。cancel された待機 Task だけを外し、shutdown 自体は止めない。
    public func stop() async {
        beginStopping()
        guard !stopFinished else { return }
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                if Task.isCancelled || stopFinished {
                    continuation.resume()
                } else {
                    stopWaiters[id] = continuation
                }
            }
        } onCancel: {
            Task { await self.cancelStopWaiter(id) }
        }
    }

    private func finishListenerTask() {
        listenerTask = nil
        listener = nil
        finishStoppingIfDrained()
    }

    private func beginStopping() {
        guard !stopping else { return }
        stopping = true
        listenerTask?.cancel()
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
        guard stopping, listenerTask == nil, connections.isEmpty else { return }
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

    private func handle(_ connection: NetworkConnection<TCP>) async {
        guard listener != nil, !stopping else { return }
        let overLimit = connections.count >= maxConnections
        let id = ObjectIdentifier(connection)
        connections.insert(id)
        defer { finishConnection(id) }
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
    }

    private func acquireGeneration() -> Bool {
        guard activeGenerations < maxConcurrentGenerations else { return false }
        activeGenerations += 1
        return true
    }

    private func releaseGeneration() {
        activeGenerations -= 1
    }

    private func finishConnection(_ id: ObjectIdentifier) {
        connections.remove(id)
        finishStoppingIfDrained()
    }

    private func readRequest(_ connection: NetworkConnection<TCP>) async throws -> Data {
        let timeout = receiveTimeout
        return try await withThrowingTaskGroup(of: Data.self) { group in
            group.addTask {
                var bytes = Data()
                while true {
                    try Task.checkCancellation()
                    let message = try await connection.receive(atLeast: 1, atMost: 65_536)
                    bytes.append(message.content)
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
                    if message.metadata.endOfStream { throw HTTPRequestError(status: 400, message: "HTTP 要求が不完全です") }
                }
            }
            group.addTask {
                try await Task.sleep(for: .milliseconds(max(1, Int((timeout * 1000).rounded(.up)))))
                throw HTTPRequestError(status: 408, message: "HTTP 要求の受信が期限を超えました")
            }
            defer { group.cancelAll() }
            guard let body = try await group.next() else { throw CancellationError() }
            return body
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

    private func reply(_ connection: NetworkConnection<TCP>, status: Int, object: [String: Any]) async throws {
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
        try await connection.send(bytes, endOfStream: true)
    }
}

private struct HTTPRequestError: Error {
    let status: Int
    let message: String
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
