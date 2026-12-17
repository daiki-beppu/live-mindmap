import Foundation
@testable import HelperCore

let testSocketToken = "test-control"
let testHelloMessage = #"{"type":"hello","token":"test-control"}"#

extension WebSocketServer {
    init(port: UInt16, writeStderr: @escaping @Sendable (String) -> Void = { message in
        FileHandle.standardError.write(Data((message + "\n").utf8))
    }) {
        self.init(port: port, token: testSocketToken, closeDeadline: .seconds(3), writeStderr: writeStderr)
    }
}

func helperSocketTask(_ url: URL) -> URLSessionWebSocketTask {
    let task = URLSession.shared.webSocketTask(with: url, protocols: [testSocketToken])
    task.resume()
    task.send(.string(testHelloMessage)) { _ in }
    return task
}

func helperSocketTask(port: UInt16) -> URLSessionWebSocketTask {
    helperSocketTask(URL(string: "ws://127.0.0.1:\(port)")!)
}

func withServer<Value>(
    token: String = testSocketToken,
    closeDeadline: Duration = .seconds(3),
    writeStderr: @escaping @Sendable (String) -> Void = { message in
        FileHandle.standardError.write(Data((message + "\n").utf8))
    },
    _ body: (WebSocketServer, UInt16) async throws -> Value
) async throws -> Value {
    let server = WebSocketServer(port: 0, token: token, closeDeadline: closeDeadline, writeStderr: writeStderr)
    let port = try await server.start()
    do {
        let value = try await body(server, port)
        await server.stop()
        return value
    } catch {
        await server.stop()
        throw error
    }
}
