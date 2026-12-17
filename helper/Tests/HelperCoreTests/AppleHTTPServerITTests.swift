import Foundation
import Testing
import AppleIntelligenceCore

private actor GenerationCalls {
    var requests: [AppleGenerationRequest] = []
    func add(_ request: AppleGenerationRequest) { requests.append(request) }
}

private actor HTTPTestSignal {
    private var fired = false
    private var waiters: [UUID: CheckedContinuation<Void, Never>] = [:]

    func wait() async {
        if fired { return }
        let id = UUID()
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            if fired { continuation.resume() } else { waiters[id] = continuation }
        }
    }

    func signal() {
        fired = true
        let pending = waiters
        waiters.removeAll()
        for (_, waiter) in pending { waiter.resume() }
    }
}

private func makeAppleHTTPRequest(port: UInt16) throws -> URLRequest {
    var request = URLRequest(url: try #require(URL(string: "http://127.0.0.1:\(port)/v1/chat/completions")))
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpBody = Data(#"{"model":"apple","max_tokens":600,"messages":[{"role":"system","content":"合成"},{"role":"user","content":"入力"}],"response_format":{"type":"json_schema","json_schema":{"name":"diff","strict":true,"schema":{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"]}}}}"#.utf8)
    return request
}

@Suite("Apple の OpenAI 互換 HTTP", .timeLimit(.minutes(1)))
struct AppleHTTPServerITTests {
    @Test("ループバック HTTP で受けた構造化生成の入力を運び、互換応答を返す")
    func chatCompletions() async throws {
        let calls = GenerationCalls()
        let server = AppleHTTPServer(generate: { request in
            await calls.add(request)
            return AppleGenerationResult(content: #"{"zeta":"先頭","answer":"はい","alpha":"末尾"}"#, inputTokens: 12, cachedTokens: 0, outputTokens: 5)
        })
        let port = try await server.start()
        do {
            let schemaJSON = #"{"type":"object","properties":{"zeta":{"type":"string"},"answer":{"type":"string","enum":["はい"]},"alpha":{"type":"string"}},"required":["zeta","answer","alpha"],"additionalProperties":false}"#
            let schema = try #require(JSONSerialization.jsonObject(with: Data(schemaJSON.utf8)) as? NSDictionary)
            var request = URLRequest(url: try #require(URL(string: "http://127.0.0.1:\(port)/v1/chat/completions")))
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.httpBody = Data("""
            {"model":"apple","max_tokens":600,"temperature":0.2,"messages":[{"role":"system","content":"合成の指示"},{"role":"user","content":"合成の入力"}],"response_format":{"type":"json_schema","json_schema":{"name":"diff","strict":true,"schema":\(schemaJSON)}}}
            """.utf8)
            for _ in 0..<2 {
                let (data, response) = try await URLSession.shared.data(for: request)
                #expect((response as? HTTPURLResponse)?.statusCode == 200)
                let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
                let choices = try #require(body["choices"] as? [[String: Any]])
                let message = try #require(choices.first?["message"] as? [String: Any])
                #expect(message["role"] as? String == "assistant")
                let content = try #require(message["content"] as? String)
                let answer = try #require(JSONSerialization.jsonObject(with: Data(content.utf8)) as? [String: String])
                #expect(answer == ["zeta": "先頭", "answer": "はい", "alpha": "末尾"])
                let usage = try #require(body["usage"] as? [String: Any])
                #expect(usage["prompt_tokens"] as? Int == 12)
                #expect(usage["completion_tokens"] as? Int == 5)
            }
            let received = await calls.requests
            #expect(received.count == 2)
            for input in received {
                #expect(input.system == "合成の指示")
                #expect(input.prompt == "合成の入力")
                #expect(input.maximumResponseTokens == 600)
                let passedSchema = try #require(JSONSerialization.jsonObject(with: input.schema) as? NSDictionary)
                #expect(passedSchema == schema)
                let converted = try appleGenerationSchemaJSON(input.schema)
                let appleSchema = try #require(JSONSerialization.jsonObject(with: converted) as? [String: Any])
                #expect(appleSchema["x-order"] as? [String] == ["zeta", "answer", "alpha"])
            }
        } catch {
            await server.stop()
            throw error
        }
        await server.stop()
    }

    @Test("生成の失敗を成功の completions にせず HTTP で返す")
    func generationFailure() async throws {
        enum GenerationFailure: Error { case unavailable }
        let calls = GenerationCalls()
        let server = AppleHTTPServer(generate: { request in
            await calls.add(request)
            throw GenerationFailure.unavailable
        })
        let port = try await server.start()
        do {
            var request = URLRequest(url: try #require(URL(string: "http://127.0.0.1:\(port)/v1/chat/completions")))
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.httpBody = Data(#"{"model":"apple","max_tokens":600,"messages":[{"role":"system","content":"合成"},{"role":"user","content":"入力"}],"response_format":{"type":"json_schema","json_schema":{"name":"diff","strict":true,"schema":{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"]}}}}"#.utf8)
            let (data, response) = try await URLSession.shared.data(for: request)
            let status = try #require((response as? HTTPURLResponse)?.statusCode)
            #expect(status >= 400)
            let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
            #expect(await calls.requests.count == 1)
            #expect(body["error"] != nil)
        } catch {
            await server.stop()
            throw error
        }
        await server.stop()
    }

    @Test("生成の同時実行数を超えた要求は 429 で断り、先の生成は完了できる")
    func generationLimit() async throws {
        let started = HTTPTestSignal()
        let release = HTTPTestSignal()
        let server = AppleHTTPServer(generate: { _ in
            await started.signal()
            await release.wait()
            return AppleGenerationResult(content: #"{"answer":"はい"}"#, inputTokens: nil, cachedTokens: nil, outputTokens: nil)
        }, maxConcurrentGenerations: 1)
        let port = try await server.start()
        do {
            let request = try makeAppleHTTPRequest(port: port)
            let first = Task { try await URLSession.shared.data(for: request) }
            await started.wait()

            let (secondData, secondResponse) = try await URLSession.shared.data(for: request)
            #expect((secondResponse as? HTTPURLResponse)?.statusCode == 429)
            let secondBody = try #require(JSONSerialization.jsonObject(with: secondData) as? [String: Any])
            #expect(secondBody["error"] != nil)

            await release.signal()
            let (_, firstResponse) = try await first.value
            #expect((firstResponse as? HTTPURLResponse)?.statusCode == 200)
        } catch {
            await release.signal()
            await server.stop()
            throw error
        }
        await server.stop()
    }

    @Test("header/body の受信が止まった接続は受信期限で閉じる")
    func receiveTimeoutClosesStalledConnection() async throws {
        let server = AppleHTTPServer(generate: { _ in
            AppleGenerationResult(content: #"{"answer":"はい"}"#, inputTokens: nil, cachedTokens: nil, outputTokens: nil)
        }, receiveTimeout: 0.2)
        let port = try await server.start()
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        try #require(fd >= 0)
        defer { close(fd) }
        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = in_port_t(port).bigEndian
        address.sin_addr = in_addr(s_addr: in_addr_t(INADDR_LOOPBACK).bigEndian)
        let connected = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        try #require(connected == 0)
        let partial = Array("POST /v1/chat/completions HTTP/1.1\r\nContent-Length: 20\r\n\r\n{}".utf8)
        let sent = partial.withUnsafeBytes { send(fd, $0.baseAddress, partial.count, 0) }
        #expect(sent == partial.count)
        var byte = UInt8(0)
        let received = recv(fd, &byte, 1, 0)
        let receiveError = errno
        // NWConnection.cancel() は RST になることがある。閉じ方ではなく接続が切れることを見る。
        #expect(received == 0 || (received == -1 && receiveError == ECONNRESET))
        await server.stop()
    }

    @Test("stop は生成中の connection task を cancel して戻る")
    func stopCancelsGenerationTask() async throws {
        let started = HTTPTestSignal()
        let cancelled = HTTPTestSignal()
        let server = AppleHTTPServer(generate: { _ in
            await started.signal()
            do {
                try await Task.sleep(for: .seconds(30))
                return AppleGenerationResult(content: #"{"answer":"はい"}"#, inputTokens: nil, cachedTokens: nil, outputTokens: nil)
            } catch {
                await cancelled.signal()
                throw error
            }
        })
        let port = try await server.start()
        let request = try makeAppleHTTPRequest(port: port)
        let inFlight = Task { try? await URLSession.shared.data(for: request) }
        await started.wait()
        await server.stop()
        await cancelled.wait()
        inFlight.cancel()
    }
}
