import { Stream } from "effect";
import { Command as UiCommand, Subscription as UiSubscription, type Mount as UiMount, type View } from "effect/ui";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { expect as vitestExpect } from "vitest";
import { attr, find, findAll, styleOf, textContent, type VNode } from "./sceneTree.ts";

export { attr, find, findAll, textContent };

export const selector = (css: string): Locator.Locator =>
  Locator.make(css, (root) => findAll(root as unknown as View.Node<any, any>, css) as unknown as ReadonlyArray<any>);

export type SceneSimulation<Model = any, Msg = any, _Out = any> = {
  readonly steps: HtmlScene.Steps<any>;
  readonly model: Model;
  readonly html: VNode;
  readonly commands: ReadonlyArray<{ readonly name: string; readonly args?: unknown }>;
  readonly seenMounts: ReadonlySet<string>;
  readonly mounts: ReadonlyArray<{ readonly name: string; readonly args?: unknown }>;
  readonly _msg?: Msg;
};

export type SceneStep<Model = any, _Msg = any, Out = any> = (sim: SceneSimulation<Model, any, Out>) => SceneSimulation<Model, any, Out>;

const snapshotOf = <Model, Msg, Out>(steps: HtmlScene.Steps<any>): SceneSimulation<Model, Msg, Out> => ({
  steps,
  model: (steps as any).model as Model,
  html: steps.view as VNode,
  commands: steps.pending.map((p: any) => ({ name: p.command.name, args: p.command.args })),
  seenMounts: new Set(),
  mounts: findAll(steps.view, "*").flatMap((node) => node.mount ? [node.mount] : []),
});

export const given = <Model>(initial: Model): Model => initial;

export function scene<Model = any, Msg = any, Out = any>(
  component: any,
  initialOrProps: any,
  ...steps: ReadonlyArray<SceneStep<NoInfer<Model>, NoInfer<Msg>, NoInfer<Out>>>
): void {
  const props = typeof initialOrProps === "object" && initialOrProps !== null && "initial" in initialOrProps
    ? initialOrProps
    : { initial: initialOrProps };
  const origSubs = component.subscriptions;
  const wrapped = Object.assign(
    (...args: any[]) => component(...args),
    component,
    {
      subscriptions: (ctx: any) => [
        ...(origSubs ? origSubs(ctx) : []),
        UiSubscription.make("__scene__", Stream.never),
      ],
    },
  );
  const s = HtmlScene.start(wrapped, props);
  let sim = snapshotOf<Model, Msg, Out>(s);
  const seenMounts = new Set<string>();
  for (const step of steps) {
    for (const mount of sim.mounts) seenMounts.add(mount.name);
    sim = step({ ...sim, seenMounts });
  }
  vitestExpect(sim.commands.map((c) => c.name), "unresolved pending commands at end of scene").toEqual([]);
}

export const tap =
  <Model = any, Msg = any, Out = any>(fn: (sim: SceneSimulation<Model, Msg, Out>) => void): SceneStep<Model, Msg, Out> =>
  (sim) => {
    fn(sim);
    return sim;
  };

const first = (loc: Locator.Locator): Locator.Locator =>
  Locator.make(loc.description, (root) => {
    const found = loc.all(root);
    return found.length > 0 ? [found[0]!] : [];
  });

export const click =
  <Model = any, Msg = any, Out = any>(loc: Locator.Locator): SceneStep<Model, Msg, Out> =>
  (sim) => {
    sim.steps.click(first(loc));
    return snapshotOf(sim.steps);
  };

export const submit =
  <Model = any, Msg = any, Out = any>(loc: Locator.Locator): SceneStep<Model, Msg, Out> =>
  (sim) => {
    sim.steps.submit(loc);
    return snapshotOf(sim.steps);
  };

export const type =
  <Model = any, Msg = any, Out = any>(loc: Locator.Locator, value: string): SceneStep<Model, Msg, Out> =>
  (sim) => {
    sim.steps.type(loc, value);
    return snapshotOf(sim.steps);
  };

