import { request } from "node:http";
import { Effect } from "effect";
import { WebSocket } from "ws";

// fetch は Host を差し替えられないので、node:http で送る。host が undefined なら Host ヘッダーを付けない。
export const requestWithHost = (port: number, path: string, host: string | undefined, options: { readonly method?: string; readonly origin?: string } = {}) =>
  Effect.tryPromise(() => new Promise<{ readonly status: number; readonly body: string }>((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1", port, path, method: options.method ?? "GET", setHost: false,
      headers: { ...(host === undefined ? {} : { host }), ...(options.origin === undefined ? {} : { origin: options.origin }) },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  }));

export const upgradeWithHost = (port: number, path: string, host: string, origin?: string) =>
  Effect.tryPromise(() => new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { host }, ...(origin === undefined ? {} : { origin }) });
    ws.once("unexpected-response", (_req, res) => { res.resume(); ws.terminate(); resolve(res.statusCode ?? 0); });
    ws.once("open", () => { ws.terminate(); resolve(101); });
    ws.once("error", reject);
  }));
