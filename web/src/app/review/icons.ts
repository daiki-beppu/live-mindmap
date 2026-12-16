// video.js のアイコン 9 種は、@videojs/react 10.0.1 の default アイコンの SVG を写したもの（座標・属性は原本のまま。描き直していない）。
// 出どころとライセンス（Apache-2.0）は icons.NOTICE.md にあり、見返しの HTML のライセンスの表示に残る。
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { ReviewMessage } from "./message.ts";

type H = Html.H<ReviewMessage>;
type Node = View.Content<ReviewMessage>;

const root = (h: H, fill: "currentColor" | "none", children: ReadonlyArray<Node>): Node =>
  h.svg.attrs({ xmlns: "http://www.w3.org/2000/svg", width: "18", height: "18", fill, "aria-hidden": "true", viewBox: "0 0 18 18" }).children(children);

const path = (h: H, d: string): Node => h.path.attr("d", d);

const VOLUME_BODY =
  "M.714 6.008h3.072l4.071-3.857c.5-.376 1.143 0 1.143.601V15.28c0 .602-.643.903-1.143.602l-4.071-3.858H.714c-.428 0-.714-.3-.714-.752V6.76c0-.451.286-.752.714-.752";
const VOLUME_WAVE =
  "m10.568.59a.91.91 0 0 1 0-1.316.91.91 0 0 1 1.316 0c1.203 1.203 1.47 2.216 1.522 3.208q.012.255.011.51c0 1.16-.358 2.733-1.533 3.803a.7.7 0 0 1-.298.156c-.382.106-.873-.011-1.018-.156a.91.91 0 0 1 0-1.316c.57-.57.995-1.551.995-2.487 0-.944-.26-1.667-.995-2.402";

export const PlayIcon = (h: H): Node =>
  root(h, "currentColor", [
    path(h, "m14.051 10.723-7.985 4.964a1.98 1.98 0 0 1-2.758-.638A2.06 2.06 0 0 1 3 13.964V4.036C3 2.91 3.895 2 5 2c.377 0 .747.109 1.066.313l7.985 4.964a2.057 2.057 0 0 1 .627 2.808c-.16.257-.373.475-.627.637"),
  ]);

export const PauseIcon = (h: H): Node =>
  root(h, "currentColor", [
    h.rect.attrs({ width: "5", height: "14", x: "2", y: "2", rx: "1.75" }),
    h.rect.attrs({ width: "5", height: "14", x: "11", y: "2", rx: "1.75" }),
  ]);

export const CheckIcon = (h: H): Node =>
  root(h, "none", [h.path.attrs({ stroke: "currentColor", "stroke-linecap": "round", "stroke-linejoin": "round", "stroke-width": "2", d: "M4 10.455 6.5 13 14 5" })]);

export const SpeedIcon = (h: H): Node =>
  root(h, "currentColor", [
    path(
      h,
      "M9 18q-.213 0-.424-.012h.85Q9.214 18 9 18M9 2a8 8 0 0 1 8 8c0 1.975-.719 3.78-1.905 5.175a.75.75 0 0 1-1.204.018l-1.509-1.971a.75.75 0 0 1 .596-1.206h1.674a6 6 0 1 0-11.304 0h1.68a.75.75 0 0 1 .596 1.206l-1.507 1.971a.75.75 0 0 1-1.133.07l-.003.004A8 8 0 0 1 9 2",
    ),
    h.rect.attrs({ width: "6", height: "2", x: "6", y: "14", "fill-opacity": ".5", rx: "1" }),
    path(h, "M8.3 6.318c.246-.64 1.154-.64 1.4 0L10.732 9h-.002a2 2 0 1 1-3.46 0h-.001z"),
    h.g.attr("fill-opacity", ".5").children(
      h.circle.attrs({ cx: "5", cy: "10.25", r: ".75" }),
      h.circle.attrs({ cx: "13", cy: "10.25", r: ".75" }),
      h.circle.attrs({ cx: "6", cy: "7.25", r: ".75" }),
      h.circle.attrs({ cx: "12", cy: "7.25", r: ".75" }),
    ),
  ]);

