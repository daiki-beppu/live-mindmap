import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { SessionLayoutModel as Model, update, view } from "../src/app/sessionLayout/main.ts";
import { SessionLayoutMessage as Message } from "../src/app/sessionLayout/message.ts";

export const makeApp = (keyList: boolean, withSide: boolean = true) =>
  Html.component({
    name: keyList ? "SessionLayoutWithKeyList" : withSide ? "SessionLayoutTest" : "SessionLayoutNoSide",
    props: Schema.Struct({ initial: Model, input: Schema.optional(Message) }),
    model: Model,
    message: Message,
  }).make({
    init: ($) => $.props.initial,
    update: ($, message) => {
      const result = update($.model, message);
      return result.commands && result.commands.length > 0 ? $.set(result.model).run(...result.commands) : $.set(result.model);
    },
    view: (h, model) => {
      const { input } = h.props;
      const layout = view(
        h,
        model,
        {
          map: (notice) => h.div.class("map-surface").children(notice),
          keyList: () => (keyList ? h.div.class("key-list__anchor") : null),
          side: () => (withSide ? h.div.class("side").children(h.div.class("evidence-panel")) : null),
        },
        (m) => m,
      );
      return h.div.children(layout, input ? h.button("反映").on("click", input) : null);
    },
  });
