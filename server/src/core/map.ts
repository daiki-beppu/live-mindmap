import { Schema } from "effect";
import { earliestRemark, speakerOf, type Remark } from "./remark.ts";
import { InferredSpeakerName } from "./speakerNames.ts";

export const KINDS = ["議題", "論点", "案", "決定", "課題", "TODO", "要点", "補足"] as const;
export type Kind = (typeof KINDS)[number];
const KindSchema = Schema.Literals(KINDS);
export const NodeKind = Schema.Literals([...KINDS, "会議"]);
export const SupplementOrigin = Schema.Literals(["会議の中", "会議の外"]);
export const TalkStatus = Schema.Literal("済み");

export const PLAN_STATUSES = ["検討中", "却下"] as const;
const PlanStatusSchema = Schema.Literals(PLAN_STATUSES);
export const PointStatus = Schema.Literals(["未決", "決定済み"]);
export type PointStatus = typeof PointStatus["Type"];
export const TodoStatus = Schema.Literals(["未完了", "完了"]);
export type TodoStatus = typeof TodoStatus["Type"];

export const POSITION_STANCES = ["賛成", "条件付き賛成", "反対"] as const;
export const PositionStance = Schema.Literals(POSITION_STANCES);
export type PositionStance = typeof PositionStance["Type"];

const PositionEvidence = Schema.mutable(Schema.Array(Schema.String)).check(Schema.isMinLength(1));
const PositionDetail = Schema.NonEmptyString.check(Schema.isMaxLength(90));

export const PositionInput = Schema.Struct({
  stance: PositionStance,
  evidence: PositionEvidence,
  condition: Schema.optionalKey(PositionDetail),
  concern: Schema.optionalKey(PositionDetail),
});
export type PositionInput = typeof PositionInput["Type"];

export const ProposalPosition = Schema.Struct({
  speaker: Schema.String,
  stance: PositionStance,
  evidence: PositionEvidence,
  condition: Schema.optionalKey(Schema.String),
  concern: Schema.optionalKey(Schema.String),
  at: Schema.optionalKey(Schema.Finite),
});
export type ProposalPosition = typeof ProposalPosition["Type"];

export const ROOT_ID = "root";

const NodeFields = {
  id: Schema.String,
  parent: Schema.mutableKey(Schema.NullOr(Schema.String)),
  text: Schema.mutableKey(Schema.String),
  planStatus: Schema.optionalKey(Schema.mutableKey(PlanStatusSchema)),
  todoStatus: Schema.optionalKey(Schema.mutableKey(TodoStatus)),
  assignee: Schema.optionalKey(Schema.mutableKey(Schema.String)),
  assigneeSpeaker: Schema.optionalKey(Schema.mutableKey(Schema.String)),
  proposer: Schema.optionalKey(Schema.mutableKey(Schema.String)),
  positions: Schema.optionalKey(Schema.mutableKey(Schema.Array(ProposalPosition))),
  criteria: Schema.optionalKey(Schema.mutableKey(Schema.Array(Schema.String))),
  due: Schema.optionalKey(Schema.String),
  evidence: Schema.mutable(Schema.Array(Schema.String)),
  touchedAt: Schema.optionalKey(Schema.mutableKey(Schema.Finite)),
  evidenceRound: Schema.optionalKey(Schema.mutableKey(Schema.Finite)),
  talkStatus: Schema.optionalKey(Schema.mutableKey(TalkStatus)),
  digression: Schema.optionalKey(Schema.mutableKey(Schema.Boolean)),
  purpose: Schema.optionalKey(Schema.mutableKey(Schema.String)),
  agendaIndex: Schema.optionalKey(Schema.mutableKey(Schema.Finite)),
  plannedMinutes: Schema.optionalKey(Schema.mutableKey(Schema.Finite)),
};
export const MapNode = Schema.Union([
  Schema.Struct({ ...NodeFields, kind: Schema.Literals(["会議", "議題", "論点", "案", "決定", "課題", "TODO", "要点"]), origin: Schema.optionalKey(Schema.Never) }),
  Schema.Struct({ ...NodeFields, parent: Schema.mutableKey(Schema.String), kind: Schema.Literal("補足"), origin: SupplementOrigin, evidence: Schema.mutable(Schema.Array(Schema.String)).check(Schema.isMinLength(1)) }),
]);
export type MapNode = typeof MapNode["Type"];

