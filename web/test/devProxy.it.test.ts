import { createServer as createHttpServer } from "node:http";
import { join } from "node:path";
import { createServer } from "vite";
import { describe, expect, it } from "vitest";
import { devServerConfig } from "../vite.config.ts";

const root = join(import.meta.dirname, "..");

const proxied = [
  { path: "/session/self-pause", body: { paused: true } },
  { path: "/session/speaker-name", body: { label: "相手 B", name: "田中" } },
  { path: "/session/reframe", body: { instruction: "派ごとに" } },
  { path: "/session/reframe-voice", body: { active: true, at: 10 } },
  { path: "/session/blindspot-reject", body: { id: "bp1" } },
] as const;

describe("開発用サーバーの proxy", () => {
  it.each(proxied)("POST $path を、LIVE_MINDMAP_PORT の操作用ポートへ同じパス・同じ本文で渡す", async ({ path, body: sent }) => {
    const received: { method: string | undefined; url: string | undefined; body: string }[] = [];
    const target = createHttpServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => { body += String(chunk); });
      request.on("end", () => {
        received.push({ method: request.method, url: request.url, body });
        response.statusCode = 204;
        response.end();
      });
    });
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    const address = target.address();
    if (!address || typeof address === "string") throw new Error("操作用ポートの代役のポートを取得できません");
    const previous = process.env.LIVE_MINDMAP_PORT;
    process.env.LIVE_MINDMAP_PORT = String(address.port);
    try {
      const server = await createServer({ configFile: false, root, optimizeDeps: { noDiscovery: true, include: [] }, server: { ...devServerConfig(), host: "127.0.0.1", port: 0, hmr: false, preTransformRequests: false } });
      try {
        await server.listen();
        const web = server.httpServer!.address();
        if (!web || typeof web === "string") throw new Error("web のポートを取得できません");
        const response = await fetch(`http://127.0.0.1:${web.port}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(sent),
        });
        expect(response.status).toBe(204);
        expect(received).toEqual([{ method: "POST", url: path, body: JSON.stringify(sent) }]);
      } finally {
        await server.close();
      }
    } finally {
      if (previous === undefined) delete process.env.LIVE_MINDMAP_PORT;
      else process.env.LIVE_MINDMAP_PORT = previous;
      await new Promise<void>((resolve) => { target.close(() => resolve()); target.closeAllConnections(); });
    }
  });
});
