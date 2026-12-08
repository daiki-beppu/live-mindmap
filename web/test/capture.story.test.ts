import { Effect, Option } from "effect";
import { Story } from "effect/ui/testing";
import { describe, expect, it } from "vitest";
import type { Snapshot } from "../../server/src/core/index.ts";
import { Component, init } from "../src/app/capture/main.ts";
import { Message } from "../src/app/capture/message.ts";
import { Message as MapSurfaceMessage } from "../src/app/mapSurface/message.ts";

const snapshot: Snapshot = {
  nodes: [
    { id: "root", parent: null, kind: "会議", text: "定例", evidence: [] },
    { id: "A", parent: "root", kind: "議題", text: "予算", evidence: ["r1"] },
  ],
  round: 1,
  changes: [],
  remarks: [],
};

describe("撮影の Story: 表示面の実測", () => {
  it("実測の前は、画面の大きさが無い", () => {
    expect(Option.isNone(init(snapshot).mapSurface.size)).toBe(true);
  });

  it("MeasuredMapSurface を流すと、画面の大きさと高さが表示面の欄に入り、Command は出ない", () => {
    Effect.gen(function* () {
      const s = yield* Story.make(Component, { snapshot });
      s.send(Message.GotMapSurfaceMessage({ message: MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: { root: 40, A: 64 } }) }))
        .expectNone();
      expect(Option.getOrNull(s.model.mapSurface.size)).toEqual({ width: 800, height: 600 });
      expect(Option.isSome(s.model.mapSurface.size)).toBe(true);
    }).pipe(Effect.scoped, Effect.runSync);
  });
});