export const blur =
  <Model = any, Msg = any, Out = any>(loc: Locator.Locator): SceneStep<Model, Msg, Out> =>
  (sim) => {
    sim.steps.blur(loc);
    return snapshotOf(sim.steps);
  };

export const pointerDown =
  <Model = any, Msg = any, Out = any>(loc: Locator.Locator, payload?: Record<string, unknown>): SceneStep<Model, Msg, Out> =>
  (sim) => {
    sim.steps.fire(loc, "pointerdown", payload);
    return snapshotOf(sim.steps);
  };

export const keydown =
  <Model = any, Msg = any, Out = any>(loc: Locator.Locator, key: string, options?: Record<string, unknown>): SceneStep<Model, Msg, Out> =>
  (sim) => {
    sim.steps.keydown(loc, key, options);
    return snapshotOf(sim.steps);
  };

export const childEmit =
  <Model = any, Msg = any, Out = any>(child: any, key: string, event: any): SceneStep<Model, Msg, Out> =>
  (sim) => {
    sim.steps.childEmit(child, key, event);
    return snapshotOf(sim.steps);
  };

const singleNode = (loc: Locator.Locator, html: VNode): VNode => {
  const nodes = loc.all(html as any);
  vitestExpect(nodes).toHaveLength(1);
  return nodes[0] as unknown as VNode;
};

const classListOf = (loc: Locator.Locator, html: VNode): string[] =>
  (singleNode(loc, html).attrs.class ?? "").split(/\s+/).filter(Boolean);

const styleValueOf = (loc: Locator.Locator, html: VNode, name: string): string | undefined =>
  styleOf(singleNode(loc, html))[name];

export const expect = <Model = any, Msg = any, Out = any>(loc: Locator.Locator) => ({
  toExist: (): SceneStep<Model, Msg, Out> => (sim) => {
    sim.steps.expect(loc).toExist();
    return sim;
  },
  toBeAbsent: (): SceneStep<Model, Msg, Out> => (sim) => {
    sim.steps.expect(loc).toBeAbsent();
    return sim;
  },
  toHaveCount: (n: number): SceneStep<Model, Msg, Out> => (sim) => {
    sim.steps.expect(loc).toHaveCount(n);
    return sim;
  },
  toHaveText: (text: string | RegExp): SceneStep<Model, Msg, Out> => (sim) => {
    sim.steps.expect(loc).toHaveText(text);
    return sim;
  },
  toHaveAttr: (name: string, value?: string | RegExp | false): SceneStep<Model, Msg, Out> => (sim) => {
    sim.steps.expect(loc).toHaveAttribute(name, value);
    return sim;
  },
  toHaveId: (id: string): SceneStep<Model, Msg, Out> => (sim) => {
    sim.steps.expect(loc).toHaveAttribute("id", id);
    return sim;
  },
  toHaveClass: (cls: string): SceneStep<Model, Msg, Out> => (sim) => {
    vitestExpect(classListOf(loc, sim.html)).toContain(cls);
    return sim;
  },
  toContainText: (text: string): SceneStep<Model, Msg, Out> => (sim) => {
    const nodes = loc.all(sim.html as any);
    vitestExpect(nodes.length).toBeGreaterThan(0);
    vitestExpect(nodes.map((n) => textContent(n as any)).join("")).toContain(text);
    return sim;
  },
  toHaveValue: (value: string): SceneStep<Model, Msg, Out> => (sim) => {
    sim.steps.expect(loc).toHaveValue(value);
    return sim;
  },
  toHaveStyle: (name: string, value: string): SceneStep<Model, Msg, Out> => (sim) => {
    vitestExpect(styleValueOf(loc, sim.html, name)).toBe(value);
    return sim;
  },
  not: {
    toExist: (): SceneStep<Model, Msg, Out> => (sim) => {
      sim.steps.expect(loc).toBeAbsent();
      return sim;
    },
    toHaveClass: (cls: string): SceneStep<Model, Msg, Out> => (sim) => {
      vitestExpect(classListOf(loc, sim.html)).not.toContain(cls);
      return sim;
    },
    toHaveAttr: (name: string, value?: string): SceneStep<Model, Msg, Out> => (sim) => {
      const actual = singleNode(loc, sim.html).attrs[name];
      if (value === undefined) vitestExpect(actual).toBeUndefined();
      else vitestExpect(actual).not.toBe(value);
      return sim;
    },
    toHaveStyle: (name: string, value: string): SceneStep<Model, Msg, Out> => (sim) => {
      vitestExpect(styleValueOf(loc, sim.html, name)).not.toBe(value);
      return sim;
    },
    toContainText: (text: string): SceneStep<Model, Msg, Out> => (sim) => {
      const nodes = loc.all(sim.html as any);
      vitestExpect(nodes.map((n) => textContent(n as any)).join("")).not.toContain(text);
      return sim;
    },
  },
});

