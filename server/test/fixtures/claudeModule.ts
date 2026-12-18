import { Context, Effect, Layer } from "effect";
import { DiffUpdater, type DiffInput, type DiffResult, type DiffUpdateError } from "../../src/core/index.ts";

export type FakeOpenedUpdater = {
  update: (input: DiffInput) => Effect.Effect<DiffResult, DiffUpdateError>;
  supplement?: DiffUpdater["Service"]["supplement"];
  summarize?: DiffUpdater["Service"]["summarize"];
  summarizeVisual?: DiffUpdater["Service"]["summarizeVisual"];
  summaryVisualImages?: boolean;
  close: () => void;
};

class AgentSdk extends Context.Service<AgentSdk, {
  readonly query: typeof import("@anthropic-ai/claude-agent-sdk")["query"];
}>()("live-mindmap/server/AgentSdk") {
  static readonly layer = Layer.succeed(AgentSdk, AgentSdk.of({ query: () => { throw new Error("偽の updater は query を呼びません"); } }));
}

export const fakeClaudeModule = (open: () => FakeOpenedUpdater) => ({
  layerClaude: (_model: string) => Layer.effect(
    DiffUpdater,
    Effect.gen(function* () {
      const opened = yield* Effect.acquireRelease(
        Effect.sync(open),
        (updater) => Effect.sync(() => updater.close()),
      );
      return DiffUpdater.of({
        update: (input) => opened.update(input),
        supplement: opened.supplement ?? (() => Effect.succeed({ op: null, category: null })),
        ...(opened.summarize === undefined ? {} : { summarize: opened.summarize }),
        ...(opened.summarizeVisual === undefined ? {} : { summarizeVisual: opened.summarizeVisual }),
        ...(opened.summaryVisualImages === undefined ? {} : { summaryVisualImages: opened.summaryVisualImages }),
      });
    }),
  ),
  AgentSdk,
});
