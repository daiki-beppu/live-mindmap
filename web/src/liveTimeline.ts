import { topicOf, type MeetingMap, type Snapshot, type SpeakerNames } from "../../server/src/core/index.ts";
import { timelineEvidenceSpeaker, timelineSectionsFromEntries, type TimelineEntry, type TimelineEvidence, type TimelineSection } from "./reviewTimeline.ts";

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
    }
  }
};

const rememberBatch = (parents: Parents, kinds: Kinds, batch: readonly Change[]): void => {
  for (const change of batch) {
    kinds.set(change.node, change.kind);
    if (change.parent !== undefined) parents.set(change.node, change.parent);
  }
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

const historicalTopics = (snapshot: Snapshot, map: MeetingMap): ReadonlyArray<string | undefined> => {
  const parents: Parents = new Map();
  const kinds: Kinds = new Map();
  const topics: Array<string | undefined> = [];
  let index = 0;
  for (const batch of roundBatches(snapshot.changes)) {
    reparentCombined(parents, batch);
    rememberBatch(parents, kinds, batch);
    for (const change of batch) {
      topics[index] = topicAt(map, parents, kinds, change.node);
      index++;
    }
  }
  return topics;
};

const buildSections = (snapshot: Snapshot, speakerNames: SpeakerNames): readonly TimelineSection[] => {
  const remarksById = new Map(snapshot.remarks.map((remark) => [remark.id, remark]));
  const map: MeetingMap = { nodes: Object.fromEntries(snapshot.nodes.map((node) => [node.id, node])), order: snapshot.nodes.map((node) => node.id), nextId: 0 };
  const duration = Math.max(0, ...snapshot.remarks.map((remark) => remark.end), ...snapshot.changes.map((change) => change.at), snapshot.now ?? 0);
  const entries: TimelineEntry[] = [];
  let currentTopic: string | undefined;
  const hasParents = parentAware(snapshot);
  const explicitTopics = hasParents ? historicalTopics(snapshot, map) : [];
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
    const node = map.nodes[change.node];
    const evidence = (node?.evidence ?? []).flatMap((id): TimelineEvidence[] => {
      const remark = remarksById.get(id);
      return remark === undefined || remark.end > change.at
        ? []
        : [{ id, start: remark.start, end: remark.end, track: remark.track, speaker: timelineEvidenceSpeaker(remark, speakerNames), text: remark.text }];
    });
    const topicName = currentTopic === undefined ? undefined : (map.nodes[currentTopic]?.text ?? changeTexts.get(currentTopic));
    entries.push({ ...change, key: `${change.round}-${change.node}-${change.change}-${index}`, topic: currentTopic, topicName, evidence });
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
