import { appHead } from "../appHead.ts";
import { SessionLayoutMessage as LayoutMessage } from "../sessionLayout/message.ts";
import { Command, Component as UiComponent } from "effect/ui";
import { isMapSurfaceEvent } from "../mapSurface/message.ts";
import { Layer, Option, Schema, Struct } from "effect";
import { ReframeResult, type ReframeFrame } from "../../../../server/src/core/index.ts";
import { UiStruct, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { displayBubbles } from "../../captions.ts";
import { liveTimelineSections } from "../../liveTimeline.ts";
import type { Camera } from "../../camera.ts";
import { keyListView } from "../keys/keyList.ts";
import type { KeyId } from "../keys/table.ts";
import { LiveFeedModel, init as liveFeedInit, update as liveFeedUpdate } from "../liveFeed/main.ts";
import { MapSurfaceModel, MapSurfaceStored, init as mapSurfaceInit, toStored as mapSurfaceToStored, update as mapSurfaceUpdate, view as mapSurfaceView } from "../mapSurface/main.ts";
import { MapSurfaceMessage } from "../mapSurface/message.ts";
import { plainKey, surfaceKeys, type KeyHandler } from "../mapSurface/keys.ts";
import { Flags, startingSurface, WIDE } from "../startFlags.ts";
import { SessionLayoutModel, init as sessionLayoutInit, update as sessionLayoutUpdate, view as sessionLayoutView, viewingText as sessionLayoutViewingText } from "../sessionLayout/main.ts";
import { view as sidePanelView } from "../sidePanel/main.ts";
import { RequestReframe, RequestReframeVoice, RequestRejectBlindspot, RequestSelfPause } from "./command.ts";
import { RequestSpeakerName } from "../sessionLayout/command.ts";
import { ServerWrites } from "../serverWrites.ts";
import { reframeSnapshot } from "./reframeMap.ts";
import { MeetingMessage, Controls, LiveViewMode, isControl, isSessionLayoutEvent } from "./message.ts";
import { timelineView } from "../timeline.ts";
import { MapIcon, TimelineIcon } from "../viewIcons.ts";
import { subscriptions } from "./subscription.ts";

export const ReframeState = Schema.Struct({
  revision: Schema.Finite,
  dismissedVoice: Schema.Option(Schema.String),
  draft: Schema.String,
  instruction: Schema.Option(Schema.String),
  running: Schema.Boolean,
  voice: Schema.Boolean,
  result: Schema.Option(ReframeResult),
  surface: Schema.Option(MapSurfaceStored),
  error: Schema.Option(Schema.String),
});
export type ReframeState = typeof ReframeState.Type;

const initialReframe = (revision = 0): ReframeState => ({
  revision,
  dismissedVoice: Option.none(),
  draft: "",
  instruction: Option.none(),
  running: false,
  voice: false,
  result: Option.none(),
  surface: Option.none(),
  error: Option.none(),
});


const Session = Schema.Struct({
  mapSurface: MapSurfaceStored,
  sessionLayout: SessionLayoutModel.mapFields(Struct.omit(["captions", "screenNotice", "tapNotice", "discussionNotice", "viewingNotice", "local", "diffUpdate", "selfPaused"])),
  keyListOpen: Schema.Boolean,
  viewMode: LiveViewMode,
  reframe: ReframeState,
});

export const MeetingModel = Schema.Struct({ feed: LiveFeedModel, isMac: Schema.Boolean, startsNarrow: Schema.Boolean, session: Schema.Option(Session) });
export type MeetingModel = typeof MeetingModel.Type;
type SessionModel = typeof Session.Type;
type Return = {
  readonly model: MeetingModel;
  readonly commands?: ReadonlyArray<Command.Command<MeetingMessage | UiComponent.Noop, RequestReframe | RequestReframeVoice | RequestRejectBlindspot | RequestSelfPause | RequestSpeakerName>>;
};

export const init = (isMac: boolean, { startsNarrow }: Flags = WIDE): MeetingModel => ({ feed: liveFeedInit(), isMac, startsNarrow, session: Option.none() });

const originalSurfaceOf = (feed: LiveFeedModel, session: SessionModel): Option.Option<MapSurfaceModel> =>
  Option.map(feed.snapshot, (snapshot) => ({ mode: "live" as const, snapshot, speakerNames: feed.speakerNames, ...session.mapSurface }));

const initialReframeSurface = (result: ReframeResult, isMac: boolean): typeof MapSurfaceStored.Type =>
  mapSurfaceToStored(mapSurfaceInit(reframeSnapshot(result), "live", isMac));

const reframeSurfaceOf = (feed: LiveFeedModel, session: SessionModel, isMac: boolean): Option.Option<MapSurfaceModel> =>
  Option.map(session.reframe.result, (result) => ({
    mode: "live" as const,
    snapshot: reframeSnapshot(result),
    speakerNames: feed.speakerNames,
    ...Option.getOrElse(session.reframe.surface, () => initialReframeSurface(result, isMac)),
  }));

const surfaceOf = (feed: LiveFeedModel, session: SessionModel, isMac: boolean): Option.Option<MapSurfaceModel> => {
  const reframed = reframeSurfaceOf(feed, session, isMac);
  return Option.isSome(reframed) ? reframed : originalSurfaceOf(feed, session);
};

const activeCamera = (session: SessionModel): Camera =>
  Option.isSome(session.reframe.result) && Option.isSome(session.reframe.surface) ? session.reframe.surface.value.camera : session.mapSurface.camera;

const canRejectBlindspots = (feed: LiveFeedModel): boolean => feed.canRejectBlindspots && Option.isSome(feed.session) && feed.intake !== "stopped";

export const meetingLayout = (feed: LiveFeedModel, session: SessionModel): SessionLayoutModel => ({
  ...session.sessionLayout,
  viewingNotice: session.viewMode === "timeline" ? Option.none() : sessionLayoutViewingText(activeCamera(session).mode),
  local: feed.local,
  diffUpdate: feed.diffUpdate,
  selfPaused: feed.selfPaused,
  screenNotice: feed.screenNotice,
  tapNotice: feed.tapNotice,
  discussionNotice: feed.discussionNotice,
  captions: { _tag: "Bubbles", bubbles: displayBubbles(feed.captions, feed.captions.clock, feed.speakerNames) },
});

const stripLayout = (layout: SessionLayoutModel): SessionModel["sessionLayout"] => {
  const { captions: _captions, screenNotice: _screen, tapNotice: _tap, discussionNotice: _discussion, viewingNotice: _viewing, local: _local, selfPaused: _pause, diffUpdate: _diff, ...rest } = layout;
  return rest;
};

const applyLayout = (model: MeetingModel, event: LayoutMessage): Return => {
  if (Option.isNone(model.session)) return { model };
  const session = model.session.value;
  const { model: layout, ...effects } = sessionLayoutUpdate(meetingLayout(model.feed, session), event);
  return { ...effects, model: { ...model, session: Option.some({ ...session, sessionLayout: stripLayout(layout) }) } };
};

const applySurface = (model: MeetingModel, event: MapSurfaceMessage, target: "active" | "original" = "active"): Return => {
  if (Option.isNone(model.session)) return { model };
  const session = model.session.value;
  const useReframe = target === "active" && session.viewMode !== "timeline" && Option.isSome(session.reframe.result);
  const surface = useReframe ? reframeSurfaceOf(model.feed, session, model.isMac) : originalSurfaceOf(model.feed, session);
  if (Option.isNone(surface)) return { model };
  const next = mapSurfaceUpdate(surface.value, event);
  const stored = mapSurfaceToStored(next.model);
  const nextSession = useReframe
    ? { ...session, reframe: { ...session.reframe, surface: Option.some(stored) } }
    : { ...session, mapSurface: stored };
  const updated = { ...model, session: Option.some(nextSession) };
  return next.commands ? { model: updated, commands: next.commands } : { model: updated };
};

const withKeyList = (model: MeetingModel, keyListOpen: boolean): MeetingModel =>
  UiStruct.evolve(model, { session: Option.map((s: SessionModel) => ({ ...s, keyListOpen })) });

const TIMELINE_INERT_SURFACE_KEYS = new Set(["PressedViewKey", "PressedArrowKey", "PressedEnterKey", "PressedEscapeKey"]);
const applySurfaceKey = (model: MeetingModel, event: MapSurfaceMessage): Return =>
  Option.exists(model.session, (s) => s.viewMode === "timeline") && TIMELINE_INERT_SURFACE_KEYS.has(event._tag) ? { model } : applySurface(model, event);

const received = (model: MeetingModel, feed: LiveFeedModel): Return => {
  const before = model.feed;
  const withFeed = UiStruct.evolve(model, { feed });
  if (Option.isNone(withFeed.session)) {
    if (Option.isNone(feed.snapshot)) return { model: withFeed };
    const surface = startingSurface(mapSurfaceInit(feed.snapshot.value, "live", model.isMac), { startsNarrow: model.startsNarrow });
    const layout = { ...sessionLayoutInit(), captionsHidden: model.startsNarrow };
    const session: SessionModel = { mapSurface: mapSurfaceToStored(surface), sessionLayout: stripLayout(layout), keyListOpen: false, viewMode: "map", reframe: initialReframe() };
    const created = UiStruct.evolve(withFeed, { session: Option.some(session) });
    return applyLayout(created, LayoutMessage.ReceivedIntakeStatus({ status: feed.intake }));
  }
  const sessionRestarted = Option.isSome(feed.session) && (!Option.isSome(before.session) || before.session.value !== feed.session.value);
  const base = sessionRestarted ? withReframe(model, (state) => initialReframe(state.revision + 1)) : model;
  const reflected = Option.isSome(before.snapshot) && Option.isSome(feed.snapshot) && before.snapshot.value !== feed.snapshot.value
    ? applySurface(base, MapSurfaceMessage.ChangedSnapshot({ snapshot: feed.snapshot.value }), "original")
    : { model: base };
  const next = { ...reflected.model, feed };
  if (before.intake === feed.intake) return { ...reflected, model: next };
  const intake = applyLayout(next, LayoutMessage.ReceivedIntakeStatus({ status: feed.intake }));
  if (!reflected.commands) return intake;
  return { model: intake.model, commands: [...reflected.commands, ...(intake.commands ?? [])] };
};

const withReframe = (model: MeetingModel, change: (state: ReframeState) => ReframeState): MeetingModel =>
  UiStruct.evolve(model, { session: Option.map((s: SessionModel) => ({ ...s, reframe: change(s.reframe) })) });

const submitReframe = (model: MeetingModel): Return => {
  if (Option.isNone(model.session)) return { model };
  const state = model.session.value.reframe;
  const instruction = state.draft.trim();
  if (instruction === "" || state.running) return { model };
  const requestId = state.revision + 1;
  return {
    model: withReframe(model, (current) => ({ ...current, revision: requestId, instruction: Option.some(instruction), running: true, error: Option.none() })),
    commands: [RequestReframe.make({ requestId, instruction })],
  };
};

const applyReframeFrame = (model: MeetingModel, frame: ReframeFrame): MeetingModel =>
  withReframe(model, (state) => {
    if ((frame.status === "done" || frame.status === "failed") && Option.contains(state.dismissedVoice, frame.instruction)) return state;
    const next = { ...state, revision: state.revision + 1, dismissedVoice: Option.none<string>() };
    switch (frame.status) {
      case "none":
        return { ...next, instruction: Option.none(), running: false, result: Option.none(), surface: Option.none(), error: Option.none() };
      case "running":
        return { ...next, draft: frame.instruction, instruction: Option.some(frame.instruction), running: true, error: Option.none() };
      case "done":
        return { ...next, draft: frame.instruction, instruction: Option.some(frame.instruction), running: false, result: Option.some(frame.result), surface: Option.some(initialReframeSurface(frame.result, model.isMac)), error: Option.none() };
      case "failed":
        return { ...next, draft: frame.instruction, instruction: Option.some(frame.instruction), running: false, error: Option.some(frame.error) };
    }
  });

const inert: KeyHandler<MeetingModel, Return> = (model) => ({ model });
const keyListOpen = (model: MeetingModel) => Option.exists(model.session, (s) => s.keyListOpen);
const toggledCaptions = (model: MeetingModel): MeetingModel => UiStruct.evolve(model, { session: Option.map((s: SessionModel) => ({ ...s, sessionLayout: { ...s.sessionLayout, captionsHidden: !s.sessionLayout.captionsHidden } })) });
const withViewMode = (model: MeetingModel, viewMode: LiveViewMode): MeetingModel => UiStruct.evolve(model, { session: Option.map((s: SessionModel) => ({ ...s, viewMode })) });

const KEY_HANDLERS: Record<KeyId, KeyHandler<MeetingModel, Return>> = {
  ...surfaceKeys(applySurfaceKey),
  Escape: (model, modifiers) => (keyListOpen(model) ? applySurface(withKeyList(model, false), MapSurfaceMessage.ToggledKeyList()) : applySurfaceKey(model, MapSurfaceMessage.PressedEscapeKey(modifiers))),
  C: plainKey((model) => ({ model: toggledCaptions(model) })),
  "?": plainKey((model) => applySurface(withKeyList(model, !keyListOpen(model)), MapSurfaceMessage.ToggledKeyList())),
  T: plainKey((model) => ({ model: Option.match(model.session, { onNone: () => model, onSome: (s) => withViewMode(model, s.viewMode === "timeline" ? "map" : "timeline") }) })),
  Space: inert, K: inert, J: inert, L: inert, ",": inert, ".": inert, "<": inert, ">": inert, Home: inert, End: inert,
  M: plainKey((model) => model.feed.room ? { model } : ({ model, commands: [RequestSelfPause.make({ paused: model.feed.selfPaused === false })] })),
  R: inert,
};

export const update = (model: MeetingModel, message: MeetingMessage): Return => {
  if (!isControl(message)) {
    if (isMapSurfaceEvent(message)) return applySurface(model, message);
    if (isSessionLayoutEvent(message)) return applyLayout(model, message);
    const withVoice = message._tag === "ReceivedLiveFrame" && message.frame.type === "reframe" ? applyReframeFrame(model, message.frame) : model;
    return received(withVoice, liveFeedUpdate(withVoice.feed, message).model);
  }
  return Controls.match(message, {
    ClosedKeyList: () => ({ model: withKeyList(model, false) }),
    SelectedViewMode: ({ viewMode }) => ({ model: withViewMode(model, viewMode) }),
    CompletedRequestSelfPause: () => ({ model }),
    StartedReframeVoice: ({ at }) => {
      if (model.feed.room || Option.isNone(model.session) || model.session.value.reframe.voice) return { model };
      return { model: withReframe(model, (state) => ({ ...state, voice: true })), commands: [RequestReframeVoice.make({ active: true, at })] };
    },
    EndedReframeVoice: ({ at }) => {
      if (Option.isNone(model.session) || !model.session.value.reframe.voice) return { model };
      return { model: withReframe(model, (state) => ({ ...state, voice: false })), commands: [RequestReframeVoice.make({ active: false, at })] };
    },
    CompletedRequestReframeVoice: () => ({ model }),
    ClickedRejectBlindspot: ({ id }) => ({ model, commands: [RequestRejectBlindspot.make({ id })] }),
    CompletedRequestRejectBlindspot: () => ({ model }),
    ChangedReframeDraft: ({ draft }) => ({ model: withReframe(model, (state) => ({ ...state, draft })) }),
    SubmittedReframe: () => submitReframe(model),
    ClosedReframe: () => ({ model: withReframe(model, (state) => ({ ...state, running: false, dismissedVoice: state.running ? state.instruction : state.dismissedVoice, instruction: Option.none(), result: Option.none(), surface: Option.none(), error: Option.none() })) }),
    ReceivedReframeResult: ({ requestId, result }) => ({ model: withReframe(model, (state) => !state.running || state.revision !== requestId ? state : ({ ...state, running: false, result: Option.some(result), surface: Option.some(initialReframeSurface(result, model.isMac)), error: Option.none() })) }),
    FailedReframe: ({ requestId, message }) => ({ model: withReframe(model, (state) => !state.running || state.revision !== requestId ? state : ({ ...state, running: false, error: Option.some(message) })) }),
    PressedKey: ({ key, metaKey, ctrlKey, altKey }) => (Option.isNone(model.session) ? { model } : KEY_HANDLERS[key](model, { metaKey, ctrlKey, altKey })),
  });
};


export const view = (h: Html.H<MeetingMessage>, model: MeetingModel): View.Content<MeetingMessage, Html.Host> =>
  Option.match(model.session, {
    onNone: () => h.p.class("waiting").children("サーバーを待っています"),
    onSome: (session) => {
      const surface = Option.getOrThrow(session.viewMode === "timeline" ? originalSurfaceOf(model.feed, session) : surfaceOf(model.feed, session, model.isMac));
      const toMapSurface = (message: MapSurfaceMessage) => message;
      const reframeNotice = Option.isNone(session.reframe.result)
        ? null
        : h.div.class("reframe-map-notice").attr("role", "status").children(
            h.span.children("観点で並べ替えたマップを表示中"),
            h.button.attr("type", "button").class("reframe-map-notice__close").on("click", MeetingMessage.ClosedReframe()).children("元のマップに戻る"),
          );
      const nextViewMode = session.viewMode === "timeline" ? "map" : "timeline";
      const viewModeButton = h.button
        .attr("type", "button")
        .class("live-view-toggle")
        .attrs({
          "aria-label": nextViewMode === "timeline" ? "タイムラインを表示" : "マップを表示",
          "aria-pressed": session.viewMode === "timeline" ? "true" : "false",
          title: "T で切り替え",
        })
        .on("click", MeetingMessage.SelectedViewMode({ viewMode: nextViewMode }))
        .children(nextViewMode === "timeline" ? TimelineIcon(h) : MapIcon(h), h.span.children(nextViewMode === "timeline" ? "タイムライン" : "マップ"));
      const blindspot = canRejectBlindspots(model.feed) ? { onReject: (id: string) => MeetingMessage.ClickedRejectBlindspot({ id }) } : undefined;
      const slots = {
        map: (notice: View.Input<MeetingMessage, Html.Host>) => [
          session.viewMode === "timeline"
            ? h.div.key("live-timeline").class("timeline-live").children(
                h.div.class("map-overlays").children(notice),
                Option.match(model.feed.snapshot, {
                  onNone: () => null,
                  onSome: (snapshot) => timelineView(h, liveTimelineSections(snapshot, model.feed.speakerNames), {
                    hint: "項目や根拠の発言を選ぶと、その項目を選んで根拠を出します",
                    entry: (entry) => MeetingMessage.ClickedChangeItem({ nodeId: entry.node, focus: false }),
                    evidence: (entry) => MeetingMessage.ClickedChangeItem({ nodeId: entry.node, focus: false }),
                  }),
                }),
              )
            : mapSurfaceView(h, surface, { notice: () => reframeNotice === null ? notice : h.div.class("map-overlay-stack").children(notice, reframeNotice) }, toMapSurface),
          viewModeButton,
        ],
        keyList: () => keyListView(h, session.keyListOpen, "live", () => MeetingMessage.ClosedKeyList(), model.feed.room),
        side: () => sidePanelView(h, surface, toMapSurface, {
          model: session.reframe,
          room: model.feed.room,
          onDraft: (draft) => MeetingMessage.ChangedReframeDraft({ draft }),
          onSubmit: MeetingMessage.SubmittedReframe(),
          onClose: MeetingMessage.ClosedReframe(),
        }, blindspot),
      };
      return sessionLayoutView(h, meetingLayout(model.feed, session), slots, (message) => message);
    },
  });

const MeetingComponent = Html.component({
  name: "Meeting",
  props: Schema.Struct({ isMac: Schema.Boolean, startFlags: Schema.optional(Flags), initial: Schema.optional(MeetingModel) }),
  model: MeetingModel,
  message: MeetingMessage,
}).make({
  init: ($) => $.props.initial ?? init($.props.isMac, $.props.startFlags ?? WIDE),
  update: ($, message) => {
    const { model, commands = [] } = update($.model, message);
    return $.set(model).run(...commands);
  },
  subscriptions: ({ model }) => subscriptions(model),
  head: appHead,
  view,
});

const writeCommands = Layer.mergeAll(
  RequestReframe.layer,
  RequestReframeVoice.layer,
  RequestRejectBlindspot.layer,
  RequestSelfPause.layer,
  RequestSpeakerName.layer,
).pipe(Layer.provide(ServerWrites.layer));

export const Component = MeetingComponent.pipe(UiComponent.provide(writeCommands));
