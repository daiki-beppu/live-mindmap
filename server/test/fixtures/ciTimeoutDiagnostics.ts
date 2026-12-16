import { Effect } from "effect";
import { onTestFailed } from "vitest";

// #2173: 発言やリクエスト本文を含めず、失敗したテストの停止位置と件数だけを残す。
export function ciTimeoutDiagnostics(test: string, initialStage: string) {
  let snapshot: Record<string, unknown> | undefined;
  let observe: (() => Record<string, unknown>) | undefined;
  const read = () => {
    try {
      return observe?.();
    } catch {
      return { unreadable: true };
    }
  };
  const diagnostics = {
    stage: initialStage,
    track: (collect: () => Record<string, unknown>) => {
      observe = collect;
      // Scope が一時ディレクトリを削除する前に保存する。解放中の timeout でも参照できる。
      return Effect.addFinalizer(() => Effect.sync(() => { snapshot = read(); }));
    },
  };
  onTestFailed(() => {
    console.error(`ci-timeout-diagnostics ${JSON.stringify({ test, stage: diagnostics.stage, ...(snapshot ?? read()) })}`);
  });
  return diagnostics;
}
