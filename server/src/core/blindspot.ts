import { Schema } from "effect";
import { ROOT_ID, type MapNode, type MeetingMap } from "./map.ts";
import { PERSPECTIVE_TEXT } from "./perspective.ts";

export const BLINDSPOT_LIMIT = 3;

export const BlindspotProposal = Schema.Struct({
  id: Schema.String,
  parent: Schema.String,
  key: Schema.String,
  text: Schema.String,
  createdAt: Schema.Finite,
});
export type BlindspotProposal = typeof BlindspotProposal.Type;

export const BlindspotProposalsEvent = Schema.Struct({
  type: Schema.Literal("blindspot-proposals"),
  at: Schema.Finite,
  proposals: Schema.mutable(Schema.Array(BlindspotProposal)),
});
export type BlindspotProposalsEvent = typeof BlindspotProposalsEvent.Type;

export const BlindspotRejectedEvent = Schema.Struct({
  type: Schema.Literal("blindspot-rejected"),
  id: Schema.String,
  key: Schema.String,
  text: Schema.String,
  at: Schema.Finite,
});
export type BlindspotRejectedEvent = typeof BlindspotRejectedEvent.Type;

export const BlindspotPromotedEvent = Schema.Struct({
  type: Schema.Literal("blindspot-promoted"),
  id: Schema.String,
  key: Schema.String,
  text: Schema.String,
  node: Schema.String,
  at: Schema.Finite,
});
export type BlindspotPromotedEvent = typeof BlindspotPromotedEvent.Type;

export class BlindspotProposalMissing extends Schema.TaggedError<BlindspotProposalMissing>()("BlindspotProposalMissing", {
  id: Schema.String,
}) {
  override get message(): string {
    return `AI提案がありません: ${this.id}`;
  }
}

type Dimension = {
  readonly key: string;
  readonly text: string;
  readonly keywords: readonly string[];
};

const DIMENSIONS: readonly Dimension[] = [
  { key: "withdrawal", text: PERSPECTIVE_TEXT.withdrawal, keywords: ["撤退", "中止", "停止条件", "やめる", "終了条件", "撤退基準"] },
  { key: "success", text: PERSPECTIVE_TEXT.success, keywords: ["成功指標", "KPI", "測り方", "効果測定", "達成条件", "成功条件", "うまくい"] },
  { key: "scope", text: PERSPECTIVE_TEXT.scope, keywords: ["対象範囲", "除外条件", "対象外", "範囲"] },
  { key: "risk", text: PERSPECTIVE_TEXT.risk, keywords: ["リスク", "失敗", "対策", "懸念", "心配", "障害"] },
  { key: "owner", text: PERSPECTIVE_TEXT.owner, keywords: ["運用", "担当", "判断者", "責任者", "持ち主", "オーナー"] },
  { key: "cost", text: PERSPECTIVE_TEXT.cost, keywords: ["費用", "料金", "予算", "コスト", "価格", "金額"] },
  { key: "timing", text: PERSPECTIVE_TEXT.timing, keywords: ["開始時期", "判断期限", "期限", "時期", "スケジュール", "いつ始"] },
];

const BUSINESS_PATTERN = /サービス|プロダクト|製品|料金|価格|導入|開始|公開|販売|事業|収益|顧客/i;
const BUSINESS_ORDER = ["withdrawal", "success", "scope", "risk", "owner", "cost", "timing"];
const GENERAL_ORDER = ["success", "timing", "cost", "scope", "risk", "owner", "withdrawal"];

export type BlindspotState = {
  readonly active: ReadonlyMap<string, BlindspotProposal>;
  readonly rejectedKeys: ReadonlySet<string>;
  readonly promotedKeys: ReadonlySet<string>;
  readonly nextId: number;
  readonly generatedRound: number | undefined;
};

export const createBlindspotState = (): BlindspotState => ({
  active: new Map(),
  rejectedKeys: new Set(),
  promotedKeys: new Set(),
  nextId: 1,
  generatedRound: undefined,
});

const copyState = (state: BlindspotState): {
  active: Map<string, BlindspotProposal>;
  rejectedKeys: Set<string>;
  promotedKeys: Set<string>;
  nextId: number;
  generatedRound: number | undefined;
} => ({
  active: new Map(state.active),
  rejectedKeys: new Set(state.rejectedKeys),
  promotedKeys: new Set(state.promotedKeys),
  nextId: state.nextId,
  generatedRound: state.generatedRound,
});

export function recordBlindspotProposals(state: BlindspotState, event: BlindspotProposalsEvent): BlindspotState {
  const next = copyState(state);
  for (const proposal of event.proposals) {
    next.active.set(proposal.id, proposal);
    const serial = /^bp(\d+)$/.exec(proposal.id)?.[1];
    if (serial !== undefined) next.nextId = Math.max(next.nextId, Number(serial) + 1);
  }
  next.generatedRound = state.generatedRound;
  return next;
}

export function recordBlindspotRejected(state: BlindspotState, event: BlindspotRejectedEvent): BlindspotState {
  const next = copyState(state);
  next.active.delete(event.id);
  next.rejectedKeys.add(event.key);
  return next;
}

export function recordBlindspotPromoted(state: BlindspotState, event: BlindspotPromotedEvent): BlindspotState {
  const next = copyState(state);
  next.active.delete(event.id);
  next.promotedKeys.add(event.key);
  return next;
}