export const MeetingMap = Schema.Struct({
  nodes: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(MapNode))),
  order: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String))),
  nextId: Schema.mutableKey(Schema.Finite),
});
export type MeetingMap = typeof MeetingMap["Type"];

const Evidence = Schema.mutable(Schema.Array(Schema.String)).annotate({ description: "根拠の発言 id（例 r12）" });
const AssigneeSpeaker = Schema.String.annotate({ description: "担当の話者（例 相手 A / 自分）。名前が出ないまま、話者が自分から引き受けたとき（「私がやります」）だけ書く。頼まれた側を話者から推し量って書かない" });
const NodeRef = Schema.String.annotate({ description: "既存ノードの id（例 n3）か、同じ応答で add した ref" });

export const Op = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("add"),
    ref: Schema.String,
    parent: NodeRef,
    kind: KindSchema,
    text: Schema.String,
    evidence: Evidence,
    assignee: Schema.optionalKey(Schema.String),
    assigneeSpeaker: Schema.optionalKey(AssigneeSpeaker),
    proposer: Schema.optionalKey(Schema.String),
    positions: Schema.optionalKey(Schema.Array(PositionInput)),
    criteria: Schema.optionalKey(Schema.Array(Schema.String)),
    due: Schema.optionalKey(Schema.String),
    digression: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    op: Schema.Literal("update"),
    node: NodeRef,
    text: Schema.optionalKey(Schema.String),
    evidence: Evidence,
    planStatus: Schema.optionalKey(PlanStatusSchema),
    todoStatus: Schema.optionalKey(TodoStatus),
    criteria: Schema.optionalKey(Schema.Array(Schema.String)),
    assignee: Schema.optionalKey(Schema.String),
    assigneeSpeaker: Schema.optionalKey(AssigneeSpeaker),
    positions: Schema.optionalKey(Schema.Array(PositionInput)),
    digression: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ op: Schema.Literal("combine"), from: NodeRef, into: NodeRef }),
  Schema.Struct({ op: Schema.Literal("move"), node: NodeRef, parent: NodeRef }),
  Schema.Struct({ op: Schema.Literal("delete"), node: NodeRef }),
  Schema.Struct({ op: Schema.Literal("noop"), reason: Schema.String }),
  Schema.Struct({ op: Schema.Literal("close"), node: NodeRef }),
]);
export type Op = typeof Op["Type"];

export const Dropped = Schema.Struct({ op: Op, reason: Schema.String });
export type Dropped = typeof Dropped["Type"];

const DiffOps = Op.mapMembers(([add, update, ...rest]) => [
  add.mapFields(({ proposer: _proposer, ...fields }) => ({
    ...fields,
    kind: Schema.Literals(KINDS.filter((kind) => kind !== "補足")),
    evidence: fields.evidence.check(Schema.isMinLength(1)),
  })),
  update.mapFields((fields) => ({ ...fields, evidence: fields.evidence.check(Schema.isMinLength(1)) })),
  ...rest,
] as const);
export const DiffOperations = Schema.Struct({ ops: Schema.mutable(Schema.Array(DiffOps)), names: Schema.optionalKey(Schema.mutable(Schema.Array(InferredSpeakerName))) });
export const PlainDiffOperations = Schema.Struct({
  ...DiffOperations.fields,
  ops: Schema.mutable(Schema.Array(DiffOps.mapMembers(([add, update, ...rest]) => [
    add.mapFields(({ criteria: _criteria, ...fields }) => fields),
    update.mapFields(({ criteria: _criteria, ...fields }) => fields),
    ...rest,
  ]))),
});
export const DiffOutput = Schema.Struct({ ...DiffOperations.fields, processedRemarks: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))) });
export type DiffOutput = typeof DiffOutput["Type"];

export function emptyMap(title: string): MeetingMap {
  return {
    nodes: { [ROOT_ID]: { id: ROOT_ID, parent: null, kind: "会議", text: title, evidence: [] } },
    order: [ROOT_ID],
    nextId: 1,
  };
}

export const withTitle = (map: MeetingMap, title: string): MeetingMap =>
  ({ ...map, nodes: { ...map.nodes, [ROOT_ID]: { ...map.nodes[ROOT_ID]!, text: title } } });

const clonePosition = (position: ProposalPosition): ProposalPosition => ({ ...position, evidence: [...position.evidence] });

