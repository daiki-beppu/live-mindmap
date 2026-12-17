import Foundation

struct TestEventTimeout: Error, CustomStringConvertible, Sendable {
    let name: String
    var description: String { "イベントを待てなかった: \(name)" }
}

/// 条件変数のない待ちを polling ではなく観測したいイベント自体へ繋ぐための timeout つき待機。
/// timeout は異常時の backstop であり、通常経路では実時間を消費しない。
func awaitTestEvent(_ name: String, within timeout: Duration = .seconds(5), operation: @escaping @Sendable () async -> Void) async throws {
    try await withThrowingTaskGroup(of: Void.self) { group in
        group.addTask { await operation() }
        group.addTask {
            try await Task.sleep(for: timeout)
            throw TestEventTimeout(name: name)
        }
        defer { group.cancelAll() }
        guard let result = try await group.next() else { throw TestEventTimeout(name: name) }
        return result
    }
}
