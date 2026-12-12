import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { Story, type Steps } from "effect/ui/testing";
import { expect } from "vitest";
import type { UpdateReturnWithOut } from "../src/app/update.ts";

export type PendingCommand = {
  readonly name: string;
  readonly args?: unknown;
};

export type StorySimulation<Model, Msg, Out = never> = {
  readonly steps: Story.Steps<any>;
  readonly _msg?: Msg;
  readonly model: Model;
  readonly commands: ReadonlyArray<PendingCommand>;
  readonly outMessage: Out | undefined;
};

export type StoryStep<Model = any, _Msg = any, Out = any> = (
  sim: StorySimulation<Model, any, Out>,
) => StorySimulation<Model, any, Out>;

type UpdateFn<Model, Msg, Out = never> = (model: Model, message: Msg) => UpdateReturnWithOut<Model, Msg, Out>;

type CommandTarget = Steps.Target;

const snapshot = <Model, Msg, Out>(steps: Story.Steps<any>): StorySimulation<Model, Msg, Out> => ({
  steps,
  model: steps.model.model,
  outMessage: steps.model.outMessage,
  commands: steps.pending.map(({ command }) => ({ name: command.name, args: command.args })),
});

export const given = <Model>(initial: Model): Model => initial;

export function story<Model, Msg, Out = never>(
  update: UpdateFn<Model, Msg, Out>,
  initial: Model,
  ...steps: ReadonlyArray<StoryStep<NoInfer<Model>, any, any>>
): StorySimulation<Model, Msg, Out> {
  // 子の update も Story で実行できるように、親への出力を直近の状態と一緒に保持する。
  const component = Html.component({
    name: "UpdateStory",
    model: Schema.Any,
    message: Schema.Any,
  }).make({
    init: () => ({ model: initial, outMessage: undefined }),
    update: ($, msg) => {
      const result = update($.model.model, msg);
      return $.set({ model: result.model, outMessage: result.outMessage }).run(...(result.commands ?? []));
    },
    view: (h) => h.div,
  });
  const runner = Story.start(component, {});
  let sim = snapshot<Model, Msg, Out>(runner);
  for (const step of steps) sim = step(sim);
  runner.expectNone();
  return sim;
}

export const message =
  <Model = any, Msg = any, Out = any>(msg: Msg): StoryStep<Model, Msg, Out> =>
  (sim) => {
    sim.steps.send(msg);
    return snapshot(sim.steps);
  };

export const model =
  <Model = any, Msg = any, Out = any>(assert: (m: Model) => void): StoryStep<Model, Msg, Out> =>
  (sim) => {
    assert(sim.model);
    return sim;
  };

export const expectOutMessage =
  <Model = any, Msg = any, Out = any>(expected: Out): StoryStep<Model, Msg, Out> =>
  (sim) => {
    expect(sim.outMessage).toEqual(expected);
    return sim;
  };

export const expectNoOutMessage =
  <Model = any, Msg = any, Out = any>(): StoryStep<Model, Msg, Out> =>
  (sim) => {
    expect(sim.outMessage).toBeUndefined();
    return sim;
  };

export const Command = {
  expectNone:
    <Model = any, Msg = any, Out = any>(): StoryStep<Model, Msg, Out> =>
    (sim) => {
      sim.steps.expectNone();
      return sim;
    },
  expectExact:
    <Model = any, Msg = any, Out = any>(...targets: ReadonlyArray<CommandTarget>): StoryStep<Model, Msg, Out> =>
    (sim) => {
      sim.steps.expectExact(...targets);
      return sim;
    },
  resolve:
    <Model = any, Msg = any, Out = any>(target: CommandTarget, resultMessage: unknown): StoryStep<Model, Msg, Out> =>
    (sim) => {
      sim.steps.resolve(target, resultMessage);
      return snapshot(sim.steps);
    },
  resolveAll:
    <Model = any, Msg = any, Out = any>(...pairs: ReadonlyArray<readonly [CommandTarget, any]>): StoryStep<Model, Msg, Out> =>
    (sim) => {
      let current = sim;
      for (const [target, resultMessage] of pairs) {
        current = Command.resolve<Model, Msg, Out>(target, resultMessage)(current);
      }
      return current;
    },
};
