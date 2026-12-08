import { UiSchema } from "effect/ui";
import { pressedKeyFields } from "../keys/message.ts";
import { Message as LiveFeedMessage } from "../liveFeed/message.ts";
import { Message as MapSurfaceMessage } from "../mapSurface/message.ts";
import { Message as SessionLayoutMessage } from "../sessionLayout/message.ts";

export const Message = UiSchema.TaggedEnum({
  GotLiveFeedMessage: { message: LiveFeedMessage },
  GotMapSurfaceMessage: { message: MapSurfaceMessage },
  GotSessionLayoutMessage: { message: SessionLayoutMessage },
  ClosedKeyList: {},
  PressedKey: pressedKeyFields,
  CompletedRequestSelfPause: {},
});
export type Message = typeof Message.Type;
