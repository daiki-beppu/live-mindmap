import { Schema } from "effect";
import { emptyMap, type MeetingMap } from "./map.ts";

export type AgendaItem = {
  readonly text: string;
  readonly plannedMinutes?: number;
  readonly points?: readonly string[];
};
export type Agenda = {
  readonly purpose: string;
  readonly items: readonly AgendaItem[];
};

export const AgendaItem = Schema.Struct({
  text: Schema.NonEmptyString,
  plannedMinutes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  points: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});
export const Agenda = Schema.Struct({
  purpose: Schema.NonEmptyString,
  items: Schema.Array(AgendaItem).check(Schema.isMinLength(1)),
});

export type AgendaParseResult =
  | { readonly ok: true; readonly agenda: Agenda }
  | { readonly ok: false; readonly reason: string };

const PURPOSE = /^目的\s*[:：]\s*(.+?)\s*$/;
const ORDER_PREFIX = /^(?:\d+\s*[.．、)]|[-*•])(?:\s+|$)/;
const PLANNED_MINUTES = /[（(]\s*(-?\d+(?:\.\d+)?)\s*分\s*[)）]\s*$/;
const POINT_PREFIX = /^論点\s*[:：]\s*(.*)$/;
const QUOTED_TITLE = /^議題:「(.+)」$/;

// 議題名そのものが入力書式と重なる場合だけ囲む。
export const formatAgendaTitle = (text: string): string =>
  ORDER_PREFIX.test(text) || POINT_PREFIX.test(text) || PLANNED_MINUTES.test(text) || QUOTED_TITLE.test(text)
    ? `議題:「${text}」`
    : text;

export function parseAgendaText(input: string): AgendaParseResult {
  const lines = input.split(/\r?\n/).map((line, index) => ({ text: line.trim(), line: index + 1 })).filter(({ text }) => text !== "");
  const purpose = lines[0]?.text.match(PURPOSE)?.[1]?.trim();
  if (purpose === undefined || purpose === "") return { ok: false, reason: "1 行目は `目的: <会議の目的>` の形にしてください" };
  const rows = lines.slice(1);
  if (rows.length === 0) return { ok: false, reason: "目的の後に 1 行以上の議題を書いてください" };
  const items: AgendaItem[] = [];
  for (const { text, line } of rows) {
    const point = text.replace(ORDER_PREFIX, "").trim().match(POINT_PREFIX)?.[1]?.trim();
    if (point !== undefined) {
      if (point === "") return { ok: false, reason: `${line} 行目の論点が空です` };
      const item = items.at(-1);
      if (item === undefined) return { ok: false, reason: `${line} 行目の論点の前に議題を書いてください` };
      items[items.length - 1] = { ...item, points: [...item.points ?? [], point] };
      continue;
    }
    const item = parseAgendaItem(text, line);
    if (!item.ok) return item;
    items.push(item.item);
  }
  return { ok: true, agenda: { purpose, items } };
}

const parseAgendaItem = (row: string, line: number): { readonly ok: true; readonly item: AgendaItem } | { readonly ok: false; readonly reason: string } => {
  const withoutPrefix = row.replace(ORDER_PREFIX, "").trim();
  const planned = withoutPrefix.match(PLANNED_MINUTES);
  const title = (planned ? withoutPrefix.slice(0, planned.index).trim() : withoutPrefix).trim();
  const text = title.match(QUOTED_TITLE)?.[1] ?? title;
  if (text === "") return { ok: false, reason: `${line} 行目の議題名が空です` };
  const minutes = planned === null ? undefined : Number(planned[1]);
  if (minutes !== undefined && (!Number.isSafeInteger(minutes) || minutes <= 0)) return { ok: false, reason: `${line} 行目の予定時間は 1 分以上の整数にしてください` };
  return { ok: true, item: { text, ...(minutes === undefined ? {} : { plannedMinutes: minutes }) } };
};

export function mapWithAgenda(title: string, agenda?: Agenda): MeetingMap {
  const map = emptyMap(title);
  if (agenda === undefined) return map;
  map.nodes.root!.purpose = agenda.purpose;
  agenda.items.forEach((item, index) => {
    const id = `n${map.nextId++}`;
    map.nodes[id] = {
      id,
      parent: "root",
      kind: "議題",
      text: item.text,
      evidence: [],
      agendaIndex: index + 1,
      ...(item.plannedMinutes === undefined ? {} : { plannedMinutes: item.plannedMinutes }),
    };
    map.order.push(id);
    for (const point of item.points ?? []) {
      const pointId = `n${map.nextId++}`;
      map.nodes[pointId] = {
        id: pointId,
        parent: id,
        kind: "論点",
        text: point,
        evidence: [],
      };
      map.order.push(pointId);
    }
  });
  return map;
}
