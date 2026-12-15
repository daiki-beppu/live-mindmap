import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { Component } from "./main.ts";

export const runSettings = ({ container }: { container: HTMLElement }): void => {
  container.classList.add("settings-page");
  Effect.runFork(Layer.launch(BrowserHost.mount(Component, {}, container)));
};
