import { Effect, Option } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsStatus } from "../../server/src/settingsProtocol.ts";
import { ReadSettings, WriteSettings } from "../src/app/settings/command.ts";
import { init, update } from "../src/app/settings/main.ts";
import { SettingsMessage as Message } from "../src/app/settings/message.ts";

const status: SettingsStatus = {
  path: "/home/user/.live-mindmap/config.json",
  exists: true,
  valid: true,
  default: "claude",
  judge: "jev",
  models: [
    { name: "claude", route: "claude", local: false },
    { name: "apple", route: "apple", local: true },
  ],
  judges: [{ name: "jev", timeoutMs: 1000 }, { name: "off" }],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("設定画面の状態遷移", () => {
  it("読み込んだ設定を選択肢へ反映する", () => {
    const result = update(init(), Message.LoadedSettings({ status }));
    expect(result.model.status).toEqual(Option.some(status));
    expect(result.model.draftModel).toBe("claude");
    expect(result.model.draftJudge).toBe("jev");
  });

  it("有効な設定の保存では保存中になり WriteSettings を出す", () => {
    const loaded = update(init(), Message.LoadedSettings({ status })).model;
    const changed = update(loaded, Message.ChangedJudge({ value: "off" })).model;
    const result = update(changed, Message.SubmittedSettings());
    expect(result.model.saving).toBe(true);
    expect(result.commands).toHaveLength(1);
  });

  it("不正な設定では保存の Command を出さない", () => {
    const invalid = { ...status, valid: false, error: "broken" };
    const loaded = update(init(), Message.LoadedSettings({ status: invalid })).model;
    const result = update(loaded, Message.SubmittedSettings());
    expect(result.model.saving).toBe(false);
    expect(result.commands).toBeUndefined();
  });
});

describe("設定画面のサーバー要求", () => {
  it("GET /settings/config を読み、設定の Message を返す", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(status), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await Effect.runPromise(ReadSettings.make().effect);

    expect(fetchMock).toHaveBeenCalledWith("/settings/config", expect.objectContaining({ method: "GET" }));
    expect(result).toEqual(Message.LoadedSettings({ status }));
  });

  it("POST /settings/config に選択を送り、サーバーの原因を FailedSave に乗せる", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "設定ファイルが不正です" }), { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await Effect.runPromise(WriteSettings.make({ default: "apple", judge: "off" }).effect);

    const [, initOfRequest] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(initOfRequest.method).toBe("POST");
    expect(JSON.parse(String(initOfRequest.body))).toEqual({ default: "apple", judge: "off" });
    expect(result).toEqual(Message.FailedSave({ message: "設定ファイルが不正です" }));
  });
});
