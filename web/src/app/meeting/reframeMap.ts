import { KINDS, type Kind, type ReframeLine, type ReframeResult, type Snapshot, type SnapshotNode } from "../../../../server/src/core/index.ts";

type ReframeKind = Exclude<Kind, "補足">;
type PersonFields = {
  proposer?: string;
  assignee?: string;
  assigneeSpeaker?: string;
  due?: string;
};

const prefixedKind = (text: string): { kind: ReframeKind | undefined; text: string } => {
  const match = text.match(/^\[(議題|論点|案|決定|課題|TODO|要点)(?:（(?:検討中|却下)）)?\]\s*/);
  if (match === null) return { kind: undefined, text };
  const kind = KINDS.find((candidate) => candidate === match[1]);
  if (kind === undefined || kind === "補足") return { kind: undefined, text };
  return { kind, text: text.slice(match[0].length) };
};

const speakerLabelLike = (value: string): boolean => /^(自分|相手(?:\s+[A-Z]+)?)$/.test(value);

const addPersonDetail = (fields: PersonFields, key: string, value: string): void => {
  if (value === "") return;
  if (key === "出した人") fields.proposer = value;
  if (key === "担当の話者") fields.assigneeSpeaker = value;
  if (key === "担当") {
    if (speakerLabelLike(value)) fields.assigneeSpeaker = value;
    else fields.assignee = value;
  }
  if (key === "期限") fields.due = value;
};

const personDetails = (text: string): { text: string; fields: PersonFields } => {
  const match = /^(.*?)（([^（）]*)）$/.exec(text);
  if (match === null) return { text, fields: {} };
  const fields: PersonFields = {};
  const rest: string[] = [];
  let found = false;
  for (const raw of match[2]!.split(/\s*[\/／]\s*(?=(?:出した人|担当の話者|担当|期限|判断軸|状態|TODOの状態|脱線|出どころ|根拠)\s*[:：])/)) {
    const part = raw.trim();
    const item = /^([^:：]+)\s*[:：]\s*(.*)$/.exec(part);
    const key = item?.[1]?.trim();
    const value = item?.[2]?.trim();
    if (item === null || key === undefined || value === undefined || !["出した人", "担当の話者", "担当", "期限"].includes(key)) {
      rest.push(part);
      continue;
    }
    addPersonDetail(fields, key, value);
    found = true;
  }
  if (!found) return { text, fields: {} };
  const body = match[1]!.trimEnd();
  return { text: rest.length === 0 ? body : `${body}（${rest.join(" / ")}）`, fields };
};

const todoPeopleOf = (line: ReframeLine, legacy: PersonFields): PersonFields => {
  const assignee = line.assignee ?? legacy.assignee;
  const labelAssignee = assignee !== undefined && speakerLabelLike(assignee) ? assignee : undefined;
  const directAssignee = assignee !== undefined && !speakerLabelLike(assignee) ? assignee : undefined;
  const assigneeSpeaker = line.assigneeSpeaker ?? legacy.assigneeSpeaker ?? labelAssignee;
  const due = line.due ?? legacy.due;
  return {
    ...(directAssignee === undefined ? {} : { assignee: directAssignee }),
    ...(assigneeSpeaker === undefined ? {} : { assigneeSpeaker }),
    ...(due === undefined ? {} : { due }),
  };
};

const proposalPeopleOf = (line: ReframeLine, legacy: PersonFields): PersonFields => {
  const proposer = line.proposer ?? legacy.proposer;
  return proposer === undefined ? {} : { proposer };
};

const parsedLine = (line: ReframeLine): { kind: ReframeKind | undefined; text: string; people: PersonFields } => {
  const prefixed = prefixedKind(line.text);
  const details = personDetails(prefixed.text);
  const todo = todoPeopleOf(line, details.fields);
  const hasTodo = todo.assignee !== undefined || todo.assigneeSpeaker !== undefined || todo.due !== undefined;
  const hasProposer = (line.proposer ?? details.fields.proposer) !== undefined;
  // 種別の接頭辞は任意。人の欄から一意に決まる場合だけ補う。
  const inferred = hasTodo === hasProposer ? undefined : hasTodo ? "TODO" : "案";
  const kind = prefixed.kind ?? inferred;
  if (kind !== "案" && kind !== "TODO") return { ...prefixed, people: {} };
  return { kind, text: details.text, people: kind === "TODO" ? todo : proposalPeopleOf(line, details.fields) };
};

export const reframeSnapshot = (result: ReframeResult): Snapshot => {
  const root: SnapshotNode = { id: "reframe-root", parent: null, kind: "会議", text: result.title, evidence: [] };
  const parents: Array<string | undefined> = [];
  const nodes = result.lines.map((line, index): SnapshotNode => {
    const id = `reframe-${index + 1}`;
    const parsed = parsedLine(line);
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
    return { id, parent, kind: parsed.kind ?? (line.indent === 0 ? "議題" : "要点"), text: parsed.text, evidence: [], ...parsed.people };
  });
  return { nodes: [root, ...nodes], round: 0, changes: [], remarks: [] };
};
