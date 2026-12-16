import { Subscription } from "effect/ui";
import type { Stream } from "effect";
import { listenerStream } from "../listenerStream.ts";
import { enterFoldsSelection, type Focused } from "../../enterFold.ts";
import { halfWidthKeyOf } from "../../imeKey.ts";
import { reviewHotkeyYieldsToFocus } from "../../reviewKeys.ts";
import { shortcutsFor } from "./match.ts";
import { KeysMessage } from "./message.ts";
import { bindingsOf, type Binding, type KeyId, type Screen } from "./table.ts";

export type KeyPressConfig = { screen: Screen; hasSelection: () => boolean; target?: EventTarget; liveTimeline?: boolean };

type Modifiers = { metaKey: boolean; ctrlKey: boolean; altKey: boolean };

const pressedKey = (key: KeyId, { metaKey, ctrlKey, altKey }: Modifiers): KeysMessage => KeysMessage.PressedKey({ key, metaKey, ctrlKey, altKey });

const focusedOf = (event: KeyboardEvent): Focused => {
  const { target } = event;
  return target !== null && "closest" in target && typeof target.closest === "function" ? (target as Focused) : null;
};

export const isFromEditable = (event: KeyboardEvent): boolean =>
  event.composedPath().some((node) => {
    if (!("tagName" in node) || typeof node.tagName !== "string") return false;
    const tag = node.tagName.toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || ("isContentEditable" in node && node.isContentEditable === true);
  });

const yields = (binding: Binding, focused: Focused, hasSelection: boolean): boolean =>
  binding.key === "Enter" ? !enterFoldsSelection(focused, hasSelection) : binding.key === "Space" && reviewHotkeyYieldsToFocus(focused);

const LIVE_TIMELINE_KEYS = new Set<KeyId>(["T", "C", "?", "M", "E", "Escape"]);

export const keyPressStream = ({ screen, hasSelection, target, liveTimeline = false }: KeyPressConfig): Stream.Stream<KeysMessage> => {
  // onDocument の KeyPayload には target と composedPath がないため、
  // Enter・Space の委譲と IME を含む全キーを一つのリスナーで判定する。
  const match = shortcutsFor(bindingsOf(screen));
  return listenerStream<KeysMessage>((offer) => {
    const resolved = target ?? document;
    const onKeyDown = (raw: Event) => {
      const event = raw as KeyboardEvent;
      if (event.defaultPrevented || isFromEditable(event)) return;
      const direct = event.isComposing ? undefined : match(event, event.repeat);
      const half = direct === undefined ? halfWidthKeyOf(event) : null;
      const binding = half === null ? direct : match(half, event.repeat);
      if (binding === undefined || (liveTimeline && screen === "live" && !LIVE_TIMELINE_KEYS.has(binding.key)) || yields(binding, focusedOf(event), hasSelection())) return;
      event.preventDefault();
      offer(pressedKey(binding.key, event));
    };
    resolved.addEventListener("keydown", onKeyDown);
    return () => resolved.removeEventListener("keydown", onKeyDown);
  });
};

export const keySubscription = (screen: Screen, hasSelection: boolean, liveTimeline?: boolean) =>
  liveTimeline === undefined
    ? Subscription.make("keys", hasSelection, (selected) => keyPressStream({ screen, hasSelection: () => selected }))
    : Subscription.make("keys", [hasSelection, liveTimeline] as const, ([selected, timeline]) => keyPressStream({ screen, hasSelection: () => selected, liveTimeline: timeline }));