export function rejectBlindspot(state: BlindspotState, id: string, at: number): { readonly state: BlindspotState; readonly event: BlindspotRejectedEvent } | undefined {
  const proposal = state.active.get(id);
  if (proposal === undefined) return undefined;
  const event: BlindspotRejectedEvent = { type: "blindspot-rejected", id, key: proposal.key, text: proposal.text, at };
  return { state: recordBlindspotRejected(state, event), event };
}

const includesKeyword = (text: string, dimension: Dimension): boolean =>
  dimension.keywords.some((keyword) => text.toLowerCase().includes(keyword.toLowerCase()));

const matchingDimensions = (text: string): readonly Dimension[] =>
  DIMENSIONS.filter((dimension) => includesKeyword(text, dimension));

const coverageText = (node: MapNode, map: MeetingMap): string => {
  if (node.kind !== "決定" || node.parent === null) return node.text;
  const parent = map.nodes[node.parent];
  if (parent?.kind !== "論点") return node.text;
  // 事前論点には根拠がなくても、直下の決定がその問いへの答えになる。
  // 複数観点を含む論点名をそのまま足すと、一部だけの決定で別観点まで消える。
  return matchingDimensions(parent.text).length === 1 ? `${parent.text}\n${node.text}` : node.text;
};

const addKeywordCoverage = (node: MapNode, map: MeetingMap, covered: Map<string, string>): void => {
  const text = coverageText(node, map);
  for (const dimension of DIMENSIONS) {
    if (!covered.has(dimension.key) && includesKeyword(text, dimension)) covered.set(dimension.key, node.id);
  }
};

const addSemanticCoverage = (node: MapNode, covered: Map<string, string>): void => {
  for (const key of node.perspectives ?? []) {
    if (!covered.has(key)) covered.set(key, node.id);
  }
};

const coverage = (map: MeetingMap): ReadonlyMap<string, string> => {
  const covered = new Map<string, string>();
  for (const id of map.order) {
    const node = map.nodes[id]!;
    if (node.id === ROOT_ID || node.kind === "補足" || node.evidence.length === 0) continue;
    if (node.perspectives === undefined) addKeywordCoverage(node, map, covered);
    else addSemanticCoverage(node, covered);
  }
  return covered;
};

const rankedDimensions = (map: MeetingMap, criteria: readonly string[]): readonly Dimension[] => {
  const rootText = map.nodes[ROOT_ID]?.text ?? "";
  const purpose = map.nodes[ROOT_ID]?.purpose ?? "";
  const agenda = map.order.map((id) => map.nodes[id]!).filter((node) => node.agendaIndex !== undefined).map((node) => node.text);
  const order = BUSINESS_PATTERN.test([rootText, purpose, ...agenda].join("\n")) ? BUSINESS_ORDER : GENERAL_ORDER;
  const criteriaText = criteria.join("\n");
  return [...DIMENSIONS].sort((a, b) => {
    const aCriteria = includesKeyword(criteriaText, a) ? 0 : 1;
    const bCriteria = includesKeyword(criteriaText, b) ? 0 : 1;
    return aCriteria - bCriteria || order.indexOf(a.key) - order.indexOf(b.key);
  });
};

export type BlindspotObservation = {
  readonly state: BlindspotState;
  readonly events: readonly (BlindspotProposalsEvent | BlindspotPromotedEvent)[];
};

export function observeBlindspots(state: BlindspotState, map: MeetingMap, round: number, at: number, criteria: readonly string[] = []): BlindspotObservation {
  const covered = coverage(map);
  let current: BlindspotState = state;
  const events: (BlindspotProposalsEvent | BlindspotPromotedEvent)[] = [];

  for (const proposal of state.active.values()) {
    const node = covered.get(proposal.key);
    if (node === undefined) continue;
    const event: BlindspotPromotedEvent = { type: "blindspot-promoted", id: proposal.id, key: proposal.key, text: proposal.text, node, at };
    current = recordBlindspotPromoted(current, event);
    events.push(event);
  }

  if (map.nodes[ROOT_ID]?.purpose === undefined || current.generatedRound === round) return { state: current, events };
  const unavailable = new Set([...current.rejectedKeys, ...current.promotedKeys, ...[...current.active.values()].map((proposal) => proposal.key)]);
  const missing = rankedDimensions(map, criteria).filter((dimension) => !unavailable.has(dimension.key) && !covered.has(dimension.key));
  const count = Math.min(BLINDSPOT_LIMIT - current.active.size, missing.length);
  if (count <= 0) return { state: current, events };

  const mutable = copyState(current);
  const proposals: BlindspotProposal[] = [];
  for (const dimension of missing.slice(0, count)) {
    const proposal: BlindspotProposal = {
      id: `bp${mutable.nextId++}`,
      parent: ROOT_ID,
      key: dimension.key,
      text: dimension.text,
      createdAt: at,
    };
    mutable.active.set(proposal.id, proposal);
    proposals.push(proposal);
  }
  mutable.generatedRound = round;
  const event: BlindspotProposalsEvent = { type: "blindspot-proposals", at, proposals };
  events.push(event);
  return { state: mutable, events };
}

export type AnyBlindspotEvent = BlindspotProposalsEvent | BlindspotRejectedEvent | BlindspotPromotedEvent;

export const isBlindspotEvent = (event: unknown): event is AnyBlindspotEvent =>
  typeof event === "object" && event !== null && "type" in event && (
    event.type === BlindspotProposalsEvent.fields.type.literal
    || event.type === BlindspotRejectedEvent.fields.type.literal
    || event.type === BlindspotPromotedEvent.fields.type.literal
  );
