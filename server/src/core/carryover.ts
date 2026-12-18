import { Schema } from "effect";
import { type Agenda, mapWithAgenda } from "./agenda.ts";
import type { ExportNode, JsonExport } from "./export.ts";
import type { MeetingMap } from "./map.ts";

export const CARRYOVER_TITLE = "持ち越し";

export const CarryoverItem = Schema.Struct({
  kind: Schema.Literals(["論点", "TODO"]),
  text: Schema.NonEmptyString,
  assignee: Schema.optionalKey(Schema.String),
  assigneeSpeaker: Schema.optionalKey(Schema.String),
  due: Schema.optionalKey(Schema.String),
});
export type CarryoverItem = typeof CarryoverItem["Type"];

export const Carryover = Schema.Struct({
  source: Schema.NonEmptyString,
  items: Schema.Array(CarryoverItem).check(Schema.isMinLength(1)),
});
export type Carryover = typeof Carryover["Type"];

const isUndecidedPoint = (node: ExportNode): boolean =>
  node.pointStatus === undefined ? !node.children.some((child) => child.kind === "決定") : node.pointStatus === "未決";

const isIncompleteTodo = (node: ExportNode): boolean => node.todoStatus !== "完了";

const flatten = (node: ExportNode): readonly ExportNode[] => [node, ...node.children.flatMap(flatten)];

export function carryoverItemsFromExport(exp: JsonExport): CarryoverItem[] {
  const nodes = flatten(exp.root).filter((node) => node.id !== exp.root.id);
  const pick = (node: ExportNode, kind: "論点" | "TODO"): CarryoverItem => ({
    kind,
    text: node.text,
    ...(kind === "TODO" && node.assignee !== undefined ? { assignee: node.assignee } : {}),
    ...(kind === "TODO" && node.assigneeSpeaker !== undefined ? { assigneeSpeaker: node.assigneeSpeaker } : {}),
    ...(kind === "TODO" && node.due !== undefined ? { due: node.due } : {}),
  });
  return [
    ...nodes.filter((node) => node.kind === "論点" && isUndecidedPoint(node)).map((node) => pick(node, "論点")),
    ...nodes.filter((node) => node.kind === "TODO" && isIncompleteTodo(node)).map((node) => pick(node, "TODO")),
  ];
}

export function mapWithAgendaAndCarryover(title: string, agenda: Agenda | undefined, carryover: Carryover | undefined): MeetingMap {
  const map = mapWithAgenda(title, agenda);
  return carryover === undefined ? map : addCarryover(map, carryover);
}

export function addCarryover(map: MeetingMap, carryover: Carryover): MeetingMap {
  const branch = `n${map.nextId++}`;
  map.nodes[branch] = { id: branch, parent: "root", kind: "議題", text: CARRYOVER_TITLE, evidence: [] };
  map.order.push(branch);
  for (const item of carryover.items) {
    const id = `n${map.nextId++}`;
    map.nodes[id] = {
      id,
      parent: branch,
      kind: item.kind,
      text: item.text,
      evidence: [],
      ...(item.kind === "TODO" ? { todoStatus: "未完了" as const } : {}),
      ...(item.assignee === undefined ? {} : { assignee: item.assignee }),
      ...(item.assigneeSpeaker === undefined ? {} : { assigneeSpeaker: item.assigneeSpeaker }),
      ...(item.due === undefined ? {} : { due: item.due }),
    };
    map.order.push(id);
  }
  return map;
}
