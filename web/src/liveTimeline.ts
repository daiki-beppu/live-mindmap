import { topicOf, type MeetingMap, type Snapshot, type SpeakerNames } from "../../server/src/core/index.ts";
import { timelineEvidenceSpeaker, timelineSectionsFromEntries, type TimelineEntry, type TimelineEvidence, type TimelineSection } from "./reviewTimeline.ts";

const buildSections = (snapshot: Snapshot, speakerNames: SpeakerNames): readonly TimelineSection[] => {
  const remarksById = new Map(snapshot.remarks.map((remark) => [remark.id, remark]));
  const map: MeetingMap = { nodes: Object.fromEntries(snapshot.nodes.map((node) => [node.id, node])), order: snapshot.nodes.map((node) => node.id), nextId: 0 };
  const duration = Math.max(0, ...snapshot.remarks.map((remark) => remark.end), ...snapshot.changes.map((change) => change.at), snapshot.now ?? 0);
  const entries: TimelineEntry[] = [];
  let currentTopic: string | undefined;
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
    const explicitTopic = topicOf(map, change.node);
    const moved = lastMoveOfSelfOrAncestor(change.node);
    // live の snapshot には時点ごとの parent がない。最後の移動より前では最終 parent を使わず、それまで話していた議題に残す。
    if (explicitTopic !== undefined && (moved === undefined || index >= moved)) currentTopic = explicitTopic;
    const node = map.nodes[change.node];
    const evidence = (node?.evidence ?? []).flatMap((id): TimelineEvidence[] => {
      const remark = remarksById.get(id);
      return remark === undefined || remark.end > change.at
        ? []
        : [{ id, start: remark.start, end: remark.end, track: remark.track, speaker: timelineEvidenceSpeaker(remark, speakerNames), text: remark.text }];
    });
    const topicName = currentTopic === undefined ? undefined : map.nodes[currentTopic]?.text;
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
