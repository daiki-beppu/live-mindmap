import { childrenByParent, ROOT_ID, type SnapshotNode } from "./core/index.ts";

const nodeDetails = (node: SnapshotNode): string[] => [
  ...(node.proposer === undefined ? [] : [`出した人: ${node.proposer}`]),
  ...(node.assignee === undefined ? [] : [`担当: ${node.assignee}`]),
  ...(node.assigneeSpeaker === undefined ? [] : [`担当の話者: ${node.assigneeSpeaker}`]),
  ...(node.due === undefined ? [] : [`期限: ${node.due}`]),
  ...(node.criteria?.length ? [`判断軸: ${node.criteria.join("、")}`] : []),
  ...(node.talkStatus === undefined ? [] : [`状態: ${node.talkStatus}`]),
  ...(node.todoStatus === "完了" ? [`TODOの状態: ${node.todoStatus}`] : []),
  ...(node.digression === true ? ["脱線: はい"] : []),
  ...(node.kind === "補足" ? [`出どころ: ${node.origin}`] : []),
  ...(node.evidence.length === 0 ? [] : [`根拠: ${node.evidence.join("、")}`]),
];

const labelStatus = (node: SnapshotNode): string => {
  if (node.kind === "論点" && node.pointStatus !== undefined) return `（${node.pointStatus}）`;
  if (node.kind === "案" && node.planStatus !== undefined) return `（${node.planStatus}）`;
  return "";
};

const label = (node: SnapshotNode) => {
  const details = nodeDetails(node);
  return `- [${node.kind}${labelStatus(node)}] ${node.text}${details.length === 0 ? "" : `（${details.join(" / ")}）`}`;
};

export const mapPromptTreeLines = (nodes: readonly SnapshotNode[]): string[] => {
  const kids = childrenByParent(nodes);
  const lines: string[] = [];
  const visit = (node: SnapshotNode, depth: number) => {
    lines.push(`${"  ".repeat(depth)}${label(node)}`);
    for (const child of kids.get(node.id) ?? []) visit(child, depth + 1);
  };
  const root = nodes.find((node) => node.id === ROOT_ID);
  if (root !== undefined) {
    lines.push(`会議: ${root.text}`);
    for (const child of kids.get(ROOT_ID) ?? []) visit(child, 0);
  } else {
    for (const node of nodes) lines.push(label(node));
  }
  return lines;
};
