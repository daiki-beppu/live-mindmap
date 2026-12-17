import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { ScreenJpeg } from "../src/screenJpeg.ts";

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x80)]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function jpegSize(data: Uint8Array): { width: number; height: number } {
  const view = Buffer.from(data);
  expect([view[0], view[1]]).toEqual([0xff, 0xd8]);
  let i = 2;
  while (i + 9 < view.length) {
    if (view[i] !== 0xff) throw new Error("JPEG のマーカーが壊れている");
    const marker = view[i + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: view.readUInt16BE(i + 5), width: view.readUInt16BE(i + 7) };
    }
    i += 2 + view.readUInt16BE(i + 2);
  }
  throw new Error("JPEG の SOF が見つからない");
}

const directory = Effect.acquireRelease(
  Effect.tryPromise(() => mkdtemp(join(tmpdir(), "live-mindmap-jpeg-"))),
  (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
);

const toJpeg = (path: string) =>
  Effect.gen(function* () {
    const converter = yield* ScreenJpeg;
    return yield* converter.toJpeg(path);
  }).pipe(Effect.provide(ScreenJpeg.layer.pipe(Layer.provide(NodeServices.layer))));

// CI では意図的に実行しない。server の heavy job は ubuntu で、macOS job は Swift helper 専用なので、
// 1 件の sips 確認のため macOS に server の依存導入を乗せるコストが高い。引数・失敗処理は fake spawner の unit test で固定し、
// 実物の sips との整合は macOS で画面変換を触るときにローカルで確かめる。
describe.skipIf(process.platform !== "darwin")("ScreenJpeg の実物の Layer（sips）", () => {
  it.live("16:9 で大きい PNG は、本物の sips で 1280×720 に縮んだ JPEG になる", () =>
    Effect.gen(function* () {
      const dir = yield* directory;
      const path = join(dir, "s.png");
      writeFileSync(path, png(2560, 1440));
      const bytes = yield* toJpeg(path);
      const size = jpegSize(bytes);
      expect(size.width).toBeLessThanOrEqual(1280);
      expect(size.height).toBeLessThanOrEqual(720);
      expect(Math.abs(size.width / size.height - 2560 / 1440)).toBeLessThan(0.02);
    }));
});
