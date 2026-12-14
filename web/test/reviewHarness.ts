import { Option } from "effect";
import { Command as StoryCommand, type StorySimulation } from "./storyHelper.ts";
import { Command, Mount, type SceneSimulation } from "./sceneHelper.ts";
import { MapSurfaceMessage } from "../src/app/mapSurface/message.ts";
import { RestartBlink } from "../src/app/mapSurface/command.ts";
import { ObserveMapSurface } from "../src/app/mapSurface/mount.ts";
import { PauseAudio, PlayAudio, ReleaseFocus, ReleaseFocusAfterMenuClose, SeekAudio, WriteAudioSettings } from "../src/app/review/command.ts";
import { makeContext, type Context } from "../src/app/review/context.ts";
import { init, makeComponent, makeUpdate, snapshotOf, type ReviewModel as Model } from "../src/app/review/main.ts";
import { ReviewMessage as Message } from "../src/app/review/message.ts";
import { ObserveAudio, ObserveSeekPointer } from "../src/app/review/mount.ts";
import { SessionLayoutMessage } from "../src/app/sessionLayout/message.ts";
import { SlideCaptions } from "../src/app/sessionLayout/mount.ts";
import { foldView } from "../src/folding.ts";
import { attrOf, elementsOf, one, type VNode } from "./sceneTree.ts";

const remark = (id: string, start: number, end: number, text: string) => ({ at: "x", type: "remark", remark: { id, track: "相手", start, end, text } });
const add = (ref: string, parent: string, kind: string, text: string, evidence: string[]) => ({ op: "add", ref, parent, kind, text, evidence });
const diff = (fresh: string[], ops: unknown[]) => ({ at: "x", type: "diff", input: { recent: [], fresh, nodeCount: 0 }, ops, dropped: [] });
export const events: unknown[] = [
  { at: "a", type: "start", title: "定例" },
  remark("r1", 0, 10, "採用の話をします。"),
  diff(["r1"], [add("a", "root", "議題", "A", ["r1"])]),
  remark("r2", 10, 100, "予算に移ります。"),
  diff(["r2"], [add("b", "root", "議題", "B", ["r2"])]),
  remark("r3", 100, 160, "資料を送ります。"),
  diff(["r3"], [add("t", "n2", "TODO", "資料を送る", ["r3"])]),
  remark("tail", 160, 200, "以上です。"),
];
export const DURATION = 200;
export const AUDIO_URL = "blob:review-audio";

export const audioContext: Context = makeContext(events, { maybeAudioUrl: Option.some(AUDIO_URL) });
export const plainContext: Context = makeContext(events);
export const singleRateContext: Context = { ...plainContext, playback: { ...plainContext.playback, rates: [30] } };

export const appOf = (context: Context) => makeComponent(context);
export const audioApp = appOf(audioContext);
export const plainApp = appOf(plainContext);
export const audioUpdate = makeUpdate(audioContext);
export const plainUpdate = makeUpdate(plainContext);

export const stateAt = (context: Context, time: number, patch: Partial<Model["playback"]> = {}): Model => {
  const start = init(context);
  return { ...start, playback: { ...start.playback, time, playing: false, ...patch } };
};

export const sideHiddenOf = (model: Model): Model => ({ ...model, mapSurface: { ...model.mapSurface, viewing: { ...model.mapSurface.viewing, sideHidden: true } } });

export const expectedIds = (context: Context, time: number): string[] =>
  foldView(snapshotOf(context, stateAt(context, time)), undefined, null).nodes.map((n) => n.id);

export type Sim = SceneSimulation<Model, Message, undefined>;

export const hasClass = (vnode: VNode, name: string): boolean => (attrOf(vnode, "class") ?? "").split(" ").includes(name);
export const descendants = (vnode: VNode): VNode[] => elementsOf(vnode).flatMap((child) => [child, ...descendants(child)]);
export const tagOf = (vnode: VNode): string => vnode.tag;
export const labelled = (html: VNode, label: string): VNode => one(html, `[aria-label="${label}"]`);

type Step = <Model, Message, OutMessage>(simulation: SceneSimulation<Model, Message, OutMessage>) => SceneSimulation<Model, Message, OutMessage>;
const commandSteps: Record<string, () => Step> = {
  PlayAudio: () => Command.resolveAll([PlayAudio, Message.SucceededPlayAudio()]),
  PauseAudio: () => Command.resolveAll([PauseAudio, Message.CompletedPauseAudio()]),
  SeekAudio: () => Command.resolveAll([SeekAudio, Message.CompletedSeekAudio()]),
  WriteAudioSettings: () => Command.resolveAll([WriteAudioSettings, Message.CompletedWriteAudioSettings()]),
  ReleaseFocus: () => Command.resolveAll([ReleaseFocus, Message.CompletedReleaseFocus()]),
  ReleaseFocusAfterMenuClose: () => Command.resolveAll([ReleaseFocusAfterMenuClose, Message.CompletedReleaseFocusAfterMenuClose()]),
  RestartBlink: () => Command.resolveAll([RestartBlink, MapSurfaceMessage.CompletedRestartBlink()]),
};

export const settle = <Model, Message, OutMessage>(simulation: SceneSimulation<Model, Message, OutMessage>): SceneSimulation<Model, Message, OutMessage> => {
  let sim = simulation;
  for (const mount of [ObserveAudio(), ObserveSeekPointer()]) {
    if (sim.mounts.some((current) => current.name === mount.name)) sim.steps.expectMount(mount);
  }
  for (const [def, res] of [
    [ObserveMapSurface, MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: {} })],
    [SlideCaptions, SessionLayoutMessage.CompletedSlideCaptions()],
  ] as const) {
    if (sim.mounts.some((mount) => mount.name === def.name)) {
      sim = Mount.resolve(def, res)(sim);
    }
  }
  const command = sim.commands[0];
  if (command !== undefined) {
    const step = commandSteps[command.name];
    if (step === undefined) throw new Error(`settle: 解き方を決めていない Command "${command.name}"（保留: ${sim.commands.map((c) => c.name).join(", ")}）`);
    return settle(step()(sim));
  }
  return sim;
};

export const commandNames = (commands: ReadonlyArray<{ name: string }> | undefined): string[] => (commands ?? []).map((c) => c.name).sort();
export const ownCommandNames = (commands: ReadonlyArray<{ name: string }> | undefined): string[] => commandNames(commands);
export const argsOf = (commands: ReadonlyArray<{ name: string; args?: unknown }> | undefined, name: string): unknown[] => (commands ?? []).filter((c) => c.name === name).map((c) => c.args);

export const restartedBlink = StoryCommand.resolve(RestartBlink, MapSurfaceMessage.CompletedRestartBlink());

export const settleNotice = <Model, Message, Out = any>(simulation: StorySimulation<Model, Message, Out>): StorySimulation<Model, Message, Out> => simulation;
