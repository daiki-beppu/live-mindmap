import { Option } from "effect";
import { View } from "effect/ui";

export type VNode = View.Element<any, any>;

const isElement = (node: View.Node<any, any>): node is VNode => node._tag === "Element";

export const textContent = (node: View.Node<any, any>): string => View.textOf(node);

export const attr = (vnode: VNode, name: string): Option.Option<string> =>
  Object.prototype.hasOwnProperty.call(vnode.attrs, name) ? Option.some(vnode.attrs[name]!) : Option.none();

export const attrOf = (vnode: VNode, name: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(vnode.attrs, name) ? vnode.attrs[name] : undefined;

export const elementsOf = (vnode: VNode): VNode[] => vnode.children.filter(isElement);

export const styleOf = (vnode: VNode): Record<string, string> => {
  const raw = vnode.attrs.style ?? "";
  const out: Record<string, string> = {};
  for (const part of raw.split(";")) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const key = part.slice(0, colon).trim();
    const value = part.slice(colon + 1).trim();
    if (key.length > 0) out[key] = value;
  }
  return out;
};

type SimpleSelector = {
  readonly tag: string | undefined;
  readonly id: string | undefined;
  readonly classes: string[];
  readonly attrs: Array<{ readonly name: string; readonly value: string | undefined }>;
};

const PART_RE = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;

const parseSimple = (raw: string): SimpleSelector => {
  const trimmed = raw.trim();
  const tagMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(trimmed);
  const tag = tagMatch?.[0].toLowerCase();
  const rest = tagMatch ? trimmed.slice(tagMatch[0].length) : trimmed;
  let id: string | undefined;
  const classes: string[] = [];
  const attrs: Array<{ readonly name: string; readonly value: string | undefined }> = [];
  for (const m of rest.matchAll(PART_RE)) {
    if (m[1] !== undefined) id = m[1];
    else if (m[2] !== undefined) classes.push(m[2]);
    else if (m[3] !== undefined) attrs.push({ name: m[3], value: m[4] ?? m[5] ?? m[6] });
  }
  return { tag, id, classes, attrs };
};

const matchesClasses = (el: VNode, classes: ReadonlyArray<string>): boolean => {
  if (classes.length === 0) return true;
  const tokens = (el.attrs.class ?? "").split(/\s+/).filter(Boolean);
  return classes.every((cls) => tokens.includes(cls));
};

const matchesAttrs = (el: VNode, attrs: ReadonlyArray<{ readonly name: string; readonly value: string | undefined }>): boolean =>
  attrs.every((a) => Object.prototype.hasOwnProperty.call(el.attrs, a.name) && (a.value === undefined || el.attrs[a.name] === a.value));

const matchesSimple = (el: VNode, sel: SimpleSelector): boolean =>
  (sel.tag === undefined || el.tag.toLowerCase() === sel.tag) &&
  (sel.id === undefined || el.attrs.id === sel.id) &&
  matchesClasses(el, sel.classes) &&
  matchesAttrs(el, sel.attrs);

type Step = { readonly combinator: "descendant" | "child"; readonly selector: SimpleSelector };

const CHAIN_TOKEN_RE = />|(?:[^\s>["']+|\[[^\]]*\]|"[^"]*"|'[^']*')+/g;

const tokenizeChain = (chain: string): string[] => [...chain.matchAll(CHAIN_TOKEN_RE)].map((m) => m[0]);

const parseChain = (chain: string): Step[] => {
  const tokens = tokenizeChain(chain);
  const steps: Step[] = [];
  let combinator: "descendant" | "child" = "descendant";
  for (const token of tokens) {
    if (token === ">") {
      combinator = "child";
    } else {
      steps.push({ combinator, selector: parseSimple(token) });
      combinator = "descendant";
    }
  }
  return steps;
};

const matchesChain = (ancestors: ReadonlyArray<VNode>, el: VNode, steps: ReadonlyArray<Step>): boolean => {
  if (steps.length === 0) return false;
  const last = steps[steps.length - 1]!;
  if (!matchesSimple(el, last.selector)) return false;
  if (steps.length === 1) return true;
  const rest = steps.slice(0, -1);
  if (last.combinator === "child") {
    if (ancestors.length === 0) return false;
    return matchesChain(ancestors.slice(0, -1), ancestors[ancestors.length - 1]!, rest);
  }
  for (let i = ancestors.length - 1; i >= 0; i--) {
    if (matchesChain(ancestors.slice(0, i), ancestors[i]!, rest)) return true;
  }
  return false;
};

const findAllImpl = (root: View.Node<any, any>, css: string): VNode[] => {
  const chains = css.split(",").map(parseChain);
  const results: VNode[] = [];
  const visit = (node: View.Node<any, any>, ancestors: VNode[]) => {
    if (!isElement(node)) return;
    if (chains.some((steps) => matchesChain(ancestors, node, steps))) results.push(node);
    const nextAncestors = [...ancestors, node];
    for (const child of node.children) visit(child, nextAncestors);
  };
  visit(root, []);
  return results;
};

export function findAll(root: View.Node<any, any>, css: string): VNode[];
export function findAll(css: string): (root: View.Node<any, any>) => VNode[];
export function findAll(a: View.Node<any, any> | string, b?: string): any {
  return typeof a === "string" ? (root: View.Node<any, any>) => findAllImpl(root, a) : findAllImpl(a, b!);
}

export function find(root: View.Node<any, any>, css: string): Option.Option<VNode>;
export function find(css: string): (root: View.Node<any, any>) => Option.Option<VNode>;
export function find(a: View.Node<any, any> | string, b?: string): any {
  const run = (root: View.Node<any, any>, css: string) => {
    const found = findAllImpl(root, css)[0];
    return found === undefined ? Option.none() : Option.some(found);
  };
  return typeof a === "string" ? (root: View.Node<any, any>) => run(root, a) : run(a, b!);
}

export const one = (html: View.Node<any, any>, css: string): VNode => Option.getOrThrow(find(html, css));

export const renderedIds = (html: View.Node<any, any>): string[] => findAll(html, "[data-node-id]").map((v) => attrOf(v, "data-node-id")!);
