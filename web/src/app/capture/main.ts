import { Option, Schema } from "effect";
import { Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CAPTURE_OVERFLOW_ATTRIBUTE, CAPTURE_READY_ATTRIBUTE } from "../../../../server/src/core/capture.ts";
import { Snapshot } from "../../../../server/src/core/index.ts";
import { StillSurface } from "../mapSurface/still.ts";

const CaptureMessage = UiSchema.TaggedEnum({ MeasuredFit: { fits: Schema.Option(Schema.Boolean) } });

export const Component = Html.component({
  name: "Capture",
  props: Schema.Struct({ snapshot: Snapshot, speakerNames: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)) }),
  model: Schema.Option(Schema.Boolean),
  message: CaptureMessage,
}).make({
  init: () => Option.none(),
  update: { MeasuredFit: (_, { fits }) => fits },
  head: () => [Head.title("live-mindmap")],
  view: (h, fits) => {
    const el = h.div.class("capture");
    const frame = Option.isNone(fits) ? el : el.attr(fits.value ? CAPTURE_READY_ATTRIBUTE : CAPTURE_OVERFLOW_ATTRIBUTE, "");
    return frame.children(StillSurface(h, {
      props: h.props,
      onEmit: ({ fits }) => CaptureMessage.MeasuredFit({ fits }),
    }));
  },
});
