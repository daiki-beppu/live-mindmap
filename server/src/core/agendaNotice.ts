import { Schema } from "effect";
import type { Agenda } from "./agenda.ts";
import type { MapNode, MeetingMap } from "./map.ts";

export const AGENDA_NOTICE_GRACE_SECONDS = 10 * 60;
export const AGENDA_NOTICE_INTERVAL = 5 * 60;

export const AgendaNoticeEvent = Schema.Struct({ type: Schema.Literal("agenda-notice"), agendaId: Schema.String, at: Schema.Finite, text: Schema.String });
export type AgendaNoticeEvent = typeof AgendaNoticeEvent.Type;

type Active = {
  readonly id: string;
  readonly index: number;
  readonly since: number;
  readonly notified: boolean;
};
export type AgendaNoticeState = {
  readonly active: Active | undefined;
  readonly lastAt: number | undefined;
};

export const createAgendaNoticeState = (agenda?: Agenda): AgendaNoticeState => ({
  active: agenda?.items.length ? { id: "n1", index: 1, since: 0, notified: false } : undefined,
  lastAt: undefined,
});

const agendaRows = (map: MeetingMap): readonly (MapNode & { readonly agendaIndex: number })[] =>
  map.order
    .map((id) => map.nodes[id])
    .filter((node): node is MapNode & { readonly agendaIndex: number } => node?.agendaIndex !== undefined)
    .sort((a, b) => a.agendaIndex - b.agendaIndex);

const nextOpen = (rows: readonly (MapNode & { readonly agendaIndex: number })[], index: number) =>
  rows.find((node) => node.agendaIndex > index && node.talkStatus === undefined);

const latestTouched = (rows: readonly (MapNode & { readonly agendaIndex: number })[]) =>
  rows
    .filter((row) => row.talkStatus === undefined && row.touchedAt !== undefined)
    .sort((a, b) => b.touchedAt! - a.touchedAt! || b.agendaIndex - a.agendaIndex)[0];

const activate = (node: MapNode & { readonly agendaIndex: number }, since: number): Active => ({ id: node.id, index: node.agendaIndex, since, notified: false });

export function observeAgendaNotice(state: AgendaNoticeState, map: MeetingMap, at: number): AgendaNoticeState {
  const rows = agendaRows(map);
  const openRows = rows.filter((row) => row.talkStatus === undefined);
  if (openRows.length === 0) return { ...state, active: undefined };
  const current = state.active;
  const currentNode = current === undefined ? undefined : map.nodes[current.id];
  const touched = latestTouched(rows);
  if (current !== undefined && currentNode !== undefined && currentNode.talkStatus === undefined) {
    if (touched !== undefined && touched.id !== current.id && touched.touchedAt! > current.since) {
      return { ...state, active: activate(touched, touched.touchedAt!) };
    }
    return { ...state, active: current };
  }
  const reopened = touched?.touchedAt === at ? touched : undefined;
  const next = reopened ?? (current === undefined ? openRows[0]! : nextOpen(rows, current.index));
  if (next === undefined) return { ...state, active: undefined };
  return { ...state, active: activate(next, next === reopened ? next.touchedAt! : at) };
}

export function nextAgendaNotice(state: AgendaNoticeState, map: MeetingMap, at: number): AgendaNoticeEvent | undefined {
  if (state.lastAt !== undefined && at - state.lastAt < AGENDA_NOTICE_INTERVAL) return;
  const active = state.active;
  if (active === undefined || active.notified) return;
  const node = map.nodes[active.id];
  const minutes = node?.plannedMinutes;
  if (node === undefined || minutes === undefined) return;
  if (at - active.since < minutes * 60 + AGENDA_NOTICE_GRACE_SECONDS) return;
  return {
    type: "agenda-notice",
    agendaId: active.id,
    at,
    text: `「${node.text}」が予定時間を超えています（超過10分）。次の議題へ進むか確認しませんか`,
  };
}

export function recordAgendaNotice(state: AgendaNoticeState, event: AgendaNoticeEvent): AgendaNoticeState {
  const active = state.active;
  if (active?.id !== event.agendaId) throw new Error(`議題の通知の対象がありません: ${event.agendaId}`);
  return { active: { ...active, notified: true }, lastAt: event.at };
}
