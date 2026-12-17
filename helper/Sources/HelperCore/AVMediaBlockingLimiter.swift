import Foundation
import Synchronization

/// macOS 26 の `Provider.next()` / `Receiver.append()` は async API でも、実装上はメディア待ちの間
/// 呼び出し側の executor ではなく cooperative pool のスレッドを占有することがある。macOS 26.7 CI の
/// runner では 12 並行の読み出しが pool の 3 スレッドを埋め、どのテストも進まなくなることを確認した。
/// actor の serial executor では `await` 中の再入を止められないので、blocking API 呼び出しそのものの
/// 同時実行数を 1 に絞る。許可の待ちは async なので、待っている側は pool を消費しない。
final class AVMediaBlockingLimiter: Sendable {
    static let shared = AVMediaBlockingLimiter(permits: 1)

    private struct State: Sendable {
        var permits: Int
        var waiters: [(UUID, CheckedContinuation<Void, Error>)] = []
    }

    private let state: Mutex<State>

    init(permits: Int) {
        state = Mutex(State(permits: permits))
    }

    func withPermit<T>(_ operation: () async throws -> T) async throws -> T {
        try await acquire()
        do {
            // permit の引き渡しと cancel が重なった場合も、許可を返してから抜ける。
            try Task.checkCancellation()
            let value = try await operation()
            release()
            return value
        } catch {
            release()
            throw error
        }
    }

    private func acquire() async throws {
        try Task.checkCancellation()
        let id = UUID()
        let cancellationRequested = Mutex(false)
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                enum Registration {
                    case permit
                    case cancel
                    case wait
                }
                let registration = state.withLock { state in
                    if cancellationRequested.withLock({ $0 }) { return Registration.cancel }
                    if state.permits > 0 {
                        state.permits -= 1
                        return Registration.permit
                    }
                    state.waiters.append((id, continuation))
                    return Registration.wait
                }
                switch registration {
                case .permit: continuation.resume()
                case .cancel: continuation.resume(throwing: CancellationError())
                case .wait: break
                }
            }
        } onCancel: {
            cancellationRequested.withLock { $0 = true }
            let waiter = state.withLock { state -> CheckedContinuation<Void, Error>? in
                guard let index = state.waiters.firstIndex(where: { $0.0 == id }) else { return nil }
                return state.waiters.remove(at: index).1
            }
            waiter?.resume(throwing: CancellationError())
        }
    }

    private func release() {
        let waiter = state.withLock { state -> CheckedContinuation<Void, Error>? in
            if state.waiters.isEmpty {
                state.permits += 1
                return nil
            }
            return state.waiters.removeFirst().1
        }
        waiter?.resume()
    }
}

let avMediaBlockingLimiter = AVMediaBlockingLimiter.shared
