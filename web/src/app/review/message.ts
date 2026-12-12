import { mapSurfaceEvents, type Message as MapSurfaceEvent } from "../mapSurface/message.ts";
import { sessionLayoutEvents } from "../sessionLayout/message.ts";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { pressedKeyFields } from "../keys/message.ts";

export const TooltipKey = Schema.Literals(["prev", "toggle", "next", "mute", "captions", "rate", "side"]);
export type TooltipKey = typeof TooltipKey.Type;

const controls = {
  ClickedPrev: {},
  ClickedNext: {},
  ClickedToggle: {},
  TickedFrame: { ms: Schema.Finite },
  UpdatedAudioTime: { time: Schema.Finite },
  EndedAudio: {},
  SucceededPlayAudio: {},
  FailedPlayAudio: { isAborted: Schema.Boolean },
  CompletedPauseAudio: {},
  CompletedSeekAudio: {},
  CompletedWriteAudioSettings: {},
  ChangedSeekValue: { value: Schema.Finite },
  ChangedVolumeValue: { value: Schema.Finite },
  SetRateMenuOpen: { open: Schema.Boolean },
  SelectedRate: { rate: Schema.Finite },
  SetTooltipOpen: { tooltipId: TooltipKey, open: Schema.Boolean },
  ClosedKeyList: {},
  PressedKey: pressedKeyFields,
  ClickedMute: {},
  ToggledCaptions: { isOpen: Schema.Boolean },
  ToggledSide: { isOpen: Schema.Boolean },
  MovedSeekPointer: { fraction: Schema.Finite },
  LeftSeekPointer: {},
  PressedSliderPointer: {},
  ReleasedSliderPointer: {},
  CancelledSliderPointer: {},
  CompletedReleaseFocus: {},
  CompletedReleaseFocusAfterMenuClose: {},
} as const;

export const Controls = UiSchema.TaggedEnum(controls);
export const Message = UiSchema.TaggedEnum({
  ...mapSurfaceEvents,
  ...sessionLayoutEvents,
  ...controls,
});
export type Message = typeof Message.Type;

// 同じ操作を複数の部品が使う場合、画面側の操作を優先する。
export const isControl = (event: Message): event is typeof Controls.Type => Object.hasOwn(controls, event._tag);
export const isMapSurfaceEvent = (event: Message): event is MapSurfaceEvent => Object.hasOwn(mapSurfaceEvents, event._tag);