export const cloneNode = (n: MapNode): MapNode => ({
  ...n,
  evidence: [...n.evidence],
  ...(n.criteria ? { criteria: [...n.criteria] } : {}),
  ...(n.positions ? { positions: n.positions.map(clonePosition) } : {}),
});

export const supportsCriteria = (kind: MapNode["kind"]): boolean => kind === "案" || kind === "論点" || kind === "決定";

function normalizedCriteria(kind: MapNode["kind"], names: readonly string[], allowed: readonly string[]): string[] {
  return supportsCriteria(kind) ? [...new Set(allowed)].filter((name) => names.includes(name)) : [];
}

function cloneMap(map: MeetingMap): MeetingMap {
  const nodes: Record<string, MapNode> = {};
  for (const [id, n] of Object.entries(map.nodes)) nodes[id] = cloneNode(n);
  return { nodes, order: [...map.order], nextId: map.nextId };
}

export function children(map: MeetingMap, id: string): MapNode[] {
  return map.order.map((k) => map.nodes[k]!).filter((n) => n.parent === id);
}

export const pointStatusOf = (kids: readonly Pick<MapNode, "kind">[]): PointStatus => kids.some((c) => c.kind === "決定") ? "決定済み" : "未決";

export function childrenByParent<N extends { readonly id: string; readonly parent: string | null }>(nodes: readonly N[]): Map<string, N[]> {
  const kids = new Map<string, N[]>();
  for (const n of nodes) {
    if (n.parent === null) continue;
    const siblings = kids.get(n.parent);
    if (siblings) siblings.push(n);
    else kids.set(n.parent, [n]);
  }
  return kids;
}

const kidsCache = new WeakMap<MeetingMap, ReadonlyMap<string, readonly MapNode[]>>();

export function kidsOf(map: MeetingMap): ReadonlyMap<string, readonly MapNode[]> {
  let kids = kidsCache.get(map);
  if (kids === undefined) {
    kids = childrenByParent(map.order.map((id) => map.nodes[id]!));
    kidsCache.set(map, kids);
  }
  return kids;
}

export function pointStatus(map: MeetingMap, id: string): PointStatus {
  return pointStatusOf(children(map, id));
}

function isDescendant(map: MeetingMap, id: string, ancestor: string): boolean {
  for (let cur = map.nodes[id]; cur; cur = cur.parent ? map.nodes[cur.parent] : undefined) {
    if (cur.id === ancestor) return true;
  }
  return false;
}

function hasDigressionAbove(map: MeetingMap, parent: string | null): boolean {
  for (let cur = parent ? map.nodes[parent] : undefined; cur; cur = cur.parent ? map.nodes[cur.parent] : undefined) {
    if (cur.digression) return true;
  }
  return false;
}

function digressionError(map: MeetingMap, kind: MapNode["kind"], parent: string | null, value: boolean | undefined): string | null {
  if (value === undefined) return null;
  if (kind !== "議題") return "脱線を持つのは議題だけ";
  return value && hasDigressionAbove(map, parent) ? "脱線した議題の子孫には付けられない" : null;
}

function removeNestedDigressions(map: MeetingMap): void {
  for (const n of Object.values(map.nodes)) {
    if (n.digression && hasDigressionAbove(map, n.parent)) delete n.digression;
  }
}

const isLeafKind = (kind: MapNode["kind"]) => kind === "決定" || kind === "TODO";

function parentError(parent: MapNode | undefined, kind: MapNode["kind"]): string | null {
  if (!parent) return "親が存在しない";
  if (parent.kind === "補足") return "補足は子を持てない";
  if (isLeafKind(parent.kind)) return `${parent.kind} は子を持てない`;
  if (kind === "決定" && parent.kind !== "論点") return "決定の親は論点に限る";
  return null;
}

function touchUp(map: MeetingMap, id: string | null, at: number) {
  for (let cur = id ? map.nodes[id] : undefined; cur && cur.id !== ROOT_ID; cur = cur.parent ? map.nodes[cur.parent] : undefined) {
    cur.touchedAt = at;
  }
}

function reopenUp(map: MeetingMap, id: string) {
  for (let cur = map.nodes[id]; cur; cur = cur.parent ? map.nodes[cur.parent] : undefined) {
    delete cur.talkStatus;
  }
}

