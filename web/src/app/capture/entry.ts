import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import type { Snapshot, SpeakerNames } from "../../../../server/src/core/index.ts";
import { Component } from "./main.ts";

export type CaptureInput = {
  container: HTMLElement;
  snapshot: Snapshot;
  speakerNames: SpeakerNames;
};

export const runCapture = ({ container, snapshot, speakerNames }: CaptureInput): void => {
  Effect.runFork(Layer.launch(BrowserHost.mount(Component, { snapshot, speakerNames }, container)));
};
