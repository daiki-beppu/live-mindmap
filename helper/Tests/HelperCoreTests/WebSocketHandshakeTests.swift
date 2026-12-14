import Testing
@testable import HelperCore

@Suite("ヘルパーの WebSocket のハンドシェイク")
struct WebSocketHandshakeTests {
    private let token = "0123456789abcdef"

    @Test("Origin が無く、トークンが一致する接続だけを受け付ける")
    func acceptsOnlyMatchingTokenWithoutOrigin() {
        #expect(WebSocketServer.acceptsHandshake(subprotocols: [token], headers: [], token: token))
        #expect(WebSocketServer.acceptsHandshake(subprotocols: ["other", token], headers: [("User-Agent", "node")], token: token))
    }

    @Test("Origin ヘッダーが付いていれば、トークンが一致しても断る", arguments: ["Origin", "origin", "ORIGIN"])
    func rejectsOrigin(_ name: String) {
        #expect(!WebSocketServer.acceptsHandshake(subprotocols: [token], headers: [(name, "https://attacker.example")], token: token))
    }

    @Test("トークンが無い・違う・前後が欠けた接続を断る", arguments: [[], ["wrong"], ["0123456789abcde"], ["0123456789abcdef0"]])
    func rejectsMissingOrWrongToken(_ subprotocols: [String]) {
        #expect(!WebSocketServer.acceptsHandshake(subprotocols: subprotocols, headers: [], token: token))
    }

    @Test("サーバーのトークンが空なら、空のトークンでも断る")
    func rejectsWhenTokenIsEmpty() {
        #expect(!WebSocketServer.acceptsHandshake(subprotocols: [""], headers: [], token: ""))
        #expect(!WebSocketServer.acceptsHandshake(subprotocols: [], headers: [], token: ""))
    }
}
