import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { KeyId } from "./table.ts";

export const pressedKeyFields = { key: KeyId, metaKey: Schema.Boolean, ctrlKey: Schema.Boolean, altKey: Schema.Boolean };

export const KeysMessage = UiSchema.TaggedEnum({ PressedKey: pressedKeyFields });
export type KeysMessage = typeof KeysMessage.Type;
