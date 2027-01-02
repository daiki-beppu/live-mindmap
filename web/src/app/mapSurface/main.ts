import type { Command, Component as UiComponent } from "effect/ui";
import { HashMap, Option, Schema, Struct } from "effect";
import { Mount, UiStruct, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { personLine, supportsCriteria, TalkStatus, Snapshot, SnapshotNode, type SpeakerNames } from "../../../../server/src/core/index.ts";
import { Camera, initialCamera, stepCamera, cameraFocus, changedFocus, CLICK_ZOOM_FACTOR, edgeDots, pinchZoomFactor, scrollAlongAxis, scrollAxis, scrollPanDelta, zoomAtPoint, type CameraInput, type CameraSeen, type Viewport } from "../../camera.ts";
import { FOLD_DOT_CLASSES, MAP_NODE_BUTTON_CLASS } from "../../enterFold.ts";
import { foldView, keepTargetOf, type FoldView } from "../../folding.ts";
import { KIND_COLOR, markOf } from "../../kinds.ts";
import { layout, NODE_WIDTH, type Position } from "../../layout.ts";
import { interpolate, startPositions } from "../../motion.ts";
import { combinedTarget, relocations } from "../../relocation.ts";
import { INITIAL_VIEWING, reduceViewing, relocateSelection, ViewingState, type ViewingEvent, type VisibleTree } from "../../viewing.ts";
import { RestartBlink } from "./command.ts";
import { MapSurfaceMessage, MapSurfaceOutMessage } from "./message.ts";
import { ObserveMapSurface } from "./mount.ts";
import { subscriptions } from "./subscription.ts";

const FoldingContext = Schema.Struct({
  currentTopic: Schema.Option(Schema.String),
  now: Schema.Option(Schema.Finite),
  touchedAt: Schema.Record(Schema.String, Schema.Option(Schema.Finite)),
  talkStatus: Schema.Record(Schema.String, Schema.Option(TalkStatus)),
});
const sameFoldingContext = Schema.toEquivalence(FoldingContext);
const foldingContextOf = (snapshot: Snapshot): typeof FoldingContext.Type => ({
  currentTopic: Option.fromUndefinedOr(snapshot.currentTopic),
  now: Option.fromUndefinedOr(snapshot.now),
  touchedAt: Object.fromEntries(snapshot.nodes.map((node) => [node.id, Option.fromUndefinedOr(node.touchedAt)])),
  talkStatus: Object.fromEntries(snapshot.nodes.map((node) => [node.id, Option.fromUndefinedOr(node.talkStatus)])),
});

const CONTENT_IGNORED = ["criteria", "evidence", "evidenceRound", "touchedAt", "talkStatus"] as const;
const sameNodeContent = Schema.toEquivalence(SnapshotNode.mapMembers(([regular, supplement]) => [
  regular.mapFields(Struct.omit(CONTENT_IGNORED)),
  supplement.mapFields(Struct.omit(CONTENT_IGNORED)),
]));
const sameNodes = Schema.toEquivalence(Schema.Array(SnapshotNode));
const sameCriteria = Schema.toEquivalence(Schema.Array(Schema.String));
const changedOnlyCriteria = (before: Snapshot, after: Snapshot): boolean => {
  if (before.nodes.length !== after.nodes.length) return false;
  const byId = new Map(before.nodes.map((node) => [node.id, node]));
  const linked = new Set(after.nodes.filter((node) => {
    const previous = byId.get(node.id);
    return previous !== undefined && !sameCriteria(previous.criteria ?? [], node.criteria ?? []);
  }).map((node) => node.id));
  if (linked.size === 0) return false;
  const reopened = new Set<string>();
  for (const id of linked) {
    for (let node = byId.get(id); node; node = node.parent ? byId.get(node.parent) : undefined) reopened.add(node.id);
  }
  return after.nodes.every((node, index) => {
    const previous = before.nodes[index]!;
    return sameNodeContent(previous, node)
      && (linked.has(node.id) || (sameCriteria(previous.evidence, node.evidence) && previous.evidenceRound === node.evidenceRound))
      && (reopened.has(node.id) || previous.touchedAt === node.touchedAt)
      && (previous.talkStatus === node.talkStatus || (reopened.has(node.id) && node.talkStatus === undefined));
  });
};

export const MapSurfaceModel = Schema.Struct({
  mode: Schema.Literals(["still", "live", "review"]),
  snapshot: Snapshot,
  foldingContext: FoldingContext,
  size: Schema.Option(Schema.Struct({ width: Schema.Finite, height: Schema.Finite })),
  cssNodeHeights: Schema.HashMap(Schema.String, Schema.Finite),
  isMac: Schema.Boolean,
  pointer: Schema.Option(Schema.Union([Schema.TaggedStruct("PanningPane", { x: Schema.Finite, y: Schema.Finite, button: Schema.Finite }), Schema.TaggedStruct("HoldingNode", {})])),
  nodePress: Schema.Option(Schema.Struct({ nodeId: Schema.String, x: Schema.Finite, y: Schema.Finite, dragged: Schema.Boolean })),
  scrollAxisLock: Schema.Option(Schema.Struct({ axis: Schema.Literals(["x", "y"]), at: Schema.Finite })),
  motion: Schema.Option(Schema.Struct({ start: Schema.HashMap(Schema.String, Schema.Struct({ x: Schema.Finite, y: Schema.Finite })), elapsedMs: Schema.Finite })),
  viewing: ViewingState,
  gestureScale: Schema.Option(Schema.Finite),
  camera: Camera,
  idleStamp: Schema.Finite,
  speakerNames: Schema.Record(Schema.String, Schema.String),
});
export type MapSurfaceModel = typeof MapSurfaceModel.Type;

export const MapSurfaceStored = MapSurfaceModel.mapFields(Struct.omit(["mode", "snapshot", "speakerNames"]));

export const toStored = (surface: MapSurfaceModel): typeof MapSurfaceStored.Type => {
  const { mode: _mode, snapshot: _snapshot, speakerNames: _speakerNames, ...rest } = surface;
  return rest;
};

const IDENTITY: Viewport = { x: 0, y: 0, zoom: 1 };

export const init = (snapshot: Snapshot, mode: MapSurfaceModel["mode"], isMac: boolean, speakerNames: SpeakerNames = {}): MapSurfaceModel => ({
  mode,
  snapshot,
  foldingContext: foldingContextOf(snapshot),
  size: Option.none(),
  cssNodeHeights: HashMap.empty(),
  isMac,
  pointer: Option.none(),
  nodePress: Option.none(),
  scrollAxisLock: Option.none(),
  motion: Option.none(),
  viewing: INITIAL_VIEWING,
  gestureScale: Option.none(),
  camera: initialCamera(),
  idleStamp: 0,
  speakerNames,
});

const MOTION_DURATION_MS = 500;

type Seen = CameraSeen & { selection: ViewingState["selection"] };

const positionsOf = (motion: MapSurfaceModel["motion"], target: Record<string, Position>): Record<string, Position> =>
  Option.match(motion, {
    onNone: () => target,
    onSome: ({ start, elapsedMs }) => interpolate(Object.fromEntries(HashMap.toEntries(start)), target, elapsedMs / MOTION_DURATION_MS),
  });

const layoutHeightsOf = (model: MapSurfaceModel): Record<string, number> =>
  Object.fromEntries(HashMap.toEntries(model.cssNodeHeights).map(([id, height]) => [id, Math.round(height)]));

const surfaceOf = (model: MapSurfaceModel) => {
  const context = model.foldingContext;
  const { currentTopic, now, ...base } = model.snapshot;
  const snapshot = {
    ...base,
    ...(Option.isSome(context.currentTopic) ? { currentTopic: context.currentTopic.value } : {}),
    ...(Option.isSome(context.now) ? { now: context.now.value } : {}),
    nodes: base.nodes.map(({ touchedAt, talkStatus, ...node }) => {
      const touched = context.touchedAt[node.id];
      const status = context.talkStatus[node.id];
      return {
        ...node,
        ...(touched && Option.isSome(touched) ? { touchedAt: touched.value } : {}),
        ...(status && Option.isSome(status) ? { talkStatus: status.value } : {}),
      };
    }),
  };
  const view = model.mode === "still" ? null : foldView(snapshot, Option.getOrUndefined(model.viewing.humanFolds), Option.getOrUndefined(model.viewing.selection)?.id ?? null);
  const shown = view?.nodes ?? model.snapshot.nodes;
  const heights = layoutHeightsOf(model);
  const targets = layout(shown, heights);
  const ids = shown.map((node) => node.id);
  const parents = Object.fromEntries(shown.map((node) => [node.id, node.parent]));
  const shownIdOf = (id: string): string => keepTargetOf(view, id);
  const focus = cameraFocus(model.snapshot);
  const changed = changedFocus(model.snapshot, shownIdOf);
  const tree: VisibleTree = {
    ids,
    targets,
    parents,
    fold: view,
    currentTopic: model.snapshot.currentTopic,
  };
  const seen: Seen = {
    scope: model.mode,
    currentTopic: model.snapshot.currentTopic,
    round: model.snapshot.round,
    hasChanges: model.snapshot.lastChanged !== undefined || model.snapshot.changes.some((change) => change.round === model.snapshot.round),
    sideHidden: model.viewing.sideHidden,
    size: model.size,
    targets,
    positions: positionsOf(model.motion, targets),
    dims: Object.fromEntries(Object.entries(heights).map(([id, height]) => [id, { height }])),
    ids,
    parents,
    shownIdOf,
    focus: focus === null ? null : { ids: [...new Set(focus.ids.map(shownIdOf))], center: shownIdOf(focus.center) },
    changed,
    selection: model.viewing.selection,
  };
  return { view, shown, tree, seen };
};
type Surface = ReturnType<typeof surfaceOf>;

const edgeAnchorY = (model: MapSurfaceModel, id: string, top: number): number => top + Option.getOrThrow(HashMap.get(model.cssNodeHeights, id)) / 2;

export const displayedPositions = (model: MapSurfaceModel): Record<string, Position> => surfaceOf(model).seen.positions;

const samePositions = (a: Record<string, Position>, b: Record<string, Position>): boolean => {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => b[id] !== undefined && a[id]!.x === b[id].x && a[id]!.y === b[id].y);
};

