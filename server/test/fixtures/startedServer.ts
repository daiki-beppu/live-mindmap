import { Effect, Exit, Scope } from "effect";
import { startup, type ListenOptions, type ServerLayers } from "../../src/server.ts";
import { DynamicModelCatalog } from "../../src/modelCatalog.ts";
import { unusedViewing } from "./tunnel.ts";

export const startedServer = (options: ListenOptions, layers: Omit<ServerLayers, "viewing" | "modelCatalog"> & Partial<Pick<ServerLayers, "viewing" | "modelCatalog">>) =>
  Effect.gen(function* () {
    const scope = yield* Effect.acquireRelease(Scope.make(), (made) => Scope.close(made, Exit.void));
    const server = yield* Scope.provide(startup(options, { viewing: unusedViewing, modelCatalog: DynamicModelCatalog.empty, ...layers }), scope);
    return { ...server, close: Scope.close(scope, Exit.void) };
  });
