import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { pressedKeyFields } from "../keys/message.ts";
import { Message as MapSurfaceMessage } from "../mapSurface/message.ts";
import { Message as SessionLayoutMessage } from "../sessionLayout/message.ts";

export const TooltipKey = Schema.Literals(["prev", "toggle", "next", "mute", "captions", "rate", "side"]);
export type TooltipKey = typeof TooltipKey.Type;

export const Message = UiSchema.TaggedEnum({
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
  GotMapSurfaceMessage: { message: MapSurfaceMessage },
  GotSessionLayoutMessage: { message: SessionLayoutMessage },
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
});
export type Message = typeof Message.Type;
