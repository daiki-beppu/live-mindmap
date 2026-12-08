import { Option } from "effect";
import type { ArrowDir, ViewKey } from "../../viewing.ts";
import type { Snapshot } from "../../../../server/src/core/index.ts";
import { combine, foldChild, type UpdateReturn } from "../update.ts";
import * as MapSurface from "./main.ts";
import { Message as MapSurfaceMessage } from "./message.ts";

export type KeyHandler<Model, Message> = (model: Model, modifiers: MapSurface.KeyModifiers) => UpdateReturn<Model, Message>;

type SurfaceKeyId =
  | "F" | "=" | "-" | "0" | "Z"
  | "Shift+ArrowLeft" | "Shift+ArrowRight" | "Shift+ArrowUp" | "Shift+ArrowDown"
  | "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown"
  | "Enter" | "E";

export const plainKey =
  <Model, Message>(handler: (model: Model) => UpdateReturn<Model, Message>): KeyHandler<Model, Message> =>
  (model, { metaKey, ctrlKey, altKey }) =>
    !metaKey && !ctrlKey && !altKey ? handler(model) : { model };

const NO_MODIFIERS: MapSurface.KeyModifiers = { metaKey: false, ctrlKey: false, altKey: false };

export const surfaceFolds = <Model, Message>(parent: {
  readonly read: (model: Model) => Option.Option<MapSurface.Model>;
  readonly write: (model: Model, surface: MapSurface.Model) => Model;
  readonly toParentMessage: (message: MapSurfaceMessage) => Message;
  readonly onViewingMode: (model: Model, mode: MapSurface.Model["camera"]["mode"]) => UpdateReturn<Model, Message>;
}) => {
  const foldMapSurface = foldChild({ update: MapSurface.update, ...parent });
  const foldViewKey = foldChild({ update: MapSurface.pressViewKey, ...parent });
  const foldArrowKey = foldChild({ update: MapSurface.pressArrowKey, ...parent });
  const foldEnterKey = foldChild({ update: MapSurface.pressEnterKey, ...parent });
  const foldSideKey = foldChild({ update: MapSurface.pressSideKey, ...parent });
  const foldSideOpen = foldChild({ update: MapSurface.setSideOpen, ...parent });
  const viewKey = (key: ViewKey): KeyHandler<Model, Message> => (model, modifiers) => foldViewKey(model, { key, ...modifiers });
  const arrowKey = (dir: ArrowDir): KeyHandler<Model, Message> => (model, modifiers) => foldArrowKey(model, { dir, ...modifiers });
  const toggleSide = (model: Model) => foldSideKey(model, NO_MODIFIERS);
  const keyHandlers: Record<SurfaceKeyId, KeyHandler<Model, Message>> = {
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
    Enter: foldEnterKey,
    E: plainKey(toggleSide),
  };
  return {
    withViewingNotice: (before: Model, result: UpdateReturn<Model, Message>): UpdateReturn<Model, Message> => {
      const was = parent.read(before);
      const now = parent.read(result.model);
      if (Option.isNone(was) || Option.isNone(now) || was.value.camera.mode === now.value.camera.mode) return result;
      return combine(before, [() => result, (model: Model) => parent.onViewingMode(model, now.value.camera.mode)]);
    },
    foldMapSurface,
    foldSnapshot: (model: Model, snapshot: Snapshot) => foldMapSurface(model, MapSurfaceMessage.ChangedSnapshot({ snapshot })),
    foldKeyListToggled: (model: Model) => foldMapSurface(model, MapSurfaceMessage.ToggledKeyList()),
    foldEscapeKey: foldChild({ update: MapSurface.pressEscapeKey, ...parent }),
    foldSideOpen,
    keyHandlers,
  };
};
