import { appHead } from "../appHead.ts";
import { SessionLayoutMessage as LayoutMessage } from "../sessionLayout/message.ts";
import { Command, Component as UiComponent } from "effect/ui";
import { isMapSurfaceEvent } from "../mapSurface/message.ts";
import { Effect, Option, Schema, Struct } from "effect";
import { UiStruct, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Snapshot } from "../../../../server/src/core/index.ts";
import { AUDIO_RATE, initialPlayback, PlaybackState, playbackReducer, type PlaybackEvent } from "../../reviewPlayback.ts";
import { reviewKeyEvent, type ReviewKeyAction } from "../../reviewKeys.ts";
import { displayBubbles, settledCaptions } from "../../captions.ts";
import { captionBubblesAt, snapshotAt, topicNameOf } from "../../../../server/src/core/reviewTimeline.ts";
import { keyListView } from "../keys/keyList.ts";
import type { KeyId } from "../keys/table.ts";
import { MapSurfaceModel, MapSurfaceStored, init as mapSurfaceInit, movedTime as mapSurfaceMovedTime, toStored as mapSurfaceToStored, update as mapSurfaceUpdate, view as mapSurfaceView } from "../mapSurface/main.ts";
import { MapSurfaceMessage } from "../mapSurface/message.ts";
import { plainKey, surfaceKeys, type KeyHandler } from "../mapSurface/keys.ts";
import { Flags, startingSurface, WIDE } from "../startFlags.ts";
import { SessionLayoutModel, captionsVisible as sessionLayoutCaptionsVisible, init as sessionLayoutInit, update as sessionLayoutUpdate, view as sessionLayoutView, viewingText as sessionLayoutViewingText } from "../sessionLayout/main.ts";
import { RequestSpeakerName } from "../sessionLayout/command.ts";
import { view as sidePanelView } from "../sidePanel/main.ts";
import { PauseAudio, PlayAudio, ReleaseFocus, ReleaseFocusAfterMenuClose, REVIEW_AUDIO_ID, SeekAudio, WriteAudioSettings } from "./command.ts";
import { reviewScreenOf, type Context } from "./context.ts";
import { controlsView } from "./controls.ts";
import { ReviewMessage, TooltipKey, ReviewControls, isReviewControl, ReviewViewMode } from "./message.ts";
import { ObserveAudio } from "./mount.ts";
import { timelineView } from "../timeline.ts";
import { makeSubscriptions } from "./subscription.ts";

export const ReviewModel = Schema.Struct({
  playback: PlaybackState,
  mapSurface: MapSurfaceStored,
  viewMode: ReviewViewMode,
  rateMenuOpen: Schema.Boolean,
  keyListOpen: Schema.Boolean,
  openTooltip: Schema.Option(TooltipKey),
  maybeSeekPointer: Schema.Option(Schema.Finite),
  isPressingSlider: Schema.Boolean,
  captionsHidden: Schema.Boolean,
  sessionLayout: SessionLayoutModel.mapFields(Struct.omit(["captions", "captionsHidden", "selfPaused", "nameEdit", "viewingNotice"])),
});
export type ReviewModel = typeof ReviewModel.Type;

export const init = (context: Context, flags: Flags = WIDE): ReviewModel => {
  const surface = mapSurfaceToStored(mapSurfaceInit(snapshotAt(context.timeline, context.playback.duration), "review", context.isMac));
  const mapSurface = startingSurface(surface, flags);
  const { captions: _captions, captionsHidden: _captionsHidden, viewingNotice: _viewing, nameEdit: _name, selfPaused: _pause, ...sessionLayout } = sessionLayoutInit();
  return {
    playback: initialPlayback(context.playback.duration, Option.isSome(context.maybeAudioUrl) ? AUDIO_RATE : undefined),
    mapSurface,
    viewMode: context.usage === "meeting" ? "timeline" : "map",
    rateMenuOpen: false,
    keyListOpen: false,
    openTooltip: Option.none(),
    maybeSeekPointer: Option.none(),
    isPressingSlider: false,
    captionsHidden: flags.startsNarrow,
    sessionLayout,
  };
};

export const snapshotOf = (context: Context, model: ReviewModel): Snapshot => snapshotAt(context.timeline, model.playback.time);

export const surfaceOf = (context: Context, model: ReviewModel): MapSurfaceModel => ({ mode: "review", snapshot: snapshotOf(context, model), speakerNames: context.timeline.speakerNames, ...model.mapSurface });

