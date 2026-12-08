import { Option, Schema } from "effect";
import { Head, UiStruct, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { CAPTURE_OVERFLOW_ATTRIBUTE, CAPTURE_READY_ATTRIBUTE } from "../../../../server/src/core/capture.ts";
import { Snapshot } from "../../../../server/src/core/index.ts";
import * as MapSurface from "../mapSurface/main.ts";
import type { Message as MapSurfaceMessage } from "../mapSurface/message.ts";
import { foldChild, type UpdateReturn } from "../update.ts";
import { Message } from "./message.ts";

export const Model = Schema.Struct({
  mapSurface: MapSurface.Model,
});
export type Model = typeof Model.Type;

export const init = (snapshot: Snapshot): Model => ({ mapSurface: MapSurface.init(snapshot, "still", false) });

type Return = UpdateReturn<Model, Message>;

const toMapSurface = (message: MapSurfaceMessage) => Message.GotMapSurfaceMessage({ message });

const foldMapSurface = foldChild({
  update: MapSurface.update,
  read: (model: Model) => Option.some(model.mapSurface),
  write: (model: Model, mapSurface: MapSurface.Model): Model => UiStruct.evolve(model, { mapSurface }),
  toParentMessage: toMapSurface,
});

export const update = (model: Model, message: Message): Return => Message.match(message, { GotMapSurfaceMessage: ({ message: child }) => foldMapSurface(model, child) });

export const view = (h: Html.H<Message>, model: Model): View.Content<Message> => {
  const fits = MapSurface.fitsAllOf(model.mapSurface);
  const el = h.div.class("capture");
  const withAttr = Option.match(fits, {
    onNone: () => el,
    onSome: (ok) => el.attr(ok ? CAPTURE_READY_ATTRIBUTE : CAPTURE_OVERFLOW_ATTRIBUTE, ""),
  });
  return withAttr.children(MapSurface.view(h, model.mapSurface, { notice: () => null }, toMapSurface));
};

export const Component = Html.component({
  name: "Capture",
  props: Schema.Struct({ snapshot: Snapshot }),
  model: Model,
  message: Message,
}).make({
  init: ($) => init($.props.snapshot),
  update: ($, message) => {
    const result = update($.model, message);
    return result.commands && result.commands.length > 0 ? $.set(result.model).run(...result.commands) : $.set(result.model);
  },
  head: () => [Head.title("live-mindmap")],
  view,
});
