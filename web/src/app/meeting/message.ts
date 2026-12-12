import { mapSurfaceEvents, type Message as MapSurfaceEvent } from "../mapSurface/message.ts";
import { sessionLayoutEvents, type Message as SessionLayoutEvent } from "../sessionLayout/message.ts";
import { liveFeedEvents } from "../liveFeed/message.ts";
import { UiSchema } from "effect/ui";
import { pressedKeyFields } from "../keys/message.ts";

const controls = {
  ClosedKeyList: {},
  PressedKey: pressedKeyFields,
  CompletedRequestSelfPause: {},
} as const;

export const Controls = UiSchema.TaggedEnum(controls);
export const Message = UiSchema.TaggedEnum({
  ...mapSurfaceEvents,
  ...sessionLayoutEvents,
  ...liveFeedEvents,
  ...controls,
});
export type Message = typeof Message.Type;

// 同じ操作を複数の部品が使う場合、画面側の操作を優先する。
export const isControl = (event: Message): event is typeof Controls.Type => Object.hasOwn(controls, event._tag);
export const isMapSurfaceEvent = (event: Message): event is MapSurfaceEvent => Object.hasOwn(mapSurfaceEvents, event._tag);
export const isSessionLayoutEvent = (event: Message): event is SessionLayoutEvent => Object.hasOwn(sessionLayoutEvents, event._tag);