export const reviewLayout = (context: Context, model: ReviewModel): SessionLayoutModel => ({
  ...model.sessionLayout,
  viewingNotice: sessionLayoutViewingText(model.mapSurface.camera.mode),
  captions: { _tag: "Bubbles", bubbles: displayBubbles(settledCaptions(captionBubblesAt(context.timeline, model.playback.time)), model.playback.time, context.timeline.speakerNames).map((b) => ({ ...b, label: Option.none() })) },
  captionsHidden: model.captionsHidden,
  selfPaused: false,
  nameEdit: Option.none(),
});

type Return = {
  readonly model: ReviewModel;
  readonly commands?: ReadonlyArray<Command.Command<ReviewMessage | UiComponent.Noop, RequestSpeakerName>>;
};

export const makeUpdate = (context: Context) => {
  const storeSurface = (model: ReviewModel, surface: MapSurfaceModel): ReviewModel =>
    UiStruct.evolve(model, { mapSurface: mapSurfaceToStored(surface) });

  const applyLayout = (model: ReviewModel, event: LayoutMessage): Return => {
    const { model: layout, ...effects } = sessionLayoutUpdate(reviewLayout(context, model), event);
    const { captions: _captions, captionsHidden: _hidden, nameEdit: _name, selfPaused: _pause, viewingNotice: _notice, ...sessionLayout } = layout;
    return { ...effects, model: UiStruct.evolve(model, { sessionLayout }) };
  };
  const applySurface = (model: ReviewModel, event: MapSurfaceMessage): Return => {
    const next = mapSurfaceUpdate(surfaceOf(context, model), event);
    const updated = storeSurface(model, next.model);
    return next.commands ? { model: updated, commands: next.commands } : { model: updated };
  };

  const reduce = (model: ReviewModel, event: PlaybackEvent): Return => {
    const playback = playbackReducer(model.playback, event, context.playback);
    const before = snapshotAt(context.timeline, model.playback.time);
    const after = snapshotAt(context.timeline, playback.time);
    const result = before === after ? { model } : applySurface(model, MapSurfaceMessage.ChangedSnapshot({ snapshot: after }));
    return { ...result, model: UiStruct.evolve(result.model, { playback }) };
  };
  const hasAudio = Option.isSome(context.maybeAudioUrl);
  const moved = (model: ReviewModel, event: PlaybackEvent): Return => {
    const result = reduce(model, event);
    const next = result.model;
    if (hasAudio && next.playback.time !== model.playback.time) return { ...result, commands: [...(result.commands ?? []), SeekAudio.make({ time: next.playback.time })] };
    return result;
  };
  const toggled = (model: ReviewModel): Return => {
    const result = reduce(model, { type: "toggle" });
    const next = result.model;
    if (!hasAudio) return result;
    if (!next.playback.playing) return { ...result, commands: [...(result.commands ?? []), PauseAudio.make()] };
    const { rate, muted, volume } = next.playback;
    const play = [WriteAudioSettings.make({ rate, muted, volume }), PlayAudio.make()];
    if (next.playback.time !== model.playback.time) return { ...result, commands: [...(result.commands ?? []), SeekAudio.make({ time: next.playback.time }), ...play] };
    return { ...result, commands: [...(result.commands ?? []), ...play] };
  };
  const heardTime = (model: ReviewModel, time: number): Return => {
    const result = reduce(model, { type: "audioTime", time });
    if (model.playback.playing && !result.model.playback.playing) return { ...result, commands: [...(result.commands ?? []), PauseAudio.make()] };
    return result;
  };
  const failedPlay = (model: ReviewModel, isAborted: boolean): Return =>
    !isAborted && model.playback.playing ? reduce(model, { type: "toggle" }) : { model };
  const changedSettings = (model: ReviewModel, event: PlaybackEvent, extra: ReadonlyArray<Command.Command<ReviewMessage | UiComponent.Noop, never>> = []): Return => {
    const result = reduce(model, event);
    const { rate, muted, volume } = result.model.playback;
    const commands = [...(result.commands ?? []), ...(hasAudio ? [WriteAudioSettings.make({ rate, muted, volume })] : []), ...extra];
    return commands.length === 0 ? result : { ...result, commands };
  };
  const released = (model: ReviewModel): Return => ({ model, commands: [ReleaseFocus.make()] });
  const byHuman = (result: Return): Return => ({ ...result, model: storeSurface(result.model, mapSurfaceMovedTime(surfaceOf(context, result.model))) });
  const toggledCaptions = (model: ReviewModel): ReviewModel => UiStruct.evolve(model, { captionsHidden: (hidden) => !hidden });
  const withKeyList = (model: ReviewModel, keyListOpen: boolean): ReviewModel => UiStruct.evolve(model, { keyListOpen });

  const escapeKey: KeyHandler<ReviewModel, Return> = (model, modifiers) =>
    model.rateMenuOpen
      ? { model: UiStruct.evolve(model, { rateMenuOpen: false }) }
      : model.keyListOpen
        ? applySurface(withKeyList(model, false), MapSurfaceMessage.ToggledKeyList())
        : applySurface(model, MapSurfaceMessage.PressedEscapeKey(modifiers));
  const reviewKey = (action: ReviewKeyAction): KeyHandler<ReviewModel, Return> => (model, { metaKey, ctrlKey, altKey }) => {
    const keyEvent = reviewKeyEvent(action, { meta: metaKey, ctrl: ctrlKey, alt: altKey }, model.playback.time, context.playback.duration);
    if (keyEvent === null) return { model };
    if (!keyEvent.movesTime) return changedSettings(model, keyEvent.event);
    return byHuman(keyEvent.event.type === "toggle" ? toggled(model) : moved(model, keyEvent.event));
  };
  const KEY_HANDLERS: Record<KeyId, KeyHandler<ReviewModel, Return>> = {
    ...surfaceKeys(applySurface),
    Escape: escapeKey,
    C: plainKey((model) => ({ model: toggledCaptions(model) })),
    "?": plainKey((model) => applySurface(withKeyList(model, !model.keyListOpen), MapSurfaceMessage.ToggledKeyList())),
    Space: reviewKey("toggle"),
    K: reviewKey("toggle"),
    J: reviewKey("back"),
    L: reviewKey("forward"),
    ",": reviewKey("prev"),
    ".": reviewKey("next"),
    "<": reviewKey("slower"),
    ">": reviewKey("faster"),
    Home: reviewKey("start"),
    End: reviewKey("end"),
    M: reviewKey("mute"),
    R: (model) => ({ model }),
    T: (model) => ({ model }),
  };
  const updateOwn = (model: ReviewModel, message: ReviewMessage): Return => {
    if (!isReviewControl(message)) return isMapSurfaceEvent(message) ? applySurface(model, message) : applyLayout(model, message);
    return ReviewControls.match(message, {
      ClickedPrev: () => byHuman(moved(model, { type: "prev" })),
      ClickedNext: () => byHuman(moved(model, { type: "next" })),
      ClickedToggle: () => byHuman(toggled(model)),
      TickedFrame: ({ ms }) => {
        const frame = applySurface(model, MapSurfaceMessage.TickedAnimationFrame({ deltaMs: ms }));
        if (!frame.model.playback.playing || hasAudio) return frame;
        const elapsed = reduce(frame.model, { type: "elapsed", seconds: ms / 1000 });
        if (!frame.commands) return elapsed;
        return { model: elapsed.model, commands: [...frame.commands, ...(elapsed.commands ?? [])] };
      },
      UpdatedAudioTime: ({ time }) => heardTime(model, time),
      EndedAudio: () => reduce(model, { type: "ended" }),
      FailedPlayAudio: ({ isAborted }) => failedPlay(model, isAborted),
      SucceededPlayAudio: () => ({ model }),
      CompletedPauseAudio: () => ({ model }),
      CompletedSeekAudio: () => ({ model }),
      CompletedWriteAudioSettings: () => ({ model }),
      ChangedSeekValue: ({ value }) => byHuman(moved(model, { type: "seek", time: value })),
      ChangedVolumeValue: ({ value }) => changedSettings(model, { type: "setVolume", volume: value }),
      RequestedOpenRateMenu: () => ({ model: UiStruct.evolve(model, { rateMenuOpen: true }) }),
      RequestedCloseRateMenu: () => ({ model: UiStruct.evolve(model, { rateMenuOpen: false }) }),
      SelectedRate: ({ rate }) => changedSettings(UiStruct.evolve(model, { rateMenuOpen: false }), { type: "setRate", rate }, [ReleaseFocusAfterMenuClose.make()]),
      ClosedKeyList: () => ({ model: withKeyList(model, false) }),
      PressedKey: ({ key, metaKey, ctrlKey, altKey }) => KEY_HANDLERS[key](model, { metaKey, ctrlKey, altKey }),
      RequestedOpenTooltip: ({ tooltipId }) => ({ model: UiStruct.evolve(model, { openTooltip: Option.some(tooltipId) }) }),
      RequestedCloseTooltip: ({ tooltipId }) => ({
        model: UiStruct.evolve(model, {
          openTooltip: Option.contains(model.openTooltip, tooltipId) ? Option.none() : model.openTooltip,
        }),
      }),
      ClickedMute: () => changedSettings(model, { type: "toggleMute" }, [ReleaseFocus.make()]),
      SelectedViewMode: ({ viewMode }) => ({ model: UiStruct.evolve(model, { viewMode }) }),
      JumpedToTime: ({ time }) => byHuman(moved(model, { type: "seek", time })),
      ToggledCaptions: ({ isOpen }) => released(UiStruct.evolve(model, { captionsHidden: !isOpen })),
      ToggledSide: ({ isOpen }) => released(applySurface(model, MapSurfaceMessage.ToggledSide({ isOpen })).model),
      MovedSeekPointer: ({ fraction }) => ({ model: UiStruct.evolve(model, { maybeSeekPointer: Option.some(fraction) }) }),
      LeftSeekPointer: () => ({ model: UiStruct.evolve(model, { maybeSeekPointer: Option.none() }) }),
      PressedSliderPointer: () => ({ model: UiStruct.evolve(model, { isPressingSlider: true }) }),
      ReleasedSliderPointer: () => (model.isPressingSlider ? released(UiStruct.evolve(model, { isPressingSlider: false })) : { model }),
      CancelledSliderPointer: () =>
        model.isPressingSlider
          ? { model: UiStruct.evolve(model, { isPressingSlider: false }), commands: [ReleaseFocus.make()] }
          : { model },
      CompletedReleaseFocus: () => ({ model }),
      CompletedReleaseFocusAfterMenuClose: () => ({ model }),
    });
  };
  return updateOwn;
};

