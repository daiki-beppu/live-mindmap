import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  decodeHttpDiffOutput,
  decodeHttpPlainDiffOutput,
  HTTP_DIFF_OUTPUT_SCHEMA,
  HTTP_PLAIN_DIFF_OUTPUT_SCHEMA,
  httpDiffFormat,
} from "../src/httpDiffOutput.ts";
import { assertStrictJsonSchema } from "./fixtures/strictJsonSchema.ts";

const update = { op: "update", node: "n1", evidence: ["r1"], text: null, planStatus: null, todoStatus: null, assignee: null, assigneeSpeaker: null, criteria: null, perspectives: [], digression: null };
const plainUpdate = { op: "update", node: "n1", evidence: ["r1"], text: null, planStatus: null, todoStatus: null, assignee: null, assigneeSpeaker: null, perspectives: [], digression: null };
const plainAdd = { op: "add", ref: "a", parent: "n1", kind: "案", text: "試験導入", evidence: ["r1"], assignee: null, assigneeSpeaker: null, due: null, perspectives: [], digression: null };

const opMembers = (schema: Record<string, unknown>) =>
  ((schema.properties as { ops: { items: { anyOf: Array<{ properties: Record<string, unknown> }> } } }).ops.items.anyOf);

describe("HTTP の差分操作の厳密な構造化出力", () => {
  it("すべてのオブジェクトで全属性を必須にし、追加属性を拒否するスキーマを送る", () => {
    assertStrictJsonSchema(HTTP_DIFF_OUTPUT_SCHEMA);
    assertStrictJsonSchema(HTTP_PLAIN_DIFF_OUTPUT_SCHEMA);
  });

  it("判断軸なしスキーマの add・update には criteria 属性が含まれない", () => {
    for (const member of opMembers(HTTP_PLAIN_DIFF_OUTPUT_SCHEMA as Record<string, unknown>)) {
      expect(Object.hasOwn(member.properties, "criteria")).toBe(false);
    }
    const criteriaMembers = opMembers(HTTP_DIFF_OUTPUT_SCHEMA as Record<string, unknown>);
    expect(Object.hasOwn(criteriaMembers[0]!.properties, "criteria")).toBe(true);
    expect(Object.hasOwn(criteriaMembers[1]!.properties, "criteria")).toBe(true);
  });

  it("判断軸なしスキーマにも検討観点を残す", () => {
    const members = opMembers(HTTP_PLAIN_DIFF_OUTPUT_SCHEMA as Record<string, unknown>);
    expect(Object.hasOwn(members[0]!.properties, "perspectives")).toBe(true);
    expect(Object.hasOwn(members[1]!.properties, "perspectives")).toBe(true);
  });

  it("httpDiffFormat は判断軸の有無でスキーマとデコーダを切り替える", () => {
    expect(httpDiffFormat(undefined)).toEqual({ schema: HTTP_PLAIN_DIFF_OUTPUT_SCHEMA, decode: decodeHttpPlainDiffOutput });
    expect(httpDiffFormat([])).toEqual({ schema: HTTP_PLAIN_DIFF_OUTPUT_SCHEMA, decode: decodeHttpPlainDiffOutput });
    expect(httpDiffFormat(["採用のしやすさ"])).toEqual({ schema: HTTP_DIFF_OUTPUT_SCHEMA, decode: decodeHttpDiffOutput });
  });

  it.effect.each([null, [], ["採用のしやすさ"]])("更新の null・解除・関係づけを区別して内部操作に戻す（%s）", (criteria) => Effect.gen(function* () {
    const result = yield* decodeHttpDiffOutput(JSON.stringify({ ops: [{ ...update, criteria }], names: null }));
    expect(result).toEqual({ ops: [{ op: "update", node: "n1", evidence: ["r1"], perspectives: [], ...(criteria === null ? {} : { criteria }) }] });
  }));

  it.effect.each([[], ["withdrawal"]])("更新の検討観点の空と値を内部操作に戻す（%s）", (perspectives) => Effect.gen(function* () {
    const result = yield* decodeHttpDiffOutput(JSON.stringify({ ops: [{ ...update, perspectives }], names: null }));
    expect(result).toEqual({ ops: [{ op: "update", node: "n1", evidence: ["r1"], perspectives }] });
  }));

  it.effect("検討観点の null と欠落を受け付けない", () => Effect.gen(function* () {
    for (const op of [{ ...update, perspectives: null }, { ...update, perspectives: undefined }]) {
      expect((yield* Effect.result(decodeHttpDiffOutput(JSON.stringify({ ops: [op], names: null }))))._tag).toBe("Failure");
    }
  }));

  it.effect.each([null, "完了", "未完了"])("更新の TODO 状態の null・完了・未完了を区別して内部操作に戻す（%s）", (todoStatus) => Effect.gen(function* () {
    const result = yield* decodeHttpDiffOutput(JSON.stringify({ ops: [{ ...update, todoStatus }], names: null }));
    expect(result).toEqual({ ops: [{ op: "update", node: "n1", evidence: ["r1"], perspectives: [], ...(todoStatus === null ? {} : { todoStatus }) }] });
  }));

  it.effect.each([null, true, false])("更新の脱線の null・付与・解除を区別して内部操作に戻す（%s）", (digression) => Effect.gen(function* () {
    const result = yield* decodeHttpDiffOutput(JSON.stringify({ ops: [{ ...update, digression }], names: null }));
    expect(result).toEqual({ ops: [{ op: "update", node: "n1", evidence: ["r1"], perspectives: [], ...(digression === null ? {} : { digression }) }] });
  }));

  it.effect("追加の任意属性を省略へ戻し、推定した話者名を保持する", () => Effect.gen(function* () {
    const names = [{ label: "相手 A", name: "田中", evidence: "r1", basis: "名乗り" }];
    const result = yield* decodeHttpDiffOutput(JSON.stringify({ ops: [{ ...plainAdd, criteria: ["採用のしやすさ"] }], names }));
    expect(result).toEqual({ ops: [{ op: "add", ref: "a", parent: "n1", kind: "案", text: "試験導入", evidence: ["r1"], perspectives: [], criteria: ["採用のしやすさ"] }], names });
  }));

  it.effect("判断軸なしデコーダは null を省いて内部操作に戻し、criteria を拒否する", () => Effect.gen(function* () {
    const result = yield* decodeHttpPlainDiffOutput(JSON.stringify({ ops: [plainAdd, plainUpdate], names: null }));
    expect(result).toEqual({
      ops: [
        { op: "add", ref: "a", parent: "n1", kind: "案", text: "試験導入", evidence: ["r1"], perspectives: [] },
        { op: "update", node: "n1", evidence: ["r1"], perspectives: [] },
      ],
    });
    for (const bad of [{ ...plainAdd, criteria: null }, { ...plainAdd, criteria: ["軸"] }, { ...plainUpdate, criteria: null }, { ...plainUpdate, criteria: [] }]) {
      expect((yield* Effect.result(decodeHttpPlainDiffOutput(JSON.stringify({ ops: [bad], names: null }))))._tag).toBe("Failure");
    }
  }));

  it.effect("null の未知属性と、必須属性の欠落を受け付けない", () => Effect.gen(function* () {
    for (const value of [{ ops: [{ ...update, unknown: null }], names: null }, { ops: [update] }, { ops: [{ op: "update", node: "n1", evidence: ["r1"] }], names: null }]) {
      expect((yield* Effect.result(decodeHttpDiffOutput(JSON.stringify(value))))._tag).toBe("Failure");
    }
  }));
});
