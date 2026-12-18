import { describe, expect, it, vi } from "vitest";
import { Effect, Layer } from "effect";
import type { Browser, BrowserContext, Page, Route } from "playwright-core";
import { MapCapture } from "../src/capture.ts";
import { Playwright } from "../src/playwright.ts";

describe("SVG の撮影", () => {
  it("JavaScript を止め、外部への読み込みを遮断する", async () => {
    let contextOptions: { readonly javaScriptEnabled?: boolean } | undefined;
    let routeHandler: ((route: Route) => Promise<void>) | undefined;
    const abort = vi.fn();
    const next = vi.fn();
    const page = {
      setContent: vi.fn(async () => {}),
      locator: vi.fn(() => ({ screenshot: vi.fn(async () => {}) })),
    } as unknown as Page;
    const context = {
      route: vi.fn(async (_pattern: string, handler: (route: Route) => Promise<void>) => { routeHandler = handler; }),
      newPage: vi.fn(async () => page),
      close: vi.fn(async () => {}),
    } as unknown as BrowserContext;
    const browser = {
      newContext: vi.fn(async (options: { readonly javaScriptEnabled?: boolean }) => {
        contextOptions = options;
        return context;
      }),
      close: vi.fn(async () => {}),
    } as unknown as Browser;
    const layer = MapCapture.layer.pipe(Layer.provide(Layer.succeed(Playwright, Playwright.of({ launch: Effect.succeed(browser) }))));

    await Effect.runPromise(Effect.gen(function* () {
      const capture = yield* MapCapture;
      yield* capture.captureSvg!(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><script>alert(1)</script><image href="https://example.com/x.png"/></svg>`, "/tmp/map-summary-test.png");
    }).pipe(Effect.provide(layer)));

    expect(contextOptions?.javaScriptEnabled).toBe(false);
    expect(routeHandler).toBeDefined();
    await routeHandler!({ request: () => ({ url: () => "https://example.com/x.png" }), abort, continue: next } as unknown as Route);
    await routeHandler!({ request: () => ({ url: () => "data:image/png;base64,x" }), abort, continue: next } as unknown as Route);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
    expect(browser.close).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
  });
});