function removeNode(map: MeetingMap, id: string) {
  delete map.nodes[id];
  map.order = map.order.filter((k) => k !== id);
}

type ApplyState = {
  criteria: readonly string[];
  map: MeetingMap;
  refs: Map<string, string>;
  known: ReadonlySet<string>;
  round: number;
  at: number;
  changeOrder: string[];
  remarks: ReadonlyMap<string, Remark>;
  combined: Map<string, string[]>;
};

type OpOf<K extends Op["op"]> = Extract<Op, { op: K }>;

type Applied = string | null;

const resolveId = (s: ApplyState, id: string) => s.refs.get(id) ?? id;

function target(s: ApplyState, id: string): MapNode | undefined {
  const n = s.map.nodes[resolveId(s, id)];
  return n && n.id !== ROOT_ID ? n : undefined;
}

function evidenceError(known: ReadonlySet<string>, evidence: string[]): string | null {
  const unknown = evidence.filter((u) => !known.has(u));
  if (unknown.length) return `根拠に知らない発言がある: ${unknown.join(", ")}`;
  if (evidence.length === 0) return "根拠が無い";
  return null;
}

const opEvidence = (evidence: readonly string[], positions: readonly PositionInput[] | undefined): string[] => [
  ...new Set([...evidence, ...(positions ?? []).flatMap((position) => position.evidence)]),
];

const detailOf = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === "" ? undefined : trimmed;
};

const positionAt = (evidence: readonly string[], remarks: ReadonlyMap<string, Remark>, fallback: number): number => {
  const latest = evidence.reduce((at, id) => Math.max(at, remarks.get(id)?.end ?? -Infinity), -Infinity);
  return latest === -Infinity ? fallback : latest;
};

function materializePosition(input: PositionInput, remarks: ReadonlyMap<string, Remark>, at: number): ProposalPosition | string {
  const evidence = [...new Set(input.evidence)];
  const speakers = new Set(evidence.flatMap((id) => {
    const remark = remarks.get(id);
    return remark === undefined ? [] : [speakerOf(remark)];
  }));
  if (speakers.size !== 1) return "立場の根拠は同じ話者の発言に限る";
  const condition = detailOf(input.condition);
  const concern = detailOf(input.concern);
  return {
    speaker: [...speakers][0]!,
    stance: input.stance,
    evidence,
    ...(condition === undefined ? {} : { condition }),
    ...(concern === undefined ? {} : { concern }),
    at: positionAt(evidence, remarks, at),
  };
}

function positionRequestError(kind: MapNode["kind"], requested: readonly PositionInput[] | undefined, remarks: ReadonlyMap<string, Remark>): string | null {
  if (requested === undefined || requested.length === 0) return null;
  if (kind !== "案") return "立場を持つのは案だけ";
  for (const input of requested) {
    const position = materializePosition(input, remarks, 0);
    if (typeof position === "string") return position;
  }
  return null;
}

const samePosition = (a: ProposalPosition, b: ProposalPosition): boolean =>
  a.speaker === b.speaker && a.stance === b.stance && a.condition === b.condition && a.concern === b.concern
  && a.evidence.length === b.evidence.length && a.evidence.every((id, index) => id === b.evidence[index]);

const sharesEvidence = (a: ProposalPosition, b: ProposalPosition): boolean => a.evidence.some((id) => b.evidence.includes(id));

const positionIndex = (positions: readonly ProposalPosition[], next: ProposalPosition): number =>
  positions.findIndex((position) => position.speaker === next.speaker && (next.speaker !== "相手" || sharesEvidence(position, next)));

function upsertPosition(positions: ProposalPosition[], next: ProposalPosition): boolean {
  const index = positionIndex(positions, next);
  if (index < 0) {
    positions.push(next);
    return true;
  }
  if (samePosition(positions[index]!, next)) return false;
  positions[index] = next;
  return true;
}

function positionsForAdd(op: OpOf<"add">, remarks: ReadonlyMap<string, Remark>, at: number): ProposalPosition[] | string {
  const positions: ProposalPosition[] = [];
  if (op.kind === "案" && op.proposer !== undefined) {
    const evidence = [...new Set(op.evidence.filter((id) => {
      const remark = remarks.get(id);
      return remark !== undefined && speakerOf(remark) === op.proposer;
    }))];
    if (evidence.length > 0) upsertPosition(positions, { speaker: op.proposer, stance: "賛成", evidence, at: positionAt(evidence, remarks, at) });
  }
  for (const input of op.positions ?? []) {
    const position = materializePosition(input, remarks, at);
    if (typeof position === "string") return position;
    upsertPosition(positions, position);
  }
  return positions;
}

