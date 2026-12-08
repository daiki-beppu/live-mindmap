import Foundation
@testable import HelperCore

let testSocketToken = "test-control"

extension WebSocketServer {
    init(port: UInt16, writeStderr: @escaping @Sendable (String) -> Void = { message in
        FileHandle.standardError.write(Data((message + "\n").utf8))
    }) {
        self.init(port: port, token: testSocketToken, closeDeadline: .seconds(3), writeStderr: writeStderr)
    }
}

/// サーバーと同じトークンを Sec-WebSocket-Protocol に載せてつなぐ。
func helperSocketTask(_ url: URL) -> URLSessionWebSocketTask {
    URLSession.shared.webSocketTask(with: url, protocols: [testSocketToken])
}

func helperSocketTask(port: UInt16) -> URLSessionWebSocketTask {
    helperSocketTask(URL(string: "ws://127.0.0.1:\(port)")!)
}
