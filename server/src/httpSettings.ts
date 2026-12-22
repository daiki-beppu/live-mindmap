import { NodeFileSystem } from "@effect/platform-node";
import { Effect } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { bodyOf, jsonOf } from "./httpCodec.ts";
import { ServerRoutes } from "./serverProtocol.ts";
import { readSettings, saveSettings } from "./settings.ts";
import { DynamicModelCatalog } from "./modelCatalog.ts";
import { requireModelTransfer } from "./httpModelTransfer.ts";
import { SessionsDir } from "./sessions.ts";
import { portOf } from "./httpServing.ts";
import { modelTransferTokenPath } from "./modelTransferToken.ts";

const transferPath = Effect.fnUntraced(function* () {
  const sessionsDir = yield* SessionsDir;
  const port = yield* portOf((yield* HttpServer.HttpServer).address);
  return modelTransferTokenPath(sessionsDir, port);
});

export const SettingsRoutes = HttpRouter.addAll([
  HttpRouter.route(ServerRoutes.settings.method, ServerRoutes.settings.path, Effect.gen(function* () {
    const dynamicModels = yield* (yield* DynamicModelCatalog).fetch;
    const settings = yield* readSettings(dynamicModels).pipe(Effect.provide(NodeFileSystem.layer));
    return yield* jsonOf(ServerRoutes.settings.response)({ ...settings, modelTransferTokenPath: yield* transferPath() });
  })),
  HttpRouter.route(ServerRoutes.settingsSave.method, ServerRoutes.settingsSave.path, Effect.gen(function* () {
    yield* requireModelTransfer();
    const body = yield* bodyOf(ServerRoutes.settingsSave.body, { onExcessProperty: "error" });
    const dynamicModels = yield* (yield* DynamicModelCatalog).fetch;
    const settings = yield* saveSettings(body, dynamicModels).pipe(Effect.provide(NodeFileSystem.layer));
    return yield* jsonOf(ServerRoutes.settingsSave.response)({ ...settings, modelTransferTokenPath: yield* transferPath() });
  })),
]);