export const Subscription = {
  emit: <Model = any, Msg = any, Out = any>(msg: Msg): SceneStep<Model, Msg, Out> & { readonly _tag: "SubscriptionMessageStep" } =>
    Object.assign(
      (sim: SceneSimulation<Model, Msg, Out>) => {
        sim.steps.subscription("__scene__", msg as any);
        return snapshotOf<Model, Msg, Out>(sim.steps);
      },
      { _tag: "SubscriptionMessageStep" as const },
    ),
};

export const Mount = {
  resolve:
    <Model = any, Msg = any, Out = any>(definition: UiMount.Definition.Any, result: unknown): SceneStep<Model, Msg, Out> =>
    (sim) => {
      (sim.steps as any).mounted(definition, result);
      return snapshotOf(sim.steps);
    },
  expectExact:
    <Model = any, Msg = any, Out = any>(...definitions: ReadonlyArray<() => UiMount.Any>): SceneStep<Model, Msg, Out> =>
    (sim) => {
      const expected = definitions.map((def) => def());
      vitestExpect(sim.mounts.map((m) => m.name).sort()).toEqual(expected.map((m) => m.name).sort());
      for (const mount of expected) sim.steps.expectMount(mount);
      return sim;
    },
  expectEnded:
    <Model = any, Msg = any, Out = any>(definition: UiMount.Definition.Any): SceneStep<Model, Msg, Out> =>
    (sim) => {
      vitestExpect(sim.seenMounts).toContain(definition.name);
      vitestExpect(sim.mounts.map((m) => m.name)).not.toContain(definition.name);
      return sim;
    },
};

export const Command = {
  resolve:
    <Model = any, Msg = any, Out = any>(target: UiCommand.Definition.Any | UiCommand.Command<any, any>, result: unknown): SceneStep<Model, Msg, Out> =>
    (sim) => {
      (sim.steps as any).resolve(target, result);
      return snapshotOf(sim.steps);
    },
  resolveAll:
    <Model = any, Msg = any, Out = any>(...pairs: ReadonlyArray<readonly [UiCommand.Definition.Any | UiCommand.Command<any, any>, unknown]>): SceneStep<Model, Msg, Out> =>
    (sim) => {
      for (const [target, result] of pairs) {
        const targetName = UiCommand.isDefinition(target) ? UiCommand.nameOf(target) : (target as { readonly name: string }).name;
        while (sim.steps.pending.some((p: any) => p.command.name === targetName)) (sim.steps as any).resolve(target, result);
      }
      return snapshotOf(sim.steps);
    },
  expectExact:
    <Model = any, Msg = any, Out = any>(...targets: ReadonlyArray<UiCommand.Definition.Any | UiCommand.Command<any, any>>): SceneStep<Model, Msg, Out> =>
    (sim) => {
      (sim.steps as any).expectExact(...targets);
      return sim;
    },
};