const followTarget = (before: MapSurfaceModel, after: MapSurfaceModel, previous: Seen, surface: Surface): MapSurfaceModel => {
  if (after.mode === "still") return after;
  const target = surface.seen.targets;
  if (samePositions(previous.targets, target)) return after;
  const shown = HashMap.size(before.cssNodeHeights) === 0 ? {} : previous.positions;
  const start = startPositions(surface.shown, shown, target);
  return UiStruct.evolve(after, {
    motion: samePositions(start, target) ? Option.none() : Option.some({ start: HashMap.fromIterable(Object.entries(start)), elapsedMs: 0 }),
  });
};

const seenAfterMotion = (model: MapSurfaceModel, seen: Seen): Seen => ({ ...seen, positions: positionsOf(model.motion, seen.targets) });

export const fitsAllOf = (model: MapSurfaceModel): Option.Option<boolean> => {
  const { seen } = surfaceOf(model);
  if (Option.isNone(seen.size)) return Option.none();
  const { width, height } = seen.size.value;
  if (!seen.ids.every((id) => seen.dims[id] !== undefined)) return Option.none();
  if (seen.ids.length === 0) return Option.some(true);
  const positions = seen.positions;
  const { x, y, zoom } = model.camera.viewport;
  const left = Math.min(...seen.ids.map((id) => positions[id]!.x));
  const top = Math.min(...seen.ids.map((id) => positions[id]!.y));
  const right = Math.max(...seen.ids.map((id) => positions[id]!.x + NODE_WIDTH));
  const bottom = Math.max(...seen.ids.map((id) => positions[id]!.y + seen.dims[id]!.height));
  return Option.some(left * zoom + x >= 0 && top * zoom + y >= 0 && right * zoom + x <= width && bottom * zoom + y <= height);
};

