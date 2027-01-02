import { HtmlCommand } from "effect/ui/html";
import { Option } from "effect";
import { expect } from "vitest";
import { Command as StoryCommand, type StorySimulation } from "./storyHelper.ts";
import { Command, findAll, Mount, scene, interact, Subscription, textContent, type SceneSimulation, type SceneStep } from "./sceneHelper.ts";
import type { Snapshot } from "../../server/src/core/index.ts";
import type { LiveFrame } from "../src/app/liveFeed/message.ts";
import { LiveFeedMessage } from "../src/app/liveFeed/message.ts";
import { RestartBlink } from "../src/app/mapSurface/command.ts";
import { MapSurfaceModel, displayedPositions as mapSurfaceDisplayedPositions, init as mapSurfaceInit, update as mapSurfaceUpdate } from "../src/app/mapSurface/main.ts";
import { MapSurfaceMessage } from "../src/app/mapSurface/message.ts";
import { ObserveMapSurface } from "../src/app/mapSurface/mount.ts";
import { RequestSpeakerName, WaitIntakeNoticeDismissal } from "../src/app/sessionLayout/command.ts";
import { SessionLayoutMessage } from "../src/app/sessionLayout/message.ts";
import { SlideCaptions } from "../src/app/sessionLayout/mount.ts";
import type { KeyId } from "../src/app/keys/table.ts";
import { RequestReframe, RequestRejectBlindspot, RequestSelfPause } from "../src/app/meeting/command.ts";
import { Component, init, update } from "../src/app/meeting/main.ts";
import { MeetingMessage as Message } from "../src/app/meeting/message.ts";
import { spokenFrame } from "./fixtures/captions.ts";
import { attrOf, elementsOf, one, styleOf, type VNode } from "./sceneTree.ts";

export const app = Component;
export { init, update, Message };
export type Model = ReturnType<typeof init>;
type MeetingMessage = Message;

const node = (id: string, parent: string | null, kind: Exclude<Snapshot["nodes"][number]["kind"], "補足">, text: string, evidence: string[] = []) => ({ id, parent, kind, text, evidence });
const remark = (id: string, start: number, end: number, text: string) => ({ id, track: "相手" as const, start, end, text });

export const FIRST: Snapshot = {
  nodes: [node("root", null, "会議", "定例"), node("A", "root", "議題", "採用", ["r1"])],
  round: 1,
  changes: [{ round: 1, at: 12, change: "追加", node: "A", kind: "議題", text: "採用" }],
  remarks: [remark("r1", 10, 12, "採用の話をします")],
  currentTopic: "A",
  now: 12,
};
export const SECOND: Snapshot = {
  nodes: [
    node("root", null, "会議", "定例"),
    node("A", "root", "議題", "採用", ["r1"]),
    { ...node("A1", "A", "論点", "面接は何回か", ["r2"]), pointStatus: "未決" as const },
    node("B", "root", "議題", "予算", ["r3"]),
  ],
  round: 2,
  changes: [
    { round: 1, at: 12, change: "追加", node: "A", kind: "議題", text: "採用" },
    { round: 2, at: 30, change: "追加", node: "A1", kind: "論点", text: "面接は何回か" },
    { round: 2, at: 30, change: "追加", node: "B", kind: "議題", text: "予算" },
  ],
  remarks: [remark("r1", 10, 12, "採用の話をします"), remark("r2", 20, 25, "面接は何回にしますか"), remark("r3", 26, 30, "予算の話に移ります")],
  currentTopic: "B",
  now: 30,
};
export const THIRD_QUIET: Snapshot = { ...SECOND, round: 3, changes: SECOND.changes.filter((c) => c.round < 3) };

export const SIZE = { width: 800, height: 600 };
export const HEIGHTS: Record<string, number> = { root: 40, A: 40, A1: 40, B: 40 };

export const MANUAL = "動かしています・議題が変わるか Esc で今の議題へ・? でキー一覧";
export const DIFF = "変わったところを見ています・Esc で戻る・? でキー一覧";
export const OVERVIEW = "全体を見ています・F で変わったところへ・Esc で戻る・? でキー一覧";
export const INTERRUPTED = "音声の取り込みが途切れました。再開しています";
export const STOPPED = "音声の取り込みが止まっています";
export const RESUMED = "再開しました";
export const SCREEN = "共有画面は使っていません（画面収録の許可がありません）";
export const TAP = "相手の音声が届いていません（出力の機器を切り替えた後に起きることがあります）";
export const PAUSED = { status: "paused", reason: "ChatGPT の利用上限" } as const;
export const SELF_PAUSE_TEXT = "自分を休止中（M で再開）";
export const SELF_PAUSE_AUTO_TEXT = "自分を休止中（会議アプリがマイクを使っていない）";
export const PAUSED_TEXT = "マップの更新が止まっています（ChatGPT の利用上限）";

