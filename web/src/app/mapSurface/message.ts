import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Snapshot } from "../../../../server/src/core/index.ts";

const ViewKey = Schema.Literals(["=", "-", "0", "F", "Z", "Shift+ArrowLeft", "Shift+ArrowRight", "Shift+ArrowUp", "Shift+ArrowDown"]);

export const mapSurfaceEvents = {
  MeasuredMapSurface: { width: Schema.Finite, height: Schema.Finite, cssNodeHeights: Schema.Record(Schema.String, Schema.Finite) },
  PressedMapSurface: { clientX: Schema.Finite, clientY: Schema.Finite, button: Schema.Finite, ctrlKey: Schema.Boolean, insideNoPan: Schema.Boolean },
  PressedNodeButton: { nodeId: Schema.String, clientX: Schema.Finite, clientY: Schema.Finite },
  ClickedNodeButton: { nodeId: Schema.String, clientX: Schema.Finite, clientY: Schema.Finite },
  ClickedNodeButtonWithoutPointer: { nodeId: Schema.String },
  ClickedFoldDot: { nodeId: Schema.String },
  ClickedEdgeDot: { nodeId: Schema.String },
  WheeledMapSurface: {
    x: Schema.Finite,
    y: Schema.Finite,
    deltaX: Schema.Finite,
    deltaY: Schema.Finite,
    deltaMode: Schema.Finite,
    shiftKey: Schema.Boolean,
    ctrlKey: Schema.Boolean,
    metaKey: Schema.Boolean,
    timeStamp: Schema.Finite,
  },
  ClickedMapSurfaceWithModifier: { x: Schema.Finite, y: Schema.Finite, ctrlKey: Schema.Boolean, metaKey: Schema.Boolean, altKey: Schema.Boolean },
  StartedMapSurfaceGesture: {},
  ChangedMapSurfaceGesture: { cumulativeScale: Schema.Finite, x: Schema.Finite, y: Schema.Finite },
  ClickedChangeItem: { nodeId: Schema.String, focus: Schema.optional(Schema.Boolean) },
  ClickedEvidenceClose: {},
  ToggledSide: { isOpen: Schema.Boolean },
  ChangedSnapshot: { snapshot: Snapshot },
  MovedTime: {},
  PressedViewKey: { key: ViewKey, metaKey: Schema.Boolean, ctrlKey: Schema.Boolean, altKey: Schema.Boolean },
  PressedArrowKey: { dir: Schema.Literals(["left", "right", "up", "down"]), metaKey: Schema.Boolean, ctrlKey: Schema.Boolean, altKey: Schema.Boolean },
  PressedEscapeKey: { metaKey: Schema.Boolean, ctrlKey: Schema.Boolean, altKey: Schema.Boolean },
  PressedEnterKey: { metaKey: Schema.Boolean, ctrlKey: Schema.Boolean, altKey: Schema.Boolean },
  PressedSideKey: { metaKey: Schema.Boolean, ctrlKey: Schema.Boolean, altKey: Schema.Boolean },
  ToggledKeyList: {},
  CompletedRestartBlink: {},
  ElapsedIdleTime: {},
  TickedAnimationFrame: { deltaMs: Schema.Finite },
  MovedPointer: { clientX: Schema.Finite, clientY: Schema.Finite, buttons: Schema.Finite },
  ReleasedPointer: {},
  CanceledPointer: {},
} as const;
export const MapSurfaceMessage = UiSchema.TaggedEnum(mapSurfaceEvents);
export type MapSurfaceMessage = typeof MapSurfaceMessage.Type;

export const MapSurfaceOutMessage = UiSchema.TaggedEnum({
  SelectedNode: { nodeId: Schema.String },
});
export type MapSurfaceOutMessage = typeof MapSurfaceOutMessage.Type;

export const isMapSurfaceEvent = (event: { readonly _tag: string }): event is MapSurfaceMessage => Object.hasOwn(mapSurfaceEvents, event._tag);