const updateCamera = (model: MapSurfaceModel, input: CameraInput, previous: Seen, seen: Seen): MapSurfaceModel =>
  UiStruct.evolve(model, { camera: stepCamera(model.camera, input, previous, seen) });

const keepsIdleTimer = (event: ViewingEvent): boolean => event.type === "side" || event.type === "select" || event.type === "deselect";

type PreviousSurface = { model: MapSurfaceModel; surface: Surface };

const applyViewing = (model: MapSurfaceModel, event: ViewingEvent, previous: PreviousSurface = { model, surface: surfaceOf(model) }, current: Surface = previous.surface): MapSurfaceModel => {
  const { state, input, preserveIdleTimer } = reduceViewing(model.viewing, event, current.tree);
  const reduced = UiStruct.evolve(model, { viewing: state, idleStamp: (stamp) => (preserveIdleTimer || keepsIdleTimer(event) || (event.type === "timeMoved" && model.camera.mode === "auto") ? stamp : stamp + 1) });
  if (model.mode === "still") return reduced;
  const surface = state.humanFolds === model.viewing.humanFolds && Option.getOrUndefined(state.selection)?.id === Option.getOrUndefined(model.viewing.selection)?.id
    ? { ...current, seen: { ...current.seen, selection: state.selection, sideHidden: state.sideHidden } }
    : surfaceOf(reduced);
  const followed = followTarget(previous.model, reduced, previous.surface.seen, surface);
  const seen = seenAfterMotion(followed, surface.seen);
  return updateCamera(followed, input, previous.surface.seen, seen);
};

const reflectionOf = (before: PreviousSurface, after: MapSurfaceModel, surface: Surface): ViewingEvent | null => {
  if (after.mode === "still" || before.model.snapshot.round === after.snapshot.round) return null;
  const replaced = relocations({ tree: before.surface.tree, snapshot: before.model.snapshot, selectedId: Option.getOrUndefined(before.model.viewing.selection)?.id ?? null }, { tree: surface.tree, snapshot: after.snapshot });
  return { type: "reflect", replaced };
};