export const frameMessage = (frame: LiveFrame, receivedAt = 0) => LiveFeedMessage.ReceivedLiveFrame({ frame, receivedAt });
export const snapshotMessage = (snapshot: Snapshot, receivedAt = 0) => frameMessage({ type: "snapshot", snapshot }, receivedAt);
export const connectedMessage = () => LiveFeedMessage.ConnectedLiveFeed();
export const disconnectedMessage = () => LiveFeedMessage.DisconnectedLiveFeed();
export const surfaceMessage = (message: MapSurfaceMessage) => message;
export const keyMessage = (key: KeyId, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) =>
  Message.PressedKey({ key, metaKey: false, ctrlKey: false, altKey: false, ...mods });

export const frame = (f: LiveFrame) => Subscription.emit("liveFeed", frameMessage(f));
export const snapshotFrame = (snapshot: Snapshot) => Subscription.emit("liveFeed", snapshotMessage(snapshot));
export const connected = () => Subscription.emit("liveFeed", connectedMessage());
export const disconnected = () => Subscription.emit("liveFeed", disconnectedMessage());
export const press = (key: KeyId, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => Subscription.emit("keys", keyMessage(key, mods));
export const surface = (message: MapSurfaceMessage) => interact((s) => {
  if (message._tag === "TickedAnimationFrame") s.frame(message.deltaMs);
  else if (message._tag === "MeasuredMapSurface" || message._tag === "WheeledMapSurface" || message._tag === "ClickedNodeButtonWithoutPointer") s.mounted(ObserveMapSurface, message);
  else throw new Error(message._tag);
});
export const speak = (text: string, track: "相手" | "自分" = "相手") => frame(spokenFrame(text, track));
export const selfPause = (paused: boolean, reason: "手動" | "自動" = "手動") => frame(paused ? { type: "self-pause", paused: true, reason } : { type: "self-pause", paused: false });
export const intake = (status: "running" | "interrupted" | "stopped" | "none") => frame({ type: "intake", status });

type EmitStep = ReturnType<typeof frame>;
type AnyEmit = ReturnType<typeof press> | ReturnType<typeof surface> | EmitStep;
type Raw = { readonly _tag: "Raw"; readonly step: AnyEmit };
export const raw = (step: AnyEmit): Raw => ({ _tag: "Raw", step });
export const frameRaw = (f: LiveFrame): Raw => raw(frame(f));
export const snapshotFrameRaw = (snapshot: Snapshot): Raw => raw(snapshotFrame(snapshot));
type MeetingStep = SceneStep<Model, MeetingMessage, undefined> | Raw;
const expand = (step: MeetingStep): SceneStep<Model, MeetingMessage, undefined>[] =>
  "_tag" in step && (step as { _tag: string })._tag === "Raw"
    ? [quiet, (step as Raw).step]
    : "_tag" in step && (step as { _tag: string })._tag === "SubscriptionMessageStep"
      ? [quiet, step as unknown as EmitStep, settle]
      : [step as SceneStep<Model, MeetingMessage, undefined>];

export const meetingScene = (model: Model, ...steps: ReadonlyArray<MeetingStep>): void => scene(app, { initial: model, isMac: model.isMac }, ...steps.flatMap(expand), settle, quiet);

export const referenceOf = (snapshot: Snapshot, isMac = false): MapSurfaceModel =>
  mapSurfaceUpdate(mapSurfaceInit(snapshot, "live", isMac), MapSurfaceMessage.MeasuredMapSurface({ ...SIZE, cssNodeHeights: HEIGHTS })).model;

type Mods = { metaKey: boolean; ctrlKey: boolean; altKey: boolean };
const NONE: Mods = { metaKey: false, ctrlKey: false, altKey: false };
const VIEW_KEYS = ["F", "=", "-", "0", "Z", "Shift+ArrowLeft", "Shift+ArrowRight", "Shift+ArrowUp", "Shift+ArrowDown"] as const;
const ARROWS = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" } as const;
export const referencePress = (model: MapSurfaceModel, key: KeyId, mods: Mods = NONE): MapSurfaceModel => {
  if ((VIEW_KEYS as readonly string[]).includes(key)) return mapSurfaceUpdate(model, MapSurfaceMessage.PressedViewKey({ key: key as (typeof VIEW_KEYS)[number], ...mods })).model;
  if (key in ARROWS) return mapSurfaceUpdate(model, MapSurfaceMessage.PressedArrowKey({ dir: ARROWS[key as keyof typeof ARROWS], ...mods })).model;
  if (key === "Escape") return mapSurfaceUpdate(model, MapSurfaceMessage.PressedEscapeKey(mods)).model;
  if (key === "Enter") return mapSurfaceUpdate(model, MapSurfaceMessage.PressedEnterKey(mods)).model;
  if (key === "E") return mapSurfaceUpdate(model, MapSurfaceMessage.PressedSideKey(mods)).model;
  throw new Error(`referencePress: 表示面に渡すキーではない ${key}`);
};
export const referenceUpdate = (model: MapSurfaceModel, message: MapSurfaceMessage): MapSurfaceModel => mapSurfaceUpdate(model, message).model;

export type Sim = SceneSimulation<Model, Message, undefined>;

export const texts = (html: VNode, css: string): string[] => findAll(html, css).map(textContent);
const numbers = (s: string): number[] => (s.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);

export const layoutOutline = (html: VNode): string[] => elementsOf(one(html, ".layout")).map((child) => (attrOf(child, "class") ?? "").split(/\s+/).filter(Boolean)[0] ?? "");
export const selectedIds = (html: VNode): string[] =>
  findAll(html, "[data-node-id]")
    .filter((wrapper) => findAll(wrapper, 'button[aria-pressed="true"]').length > 0)
    .map((v) => attrOf(v, "data-node-id")!);
export const viewportOf = (html: VNode): { x: number; y: number; zoom: number } => {
  const [x, y, zoom] = numbers(styleOf(one(html, ".map-viewport"))["transform"] ?? "");
  return { x: x!, y: y!, zoom: zoom! };
};
export const nodePositionsOf = (html: VNode): Record<string, { x: number; y: number }> =>
  Object.fromEntries(
    findAll(html, "[data-node-id]").map((wrapper) => {
      const [x, y] = numbers(styleOf(wrapper)["transform"] ?? "");
      return [attrOf(wrapper, "data-node-id")!, { x: x!, y: y! }];
    }),
  );

export const shapeOf = (vnode: VNode | string): unknown =>
  typeof vnode === "string"
    ? vnode
    : {
        tag: vnode.tag,
        attrs: vnode.attrs,
        props: vnode.props,
        children: vnode.children.map((child) => (child._tag === "Text" ? child.text : shapeOf(child as VNode))),
      };

export const matchesReference = (html: VNode, reference: MapSurfaceModel) => {
  const viewport = viewportOf(html);
  expectClose(viewport.x, reference.camera.viewport.x);
  expectClose(viewport.y, reference.camera.viewport.y);
  expectClose(viewport.zoom, reference.camera.viewport.zoom);
  const positions = nodePositionsOf(html);
  const expected = mapSurfaceDisplayedPositions(reference);
  for (const [id, position] of Object.entries(positions)) {
    expectClose(position.x, expected[id]!.x);
    expectClose(position.y, expected[id]!.y);
  }
  const selection = Option.getOrUndefined(reference.viewing.selection)?.id;
  return { selected: selectedIds(html), expectedSelected: selection !== undefined && selection in expected ? [selection] : [] };
};
const expectClose = (actual: number, expected: number) => expect(actual).toBeCloseTo(expected, 6);

type Step = SceneStep<any, any, any>;
const commandStep = (name: string): Step | undefined => {
  if (name === "RequestSelfPause") return Command.resolveAll([RequestSelfPause, Message.CompletedRequestSelfPause()]);
  if (name === "RequestReframe") return Command.resolveAll([RequestReframe, Message.ReceivedReframeResult({ requestId: 1, result: { title: "派ごとの整理", lines: [{ indent: 0, text: "A 派" }, { indent: 1, text: "利点" }, { indent: 2, text: "速い" }] } })]);
  if (name === "RequestRejectBlindspot") return Command.resolveAll([RequestRejectBlindspot, Message.CompletedRequestRejectBlindspot()]);
  if (name === "RequestSpeakerName") return Command.resolveAll([RequestSpeakerName, SessionLayoutMessage.CompletedRequestSpeakerName()]);
  if (name === "HtmlCommand.focus") return Command.resolveAll([HtmlCommand.Focus, { found: true }]);
  if (name === "RestartBlink") return Command.resolveAll([RestartBlink, MapSurfaceMessage.CompletedRestartBlink()]);
  return undefined;
};

export const settle = <M, Msg, Out>(simulation: SceneSimulation<M, Msg, Out>): SceneSimulation<M, Msg, Out> => {
  let sim = simulation;
  if (sim.mounts.some((mount) => mount.name === ObserveMapSurface.name)) {
    sim = Mount.resolve(ObserveMapSurface, MapSurfaceMessage.MeasuredMapSurface({ ...SIZE, cssNodeHeights: HEIGHTS }))(sim);
  }
  if (sim.mounts.some((mount) => mount.name === SlideCaptions.name)) {
    sim = Mount.resolve(SlideCaptions, SessionLayoutMessage.CompletedSlideCaptions())(sim);
  }
  return settleCommands(sim);
};
export const settleCommands = <M, Msg, Out>(simulation: SceneSimulation<M, Msg, Out>): SceneSimulation<M, Msg, Out> => {
  for (const command of simulation.commands) {
    const step = commandStep(command.name);
    if (step !== undefined) return settleCommands(step(simulation));
  }
  return simulation;
};

export const commandNames = (simulation: { commands: ReadonlyArray<{ name: string }> }): string[] => simulation.commands.map((c) => c.name).sort();
export const selfPauseRequests = (simulation: { commands: ReadonlyArray<{ name: string; args?: unknown }> }): boolean[] =>
  simulation.commands.filter((c) => c.name === "RequestSelfPause").map((c) => (c.args as { paused: boolean }).paused);
export const speakerNameRequests = (simulation: { commands: ReadonlyArray<{ name: string; args?: unknown }> }): Array<{ label: string; name: string }> =>
  simulation.commands.filter((c) => c.name === "RequestSpeakerName").map((c) => c.args as { label: string; name: string });
export const reframeRequests = (simulation: { commands: ReadonlyArray<{ name: string; args?: unknown }> }): string[] =>
  simulation.commands.filter((c) => c.name === "RequestReframe").map((c) => (c.args as { instruction: string }).instruction);
export const blindspotRejectRequests = (simulation: { commands: ReadonlyArray<{ name: string; args?: unknown }> }): string[] =>
  simulation.commands.filter((c) => c.name === "RequestRejectBlindspot").map((c) => (c.args as { id: string }).id);
export const timers = (simulation: { commands: ReadonlyArray<{ name: string; args?: unknown }> }) => simulation.commands.filter((c) => c.name === "WaitIntakeNoticeDismissal");
export const expire = (simulation: Sim): Sim => {
  const { version } = timers(simulation)[0]!.args as { version: number };
  return Command.resolve(WaitIntakeNoticeDismissal, SessionLayoutMessage.DismissedIntakeNotice({ version }))(simulation);
};
export const quiet = <M, Msg, Out>(simulation: SceneSimulation<M, Msg, Out>): SceneSimulation<M, Msg, Out> => {
  let sim = simulation;
  if (sim.mounts.some((mount) => mount.name === SlideCaptions.name)) {
    sim = Mount.resolve(SlideCaptions, SessionLayoutMessage.CompletedSlideCaptions())(sim);
  }
  const pending = timers(sim)[0];
  if (pending === undefined) return sim;
  const { version } = pending.args as { version: number };
  return quiet(Command.resolve(WaitIntakeNoticeDismissal, SessionLayoutMessage.DismissedIntakeNotice({ version: version + 1000 }))(sim));
};

export const settleStory = <M, Msg, Out = any>(
  simulation: StorySimulation<M, Msg, Out>,
): StorySimulation<M, Msg, Out> => {
  const pending = simulation.commands.find((c) => c.name === "RestartBlink");
  if (pending === undefined) return simulation;
  return settleStory(
    StoryCommand.resolve<M, Msg, Out>(RestartBlink, MapSurfaceMessage.CompletedRestartBlink())(simulation),
  );
};
