import { Effect } from "effect";
import { Command } from "effect/ui";
import { MapSurfaceMessage } from "./message.ts";

const BLINK_SELECTOR = ".map-surface .map-node--blink";

// 同じ key の要素にクラスが付いたままだと CSS アニメーションは再生し直されないので、描画が確定した後に、animation を一度外して reflow させてから戻す。
// 終わったアニメーションは getAnimations() に残らないので、アニメーションの API ではなく CSS の animation の指定で作り直す
export const RestartBlink = Command.make("RestartBlink", {}, () =>
  Effect.sync(() => {
    const elements = Array.from(document.querySelectorAll<HTMLElement>(BLINK_SELECTOR));
    for (const element of elements) element.style.animation = "none";
    void document.body.offsetWidth;
    for (const element of elements) element.style.removeProperty("animation");
    return MapSurfaceMessage.CompletedRestartBlink();
  }),
);