const sameSnapshot = Schema.toEquivalence(Snapshot);
const NODE_DISPLAY_FIELDS = ["id", "parent", "kind", "text", "planStatus", "todoStatus", "assignee", "assigneeSpeaker", "proposer", "due", "pointStatus", "talkStatus", "touchedAt", "aiProposal"] as const satisfies readonly (keyof SnapshotNode)[];

function onlyDigressionChanged(before: Snapshot, after: Snapshot): boolean {
  if (before.currentTopic !== after.currentTopic || before.nodes.length !== after.nodes.length) return false;
  const markedDifferently = (old: SnapshotNode, next: SnapshotNode) => !!old.digression !== !!next.digression;
  if (!before.nodes.some((old, i) => markedDifferently(old, after.nodes[i]!))) return false;
  return before.nodes.every((old, i) => {
    const next = after.nodes[i]!;
    if (!NODE_DISPLAY_FIELDS.every((field) => old[field] === next[field])) return false;
    return markedDifferently(old, next) || (old.evidenceRound === next.evidenceRound
      && old.evidence.length === next.evidence.length && old.evidence.every((id, j) => id === next.evidence[j]));
  });
}

type Return = {
  readonly model: MapSurfaceModel;
  readonly commands?: ReadonlyArray<Command.Command<MapSurfaceMessage | UiComponent.Noop, never>>;
  readonly outMessage?: MapSurfaceOutMessage;
};

const CLICK_SLOP = 4;
const awayFrom = (press: { x: number; y: number }, x: number, y: number): boolean => Math.hypot(x - press.x, y - press.y) > CLICK_SLOP;
const startsPan = (button: number, ctrlKey: boolean): boolean => button <= 1 && !ctrlKey;
// MouseEvent.buttons のビットは主=1・右=2・中=4 で、button の番号（主=0・中=1）とは並びが違う
const buttonsBit = (button: number): number => (button === 1 ? 4 : 1);

const movedByUser = (model: MapSurfaceModel, viewport: Viewport): MapSurfaceModel => {
  if (model.mode === "still") return model;
  const seen = surfaceOf(model).seen;
  return UiStruct.evolve(updateCamera(model, { type: "movedByUser", viewport }, seen, seen), { idleStamp: (stamp) => stamp + 1 });
};

const panBy = (model: MapSurfaceModel, x: number, y: number): MapSurfaceModel => movedByUser(model, { x: model.camera.viewport.x + x, y: model.camera.viewport.y + y, zoom: model.camera.viewport.zoom });

const zoomBy = (model: MapSurfaceModel, point: { x: number; y: number }, factor: number): MapSurfaceModel => movedByUser(model, zoomAtPoint(model.camera.viewport, point, factor));

const pressed = (model: MapSurfaceModel, event: ViewingEvent): Return => ({ model: model.mode === "still" ? model : applyViewing(model, event) });

export type KeyModifiers = { metaKey: boolean; ctrlKey: boolean; altKey: boolean };

export const movedTime = (model: MapSurfaceModel): MapSurfaceModel => update(model, MapSurfaceMessage.MovedTime()).model;

const clickedNode = (model: MapSurfaceModel, nodeId: string): Return => {
  const surface = surfaceOf(model);
  return surface.view?.openness[nodeId]?.state === "bundle" ? { model } : { model: applyViewing(model, { type: "select", id: nodeId }, { model, surface }), outMessage: MapSurfaceOutMessage.SelectedNode({ nodeId }) };
};

