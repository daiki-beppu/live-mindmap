import { Effect, Layer, Option } from "effect";
import { BrowserHost } from "effect/ui/html";
import { readFlags } from "../startFlags.ts";
import { makeContext } from "./context.ts";
import { makeComponent } from "./main.ts";

export type ReviewInput = {
  container: HTMLElement;
  events: readonly unknown[];
  maybeAudioUrl: Option.Option<string>;
  isMac: boolean;
};

export const runReview = ({ container, events, maybeAudioUrl, isMac }: ReviewInput): void => {
  const context = makeContext(events, { isMac, maybeAudioUrl });
  const Component = makeComponent(context);
  Effect.runFork(Layer.launch(BrowserHost.mount(Component, Effect.map(readFlags, (startFlags) => ({ startFlags })), container)));
};
