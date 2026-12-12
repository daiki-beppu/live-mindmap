import { isMapSurfaceEvent } from "../mapSurface/message.ts";
import { Option, Schema, Struct } from "effect";
import { UiStruct, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Snapshot } from "../../../../server/src/core/index.ts";
import { AUDIO_RATE, initialPlayback, PlaybackState, playbackReducer, type PlaybackEvent } from "../../reviewPlayback.ts";
import { reviewKeyEvent, type ReviewKeyAction } from "../../reviewKeys.ts";
import { displayBubbles, settledCaptions } from "../../captions.ts";
import { captionBubblesAt, snapshotAt, topicNameOf } from "../../reviewTimeline.ts";
import { keyListView } from "../keys/keyList.ts";
import type { KeyId } from "../keys/table.ts";
import * as MapSurface from "../mapSurface/main.ts";
import { Message as MapSurfaceMessage } from "../mapSurface/message.ts";
import { plainKey, surfaceFolds, type KeyHandler } from "../mapSurface/parentFolds.ts";
import { Flags, startingSurface, WIDE } from "../startFlags.ts";
import * as SessionLayout from "../sessionLayout/main.ts";
import * as SidePanel from "../sidePanel/main.ts";
import { appHead, combine, runUpdate, type UpdateCommand, type UpdateReturn } from "../update.ts";
import { PauseAudio, PlayAudio, ReleaseFocus, ReleaseFocusAfterMenuClose, REVIEW_AUDIO_ID, SeekAudio, WriteAudioSettings } from "./command.ts";
import { reviewScreenOf, type Context } from "./context.ts";
import { controlsView } from "./controls.ts";
import { Message, TooltipKey, ReviewControls, isReviewControl } from "./message.ts";
import { ObserveAudio } from "./mount.ts";
import { makeSubscriptions } from "./subscription.ts";

export const Model = Schema.Struct({
  playback: PlaybackState,
  mapSurface: MapSurface.Stored,
  rateMenuOpen: Schema.Boolean,
  keyListOpen: Schema.Boolean,
  openTooltip: Schema.Option(TooltipKey),
  maybeSeekPointer: Schema.Option(Schema.Finite),
  isPressingSlider: Schema.Boolean,
  captionsHidden: Schema.Boolean,
  sessionLayout: SessionLayout.Model.mapFields(Struct.omit(["captions", "captionsHidden", "selfPaused", "nameEdit"])),
});
export type Model = typeof Model.Type;

export const init = (context: Context, flags: Flags = WIDE): Model => {
  const surface = MapSurface.toStored(MapSurface.init(snapshotAt(context.timeline, context.playback.duration), "review", context.isMac));
  const mapSurface = startingSurface(surface, flags);
  const { captions: _captions, captionsHidden: _captionsHidden, ...sessionLayout } = SessionLayout.init();
  return {
    playback: initialPlayback(context.playback.duration, Option.isSome(context.maybeAudioUrl) ? AUDIO_RATE : undefined),
    mapSurface,
    rateMenuOpen: false,
    keyListOpen: false,
    openTooltip: Option.none(),
    maybeSeekPointer: Option.none(),
    isPressingSlider: false,
    captionsHidden: flags.startsNarrow,
    sessionLayout,
  };
};

export const snapshotOf = (context: Context, model: Model): Snapshot => snapshotAt(context.timeline, model.playback.time);

export const surfaceOf = (context: Context, model: Model): MapSurface.Model => ({ mode: "review", snapshot: snapshotOf(context, model), speakerNames: context.timeline.speakerNames, ...model.mapSurface });

const layoutOf = (context: Context, model: Model): SessionLayout.Model => ({
  ...model.sessionLayout,
  captions: { _tag: "Bubbles", bubbles: displayBubbles(settledCaptions(captionBubblesAt(context.timeline, model.playback.time)), model.playback.time, context.timeline.speakerNames).map((b) => ({ ...b, label: Option.none() })) },
  captionsHidden: model.captionsHidden,
  selfPaused: false,
  nameEdit: Option.none(),
});

type Return = UpdateReturn<Model, Message>;

