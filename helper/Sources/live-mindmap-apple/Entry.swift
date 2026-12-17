import Foundation
import AppleIntelligenceCore

@main
struct AppleMain {
    static func parkUntilParentTerminates(_ parent: pid_t) async throws -> Never {
        while true {
            if parentTerminated(parent) { exit(0) }
            try await Task.sleep(for: .seconds(1))
        }
    }

    static func parentTerminated(_ parent: pid_t) -> Bool {
        if parent <= 1 || getppid() != parent { return true }
        guard kill(parent, 0) != 0 else { return false }
        return errno == ESRCH
    }

    static func emit(_ object: [String: Any]) throws {
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: object))
        FileHandle.standardOutput.write(Data("\n".utf8))
    }

    static func main() async {
        do {
            let args = Array(CommandLine.arguments.dropFirst())
            guard args == ["availability"] || args == ["serve"] else {
                throw NSError(domain: "live-mindmap-apple", code: 1, userInfo: [NSLocalizedDescriptionKey: "usage: live-mindmap-apple availability|serve"])
            }
            // prepare 中の親終了も検出する。再親化後の launchd を親として監視しない。
            let parent = getppid()
            let monitor = Task.detached { try await parkUntilParentTerminates(parent) }
            defer { monitor.cancel() }
            let state = AppleGeneration.availability()
            if args == ["availability"] {
                try emit(state)
                return
            }
            guard #available(macOS 27, *), (state["availability"] as? [String: String])?["status"] == "available" else {
                try emit(state)
                return
            }
            try await AppleGeneration.prepare()
            let server = AppleHTTPServer(generate: { request in
                try await AppleGeneration.generate(system: request.system, prompt: request.prompt, schema: request.schema, maximumResponseTokens: request.maximumResponseTokens)
            })
            defer { withExtendedLifetime(server) {} }
            let port = try await server.start()
            try emit(["type": "ready", "url": "http://127.0.0.1:\(port)/v1", "contextSize": 8192])
            try await monitor.value
        } catch {
            FileHandle.standardError.write(Data("\(error)\n".utf8))
            exit(1)
        }
    }
}