function updatePositions(node: MapNode, requested: readonly PositionInput[] | undefined, remarks: ReadonlyMap<string, Remark>, at: number): boolean {
  if (requested === undefined) return false;
  const positions = (node.positions ?? []).map(clonePosition);
  let changed = false;
  for (const input of requested) {
    const position = materializePosition(input, remarks, at);
    if (typeof position === "string") continue;
    changed = upsertPosition(positions, position) || changed;
  }
  if (changed) node.positions = positions;
  return changed;
}

function newNode(op: Omit<OpOf<"add">, "kind"> & { kind: Exclude<Kind, "補足"> }, id: string, parent: string, round: number, allowed: readonly string[], positions: readonly ProposalPosition[]): MapNode {
  const criteria = normalizedCriteria(op.kind, op.criteria ?? [], allowed);
  return {
    id, parent, kind: op.kind, text: op.text, evidence: opEvidence(op.evidence, op.positions),
    evidenceRound: round,
    ...(criteria.length ? { criteria } : {}),
    ...(op.digression ? { digression: true } : {}),
    ...(op.kind === "案" ? { planStatus: "検討中" as const } : {}),
    ...(op.kind === "案" && op.proposer ? { proposer: op.proposer } : {}),
    ...(op.kind === "案" && positions.length > 0 ? { positions: positions.map(clonePosition) } : {}),
    ...(op.kind === "TODO" ? { todoStatus: "未完了" as const } : {}),
    ...(op.kind === "TODO" && op.assignee ? { assignee: op.assignee } : {}),
    ...(op.kind === "TODO" && !op.assignee && op.assigneeSpeaker ? { assigneeSpeaker: op.assigneeSpeaker } : {}),
    ...(op.kind === "TODO" && op.due ? { due: op.due } : {}),
  };
}

function applyAdd(s: ApplyState, op: OpOf<"add">): Applied {
  const { map } = s;
  if (op.kind === "補足") return "差分更新では補足を追加できない";
  if (map.nodes[op.ref] || s.refs.has(op.ref)) return "仮 ID が既存の ID と重なる";
  const parentId = resolveId(s, op.parent);
  const err = parentError(map.nodes[parentId], op.kind) ?? evidenceError(s.known, opEvidence(op.evidence, op.positions))
    ?? positionRequestError(op.kind, op.positions, s.remarks) ?? digressionError(map, op.kind, parentId, op.digression);
  if (err) return err;
  const positions = positionsForAdd(op, s.remarks, s.at);
  if (typeof positions === "string") return positions;
  const id = `n${map.nextId++}`;
  map.nodes[id] = newNode({ ...op, kind: op.kind }, id, parentId, s.round, s.criteria, positions);
  map.order.push(id);
  s.refs.set(op.ref, id);
  reopenUp(map, id);
  s.changeOrder.push(id);
  touchUp(map, id, s.at);
  return null;
}

function assignmentOf(n: MapNode, op: OpOf<"update">): { changed: boolean; apply: () => void } {
  if (n.kind !== "TODO") return { changed: false, apply: () => {} };
  if (op.assignee) {
    const name = op.assignee;
    return {
      changed: name !== n.assignee || n.assigneeSpeaker !== undefined,
      apply: () => { n.assignee = name; delete n.assigneeSpeaker; },
    };
  }
  if (op.assigneeSpeaker && !n.assignee) {
    const speaker = op.assigneeSpeaker;
    return { changed: speaker !== n.assigneeSpeaker, apply: () => { n.assigneeSpeaker = speaker; } };
  }
  return { changed: false, apply: () => {} };
}

function updateCriteria(node: MapNode, requested: readonly string[] | undefined, allowed: readonly string[]): boolean {
  if (requested === undefined) return false;
  const criteria = normalizedCriteria(node.kind, requested, allowed);
  const changed = JSON.stringify(criteria) !== JSON.stringify(node.criteria ?? []);
  if (criteria.length) node.criteria = criteria; else delete node.criteria;
  return changed;
}

