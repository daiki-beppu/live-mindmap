import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import type { Snapshot } from "../../../../server/src/core/index.ts";
import { Component } from "./main.ts";

export type CaptureInput = {
  container: HTMLElement;
  snapshot: Snapshot;
};

export const runCapture = ({ container, snapshot }: CaptureInput): void => {
  Effect.runFork(Layer.launch(BrowserHost.mount(Component, { snapshot }, container)));
};