export const makeView = (context: Context) => (h: Html.H<ReviewMessage>, model: ReviewModel): View.Content<ReviewMessage, Html.Host> => {
  const toMapSurface = (message: MapSurfaceMessage) => message;
  const surface = surfaceOf(context, model);
  const layout = reviewLayout(context, model);
  return h.div.class("review").children(
    h.div.class("review__session").children(
      sessionLayoutView(
        h,
        layout,
        {
          map: (notice) =>
            model.viewMode === "timeline"
              ? timelineView(h, context.timelineSections, {
                  hint: "項目や根拠の発言を選ぶと、その時刻へ移動します",
                  entry: (entry) => ReviewMessage.JumpedToTime({ time: entry.at }),
                  evidence: (_entry, remark) => ReviewMessage.JumpedToTime({ time: remark.start }),
                })
              : mapSurfaceView(h, surface, { notice: () => notice }, toMapSurface),
          keyList: () => keyListView(h, model.keyListOpen, reviewScreenOf(context), () => ReviewMessage.ClosedKeyList()),
          side: () => sidePanelView(h, surface, toMapSurface),
        },
        (message) => message,
      ),
    ),
    controlsView(context, model, topicNameOf(snapshotOf(context, model)), h, sessionLayoutCaptionsVisible(layout)),
    Option.match(context.maybeAudioUrl, {
      onNone: () => null,
      onSome: (url) => h.audio.id(REVIEW_AUDIO_ID).attrs({ src: url, preload: "auto" }).onMount(ObserveAudio()),
    }),
  );
};

export const makeComponent = (context: Context) => {
  const update = makeUpdate(context);
  const view = makeView(context);
  const subscriptions = makeSubscriptions(context);
  const component = Html.component({
    name: "Review",
    props: Schema.Struct({ startFlags: Schema.optional(Flags), initial: Schema.optional(ReviewModel) }),
    model: ReviewModel,
    message: ReviewMessage,
  }).make({
    init: ($) => $.props.initial ?? init(context, $.props.startFlags ?? WIDE),
    update: ($, message) => {
      const playback = update($.model, message);
      const step = $.set(playback.model);
      return playback.commands ? step.run(...playback.commands) : step;
    },
    subscriptions: ({ model }) => subscriptions(model),
    head: appHead,
    view,
  });
  // reviewLayout は nameEdit を常に none にするため、この command は発行されない。型上の依存だけを局所で閉じ、server 書き込みには接続しない
  return component.pipe(UiComponent.provide(RequestSpeakerName.toLayer(() => Effect.succeed(LayoutMessage.CompletedRequestSpeakerName()))));
};