function updateFields(n: MapNode, op: OpOf<"update">, round: number, allowed: readonly string[], remarks: ReadonlyMap<string, Remark>, at: number) {
  const opEvidenceIds = opEvidence(op.evidence, op.positions);
  const evidenceAdded = opEvidenceIds.some((u) => !n.evidence.includes(u));
  const assigned = assignmentOf(n, op);
  const criteriaChanged = updateCriteria(n, op.criteria, allowed);
  const positionsChanged = updatePositions(n, op.positions, remarks, at);
  const todoStatusChanged = n.kind === "TODO" && op.todoStatus !== undefined && op.todoStatus !== n.todoStatus;
  const contentChanged = (!!op.text && op.text !== n.text)
    || (!!op.planStatus && op.planStatus !== n.planStatus)
    || todoStatusChanged
    || assigned.changed || criteriaChanged || positionsChanged;
  if (evidenceAdded) n.evidenceRound = round;
  if (op.text) n.text = op.text;
  if (op.planStatus) n.planStatus = op.planStatus;
  if (todoStatusChanged) n.todoStatus = op.todoStatus;
  assigned.apply();
  if (op.digression === true) n.digression = true;
  else if (op.digression === false) delete n.digression;
  for (const u of opEvidenceIds) if (!n.evidence.includes(u)) n.evidence.push(u);
  return { contentChanged, evidenceAdded };
}

function applyUpdate(s: ApplyState, op: OpOf<"update">): Applied {
  const n = target(s, op.node);
  if (!n) return "対象が無い";
  if (n.kind === "補足") return "差分更新では補足を更新できない";
  if (op.planStatus && n.kind !== "案") return "状態を持つのは案だけ";
  if (op.todoStatus && n.kind !== "TODO") return "完了状態を持つのは TODO だけ";
  const err = evidenceError(s.known, opEvidence(op.evidence, op.positions)) ?? positionRequestError(n.kind, op.positions, s.remarks)
    ?? digressionError(s.map, n.kind, n.parent, op.digression);
  if (err) return err;
  const { contentChanged, evidenceAdded } = updateFields(n, op, s.round, s.criteria, s.remarks, s.at);
  const digressionOnly = op.digression !== undefined && !contentChanged;
  if (!digressionOnly) {
    reopenUp(s.map, n.id);
    if (contentChanged || evidenceAdded) { s.changeOrder.push(n.id); touchUp(s.map, n.id, s.at); }
  }
  return null;
}

function applyMove(s: ApplyState, op: OpOf<"move">): Applied {
  const n = target(s, op.node);
  const parentId = resolveId(s, op.parent);
  if (!n) return "対象が無い";
  if (n.kind === "補足") return "差分更新では補足を移動できない";
  if (isDescendant(s.map, parentId, n.id)) return "自分の子孫の下へは移せない";
  const err = parentError(s.map.nodes[parentId], n.kind);
  if (err) return err;
  if (n.parent !== parentId) {
    s.changeOrder.push(n.id);
    touchUp(s.map, n.parent, s.at);
    n.parent = parentId;
    touchUp(s.map, n.id, s.at);
  }
  reopenUp(s.map, n.id);
  return null;
}

function combineError(map: MeetingMap, from: MapNode, into: MapNode): string | null {
  if (from.kind === "補足" || into.kind === "補足") return "差分更新では補足を統合できない";
  if (from.kind !== into.kind) return "統合は同じ種別どうしに限る";
  if (isDescendant(map, into.id, from.id)) return "子孫へは統合できない";
  if (isLeafKind(into.kind) && children(map, from.id).some((n) => n.kind !== "補足")) return `${into.kind} は子を持てない`;
  return null;
}

function mergedEvidenceRound(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return Math.max(a, b);
}

function mergedProposer(s: ApplyState, src: MapNode, dst: MapNode): string | undefined {
  const from = earliestRemark(src.evidence, s.remarks);
  const into = earliestRemark(dst.evidence, s.remarks);
  return from && into && from.start < into.start ? src.proposer : dst.proposer;
}

function combineChildren(map: MeetingMap, from: string, into: string): void {
  for (const child of children(map, from)) {
    if (child.kind === "補足") removeNode(map, child.id);
    else child.parent = into;
  }
}

