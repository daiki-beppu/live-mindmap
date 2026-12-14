import { HtmlLocator } from "effect/ui/html/testing";
import type { MapSurfaceMessage as Surface } from "../src/app/mapSurface/message.ts";
import type { SessionLayoutMessage as Layout } from "../src/app/sessionLayout/message.ts";
import { interact } from "./sceneHelper.ts";

type Input = Extract<Surface, { _tag: "ChangedSnapshot" | "ToggledSide" }>
  | Extract<Layout, { _tag: `Received${string}` | "ChangedCaptions" | "ChangedViewingMode" | "DismissedIntakeNotice" | "ToggledCaptions" }>;

export const parentInput = (input: Input) => interact((scene) => {
  scene.props((props: object) => ({ ...props, input }))
    .click(HtmlLocator.role("button", { name: "反映" }));
});
