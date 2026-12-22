import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { checkStartGuiServer } from "../src/cli.ts";

const check = (status: number, body: unknown) => checkStartGuiServer(3456).pipe(
  Effect.provideService(HttpClient.HttpClient, HttpClient.make((request) => Effect.sync(() => {
    expect(request.method).toBe("POST");
    expect(request.url).toBe("http://127.0.0.1:3456/session/start-configured/check");
    return HttpClientResponse.fromWeb(request, Response.json(body, { status }));
  }))),
);

describe("checkStartGuiServer", () => {
  it.effect("正常応答と画面で修正できる入力エラーは通す", () => Effect.gen(function* () {
    yield* check(200, { valid: true });
    yield* check(400, { error: "会議アプリの bundle id がありません" });
  }));

  it.effect("旧サーバーとサーバー障害、不正な成功応答を区別して起動を止める", () => Effect.gen(function* () {
    expect((yield* Effect.flip(check(404, {}))).message).toContain("対応していない版");
    expect((yield* Effect.flip(check(500, { error: "内部エラー" }))).message).toContain("内部エラー");
    expect((yield* Effect.flip(check(200, {}))).message).toContain("応答が読めません");
  }));
});
