import { Story } from "effect/ui/testing";
import { Component, type MapSurfaceModel as Model } from "../src/app/mapSurface/main.ts";

export const surfaceStory = (initial: Model) => Story.make(Component, { initial });