export const makeUpdate = (context: Context) => {
  const storeSurface = (model: Model, surface: MapSurface.Model): Model =>
    UiStruct.evolve(model, { mapSurface: MapSurface.toStored(surface) });

  const { foldSessionLayout, foldViewingMode } = SessionLayout.sessionLayoutFolds<Model, Message>({
    read: (model) => Option.some(layoutOf(context, model)),
    write: (model, layout) => {
      const { captions: _captions, captionsHidden: _captionsHidden, ...sessionLayout } = layout;
      return UiStruct.evolve(model, { sessionLayout });
    },
    toParentMessage: (message) => message,
  });
  const { foldMapSurface, foldSnapshot, withViewingNotice, foldEscapeKey, foldKeyListToggled, foldSideOpen, keyHandlers: surfaceKeyHandlers } = surfaceFolds<Model, Message>({
    read: (model) => Option.some(surfaceOf(context, model)),
    write: (model, surface) => storeSurface(model, surface),
    toParentMessage: (message) => message,
    onViewingMode: foldViewingMode,
  });

  const reduce = (model: Model, event: PlaybackEvent): Return => {
    const playback = playbackReducer(model.playback, event, context.playback);
    const before = snapshotAt(context.timeline, model.playback.time);
    const after = snapshotAt(context.timeline, playback.time);
    const result = before === after ? { model } : foldSnapshot(model, after);
    return { ...result, model: UiStruct.evolve(result.model, { playback }) };
  };
  const hasAudio = Option.isSome(context.maybeAudioUrl);
  const moved = (model: Model, event: PlaybackEvent): Return => {
    const result = reduce(model, event);
    const next = result.model;
    if (hasAudio && next.playback.time !== model.playback.time) return { ...result, commands: [...(result.commands ?? []), SeekAudio.make({ time: next.playback.time })] };
    return result;
  };
  const toggled = (model: Model): Return => {
    const result = reduce(model, { type: "toggle" });
    const next = result.model;
    if (!hasAudio) return result;
    if (!next.playback.playing) return { ...result, commands: [...(result.commands ?? []), PauseAudio.make()] };
    const { rate, muted, volume } = next.playback;
    const play = [WriteAudioSettings.make({ rate, muted, volume }), PlayAudio.make()];
    if (next.playback.time !== model.playback.time) return { ...result, commands: [...(result.commands ?? []), SeekAudio.make({ time: next.playback.time }), ...play] };
    return { ...result, commands: [...(result.commands ?? []), ...play] };
  };
  const heardTime = (model: Model, time: number): Return => {
    const result = reduce(model, { type: "audioTime", time });
    if (model.playback.playing && !result.model.playback.playing) return { ...result, commands: [...(result.commands ?? []), PauseAudio.make()] };
    return result;
  };
  const failedPlay = (model: Model, isAborted: boolean): Return =>
    !isAborted && model.playback.playing ? reduce(model, { type: "toggle" }) : { model };
  const changedSettings = (model: Model, event: PlaybackEvent, extra: ReadonlyArray<UpdateCommand<Message>> = []): Return => {
    const result = reduce(model, event);
    const { rate, muted, volume } = result.model.playback;
    const commands = [...(result.commands ?? []), ...(hasAudio ? [WriteAudioSettings.make({ rate, muted, volume })] : []), ...extra];
    return commands.length === 0 ? result : { ...result, commands };
  };
  const released = (model: Model): Return => ({ model, commands: [ReleaseFocus.make()] });
  const byHuman = (result: Return): Return => ({ ...result, model: storeSurface(result.model, MapSurface.movedTime(surfaceOf(context, result.model))) });
  const toggledCaptions = (model: Model): Model => UiStruct.evolve(model, { captionsHidden: (hidden) => !hidden });
  const setKeyListOpen = (open: boolean) => (model: Model): Return => ({ model: UiStruct.evolve(model, { keyListOpen: open }) });

  const escapeKey: KeyHandler<Model, Message> = (model, modifiers) =>
    model.rateMenuOpen
      ? { model: UiStruct.evolve(model, { rateMenuOpen: false }) }
      : model.keyListOpen
        ? combine(model, [setKeyListOpen(false), foldKeyListToggled])
        : foldEscapeKey(model, modifiers);
  const reviewKey = (action: ReviewKeyAction): KeyHandler<Model, Message> => (model, { metaKey, ctrlKey, altKey }) => {
    const keyEvent = reviewKeyEvent(action, { meta: metaKey, ctrl: ctrlKey, alt: altKey }, model.playback.time, context.playback.duration);
    if (keyEvent === null) return { model };
    if (!keyEvent.movesTime) return changedSettings(model, keyEvent.event);
    return byHuman(keyEvent.event.type === "toggle" ? toggled(model) : moved(model, keyEvent.event));
  };
  const KEY_HANDLERS: Record<KeyId, KeyHandler<Model, Message>> = {
    ...surfaceKeyHandlers,
    Escape: escapeKey,
    C: plainKey((model) => ({ model: toggledCaptions(model) })),
    "?": plainKey((model) => combine(model, [setKeyListOpen(!model.keyListOpen), foldKeyListToggled])),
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
  };
  const updateOwn = (model: Model, message: Message): Return => {
    if (!isReviewControl(message)) return isMapSurfaceEvent(message) ? foldMapSurface(model, message) : foldSessionLayout(model, message);
    return ReviewControls.match(message, {
      ClickedPrev: () => byHuman(moved(model, { type: "prev" })),
      ClickedNext: () => byHuman(moved(model, { type: "next" })),
      ClickedToggle: () => byHuman(toggled(model)),
      TickedFrame: ({ ms }) =>
        combine(model, [
          (current) => foldMapSurface(current, MapSurfaceMessage.TickedAnimationFrame({ deltaMs: ms })),
          (current) =>
            current.playback.playing && Option.isNone(context.maybeAudioUrl)
              ? reduce(current, { type: "elapsed", seconds: ms / 1000 })
              : { model: current },
        ]),
      UpdatedAudioTime: ({ time }) => heardTime(model, time),
      EndedAudio: () => reduce(model, { type: "ended" }),
      FailedPlayAudio: ({ isAborted }) => failedPlay(model, isAborted),
      SucceededPlayAudio: () => ({ model }),
      CompletedPauseAudio: () => ({ model }),
      CompletedSeekAudio: () => ({ model }),
      CompletedWriteAudioSettings: () => ({ model }),
      ChangedSeekValue: ({ value }) => byHuman(moved(model, { type: "seek", time: value })),
      ChangedVolumeValue: ({ value }) => changedSettings(model, { type: "setVolume", volume: value }),
      SetRateMenuOpen: ({ open }) => ({ model: UiStruct.evolve(model, { rateMenuOpen: open }) }),
      SelectedRate: ({ rate }) => changedSettings(UiStruct.evolve(model, { rateMenuOpen: false }), { type: "setRate", rate }, [ReleaseFocusAfterMenuClose.make()]),
      ClosedKeyList: () => setKeyListOpen(false)(model),
      PressedKey: ({ key, metaKey, ctrlKey, altKey }) => KEY_HANDLERS[key](model, { metaKey, ctrlKey, altKey }),
      SetTooltipOpen: ({ tooltipId, open }) => ({
        model: UiStruct.evolve(model, {
          openTooltip: open ? Option.some(tooltipId) : Option.contains(model.openTooltip, tooltipId) ? Option.none() : model.openTooltip,
        }),
      }),
      ClickedMute: () => changedSettings(model, { type: "toggleMute" }, [ReleaseFocus.make()]),
      ToggledCaptions: ({ isOpen }) => released(UiStruct.evolve(model, { captionsHidden: !isOpen })),
      ToggledSide: ({ isOpen }) => combine(model, [(model) => foldSideOpen(model, { isOpen }), released]),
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
  return (model: Model, message: Message): Return => withViewingNotice(model, updateOwn(model, message));
};

export const makeView = (context: Context) => (h: Html.H<Message>, model: Model): View.Content<Message, Html.Host> => {
  const toMapSurface = (message: MapSurfaceMessage) => message;
  const surface = surfaceOf(context, model);
  const layout = layoutOf(context, model);
  return h.div.class("review").children(
    h.div.class("review__session").children(
      SessionLayout.view(
        h,
        layout,
        {
          map: (notice) => MapSurface.view(h, surface, { notice: () => notice }, toMapSurface),
          keyList: () => keyListView(h, model.keyListOpen, reviewScreenOf(context), () => Message.ClosedKeyList()),
          side: () => SidePanel.view(h, surface, toMapSurface),
        },
        (message) => message,
      ),
    ),
    controlsView(context, model, topicNameOf(snapshotOf(context, model)), h, SessionLayout.captionsVisible(layout)),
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
  return Html.component({
    name: "Review",
    props: Schema.Struct({ startFlags: Schema.optional(Flags), initial: Schema.optional(Model) }),
    model: Model,
    message: Message,
  }).make({
    init: ($) => $.props.initial ?? init(context, $.props.startFlags ?? WIDE),
    update: runUpdate(update),
    subscriptions: ({ model }) => subscriptions(model),
    head: appHead,
    view,
  });
};
