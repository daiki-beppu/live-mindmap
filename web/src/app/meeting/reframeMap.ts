import { KINDS, type Kind, type ReframeResult, type Snapshot, type SnapshotNode } from "../../../../server/src/core/index.ts";

type ReframeKind = Exclude<Kind, "補足">;

const prefixedKind = (text: string): { kind: ReframeKind | undefined; text: string } => {
  const match = text.match(/^\[(議題|論点|案|決定|課題|TODO|要点)\]\s*/);
  if (match === null) return { kind: undefined, text };
  const kind = KINDS.find((candidate) => candidate === match[1]);
  if (kind === undefined || kind === "補足") return { kind: undefined, text };
  return { kind, text: text.slice(match[0].length) };
};

export const reframeSnapshot = (result: ReframeResult): Snapshot => {
  const root: SnapshotNode = { id: "reframe-root", parent: null, kind: "会議", text: result.title, evidence: [] };
  const parents: Array<string | undefined> = [];
  const nodes = result.lines.map((line, index): SnapshotNode => {
    const id = `reframe-${index + 1}`;
    const parsed = prefixedKind(line.text);
    let parent = "reframe-root";
    for (let depth = line.indent - 1; depth >= 0; depth--) {
      const candidate = parents[depth];
      if (candidate !== undefined) {
        parent = candidate;
        break;
      }
    }
    parents[line.indent] = id;
    parents.length = line.indent + 1;
    return { id, parent, kind: parsed.kind ?? (line.indent === 0 ? "議題" : "要点"), text: parsed.text, evidence: [] };
  });
  return { nodes: [root, ...nodes], round: 0, changes: [], remarks: [] };
};
