import { Effect, Predicate, Schema } from "effect";
import { Command, Mount } from "effect/ui";
import { SettingsSaveBody, SettingsStatus } from "../../../../server/src/settingsProtocol.ts";
import { SettingsMessage } from "./message.ts";

class SettingsRequestFailed extends Schema.TaggedError<SettingsRequestFailed>()("SettingsRequestFailed", { message: Schema.String }) {}

const responseError = (body: unknown): string | undefined =>
  Predicate.isObject(body) && "error" in body && typeof body.error === "string" ? body.error : undefined;

const requestSettings = Effect.fnUntraced(function* (method: "GET" | "POST", body?: typeof SettingsSaveBody.Type) {
  const response = yield* Effect.tryPromise({
    try: (signal) => fetch("/settings/config", {
      signal,
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    }),
    catch: () => new SettingsRequestFailed({ message: "サーバーに接続できません。pnpm dev が起動しているか確認してください" }),
  });
  if (!response.ok) {
    const responseBody = yield* Effect.promise(() => response.json().catch(() => undefined));
    return yield* new SettingsRequestFailed({ message: responseError(responseBody) ?? `サーバーが設定を処理できませんでした（${response.status}）` });
  }
  const json = yield* Effect.tryPromise({
    try: () => response.json(),
    catch: () => new SettingsRequestFailed({ message: "サーバーの応答を読めませんでした" }),
  });
  return yield* Schema.decodeEffect(SettingsStatus)(json).pipe(
    Effect.mapError(() => new SettingsRequestFailed({ message: "サーバーの応答が設定画面の形と合いません" })),
  );
});

export const ReadSettings = Command.make("ReadSettings", {}, () =>
  requestSettings("GET").pipe(
    Effect.map((status) => SettingsMessage.LoadedSettings({ status })),
    Effect.catch((error) => Effect.succeed(SettingsMessage.FailedLoad({ message: error.message }))),
  ),
);

export const WriteSettings = Command.make(
  "WriteSettings",
  { args: { default: Schema.NonEmptyString, judge: Schema.NonEmptyString } },
  ({ default: model, judge }) =>
    requestSettings("POST", { default: model, judge }).pipe(
      Effect.map((status) => SettingsMessage.SavedSettings({ status })),
      Effect.catch((error) => Effect.succeed(SettingsMessage.FailedSave({ message: error.message }))),
    ),
);

export const StartSettingsLoad = Mount.make("StartSettingsLoad", {}, () => Effect.succeed(SettingsMessage.LoadRequested()));
