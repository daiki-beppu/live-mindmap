import { Command as UiCommand } from "effect/ui";
import { expect } from "vitest";
import type { UpdateCommand, UpdateReturnWithOut } from "../src/app/update.ts";

export type PendingCommand<Msg> = {
  readonly name: string;
  readonly args?: unknown;
  readonly command: UpdateCommand<Msg>;
};

export type StorySimulation<Model, Msg, Out = never> = {
  readonly model: Model;
  readonly commands: ReadonlyArray<PendingCommand<Msg>>;
  readonly outMessage: Out | undefined;
};

export type StoryStep<Model = any, _Msg = any, Out = any> = (
  sim: StorySimulation<Model, any, Out>,
  update: UpdateFn<Model, any, Out>,
) => StorySimulation<Model, any, Out>;

type UpdateFn<Model, Msg, Out = never> = (model: Model, message: Msg) => UpdateReturnWithOut<Model, Msg, Out>;

type CommandTarget = UiCommand.Definition.Any | UiCommand.Command<any, any>;

const nameOf = (target: CommandTarget): string =>
  UiCommand.isDefinition(target) ? UiCommand.nameOf(target) : (target as { readonly name: string }).name;

const toPending = <Msg>(commands: ReadonlyArray<UpdateCommand<Msg>> | undefined): ReadonlyArray<PendingCommand<Msg>> =>
  (commands ?? []).map((command) => ({
    name: (command as unknown as { readonly name: string }).name,
    args: (command as unknown as { readonly args?: unknown }).args,
    command,
  }));

export const given = <Model>(initial: Model): Model => initial;

export function story<Model, Msg, Out = never>(
  update: UpdateFn<Model, Msg, Out>,
  initial: Model,
  ...steps: ReadonlyArray<StoryStep<NoInfer<Model>, any, any>>
): StorySimulation<Model, Msg, Out> {
  let sim: StorySimulation<Model, any, Out> = { model: initial, commands: [], outMessage: undefined };
  for (const step of steps) sim = step(sim, update);
  expect(sim.commands.map((c) => c.name), "unresolved pending commands at end of story").toEqual([]);
  return sim;
}

export const message =
  <Model = any, Msg = any, Out = any>(msg: Msg): StoryStep<Model, Msg, Out> =>
  (sim, update) => {
    const result = update(sim.model, msg);
    return {
      model: result.model,
      commands: [...sim.commands, ...toPending(result.commands)],
      outMessage: result.outMessage,
    };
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
      expect(sim.commands.map((c) => c.name)).toEqual([]);
      return sim;
    },
  expectExact:
    <Model = any, Msg = any, Out = any>(...targets: ReadonlyArray<CommandTarget>): StoryStep<Model, Msg, Out> =>
    (sim) => {
      expect(sim.commands.map((c) => c.name)).toEqual(targets.map(nameOf));
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i]!;
        if (!UiCommand.isDefinition(target)) {
          expect(sim.commands[i]!.args).toEqual((target as unknown as { readonly args?: unknown }).args);
        }
      }
      return sim;
    },
  resolve:
    <Model = any, Msg = any, Out = any>(target: CommandTarget, resultMessage: Msg): StoryStep<Model, Msg, Out> =>
    (sim, update) => {
      const targetName = nameOf(target);
      const index = sim.commands.findIndex((c) => c.name === targetName);
      if (index < 0) throw new Error(`Command.resolve: pending command "${targetName}" not found (pending: ${sim.commands.map((c) => c.name).join(", ")})`);
      const remaining = [...sim.commands.slice(0, index), ...sim.commands.slice(index + 1)];
      if (update === undefined) return { ...sim, commands: remaining };
      const next = update(sim.model, resultMessage);
      return {
        model: next.model,
        commands: [...remaining, ...toPending(next.commands)],
        outMessage: next.outMessage,
      };
    },
  resolveAll:
    <Model = any, Msg = any, Out = any>(...pairs: ReadonlyArray<readonly [CommandTarget, any]>): StoryStep<Model, Msg, Out> =>
    (sim, update) => {
      let current = sim;
      for (const [target, resultMessage] of pairs) {
        current = Command.resolve<Model, Msg, Out>(target, resultMessage)(current, update);
      }
      return current;
    },
};
