import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { BlindspotRejectBody, ServerRoutes, SessionRecordedBody, SessionStartBody } from "../src/serverProtocol.ts";

const decodeStart = Schema.decodeUnknownSync(SessionStartBody);
const decodeRecorded = Schema.decodeUnknownSync(SessionRecordedBody);

describe("/session/start の本文の decode", () => {
  for (const key of ["title", "audio", "screen", "screenPicker"]) {
    it(`${key} が null のとき、既定値に読み替えず、decode に失敗する`, () => {
      expect(() => decodeStart({ app: "us.zoom.xos", [key]: null })).toThrow();
    });
  }

  it("欄を省略したとき、audio と screen は true、vocab は空、title は無しになる", () => {
    expect(decodeStart({ app: "us.zoom.xos" })).toEqual({ app: "us.zoom.xos", audio: true, screen: true, screenPicker: false, vocab: [] });
  });

  it("指定した値は既定値で上書きしない（空の title・false・空白だけの app・vocab）", () => {
    expect(decodeStart({ app: " ", title: "", audio: false, screen: false, vocab: ["語"] })).toEqual({
      app: " ",
      title: "",
      audio: false,
      screen: false,
      screenPicker: false,
      vocab: ["語"],
    });
  });

  it("screenPicker: true は指定した値のまま残る", () => {
    const decoded = decodeStart({ app: "us.zoom.xos", screenPicker: true });
    expect("screenPicker" in decoded && decoded.screenPicker).toBe(true);
  });

  it("title に文字列を指定したとき、そのまま残る", () => {
    expect(decodeStart({ app: "us.zoom.xos", title: "週次" }).title).toBe("週次");
  });

  it("真偽値でない screen は既定値に読み替えず、decode に失敗する", () => {
    expect(() => decodeStart({ app: "us.zoom.xos", screen: "true" })).toThrow();
  });

  it("空の app は decode に失敗する", () => {
    expect(() => decodeStart({ app: "" })).toThrow();
  });
});

describe("/session/recorded の本文の decode", () => {
  it("file だけのとき、vocab は空、realtime は false で、title と selfFile は無しになる", () => {
    expect(decodeRecorded({ file: "/tmp/a.m4a" })).toEqual({ file: "/tmp/a.m4a", vocab: [], realtime: false });
  });

  it("title が null のとき、無しに読み替えず、decode に失敗する", () => {
    expect(() => decodeRecorded({ file: "/tmp/a.m4a", title: null })).toThrow();
  });

  it("指定した値は既定値で上書きしない（title・vocab・realtime・selfFile）", () => {
    expect(decodeRecorded({ file: "/tmp/a.m4a", selfFile: "/tmp/b.m4a", title: "", vocab: ["語"], realtime: true })).toEqual({
      file: "/tmp/a.m4a",
      selfFile: "/tmp/b.m4a",
      title: "",
      vocab: ["語"],
      realtime: true,
    });
  });

  it("judge は省略でき、あれば decode した値のまま持つ（鍵は持たず環境変数の名前だけ）", () => {
    const judge = { name: "clef", route: "system-one", apiKeyEnv: "CLOUDFLARE_API_TOKEN", accountIdEnv: "CLOUDFLARE_ACCOUNT_ID", model: "clef", timeoutMs: 2000 };
    expect(decodeRecorded({ file: "/tmp/a.m4a", judge })).toEqual({ file: "/tmp/a.m4a", vocab: [], realtime: false, judge });
    expect(decodeRecorded({ file: "/tmp/a.m4a" })).not.toHaveProperty("judge");
  });

  it("形が合わない judge は decode に失敗する", () => {
    expect(() => decodeRecorded({ file: "/tmp/a.m4a", judge: { name: "jev" } })).toThrow();
  });

  it("null の realtime は既定値に読み替えず、decode に失敗する", () => {
    expect(() => decodeRecorded({ file: "/tmp/a.m4a", realtime: null })).toThrow();
  });
});

describe("経路の記述", () => {
  const routes = Object.values(ServerRoutes);

  it("24 本の method と path が、今の server の経路と一致する", () => {
    expect(routes.map(({ method, path }) => `${method} ${path}`).sort()).toEqual(
      [
        "GET /apps",
        "POST /session/start",
        "POST /session/start-configured",
        "POST /session/start-configured/check",
        "POST /session/recorded",
        "POST /session/stop",
        "GET /session/status",
        "POST /session/resume",
        "POST /session/self-pause",
        "POST /session/speaker-name",
        "POST /session/blindspot-reject",
        "POST /session/title",
        "POST /session/reframe",
        "POST /session/reframe-voice",
        "POST /share/open",
        "POST /share/close",
        "GET /share/status",
        "GET /server",
        "POST /server/stop",
        "GET /check",
        "GET /deps/check",
        "POST /deps/install",
        "POST /update",
        "GET /settings/config",
        "POST /settings/config",
        "GET /ws",
      ].sort(),
    );
  });
});

describe("/session/blindspot-reject の本文の decode", () => {
  it("空でない id は残し、空や欠けた id は断る", () => {
    expect(Schema.decodeUnknownSync(BlindspotRejectBody)({ id: "bp1" })).toEqual({ id: "bp1" });
    expect(() => Schema.decodeUnknownSync(BlindspotRejectBody)({ id: "" })).toThrow();
    expect(() => Schema.decodeUnknownSync(BlindspotRejectBody)({})).toThrow();
  });
});

describe("/session/start の本文の decode（solo: app なしのマイクだけの入口）", () => {
  it("solo: true と app なしの本文は、app を持たない solo として decode できる", () => {
    const decoded = decodeStart({ solo: true });
    expect(decoded).toMatchObject({ solo: true, audio: true, vocab: [] });
    expect("app" in decoded).toBe(false);
  });

  it("solo でも title・audio・vocab は指定した値のまま残る", () => {
    expect(decodeStart({ solo: true, title: "壁打ち", audio: false, vocab: ["語"] })).toMatchObject({ solo: true, title: "壁打ち", audio: false, vocab: ["語"] });
  });

  it("room: true と app なしの本文は対面会議として decode でき、false や真偽値でない値は失敗する", () => {
    expect(decodeStart({ room: true })).toMatchObject({ room: true, audio: true, vocab: [] });
    expect("app" in decodeStart({ room: true })).toBe(false);
    expect(() => decodeStart({ room: false })).toThrow();
    expect(() => decodeStart({ room: "true" })).toThrow();
  });

  it("solo の本文は screen を持たない（共有画面を取らないので、指定しても decode 結果に残さない）", () => {
    expect("screen" in decodeStart({ solo: true, screen: true })).toBe(false);
  });

  it("app と solo が混ざった本文は、app を落として solo として読まず、app の本文として読む", () => {
    expect(decodeStart({ app: "us.zoom.xos", solo: true })).toMatchObject({ app: "us.zoom.xos" });
  });

  it("solo: false や真偽値でない solo は、app がなければ decode に失敗する", () => {
    expect(() => decodeStart({ solo: false })).toThrow();
    expect(() => decodeStart({ solo: "true" })).toThrow();
  });

  it("app も solo もない本文は decode に失敗する", () => {
    expect(() => decodeStart({})).toThrow();
    expect(() => decodeStart({ audio: true })).toThrow();
  });
});
