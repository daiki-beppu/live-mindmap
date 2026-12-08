import { UiSchema } from "effect/ui";
import { Message as MapSurfaceMessage } from "../mapSurface/message.ts";

export const Message = UiSchema.TaggedEnum({
  GotMapSurfaceMessage: { message: MapSurfaceMessage },
});
export type Message = typeof Message.Type;
