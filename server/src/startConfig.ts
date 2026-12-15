import { Predicate, Schema } from "effect";

export const StartConfig = Schema.Struct({
  app: Schema.optionalKey(Schema.NonEmptyString),
  vocab: Schema.optionalKey(Schema.NonEmptyString),
  criteria: Schema.optionalKey(Schema.NonEmptyString),
  audio: Schema.optionalKey(Schema.Boolean),
  screen: Schema.optionalKey(Schema.Boolean),
});

export type StartDefaults = {
  readonly app?: string;
  readonly vocab?: string;
  readonly criteria?: string;
  readonly audio: boolean;
  readonly screen: boolean;
};

export const startDefaultsFrom = (config: unknown): StartDefaults => {
  if (!Predicate.isObject(config) || !Predicate.isObject(config.start)) return { audio: true, screen: true };
  const start = config.start;
  return {
    ...(typeof start.app === "string" ? { app: start.app } : {}),
    ...(typeof start.vocab === "string" ? { vocab: start.vocab } : {}),
    ...(typeof start.criteria === "string" ? { criteria: start.criteria } : {}),
    audio: typeof start.audio === "boolean" ? start.audio : true,
    screen: typeof start.screen === "boolean" ? start.screen : true,
  };
};

export const sparseStartConfig = (start: StartDefaults): Record<string, unknown> => ({
  ...(start.app === undefined ? {} : { app: start.app }),
  ...(start.vocab === undefined ? {} : { vocab: start.vocab }),
  ...(start.criteria === undefined ? {} : { criteria: start.criteria }),
  ...(start.audio ? {} : { audio: false }),
  ...(start.screen ? {} : { screen: false }),
});

export type StartPatch = {
  readonly app?: string;
  readonly vocab?: string;
  readonly criteria?: string;
  readonly audio?: boolean;
  readonly screen?: boolean;
};

const patchedText = (current: string | undefined, patch: string | undefined): string | undefined =>
  patch === undefined ? current : patch === "" ? undefined : patch;

export const mergeStartPatch = (current: StartDefaults, patch: StartPatch): StartDefaults => {
  const app = patchedText(current.app, patch.app);
  const vocab = patchedText(current.vocab, patch.vocab);
  const criteria = patchedText(current.criteria, patch.criteria);
  return {
    ...(app === undefined ? {} : { app }),
    ...(vocab === undefined ? {} : { vocab }),
    ...(criteria === undefined ? {} : { criteria }),
    audio: patch.audio ?? current.audio,
    screen: patch.screen ?? current.screen,
  };
};
