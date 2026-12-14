import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { MapSurfaceModel as Model, update, view as mapView } from "../src/app/mapSurface/main.ts";
import { MapSurfaceMessage as Message } from "../src/app/mapSurface/message.ts";
import { view as sideView } from "../src/app/sidePanel/main.ts";

const makeMap = (withSide: boolean) => Html.component({
  name: withSide ? "MapAndSide" : "MapWithSnapshot",
  props: Schema.Struct({ initial: Model, input: Schema.optional(Schema.Union([Message.cases.ChangedSnapshot, Message.cases.ToggledSide])) }),
  model: Model,
  message: Message,
}).make({
  init: ($) => $.props.initial,
  update: ($, message) => {
    const { model, commands = [] } = update($.model, message);
    return $.set(model).run(...commands);
  },
  view: (h, model) => h.div.children(h.props.input ? h.button("反映").on("click", h.props.input) : null, mapView(h, model, { notice: () => null }, (m) => m), withSide ? sideView(h, model, (m) => m) : null),
});

export const mapFixture = makeMap(false);
export const mapAndSide = makeMap(true);