const replaceSnapshot = (model: MapSurfaceModel, snapshot: Snapshot): MapSurfaceModel => {
  const replaced = UiStruct.evolve(model, { snapshot });
  const unchangedWhileHeld = sameNodes(model.snapshot.nodes, snapshot.nodes) && !sameFoldingContext(model.foldingContext, foldingContextOf(model.snapshot));
  if (model.mode === "live" && (changedOnlyCriteria(model.snapshot, snapshot) || unchangedWhileHeld)) return replaced;
  if (sameSnapshot(model.snapshot, snapshot)) return replaced;
  if (onlyDigressionChanged(model.snapshot, snapshot) && samePositions(surfaceOf(model).seen.targets, surfaceOf(replaced).seen.targets)) return replaced;
  const refreshed = UiStruct.evolve(replaced, { foldingContext: foldingContextOf(snapshot) });
  const previous = { model, surface: surfaceOf(model) };
  const surface = surfaceOf(refreshed);
  const reflection = reflectionOf(previous, refreshed, surface);
  if (reflection !== null) return applyViewing(refreshed, reflection, previous, surface);
  const selectedSupplement = model.snapshot.nodes.some((node) => node.id === Option.getOrUndefined(model.viewing.selection)?.id && node.kind === "補足");
  const reconciled = refreshed.mode === "still" || !selectedSupplement ? refreshed : UiStruct.evolve(refreshed, {
    viewing: (state) => relocateSelection(state, relocations({ tree: previous.surface.tree, snapshot: model.snapshot, selectedId: Option.getOrUndefined(state.selection)?.id ?? null }, { tree: surface.tree, snapshot })),
  });
  const current = surfaceOf(reconciled);
  const followed = followTarget(model, reconciled, previous.surface.seen, current);
  if (snapshot.round === model.snapshot.round && snapshot.currentTopic === model.snapshot.currentTopic && snapshot.lastChanged === model.snapshot.lastChanged
    && sameNodes(model.snapshot.nodes.filter((n) => n.kind !== "補足"), snapshot.nodes.filter((n) => n.kind !== "補足"))) return followed;
  const seen = seenAfterMotion(followed, current.seen);
  return updateCamera(followed, { type: "replacedSnapshot" }, previous.surface.seen, seen);
};