function mergePositions(src: MapNode, dst: MapNode): void {
  if (src.positions === undefined || src.positions.length === 0) return;
  const positions = (dst.positions ?? []).map(clonePosition);
  let changed = false;
  for (const source of src.positions.map(clonePosition)) {
    const index = positionIndex(positions, source);
    if (index < 0) {
      positions.push(source);
      changed = true;
      continue;
    }
    const current = positions[index]!;
    if ((source.at ?? -Infinity) > (current.at ?? -Infinity)) {
      positions[index] = source;
      changed = true;
    }
  }
  if (changed) dst.positions = positions;
}

function applyCombine(s: ApplyState, op: OpOf<"combine">): Applied {
  const src = target(s, op.from), dst = target(s, op.into);
  if (!src || !dst || src.id === dst.id) return "対象が無い";
  const err = combineError(s.map, src, dst);
  if (err) return err;
  touchUp(s.map, src.parent, s.at);
  combineChildren(s.map, src.id, dst.id);
  if (dst.kind === "案") {
    const proposer = mergedProposer(s, src, dst);
    if (proposer === undefined) delete dst.proposer; else dst.proposer = proposer;
    mergePositions(src, dst);
  }
  for (const u of src.evidence) if (!dst.evidence.includes(u)) dst.evidence.push(u);
  const fromRound = src.evidenceRound;
  removeNode(s.map, src.id);
  s.combined.set(dst.id, [...(s.combined.get(dst.id) ?? []), ...(s.combined.get(src.id) ?? []), src.id]);
  s.combined.delete(src.id);
  s.changeOrder.push(dst.id);
  const merged = mergedEvidenceRound(fromRound, dst.evidenceRound);
  if (merged !== undefined) dst.evidenceRound = merged;
  touchUp(s.map, dst.id, s.at);
  reopenUp(s.map, dst.id);
  return null;
}

function applyDelete(s: ApplyState, op: OpOf<"delete">): Applied {
  const n = target(s, op.node);
  if (!n) return "対象が無い";
  const kids = children(s.map, n.id);
  if (kids.some((k) => k.kind !== "補足")) return "子を持つノードは削除できない";
  for (const k of kids) removeNode(s.map, k.id);
  touchUp(s.map, n.parent, s.at);
  removeNode(s.map, n.id);
  s.combined.delete(n.id);
  return null;
}

function closeError(s: ApplyState, n: MapNode): string | null {
  if (n.kind !== "議題" && n.kind !== "論点") return "閉じられるのは議題・論点だけ";
  if (n.talkStatus) return "すでに済み";
  const recentlyEvidenced = Object.values(s.map.nodes).some((m) => (m.evidenceRound ?? -Infinity) >= s.round - 1 && isDescendant(s.map, m.id, n.id));
  if (recentlyEvidenced) return "同じ応答か直前の差分更新で根拠が足されている";
  return null;
}

function applyClose(s: ApplyState, op: OpOf<"close">): Applied {
  const n = target(s, op.node);
  if (!n) return "対象が無い";
  const err = closeError(s, n);
  if (err) return err;
  n.talkStatus = "済み";
  return null;
}

function applyOp(s: ApplyState, op: Op): Applied {
  switch (op.op) {
    case "noop": return null;
    case "add": return applyAdd(s, op);
    case "update": return applyUpdate(s, op);
    case "move": return applyMove(s, op);
    case "combine": return applyCombine(s, op);
    case "delete": return applyDelete(s, op);
    case "close": return applyClose(s, op);
  }
}


export type AppliedOps = { map: MeetingMap; dropped: Dropped[]; changeOrder: string[]; refs: Record<string, string>; combined: ReadonlyMap<string, readonly string[]> };

export function applyOps(input: MeetingMap, ops: Op[], known: ReadonlySet<string>, stamp: { round: number; at: number }, remarks: ReadonlyMap<string, Remark>, criteria: readonly string[] = []): AppliedOps {
  const s: ApplyState = { map: cloneMap(input), refs: new Map(), known, round: stamp.round, at: stamp.at, changeOrder: [], remarks, combined: new Map(), criteria };
  const dropped: Dropped[] = [];
  for (const op of ops) {
    const reason = applyOp(s, op);
    if (reason) dropped.push({ op, reason });
    else removeNestedDigressions(s.map);
  }
  return { map: s.map, dropped, changeOrder: s.changeOrder, refs: Object.fromEntries(s.refs), combined: s.combined };
}