export const VolumeHighIcon = (h: H): Node =>
  root(h, "currentColor", [
    path(h, "M15.6 3.3c-.4-.4-1-.4-1.4 0s-.4 1 0 1.4C15.4 5.9 16 7.4 16 9s-.6 3.1-1.8 4.3c-.4.4-.4 1 0 1.4.2.2.5.3.7.3.3 0 .5-.1.7-.3C17.1 13.2 18 11.2 18 9s-.9-4.2-2.4-5.7"),
    path(h, `${VOLUME_BODY}${VOLUME_WAVE}`),
  ]);

export const VolumeLowIcon = (h: H): Node => root(h, "currentColor", [path(h, `${VOLUME_BODY}${VOLUME_WAVE}`)]);

export const VolumeOffIcon = (h: H): Node =>
  root(h, "currentColor", [
    path(h, `${VOLUME_BODY}M14.5 7.586l-1.768-1.768a1 1 0 1 0-1.414 1.414L13.085 9l-1.767 1.768a1 1 0 0 0 1.414 1.414l1.768-1.768 1.768 1.768a1 1 0 0 0 1.414-1.414L15.914 9l1.768-1.768a1 1 0 0 0-1.414-1.414z`),
  ]);

export const CaptionsOnIcon = (h: H): Node =>
  root(h, "currentColor", [
    path(
      h,
      "M15 2a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H3a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3zM4 11a1 1 0 1 0 0 2h5a1 1 0 1 0 0-2zm8 0a1 1 0 1 0 0 2h2a1 1 0 1 0 0-2zM4 8a1 1 0 0 0 0 2h1a1 1 0 0 0 0-2zm4 0a1 1 0 0 0 0 2h3a1 1 0 1 0 0-2zm6 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2",
    ),
  ]);

const captionsLine = (h: H, width: string, x: string, y: string): Node =>
  h.rect.attrs({ width, height: "2", x, y, fill: "currentColor", "fill-opacity": ".5", rx: "1" });

export const CaptionsOffIcon = (h: H): Node =>
  root(h, "none", [
    h.rect.attrs({ width: "16", height: "12", x: "1", y: "3", stroke: "currentColor", "stroke-width": "2", rx: "3" }),
    captionsLine(h, "3", "3", "8"),
    captionsLine(h, "2", "13", "8"),
    captionsLine(h, "4", "11", "11"),
    captionsLine(h, "5", "7", "8"),
    captionsLine(h, "7", "3", "11"),
  ]);

export const StepIcon = (h: H, direction: "prev" | "next"): Node =>
  h.svg
    .attrs({ viewBox: "0 0 16 16", width: "16", height: "16", "aria-hidden": "true", fill: "currentColor" })
    .children(direction === "prev" ? h.path.attr("d", "M3 3h2v10H3zM13 3v10L6 8z") : h.path.attr("d", "M11 3h2v10h-2zM3 3l7 5-7 5z"));

export const SideIcon = (h: H, hidden: boolean): Node =>
  h.svg
    .attrs({ viewBox: "0 0 16 16", width: "16", height: "16", "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "1.5" })
    .children(
      h.rect.attrs({ x: "2", y: "3", width: "12", height: "10", rx: "1.5" }),
      hidden ? h.path.attr("d", "M10 3v10") : h.path.attrs({ d: "M10 3v10h3.5a.5.5 0 0 0 .5-.5v-9a.5.5 0 0 0-.5-.5z", fill: "currentColor" }),
    );

export const TimelineIcon = (h: H): Node =>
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

export const MapIcon = (h: H): Node =>
  h.svg
    .attrs({ viewBox: "0 0 16 16", width: "16", height: "16", "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round" })
    .children(
      h.rect.attrs({ x: "1.5", y: "6.5", width: "4", height: "3", rx: "1" }),
      h.rect.attrs({ x: "10.5", y: "2", width: "4", height: "3", rx: "1" }),
      h.rect.attrs({ x: "10.5", y: "11", width: "4", height: "3", rx: "1" }),
      h.path.attr("d", "M5.5 8c2 0 2.5-4.5 5-4.5"),
      h.path.attr("d", "M5.5 8c2 0 2.5 4.5 5 4.5"),
    );