export const update = (model: MapSurfaceModel, message: MapSurfaceMessage): Return =>
  MapSurfaceMessage.match(message, {
    MeasuredMapSurface: ({ width, height, cssNodeHeights }) => {
      const measured = UiStruct.evolve(model, {
        size: Option.some({ width, height }),
        cssNodeHeights: (current) => HashMap.setMany(current, Object.entries(cssNodeHeights)),
      });
      const heightsChanged = Object.entries(cssNodeHeights).some(([id, nodeHeight]) => Option.getOrUndefined(HashMap.get(model.cssNodeHeights, id)) !== nodeHeight);
      const previous = surfaceOf(model);
      const surface = surfaceOf(measured);
      const followed = followTarget(model, measured, previous.seen, surface);
      const sizeUnchanged = Option.isSome(model.size) && model.size.value.width === width && model.size.value.height === height;
      const changedHeights = Object.keys(cssNodeHeights).filter((id) => Option.getOrUndefined(HashMap.get(model.cssNodeHeights, id)) !== cssNodeHeights[id]);
      if (sizeUnchanged && changedHeights.length > 0 && changedHeights.every((id) => model.snapshot.nodes.find((n) => n.id === id)?.kind === "補足")) return { model: followed };
      const seen = seenAfterMotion(followed, surface.seen);
      return { model: updateCamera(followed, { type: "measured", heightsChanged }, previous.seen, seen) };
    },
    ChangedSnapshot: ({ snapshot }) => {
      const next = replaceSnapshot(model, snapshot);
      const restarts = next.mode !== "still" && Option.isSome(next.size)
        && model.snapshot.round !== next.snapshot.round && (surfaceOf(next).view?.blink.size ?? 0) > 0;
      return restarts ? { model: next, commands: [RestartBlink.make()] } : { model: next };
    },
    MovedTime: () => pressed(model, { type: "timeMoved" }),
    PressedViewKey: ({ key, metaKey, ctrlKey, altKey }) => pressed(model, { type: "key", key, meta: metaKey, ctrl: ctrlKey, alt: altKey }),
    PressedArrowKey: ({ dir, metaKey, ctrlKey, altKey }) => pressed(model, { type: "arrow", dir, meta: metaKey, ctrl: ctrlKey, alt: altKey }),
    PressedEscapeKey: ({ metaKey, ctrlKey, altKey }) => pressed(model, { type: "escape", meta: metaKey, ctrl: ctrlKey, alt: altKey }),
    PressedEnterKey: ({ metaKey, ctrlKey, altKey }) => pressed(model, { type: "enter", meta: metaKey, ctrl: ctrlKey, alt: altKey }),
    PressedSideKey: ({ metaKey, ctrlKey, altKey }) => pressed(model, { type: "side", meta: metaKey, ctrl: ctrlKey, alt: altKey }),
    ElapsedIdleTime: () => pressed(model, { type: "idle" }),
    CompletedRestartBlink: () => ({ model }),
    ToggledKeyList: () => ({ model: UiStruct.evolve(model, { idleStamp: (stamp) => stamp + 1 }) }),
    TickedAnimationFrame: ({ deltaMs }) => {
      const ticked = UiStruct.evolve(model, {
        motion: Option.flatMap(({ start, elapsedMs }) => (elapsedMs + deltaMs >= MOTION_DURATION_MS ? Option.none() : Option.some({ start, elapsedMs: elapsedMs + deltaMs }))),
      });
      return { model: updateCamera(ticked, { type: "frame" }, surfaceOf(model).seen, surfaceOf(ticked).seen) };
    },
    PressedMapSurface: ({ clientX, clientY, button, ctrlKey, insideNoPan }) => ({
      model:
        model.mode !== "still" && !insideNoPan && startsPan(button, ctrlKey)
          ? UiStruct.evolve(model, { pointer: Option.some({ _tag: "PanningPane" as const, x: clientX, y: clientY, button }) })
          : model,
    }),
    PressedNodeButton: ({ nodeId, clientX, clientY }) => ({
      model: UiStruct.evolve(model, {
        nodePress: Option.some({ nodeId, x: clientX, y: clientY, dragged: false }),
        pointer: Option.some({ _tag: "HoldingNode" as const }),
      }),
    }),
    MovedPointer: ({ clientX, clientY, buttons }) => {
      if (Option.isNone(model.pointer)) return { model };
      const pointer = model.pointer.value;
      const heldBit = pointer._tag === "PanningPane" ? buttonsBit(pointer.button) : 1;
      if ((buttons & heldBit) === 0) return { model: UiStruct.evolve(model, { pointer: Option.none() }) };
      const panned =
        pointer._tag === "PanningPane"
          ? UiStruct.evolve(panBy(model, clientX - pointer.x, clientY - pointer.y), { pointer: Option.some({ _tag: "PanningPane" as const, x: clientX, y: clientY, button: pointer.button }) })
          : model;
      return { model: UiStruct.evolve(panned, { nodePress: Option.map((press) => (awayFrom(press, clientX, clientY) ? { ...press, dragged: true } : press)) }) };
    },
    ReleasedPointer: () => ({ model: UiStruct.evolve(model, { pointer: Option.none() }) }),
    CanceledPointer: () => ({ model: UiStruct.evolve(model, { pointer: Option.none() }) }),
    ClickedNodeButton: ({ nodeId, clientX, clientY }) => {
      const press = Option.filter(model.nodePress, (p) => p.nodeId === nodeId);
      const consumed = Option.isNone(press) ? model : UiStruct.evolve(model, { nodePress: Option.none() });
      const dragged = Option.isSome(press) && (press.value.dragged || awayFrom(press.value, clientX, clientY));
      return dragged ? { model: consumed } : clickedNode(consumed, nodeId);
    },
    ClickedNodeButtonWithoutPointer: ({ nodeId }) => clickedNode(model, nodeId),
    ClickedFoldDot: ({ nodeId }) => ({ model: applyViewing(model, { type: "foldDot", id: nodeId }) }),
    ClickedEdgeDot: ({ nodeId }) => ({ model: applyViewing(model, { type: "edgeDot", id: nodeId }) }),
    ClickedChangeItem: ({ nodeId, focus }) => {
      const exists = model.snapshot.nodes.some((node) => node.id === nodeId);
      const target = exists ? nodeId : (combinedTarget(model.snapshot.changes, nodeId) ?? nodeId);
      return { model: applyViewing(model, { type: "pointChange", id: target, focus }) };
    },
    ClickedEvidenceClose: () => ({ model: applyViewing(model, { type: "deselect" }) }),
    ToggledSide: ({ isOpen }) => (isOpen === !model.viewing.sideHidden ? { model } : { model: applyViewing(model, { type: "side", meta: false, ctrl: false, alt: false }) }),
    WheeledMapSurface: ({ x, y, deltaX, deltaY, deltaMode, shiftKey, ctrlKey, metaKey, timeStamp }) => {
      if (model.mode === "still") return { model };
      if ((metaKey || ctrlKey) && shiftKey) {
        const lock = scrollAxis(Option.getOrNull(model.scrollAxisLock), timeStamp, { x: deltaX, y: deltaY });
        const moved = scrollAlongAxis(IDENTITY, lock.axis, { x: deltaX, y: deltaY });
        return { model: UiStruct.evolve(panBy(model, moved.x, moved.y), { scrollAxisLock: Option.some(lock) }) };
      }
      if (ctrlKey) return { model: zoomBy(model, { x, y }, pinchZoomFactor({ deltaY, deltaMode, ctrlKey }, model.isMac)) };
      if (model.isMac && metaKey) return { model };
      const moved = scrollPanDelta({ deltaX, deltaY, deltaMode, shiftKey }, model.isMac);
      return { model: panBy(model, moved.x, moved.y) };
    },
    ClickedMapSurfaceWithModifier: ({ x, y, altKey }) => ({ model: zoomBy(model, { x, y }, altKey ? 1 / CLICK_ZOOM_FACTOR : CLICK_ZOOM_FACTOR) }),
    StartedMapSurfaceGesture: () => ({ model: UiStruct.evolve(model, { gestureScale: Option.none() }) }),
    ChangedMapSurfaceGesture: ({ cumulativeScale, x, y }) => {
      if (model.mode === "still") return { model };
      const factor = cumulativeScale / Option.getOrElse(model.gestureScale, () => 1);
      return { model: UiStruct.evolve(zoomBy(model, { x, y }, factor), { gestureScale: Option.some(cumulativeScale) }) };
    },
  });

