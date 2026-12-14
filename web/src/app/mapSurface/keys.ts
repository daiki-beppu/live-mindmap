import type { ArrowDir, ViewKey } from "../../viewing.ts";
import type { KeyModifiers } from "./main.ts";
import { MapSurfaceMessage } from "./message.ts";

export type KeyHandler<Model, Result> = (model: Model, modifiers: KeyModifiers) => Result;

type SurfaceKeyId =
  | "F" | "=" | "-" | "0" | "Z"
  | "Shift+ArrowLeft" | "Shift+ArrowRight" | "Shift+ArrowUp" | "Shift+ArrowDown"
  | "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown"
  | "Enter" | "E";

export const plainKey =
  <Model, Result>(handler: (model: Model) => Result): KeyHandler<Model, Result | { model: Model }> =>
  (model, { metaKey, ctrlKey, altKey }) =>
    !metaKey && !ctrlKey && !altKey ? handler(model) : { model };

export const surfaceKeys = <Model, Result>(apply: (model: Model, message: MapSurfaceMessage) => Result) => {
  const viewKey = (key: ViewKey): KeyHandler<Model, Result> => (model, modifiers) => apply(model, MapSurfaceMessage.PressedViewKey({ key, ...modifiers }));
  const arrowKey = (dir: ArrowDir): KeyHandler<Model, Result> => (model, modifiers) => apply(model, MapSurfaceMessage.PressedArrowKey({ dir, ...modifiers }));
  return {
    F: viewKey("F"),
    "=": viewKey("="),
    "-": viewKey("-"),
    "0": viewKey("0"),
    Z: viewKey("Z"),
    "Shift+ArrowLeft": viewKey("Shift+ArrowLeft"),
    "Shift+ArrowRight": viewKey("Shift+ArrowRight"),
    "Shift+ArrowUp": viewKey("Shift+ArrowUp"),
    "Shift+ArrowDown": viewKey("Shift+ArrowDown"),
    ArrowLeft: arrowKey("left"),
    ArrowRight: arrowKey("right"),
    ArrowUp: arrowKey("up"),
    ArrowDown: arrowKey("down"),
    Enter: (model, modifiers) => apply(model, MapSurfaceMessage.PressedEnterKey(modifiers)),
    E: (model, modifiers) => apply(model, MapSurfaceMessage.PressedSideKey(modifiers)),
  } satisfies Record<SurfaceKeyId, KeyHandler<Model, Result>>;
};
