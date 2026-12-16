import { formatAgendaTitle } from "./agenda.ts";
import type { ExportNode, JsonExport } from "./export.ts";

export type AgendaExportResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string };

const oneLine = (text: string) => text.replaceAll(/\s+/g, " ").trim();

type Row = {
  readonly text: string;
  readonly plannedMinutes?: number;
  readonly points: readonly string[];
};

const undecided = (node: ExportNode): boolean =>
  node.pointStatus === undefined ? !node.children.some((child) => child.kind === "決定") : node.pointStatus === "未決";

const openPoints = (node: ExportNode): readonly string[] =>
  node.children.flatMap((child): readonly string[] => {
    if (child.kind === "議題") return [];
    const own = child.kind === "論点" && undecided(child) ? [oneLine(child.text)] : [];
    return [...own, ...openPoints(child)].filter((text) => text !== "");
  });

const collectRows = (node: ExportNode, rows: Row[]): void => {
  for (const child of node.children) {
    if (child.kind !== "議題" || child.digression === true) continue;
    const text = oneLine(child.text);
    if (text !== "") {
      rows.push({
        text,
        ...(child.plannedMinutes === undefined ? {} : { plannedMinutes: child.plannedMinutes }),
        points: openPoints(child),
      });
    }
    collectRows(child, rows);
  }
};

export function agendaTextFromExport(exp: JsonExport): AgendaExportResult {
  const purpose = oneLine(exp.root.purpose ?? exp.root.text);
  if (purpose === "") return { ok: false, reason: "会議の目的が空です" };
  const rows: Row[] = [];
  collectRows(exp.root, rows);
  if (rows.length === 0) return { ok: false, reason: "マップに議題がありません" };
  return {
    ok: true,
    text: [
      `目的: ${purpose}`,
      ...rows.flatMap((row) => [
        `${formatAgendaTitle(row.text)}${row.plannedMinutes === undefined ? "" : ` (${row.plannedMinutes}分)`}`,
        ...row.points.map((point) => `  - 論点: ${point}`),
      ]),
      "",
    ].join("\n"),
  };
}
