import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { readFlags } from "../startFlags.ts";
import { Component } from "./main.ts";
import { LiveFeedBrowser } from "../liveFeed/subscription.ts";

export type MeetingInput = { container: HTMLElement; isMac: boolean };

export const runMeeting = ({ container, isMac }: MeetingInput): void => {
  container.classList.add("meeting");
  Effect.runFork(Layer.launch(BrowserHost.mount(Component, Effect.map(readFlags, (startFlags) => ({ isMac, startFlags })), container).pipe(Layer.provide(LiveFeedBrowser.layer))));
};
