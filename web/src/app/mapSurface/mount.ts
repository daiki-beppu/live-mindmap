import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";
import { MAP_NODE_BUTTON_CLASS } from "../../enterFold.ts";
import { MapSurfaceMessage } from "./message.ts";

const NODE_SELECTOR = "[data-node-id]";
const NO_PAN_SELECTOR = ".nopan";
const NODE_BUTTON_SELECTOR = `.${MAP_NODE_BUTTON_CLASS}`;

type Emitted =
  | typeof MapSurfaceMessage.cases.MeasuredMapSurface.Type
  | typeof MapSurfaceMessage.cases.PressedMapSurface.Type
  | typeof MapSurfaceMessage.cases.PressedNodeButton.Type
  | typeof MapSurfaceMessage.cases.ClickedNodeButton.Type
  | typeof MapSurfaceMessage.cases.ClickedNodeButtonWithoutPointer.Type
  | typeof MapSurfaceMessage.cases.WheeledMapSurface.Type
  | typeof MapSurfaceMessage.cases.ClickedMapSurfaceWithModifier.Type
  | typeof MapSurfaceMessage.cases.StartedMapSurfaceGesture.Type
  | typeof MapSurfaceMessage.cases.ChangedMapSurfaceGesture.Type;

// Safari の gesture のイベント（TS のイベント表に無い）。scale は始まりからの累積の倍率
type GestureEvent = Event & { scale: number; clientX: number; clientY: number };

const nodeButtonOf = (target: EventTarget | null): { button: HTMLElement; nodeId: string } | null => {
  const button = target instanceof Element ? target.closest<HTMLElement>(NODE_BUTTON_SELECTOR) : null;
  const nodeId = button?.closest<HTMLElement>(NODE_SELECTOR)?.dataset.nodeId;
  return button !== null && nodeId !== undefined ? { button, nodeId } : null;
};

export const ObserveMapSurface = Mount.makeStream("ObserveMapSurface", {}, (element: HTMLElement) => observeSurface(element));

const cssHeightOf = (node: HTMLElement): number => Number.parseFloat(getComputedStyle(node).height);

const observeSurface = (surface: HTMLElement): Stream.Stream<Emitted> =>
  Stream.callback<Emitted>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const emit = (cssNodeHeights: Record<string, number>) => {
          Queue.offerUnsafe(queue, MapSurfaceMessage.MeasuredMapSurface({ width: surface.offsetWidth, height: surface.offsetHeight, cssNodeHeights }));
        };
        const sizeObserver = new ResizeObserver(() => emit({}));
        sizeObserver.observe(surface);
        const nodeObserver = new ResizeObserver((entries) => {
          const cssNodeHeights: Record<string, number> = {};
          for (const entry of entries) {
            const node = entry.target as HTMLElement;
            const id = node.dataset.nodeId;
            if (id !== undefined && node.isConnected) cssNodeHeights[id] = cssHeightOf(node);
          }
          if (Object.keys(cssNodeHeights).length > 0) emit(cssNodeHeights);
        });
        const observed = new Set<Element>();
        const reconcile = () => {
          const present = new Set(surface.querySelectorAll(NODE_SELECTOR));
          for (const node of observed) {
            if (present.has(node)) continue;
            nodeObserver.unobserve(node);
            observed.delete(node);
          }
          for (const node of present) {
            if (observed.has(node)) continue;
            nodeObserver.observe(node);
            observed.add(node);
          }
        };
        const mutations = new MutationObserver(reconcile);
        mutations.observe(surface, { childList: true, subtree: true });
        reconcile();
        const onPointerDown = (event: PointerEvent) => {
          const target = event.target instanceof Element ? event.target : null;
          Queue.offerUnsafe(
            queue,
            MapSurfaceMessage.PressedMapSurface({ clientX: event.clientX, clientY: event.clientY, button: event.button, ctrlKey: event.ctrlKey, insideNoPan: target?.closest(NO_PAN_SELECTOR) != null }),
          );
          const pressed = nodeButtonOf(event.target);
          if (pressed === null) return;
          // ポインタをボタンに固定する。固定しないと、ボタンの外で離したときに click がボタンへ届かず、押した記録が残る
          pressed.button.setPointerCapture(event.pointerId);
          Queue.offerUnsafe(queue, MapSurfaceMessage.PressedNodeButton({ nodeId: pressed.nodeId, clientX: event.clientX, clientY: event.clientY }));
        };
        const onClick = (event: MouseEvent) => {
          const clicked = nodeButtonOf(event.target);
          if (clicked === null) return;
          Queue.offerUnsafe(
            queue,
            event.detail === 0 ? MapSurfaceMessage.ClickedNodeButtonWithoutPointer({ nodeId: clicked.nodeId }) : MapSurfaceMessage.ClickedNodeButton({ nodeId: clicked.nodeId, clientX: event.clientX, clientY: event.clientY }),
          );
        };
        const onClickCapture = (event: MouseEvent) => {
          if (!event.metaKey && !event.ctrlKey) return;
          event.stopPropagation();
          const origin = surface.getBoundingClientRect();
          Queue.offerUnsafe(queue, MapSurfaceMessage.ClickedMapSurfaceWithModifier({ x: event.clientX - origin.left, y: event.clientY - origin.top, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey }));
        };
        const onWheel = (event: WheelEvent) => {
          event.preventDefault();
          const origin = surface.getBoundingClientRect();
          Queue.offerUnsafe(
            queue,
            MapSurfaceMessage.WheeledMapSurface({
              x: event.clientX - origin.left,
              y: event.clientY - origin.top,
              deltaX: event.deltaX,
              deltaY: event.deltaY,
              deltaMode: event.deltaMode,
              shiftKey: event.shiftKey,
              ctrlKey: event.ctrlKey,
              metaKey: event.metaKey,
              timeStamp: event.timeStamp,
            }),
          );
        };
        const onGestureStart = (event: Event) => {
          event.preventDefault();
          Queue.offerUnsafe(queue, MapSurfaceMessage.StartedMapSurfaceGesture());
        };
        const onGestureChange = (event: Event) => {
          event.preventDefault();
          const { scale, clientX, clientY } = event as GestureEvent;
          const origin = surface.getBoundingClientRect();
          Queue.offerUnsafe(queue, MapSurfaceMessage.ChangedMapSurfaceGesture({ cumulativeScale: scale, x: clientX - origin.left, y: clientY - origin.top }));
        };
        surface.addEventListener("wheel", onWheel, { passive: false });
        surface.addEventListener("pointerdown", onPointerDown);
        surface.addEventListener("click", onClick);
        surface.addEventListener("click", onClickCapture, { capture: true });
        surface.addEventListener("gesturestart", onGestureStart);
        surface.addEventListener("gesturechange", onGestureChange);
        return () => {
          surface.removeEventListener("wheel", onWheel);
          surface.removeEventListener("pointerdown", onPointerDown);
          surface.removeEventListener("click", onClick);
          surface.removeEventListener("click", onClickCapture, { capture: true });
          surface.removeEventListener("gesturestart", onGestureStart);
          surface.removeEventListener("gesturechange", onGestureChange);
          sizeObserver.disconnect();
          nodeObserver.disconnect();
          mutations.disconnect();
        };
      }),
      (release) => Effect.sync(release),
    ).pipe(Effect.andThen(Effect.never)),
  );
