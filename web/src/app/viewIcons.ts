import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const TimelineIcon = <Msg>(h: Html.H<Msg>): View.Content<Msg> =>
  h.svg
    .attrs({ viewBox: "0 0 16 16", width: "16", height: "16", "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" })
    .children(
      h.path.attr("d", "M4 2.5v11"),
      h.circle.attrs({ cx: "4", cy: "4", r: "1.8", fill: "currentColor", stroke: "none" }),
      h.circle.attrs({ cx: "4", cy: "8", r: "1.8", fill: "currentColor", stroke: "none" }),
      h.circle.attrs({ cx: "4", cy: "12", r: "1.8", fill: "currentColor", stroke: "none" }),
      h.path.attr("d", "M8 4h5"),
      h.path.attr("d", "M8 8h4"),
      h.path.attr("d", "M8 12h5"),
    );

export const MapIcon = <Msg>(h: Html.H<Msg>): View.Content<Msg> =>
  h.svg
    .attrs({ viewBox: "0 0 16 16", width: "16", height: "16", "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round" })
    .children(
      h.rect.attrs({ x: "1.5", y: "6.5", width: "4", height: "3", rx: "1" }),
      h.rect.attrs({ x: "10.5", y: "2", width: "4", height: "3", rx: "1" }),
      h.rect.attrs({ x: "10.5", y: "11", width: "4", height: "3", rx: "1" }),
      h.path.attr("d", "M5.5 8c2 0 2.5-4.5 5-4.5"),
      h.path.attr("d", "M5.5 8c2 0 2.5 4.5 5 4.5"),
    );
