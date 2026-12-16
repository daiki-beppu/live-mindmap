import { topicOf, type MeetingMap, type Snapshot, type SpeakerNames } from "../../server/src/core/index.ts";
import { combinedTarget } from "./relocation.ts";
import { timelineEvidenceIds, timelineEvidenceOf, timelineSectionsFromEntries, type TimelineEntry, type TimelineSection } from "../../server/src/core/reviewTimeline.ts";

const parentAware = (snapshot: Snapshot): boolean =>
  snapshot.changes.every((change) => (change.change !== "追加" && change.change !== "移動") || change.parent !== undefined);

type Change = Snapshot["changes"][number];
type Parents = Map<string, string>;
type Kinds = Map<string, Change["kind"]>;

const roundBatches = (changes: readonly Change[]): Change[][] => {
  const batches: Change[][] = [];
  for (const change of changes) {
    const current = batches.at(-1);
    if (current?.[0]?.round === change.round) current.push(change);
    else batches.push([change]);
  }
  return batches;
};

const reparentCombined = (parents: Parents, batch: readonly Change[]): void => {
  for (const change of batch) {
    if (change.change !== "統合") continue;
    for (const from of change.from) {
      for (const [child, parent] of parents) {
        if (parent === from) parents.set(child, change.node);
      }
      parents.delete(from);
    }
  }
};

const rememberBatch = (parents: Parents, kinds: Kinds, batch: readonly Change[]): void => {
  for (const change of batch) {
    kinds.set(change.node, change.kind);
    if (change.parent !== undefined) parents.set(change.node, change.parent);
  }
};

const decisionChildrenOf = (parents: Parents, kinds: Kinds): ReadonlyMap<string, readonly string[]> => {
  const children = new Map<string, string[]>();
  for (const [child, parent] of parents) {
    if (kinds.get(child) !== "決定") continue;
    children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  return children;
};

const topicAt = (map: MeetingMap, parents: Parents, kinds: Kinds, id: string): string | undefined => {
  const seen = new Set<string>();
  for (let cur: string | undefined = id; cur !== undefined && !seen.has(cur);) {
    seen.add(cur);
    const node: MeetingMap["nodes"][string] | undefined = map.nodes[cur];
    const kind = node?.kind ?? kinds.get(cur);
    if (kind === undefined) return undefined;
    if (kind === "議題") return cur;
    const parent: string | null | undefined = parents.get(cur) ?? node?.parent;
    cur = parent ?? undefined;
  }
  return undefined;
};

type HistoricalState = {
  readonly topics: ReadonlyArray<string | undefined>;
  readonly decisionChildren: ReadonlyMap<number, ReadonlyMap<string, readonly string[]>>;
};

const historicalState = (snapshot: Snapshot, map: MeetingMap): HistoricalState => {
  const parents: Parents = new Map();
  const kinds: Kinds = new Map();
  const topics: Array<string | undefined> = [];
  const decisionChildren = new Map<number, ReadonlyMap<string, readonly string[]>>();
  let index = 0;
  for (const batch of roundBatches(snapshot.changes)) {
    reparentCombined(parents, batch);
    rememberBatch(parents, kinds, batch);
    if (batch[0] !== undefined) decisionChildren.set(batch[0].round, decisionChildrenOf(parents, kinds));
    for (const change of batch) {
      topics[index] = topicAt(map, parents, kinds, change.node);
      index++;
    }
  }
  return { topics, decisionChildren };
};

const evidenceIdsAt = (changes: readonly Change[], map: MeetingMap, change: Change, decisionChildren: HistoricalState["decisionChildren"] | undefined): readonly string[] => {
  if (change.change !== "決定済み化" || decisionChildren === undefined) return timelineEvidenceIds(map, change);
  const children = decisionChildren.get(change.round)?.get(change.node);
  if (children === undefined || children.length === 0) return timelineEvidenceIds(map, change);
  const direct = map.nodes[change.node]?.evidence ?? [];
  const evidenceOfDecision = (id: string): readonly string[] => {
    const target = map.nodes[id] === undefined ? combinedTarget(changes, id) : undefined;
    return (target === undefined ? map.nodes[id] : map.nodes[target])?.evidence ?? [];
  };
  const decided = children.flatMap(evidenceOfDecision);
  return [...new Set([...direct, ...decided])];
};

const buildSections = (snapshot: Snapshot, speakerNames: SpeakerNames): readonly TimelineSection[] => {
  const remarksById = new Map(snapshot.remarks.map((remark) => [remark.id, remark]));
  const map: MeetingMap = { nodes: Object.fromEntries(snapshot.nodes.map((node) => [node.id, node])), order: snapshot.nodes.map((node) => node.id), nextId: 0 };
  const duration = Math.max(0, ...snapshot.remarks.map((remark) => remark.end), ...snapshot.changes.map((change) => change.at), snapshot.now ?? 0);
  const entries: TimelineEntry[] = [];
  let currentTopic: string | undefined;
  const hasParents = parentAware(snapshot);
  const historical = hasParents ? historicalState(snapshot, map) : undefined;
  const explicitTopics = historical?.topics ?? [];
  const changeTexts = new Map(snapshot.changes.map((change) => [change.node, change.text]));
  const lastMove = new Map<string, number>();
  snapshot.changes.forEach((change, index) => {
    if (change.change === "移動") lastMove.set(change.node, index);
  });
  const lastMoveOfSelfOrAncestor = (id: string): number | undefined => {
    let found: number | undefined;
    for (let cur = map.nodes[id]; cur; cur = cur.parent ? map.nodes[cur.parent] : undefined) {
      const moved = lastMove.get(cur.id);
      if (moved !== undefined) found = Math.max(found ?? moved, moved);
    }
    return found;
  };

  snapshot.changes.forEach((change, index) => {
    if (change.kind === "会議") return;
    const explicitTopic = hasParents ? explicitTopics[index] : topicOf(map, change.node);
    const moved = lastMoveOfSelfOrAncestor(change.node);
    // parent を持たない古い snapshot では、最後の移動より前に最終 parent を使わず、それまで話していた議題に残す。
    if (explicitTopic !== undefined && (hasParents || moved === undefined || index >= moved)) currentTopic = explicitTopic;
    const evidence = timelineEvidenceOf(evidenceIdsAt(snapshot.changes, map, change, historical?.decisionChildren), remarksById, speakerNames, change.at);
    const topicName = currentTopic === undefined ? undefined : (map.nodes[currentTopic]?.text ?? changeTexts.get(currentTopic));
    const at = Math.max(entries.at(-1)?.at ?? change.at, change.at);
    entries.push({ ...change, at, key: `${change.round}-${change.node}-${change.change}-${index}`, topic: currentTopic, topicName, evidence });
  });
  return timelineSectionsFromEntries(entries, duration);
};

const cache = new WeakMap<Snapshot, WeakMap<SpeakerNames, readonly TimelineSection[]>>();

export function liveTimelineSections(snapshot: Snapshot, speakerNames: SpeakerNames): readonly TimelineSection[] {
  let byNames = cache.get(snapshot);
  if (byNames === undefined) {
    byNames = new WeakMap();
    cache.set(snapshot, byNames);
  }
  const cached = byNames.get(speakerNames);
  if (cached !== undefined) return cached;
  const sections = buildSections(snapshot, speakerNames);
  byNames.set(speakerNames, sections);
  return sections;
}
