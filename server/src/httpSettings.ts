import { NodeFileSystem } from "@effect/platform-node";
import { Effect } from "effect";
import { HttpRouter } from "effect/http";
import { bodyOf, jsonOf } from "./httpCodec.ts";
import { ServerRoutes } from "./serverProtocol.ts";
import { readSettings, saveSettings } from "./settings.ts";
import { requireModelTransfer } from "./httpModelTransfer.ts";

export const SettingsRoutes = HttpRouter.addAll([
  HttpRouter.route(ServerRoutes.settings.method, ServerRoutes.settings.path, Effect.gen(function* () {
    const settings = yield* readSettings().pipe(Effect.provide(NodeFileSystem.layer));
    return yield* jsonOf(ServerRoutes.settings.response)(settings);
  })),
  HttpRouter.route(ServerRoutes.settingsSave.method, ServerRoutes.settingsSave.path, Effect.gen(function* () {
    yield* requireModelTransfer();
    const body = yield* bodyOf(ServerRoutes.settingsSave.body, { onExcessProperty: "error" });
    const settings = yield* saveSettings(body).pipe(Effect.provide(NodeFileSystem.layer));
    return yield* jsonOf(ServerRoutes.settingsSave.response)(settings);
  })),
]);