const HANDLE_OUTSET = 3;

const CURVATURE = 0.25;
const controlOffset = (distance: number): number => (distance >= 0 ? 0.5 * distance : CURVATURE * 25 * Math.sqrt(-distance));
const bezier = (source: Position, target: Position): string => {
  const offset = controlOffset(target.x - source.x);
  return `M${source.x},${source.y} C${source.x + offset},${source.y} ${target.x - offset},${target.y} ${target.x},${target.y}`;
};

const classes = (...names: ReadonlyArray<string | false>): string => names.filter(Boolean).join(" ");

function criteriaView<Msg>(h: Html.H<Msg>, node: SnapshotNode, criteria: readonly string[]): View.Input<Msg> {
  if (!criteria.length || !supportsCriteria(node.kind)) return null;
  return h.span.class("map-node__criteria").children(
    h.span.class("map-node__criteria-reserve").attr("aria-hidden", "true").children(criteria.map((axis) => h.span(axis))),
    h.span.class("map-node__criteria-value").children((node.criteria ?? []).map((axis) => h.span(axis))),
  );
}

const digressionDescription = (node: SnapshotNode, openness: FoldView["openness"][string] | undefined): string | undefined =>
  node.kind === "議題" && node.digression === true
    ? (openness?.state === "bundle" ? "脱線した議題を含む" : "会議の目的に答えていない議題（脱線）")
    : undefined;

const supplementClasses = (node: SnapshotNode): string => node.kind === "補足" ? classes("map-node--supplement", node.origin === "会議の外" && "map-node--external") : "";
const proposalClass = (node: SnapshotNode): string => node.aiProposal === true ? "map-node--ai-proposal" : "";
const proposalEdgeAttrs = (node: SnapshotNode): Record<string, string> => node.aiProposal === true ? { opacity: "0.45", "stroke-dasharray": "5 4" } : {};
const proposalBadge = <Msg>(h: Html.H<Msg>, node: SnapshotNode): View.Input<Msg> =>
  node.aiProposal === true ? h.span.class("map-node__ai").children("AI提案") : null;

function fixedInfoView<Msg>(h: Html.H<Msg>, node: SnapshotNode): View.Input<Msg> {
  if (node.purpose === undefined && node.plannedMinutes === undefined) return null;
  return h.span.class("map-node__fixed").children(
    node.purpose === undefined ? null : h.span.class("map-node__purpose").children(`目的: ${node.purpose}`),
    node.plannedMinutes === undefined ? null : h.span.class("map-node__planned").children(`予定 ${node.plannedMinutes} 分`),
  );
}

function nodeBody<Msg>(h: Html.H<Msg>, node: SnapshotNode, view: FoldView | null, selected: boolean, speakerNames: SpeakerNames, criteria: readonly string[], toMsg: (m: MapSurfaceMessage) => Msg): View.Content<Msg> {
  const openness = view?.openness[node.id];
  const fold = openness?.state === "folded" || openness?.state === "bundle" ? openness : null;
  const mark = markOf(node);
  const person = personLine(node, speakerNames);
  const description = digressionDescription(node, openness);
  return h.div
    .class(
      classes("map-node", supplementClasses(node), proposalClass(node), node.kind === "案" && node.planStatus === "却下" && "map-node--rejected", node.kind === "議題" && node.digression === true && "map-node--digression", fold !== null && "map-node--folded", selected && "map-node--selected", view?.blink.has(node.id) === true && "map-node--blink", "nopan"),
    )
    .style({ "--kind-color": KIND_COLOR[node.kind] })
    .children(
      h.button
        .attr("type", "button")
        .class(MAP_NODE_BUTTON_CLASS)
        .attr("aria-pressed", `${selected}`)
        .attr("aria-description", description)
        .children(
          mark === null ? null : h.span.class("map-node__mark").children(mark),
          proposalBadge(h, node),
          h.span.class("map-node__text").children(node.text),
          fixedInfoView(h, node),
          person === null ? null : h.span.class("map-node__person").children(person),
          criteriaView(h, node, criteria),
          fold?.hint ? h.span.class("map-node__hint").children(fold.hint) : null,
        ),
      fold === null
        ? null
        : h.button.attr("type", "button").class(`map-node__count ${FOLD_DOT_CLASSES[0]}`).attr("aria-label", "開く").on("click", toMsg(MapSurfaceMessage.ClickedFoldDot({ nodeId: node.id }))).children(String(fold.hidden)),
      openness?.state === "open" && openness.byHuman ? h.button.attr("type", "button").class(FOLD_DOT_CLASSES[1]).attr("aria-label", "畳む").on("click", toMsg(MapSurfaceMessage.ClickedFoldDot({ nodeId: node.id }))) : null,
    );
}

