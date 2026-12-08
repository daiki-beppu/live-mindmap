import { Option } from "effect";
import { Command, Head, type Component } from "effect/ui";

export type UpdateCommand<Msg> = Command.Command<Msg | Component.Noop, never>;

export type UpdateReturn<Model, Msg> = {
  readonly model: Model;
  readonly commands?: ReadonlyArray<UpdateCommand<Msg>>;
};

export type UpdateReturnWithOut<Model, Msg, Out> = UpdateReturn<Model, Msg> & {
  readonly outMessage?: Out;
};

export type UpdateStep<Model, Msg> = (model: Model) => UpdateReturn<Model, Msg>;

export const combine = <Model, Msg>(
  initial: Model,
  steps: ReadonlyArray<UpdateStep<Model, Msg>>,
): UpdateReturn<Model, Msg> => {
  let model = initial;
  const commands: Array<UpdateCommand<Msg>> = [];
  for (const step of steps) {
    const next = step(model);
    model = next.model;
    if (next.commands !== undefined) commands.push(...next.commands);
  }
  return commands.length === 0 ? { model } : { model, commands };
};

export const foldChild = <ParentModel, ParentMsg, ChildModel, ChildInput, ChildMsg, ChildOut = never>(config: {
  readonly update: (model: ChildModel, input: ChildInput) => UpdateReturnWithOut<ChildModel, ChildMsg, ChildOut>;
  readonly read: (model: ParentModel) => Option.Option<ChildModel>;
  readonly write: (model: ParentModel, child: ChildModel) => ParentModel;
  readonly toParentMessage: (message: ChildMsg) => ParentMsg;
  readonly foldOutMessage?: (out: ChildOut) => UpdateStep<ParentModel, ParentMsg>;
}) => {
  const mapCommand = (cmd: UpdateCommand<ChildMsg>): UpdateCommand<ParentMsg> =>
    Command.map(cmd, (value) => (typeof value === "object" && value !== null && "~effect/ui/Component/Noop" in value ? (value as Component.Noop) : config.toParentMessage(value as ChildMsg)));

  return (model: ParentModel, input: ChildInput): UpdateReturn<ParentModel, ParentMsg> => {
    const child = config.read(model);
    if (Option.isNone(child)) return { model };
    const result = config.update(child.value, input);
    const updated = config.write(model, result.model);
    const mapped = result.commands?.map(mapCommand) ?? [];
    if (result.outMessage !== undefined && config.foldOutMessage !== undefined) {
      const afterOut = config.foldOutMessage(result.outMessage)(updated);
      const commands = [...mapped, ...(afterOut.commands ?? [])];
      return commands.length === 0 ? { model: afterOut.model } : { model: afterOut.model, commands };
    }
    return mapped.length === 0 ? { model: updated } : { model: updated, commands: mapped };
  };
};

export const runUpdate =
  <Model, Msg>(update: (model: Model, message: Msg) => UpdateReturn<Model, Msg>) =>
  (
    $: {
      readonly model: Model;
      readonly set: (model: Model) => Component.Step<Model, Msg, never, never>;
    },
    message: Msg,
  ): Component.Step<Model, Msg, never, never> => {
    const result = update($.model, message);
    return result.commands && result.commands.length > 0 ? $.set(result.model).run(...result.commands) : $.set(result.model);
  };

export const appHead = () => [Head.title("live-mindmap")] as const;
