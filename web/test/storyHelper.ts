import { Effect, type Scope } from "effect";
import { Story, type Steps } from "effect/ui/testing";
import { expect } from "vitest";

export type PendingCommand = {
  readonly name: string;
  readonly args?: unknown;
};

export type StorySimulation<Model, Msg, Out = never> = {
  readonly steps: Story.Steps<any>;
  readonly _msg?: Msg;
  readonly model: Model;
  readonly commands: ReadonlyArray<PendingCommand>;
};

export type StoryStep<Model = any, _Msg = any, Out = any> = (
  sim: StorySimulation<Model, any, Out>,
) => StorySimulation<Model, any, Out>;


type CommandTarget = Steps.Target;

const snapshot = <Model, Msg, Out>(steps: Story.Steps<any>): StorySimulation<Model, Msg, Out> => ({
  steps,
  model: steps.model,
  commands: steps.pending.map(({ command }) => ({ name: command.name, args: command.args })),
});

export const given = <Model>(initial: Model): Model => initial;

export type Scenario<Model> = (initial: Model) => Effect.Effect<Story.Steps<any>, never, Scope.Scope>;

export function story<Model>(
  start: Scenario<Model>,
  initial: Model,
  ...steps: ReadonlyArray<StoryStep<NoInfer<Model>, any, any>>
) {
  return Effect.gen(function*() {
    const runner = yield* start(initial);
    let sim = snapshot<Model, any, any>(runner);
    for (const step of steps) sim = step(sim);
    return sim;
  }).pipe(Effect.scoped, Effect.runSync);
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
    sim.steps.emitted(expected);
    return sim;
  };

export const expectNoOutMessage =
  <Model = any, Msg = any, Out = any>(): StoryStep<Model, Msg, Out> =>
  (sim) => {
    sim.steps.check(({ emitted }) => expect(emitted).toEqual([]));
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