export function view<Msg, R = never>(
  h: Html.H<Msg>,
  model: MapSurfaceModel,
  slots: { readonly notice: () => View.Input<Msg, R> },
  toMsg: (message: MapSurfaceMessage) => Msg,
): View.Content<Msg, R> {
  const { view: view_, tree, shown, seen } = surfaceOf(model);
  const selectedId = view_ === null ? null : (Option.getOrUndefined(seen.selection)?.id ?? null);
  const positions = seen.positions;
  const measured = shown.filter((n) => HashMap.has(model.cssNodeHeights, n.id));
  const viewport = model.camera.viewport;

  const edges = measured.flatMap((child) => {
    const parent = child.parent === null ? undefined : measured.find((n) => n.id === child.parent);
    if (parent === undefined) return [];
    const source = { x: positions[parent.id]!.x + NODE_WIDTH + HANDLE_OUTSET, y: edgeAnchorY(model, parent.id, positions[parent.id]!.y) };
    const target = { x: positions[child.id]!.x - HANDLE_OUTSET, y: edgeAnchorY(model, child.id, positions[child.id]!.y) };
    return [h.path.key(`${parent.id}->${child.id}`).attrs({
      d: bezier(source, target),
      stroke: KIND_COLOR[child.kind],
      "stroke-width": "2",
      fill: "none",
      ...proposalEdgeAttrs(child),
    })];
  });
  const nodes = shown.map((node) =>
    h.div
      .key(node.id)
      .class("map-node-slot")
      .attr("data-node-id", node.id)
      .style({ transform: `translate(${positions[node.id]!.x}px, ${positions[node.id]!.y}px)`, width: `${NODE_WIDTH}px`, visibility: HashMap.has(model.cssNodeHeights, node.id) ? "visible" : "hidden" })
      .children(nodeBody(h, node, view_, node.id === selectedId, model.speakerNames, model.snapshot.criteria ?? [], toMsg)),
  );

  const dots =
    view_ === null || model.camera.mode === "auto"
      ? []
      : Option.match(model.size, {
          onNone: () => [],
          onSome: (size) =>
            edgeDots(
              tree.ids.filter((id) => view_.blink.has(id) && HashMap.has(model.cssNodeHeights, id)),
              tree.targets,
              seen.dims,
              viewport,
              size,
            ),
        });
  const edgeDotButtons = dots.map((dot) =>
    h.button
      .key(dot.id)
      .attr("type", "button")
      .class("edge-dot nopan nowheel")
      .style({ left: `${dot.x}px`, top: `${dot.y}px` })
      .attr("aria-label", `画面の外で変わったノードへ寄る（${dot.ids.length} 件）`)
      .on("click", toMsg(MapSurfaceMessage.ClickedEdgeDot({ nodeId: dot.id }))),
  );

  return h.div
    .class("map-surface")
    .onMount(Mount.map(ObserveMapSurface(), toMsg))
    .children(
      h.div.class("map-overlays").children(
        model.snapshot.criteria?.length
          ? h.div.class("criteria-strip").attr("aria-label", "判断軸（優先順）").children(
              h.span("判断軸（優先順）"),
              h.ol.children(model.snapshot.criteria.map((axis) => h.li(axis))),
            )
          : null,
        slots.notice(),
      ),
      h.div
        .class("map-viewport")
        .style({ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})` })
        .children(h.svg.class("map-edges").children(edges), h.div.class("map-nodes").children(nodes)),
      edgeDotButtons.length === 0 ? null : h.div.class("edge-dots").children(edgeDotButtons),
    );
}

export const Component = Html.component({
  name: "MapSurface",
  props: Schema.Struct({ initial: MapSurfaceModel }),
  model: MapSurfaceModel,
  message: MapSurfaceMessage,
  events: MapSurfaceOutMessage,
}).make({
  init: ($) => $.props.initial,
  update: ($, message) => {
    const result = update($.model, message);
    const step = result.commands && result.commands.length > 0 ? $.set(result.model).run(...result.commands) : $.set(result.model);
    return result.outMessage !== undefined ? step.emit(result.outMessage) : step;
  },
  subscriptions: ({ model }) => subscriptions(Option.some(model), (m) => m),
  view: (h, model) => view(h, model, { notice: () => null }, (m) => m),
});
