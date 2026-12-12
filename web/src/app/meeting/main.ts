import { Option, Schema, Struct } from "effect";
import { UiStruct, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { displayBubbles } from "../../captions.ts";
import { keyListView } from "../keys/keyList.ts";
import type { KeyId } from "../keys/table.ts";
import * as LiveFeed from "../liveFeed/main.ts";
import type { Message as LiveFeedMessage } from "../liveFeed/message.ts";
import * as MapSurface from "../mapSurface/main.ts";
import type { Message as MapSurfaceMessage } from "../mapSurface/message.ts";
import { plainKey, surfaceFolds, type KeyHandler } from "../mapSurface/parentFolds.ts";
import { Flags, startingSurface, WIDE } from "../startFlags.ts";
import * as SessionLayout from "../sessionLayout/main.ts";
import * as SidePanel from "../sidePanel/main.ts";
import { appHead, combine, runUpdate, type UpdateReturn } from "../update.ts";
import { RequestSelfPause } from "./command.ts";
import { Message } from "./message.ts";
import { subscriptions } from "./subscription.ts";

const Session = Schema.Struct({
  mapSurface: MapSurface.Stored,
  sessionLayout: SessionLayout.Model.mapFields(Struct.omit(["captions"])),
  keyListOpen: Schema.Boolean,
});

export const Model = Schema.Struct({ feed: LiveFeed.Model, isMac: Schema.Boolean, startsNarrow: Schema.Boolean, session: Schema.Option(Session) });
export type Model = typeof Model.Type;
type SessionModel = typeof Session.Type;
type Return = UpdateReturn<Model, Message>;
const sameOption = (a: Option.Option<string>, b: Option.Option<string>): boolean => (Option.isNone(a) ? Option.isNone(b) : Option.isSome(b) && a.value === b.value);

export const init = (isMac: boolean, { startsNarrow }: Flags = WIDE): Model => ({ feed: LiveFeed.init(), isMac, startsNarrow, session: Option.none() });

const surfaceOf = (feed: LiveFeed.Model, session: SessionModel): Option.Option<MapSurface.Model> =>
  Option.map(feed.snapshot, (snapshot) => ({ mode: "live" as const, snapshot, speakerNames: feed.speakerNames, ...session.mapSurface }));
const layoutOf = (feed: LiveFeed.Model, session: SessionModel): SessionLayout.Model => ({ ...session.sessionLayout, captions: { _tag: "Bubbles", bubbles: displayBubbles(feed.captions, feed.captions.clock, feed.speakerNames) } });
const stripLayout = (layout: SessionLayout.Model): SessionModel["sessionLayout"] => {
  const { captions: _captions, ...rest } = layout;
  return rest;
};

const { foldSessionLayout, foldViewingMode, foldIntake, foldScreenNotice, foldTapNotice, foldDiscussionNotice, foldSelfPause, foldDiffUpdate, foldSessionMode } = SessionLayout.sessionLayoutFolds<Model, Message>({
  read: (model) => Option.map(model.session, (s) => layoutOf(model.feed, s)),
  write: (model, layout) => UiStruct.evolve(model, { session: Option.map((s: SessionModel) => ({ ...s, sessionLayout: stripLayout(layout) })) }),
  toParentMessage: (message) => Message.GotSessionLayoutMessage({ message }),
});

const { foldMapSurface, foldSnapshot, withViewingNotice, foldEscapeKey, foldKeyListToggled, keyHandlers: surfaceKeyHandlers } = surfaceFolds<Model, Message>({
  read: (model) => Option.flatMap(model.session, (s) => surfaceOf(model.feed, s)),
  write: (model, surface) => UiStruct.evolve(model, { session: Option.map((s: SessionModel) => ({ ...s, mapSurface: MapSurface.toStored(surface) })) }),
  toParentMessage: (message) => Message.GotMapSurfaceMessage({ message }),
  onViewingMode: foldViewingMode,
});

const setKeyListOpen = (open: boolean) => (model: Model): Return => ({
  model: UiStruct.evolve(model, { session: Option.map((s: SessionModel) => ({ ...s, keyListOpen: open })) }),
});

const received = (model: Model, feed: LiveFeed.Model): Return => {
  const before = model.feed;
  const withFeed = UiStruct.evolve(model, { feed });
  if (Option.isNone(withFeed.session)) {
    if (Option.isNone(feed.snapshot)) return { model: withFeed };
    const surface = startingSurface(MapSurface.init(feed.snapshot.value, "live", model.isMac), { startsNarrow: model.startsNarrow });
    const layout = { ...SessionLayout.init(), captionsHidden: model.startsNarrow };
    const session: SessionModel = { mapSurface: MapSurface.toStored(surface), sessionLayout: stripLayout(layout), keyListOpen: false };
    const created = UiStruct.evolve(withFeed, { session: Option.some(session) });
    return combine(created, [
      (m: Model) => foldIntake(m, feed.intake),
      (m: Model) => foldScreenNotice(m, feed.screenNotice),
      (m: Model) => foldTapNotice(m, feed.tapNotice),
      (m: Model) => foldDiscussionNotice(m, feed.discussionNotice),
      (m: Model) => foldSelfPause(m, feed.selfPaused),
      (m: Model) => foldDiffUpdate(m, feed.diffUpdate),
      (m: Model) => foldSessionMode(m, feed.local),
    ]);
  }
  const steps: Array<(m: Model) => Return> = [];
  if (before.intake !== feed.intake) steps.push((m) => foldIntake(m, feed.intake));
  if (!sameOption(before.screenNotice, feed.screenNotice)) steps.push((m) => foldScreenNotice(m, feed.screenNotice));
  if (!sameOption(before.tapNotice, feed.tapNotice)) steps.push((m) => foldTapNotice(m, feed.tapNotice));
  if (!sameOption(before.discussionNotice, feed.discussionNotice)) steps.push((m) => foldDiscussionNotice(m, feed.discussionNotice));
  if (before.selfPaused !== feed.selfPaused) steps.push((m) => foldSelfPause(m, feed.selfPaused));
  if (before.diffUpdate !== feed.diffUpdate) steps.push((m) => foldDiffUpdate(m, feed.diffUpdate));
  if (before.local !== feed.local) steps.push((m) => foldSessionMode(m, feed.local));
  const reflected = Option.isSome(before.snapshot) && Option.isSome(feed.snapshot) && before.snapshot.value !== feed.snapshot.value
    ? foldSnapshot(model, feed.snapshot.value)
    : { model };
  return combine(model, [
    () => ({ ...reflected, model: UiStruct.evolve(reflected.model, { feed }) }),
    ...steps,
  ]);
};

const inert: KeyHandler<Model, Message> = (model) => ({ model });
const keyListOpen = (model: Model) => Option.exists(model.session, (s) => s.keyListOpen);
const toggledCaptions = (model: Model): Model => UiStruct.evolve(model, { session: Option.map((s: SessionModel) => ({ ...s, sessionLayout: { ...s.sessionLayout, captionsHidden: !s.sessionLayout.captionsHidden } })) });

const KEY_HANDLERS: Record<KeyId, KeyHandler<Model, Message>> = {
  ...surfaceKeyHandlers,
  Escape: (model, modifiers) => (keyListOpen(model) ? combine(model, [setKeyListOpen(false), foldKeyListToggled]) : foldEscapeKey(model, modifiers)),
  C: plainKey((model) => ({ model: toggledCaptions(model) })),
  "?": plainKey((model) => combine(model, [setKeyListOpen(!keyListOpen(model)), foldKeyListToggled])),
  Space: inert, K: inert, J: inert, L: inert, ",": inert, ".": inert, "<": inert, ">": inert, Home: inert, End: inert,
  M: plainKey((model) => ({ model, commands: [RequestSelfPause.make({ paused: !Option.exists(model.session, (s) => s.sessionLayout.selfPaused !== false) })] })),
};

const updateOwn = (model: Model, message: Message): Return =>
  Message.match(message, {
    GotLiveFeedMessage: ({ message: feedMessage }) => received(model, LiveFeed.update(model.feed, feedMessage as LiveFeedMessage).model),
    GotMapSurfaceMessage: ({ message: m }) => foldMapSurface(model, m),
    GotSessionLayoutMessage: ({ message: m }) => foldSessionLayout(model, m),
    ClosedKeyList: () => setKeyListOpen(false)(model),
    CompletedRequestSelfPause: () => ({ model }),
    PressedKey: ({ key, metaKey, ctrlKey, altKey }) => (Option.isNone(model.session) ? { model } : KEY_HANDLERS[key](model, { metaKey, ctrlKey, altKey })),
  });

export const update = (model: Model, message: Message): Return => withViewingNotice(model, updateOwn(model, message));

export const view = (h: Html.H<Message>, model: Model): View.Content<Message, Html.Host> =>
  Option.match(model.session, {
    onNone: () => h.p.class("waiting").children("サーバーを待っています"),
    onSome: (session) => {
      const surface = Option.getOrThrow(surfaceOf(model.feed, session));
      const toMapSurface = (message: MapSurfaceMessage) => Message.GotMapSurfaceMessage({ message });
      const slots = {
        map: (notice: View.Input<Message, Html.Host>) => MapSurface.view(h, surface, { notice: () => notice }, toMapSurface),
        keyList: () => keyListView(h, session.keyListOpen, "live", () => Message.ClosedKeyList()),
        side: () => SidePanel.view(h, surface, toMapSurface),
      };
      return SessionLayout.view(h, layoutOf(model.feed, session), slots, (message) => Message.GotSessionLayoutMessage({ message }));
    },
  });

export const Component = Html.component({
  name: "Meeting",
  props: Schema.Struct({ isMac: Schema.Boolean, startFlags: Schema.optional(Flags), initial: Schema.optional(Model) }),
  model: Model,
  message: Message,
}).make({
  init: ($) => $.props.initial ?? init($.props.isMac, $.props.startFlags ?? WIDE),
  update: runUpdate(update),
  subscriptions: ({ model }) => subscriptions(model),
  head: appHead,
  view,
});
