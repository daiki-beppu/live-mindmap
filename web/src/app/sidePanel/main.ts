import { Option } from "effect";
import type { View } from "effect/ui";
import { Collapsible, Input } from "effect/ui/kit";
import type { Html } from "effect/ui/html";
import { formatClock } from "../../changes.ts";
import { evidenceOf, type Evidence } from "../../evidence.ts";
import { speakerName, speakerOf, todoAssignee, type ProposalPosition, type ReframeResult, type Remark, type SnapshotNode } from "../../../../server/src/core/index.ts";
import type { MapSurfaceModel } from "../mapSurface/main.ts";
import { MapSurfaceMessage } from "../mapSurface/message.ts";

export type ReframePanelState = {
  readonly draft: string;
  readonly instruction: Option.Option<string>;
  readonly running: boolean;
  readonly voice: boolean;
  readonly result: Option.Option<ReframeResult>;
  readonly error: Option.Option<string>;
};

export type ReframePanelInput<Msg> = {
  readonly model: ReframePanelState;
  readonly room?: boolean;
  readonly onDraft: (draft: string) => Msg;
  readonly onSubmit: Msg;
  readonly onClose: Msg;
};

function reframePanel<Msg>(h: Html.H<Msg>, input: ReframePanelInput<Msg>): View.Content<Msg> {
  const { model } = input;
  const result = Option.getOrNull(model.result);
  const error = Option.getOrNull(model.error);
  const instruction = Option.getOrNull(model.instruction);
  return h.section
    .class("reframe")
    .attr("aria-labelledby", "reframe-heading")
    .children(
      h.h2.id("reframe-heading").children("観点でまとめ直す"),
      h.form
        .class("reframe__form")
        .on("submit", input.onSubmit, { preventDefault: true })
        .children(
          Input(h, {
            props: { value: model.draft },
            onUpdate: ({ value }) => input.onDraft(value),
          })
            .class("reframe__input")
            .attr("aria-label", "まとめ直す観点")
            .attr("maxlength", "500")
            .attr("placeholder", "例: 派ごとに、利点と欠点を並べて"),
          h.button.attr("type", "submit").class("reframe__submit").children(model.running ? "作成中" : "作成"),
        ),
      model.voice ? h.p.class("reframe__status").attr("role", "status").children("声の指示を聞いています") : null,
      model.running ? h.p.class("reframe__status").attr("role", "status").children("まとめ直しています") : null,
      error === null ? null : h.p.class("reframe__error").attr("role", "alert").children(error),
      instruction === null ? null : h.p.class("reframe__instruction").children(`観点: ${instruction}`),
      result === null
        ? h.p.class("reframe__empty").children("観点を入れると、元のマップを変えずに別の見え方を作ります。" + (input.room ? "" : "R を押している間は声でも指示できます"))
        : h.div.class("reframe__result").children(
            h.h3.class("reframe__title").children(result.title),
            h.p.class("reframe__point").children("作成時点のマップを中央に表示しています"),
            h.button.attr("type", "button").class("reframe__close").on("click", input.onClose).children("元のマップに戻る"),
          ),
    );
}

function evidenceBody<Msg>(h: Html.H<Msg>, { node, remarks }: Evidence): View.Children<Msg, never> {
  const status = node.kind === "論点" ? node.pointStatus : node.kind === "案" ? node.planStatus : node.kind === "TODO" ? node.todoStatus : undefined;
  return [
    h.p.class("evidence__meta").children(h.span.class("evidence__kind").children(node.kind), status ? h.span.class("evidence__status").children(status) : null),
    h.p.class("evidence__text").children(node.text),
    remarks.length === 0
      ? h.p.class("evidence__empty").children("根拠の発言はありません")
      : h.ul.children(
          remarks.map((r) =>
            h.li
              .key(r.id)
              .class("evidence__remark")
              .children(
                h.span.class("evidence__time").children(`${formatClock(r.start)}〜${formatClock(r.end)}`),
                h.span.class("evidence__track").children(r.track),
                h.span.class("evidence__remark-text").children(r.text),
              ),
          ),
        ),
  ];
}

const stanceClass = (stance: ProposalPosition["stance"] | "未表明"): string =>
  stance === "賛成"
    ? "positions__stance positions__stance--agree"
    : stance === "条件付き賛成"
      ? "positions__stance positions__stance--conditional"
      : stance === "反対"
        ? "positions__stance positions__stance--disagree"
        : "positions__stance positions__stance--unknown";

const fallbackPositions = (node: SnapshotNode, remarks: readonly Remark[]): ProposalPosition[] => {
  if (node.kind !== "案" || node.proposer === undefined || node.positions?.some((position) => position.speaker === node.proposer)) return [];
  const byId = new Map(remarks.map((remark) => [remark.id, remark]));
  const evidence = node.evidence.filter((id) => {
    const remark = byId.get(id);
    return remark !== undefined && speakerOf(remark) === node.proposer;
  });
  return evidence.length === 0 ? [] : [{ speaker: node.proposer, stance: "賛成", evidence }];
};

const speakerLabel = (speaker: string, model: MapSurfaceModel): string =>
  speakerName(speaker, model.speakerNames) ?? `${speaker}（未特定）`;

function positionsPanel<Msg>(h: Html.H<Msg>, model: MapSurfaceModel, node: SnapshotNode): View.Children<Msg, never> {
  if (node.kind !== "案") return [];
  const positions = [...(node.positions ?? []), ...fallbackPositions(node, model.snapshot.remarks)];
  const sessionSpeakers = model.snapshot.speakers ?? [...new Set(model.snapshot.remarks.map((remark) => speakerOf(remark)))];
  const speakers = [...new Set([...sessionSpeakers, ...(node.proposer === undefined ? [] : [node.proposer]), ...positions.map((position) => position.speaker)])];
  const rows: readonly { readonly speaker: string; readonly position: ProposalPosition | undefined }[] = speakers.flatMap((speaker): { readonly speaker: string; readonly position: ProposalPosition | undefined }[] => {
    const matching = positions.filter((position) => position.speaker === speaker);
    return matching.length === 0
      ? [{ speaker, position: undefined }]
      : matching.map((position) => ({ speaker, position }));
  });
  return [h.div.class("positions").children(
    h.h3.class("positions__heading").children("立場"),
    h.p.class("positions__note").children("沈黙や相づちだけでは未表明のままです"),
    positions.some((position) => position.speaker === "相手")
      ? h.p.class("positions__note").children("相手（未特定）は話者を区別できないため、発言ごとに残します")
      : null,
    rows.length === 0
      ? h.p.class("positions__empty").children("話した人がまだいません")
      : h.ul.class("positions__list").children(
          rows.map(({ speaker, position }, index) => {
            const stance = position?.stance ?? "未表明";
            const remarks = position === undefined
              ? []
              : model.snapshot.remarks.filter((remark) => position.evidence.includes(remark.id)).sort((a, b) => a.start - b.start);
            return h.li.key(`${speaker}:${position?.evidence.join(":") ?? "unstated"}:${index}`).class("positions__item").children(
              h.div.class("positions__row").children(
                h.span.class("positions__speaker").children(speakerLabel(speaker, model)),
                h.span.class(stanceClass(stance)).children(stance),
              ),
              position?.condition === undefined ? null : h.p.class("positions__detail").children(`条件: ${position.condition}`),
              position?.concern === undefined ? null : h.p.class("positions__detail").children(`残っている懸念: ${position.concern}`),
              position === undefined
                ? null
                : remarks.length === 0
                  ? h.p.class("positions__missing").children("根拠の発言を特定できません")
                  : h.ul.class("positions__quotes").children(
                      remarks.map((remark) =>
                        h.li.key(remark.id).class("positions__quote").children(
                          h.span.class("positions__quote-time").children(formatClock(remark.start)),
                          h.span.class("positions__quote-text").children(remark.text),
                        ),
                      ),
                    ),
            );
          }),
        ),
  )];
}

function evidenceContent<Msg>(h: Html.H<Msg>, model: MapSurfaceModel, evidence: Evidence): View.Children<Msg, never> {
  const body = evidenceBody(h, evidence);
  return [...body.slice(0, 2), ...positionsPanel(h, model, evidence.node), ...body.slice(2)];
}

function evidencePanel<Msg>(h: Html.H<Msg>, model: MapSurfaceModel, toMsg: (m: MapSurfaceMessage) => Msg): View.Content<Msg> {
  const selectedId = Option.getOrUndefined(model.viewing.selection)?.id ?? null;
  const evidence = selectedId === null ? null : evidenceOf(model.snapshot, selectedId, Option.getOrUndefined(model.viewing.humanFolds));
  return h.section
    .class("evidence")
    .attr("aria-labelledby", "evidence-heading")
    .children(
      h.h2.id("evidence-heading").children(evidence?.node.origin === "会議の外" ? "この語が話された発言" : "根拠"),
      selectedId === null ? null : h.button.attr("type", "button").class("side__close").on("click", toMsg(MapSurfaceMessage.ClickedEvidenceClose())).children("閉じる"),
      selectedId === null
        ? h.p.class("evidence__empty").children("ノードを選ぶと、根拠の発言が出ます")
        : evidence === null
          ? h.p.class("evidence__empty").children("選んだノードは今のマップにありません")
          : evidenceContent(h, model, evidence),
    );
}

function todoList<Msg>(h: Html.H<Msg>, model: MapSurfaceModel, toMsg: (m: MapSurfaceMessage) => Msg): View.Content<Msg> {
  const todos = model.snapshot.nodes.filter((n) => n.kind === "TODO");
  return h.section
    .class("todos")
    .attr("aria-labelledby", "todos-heading")
    .children(
      h.h2.id("todos-heading").children("TODO"),
      todos.length === 0
        ? h.p.class("todos__empty").children("TODO はまだありません")
        : h.ul.children(
            todos.map((node) => {
              const at = model.snapshot.changes.find((c) => c.node === node.id && c.change === "追加")?.at;
              const who = todoAssignee(node, model.speakerNames);
              return h.li
                .key(node.id)
                .class("todos__item")
                .children(
                  h.button
                    .attr("type", "button")
                    .class("todos__button")
                    .on("click", toMsg(MapSurfaceMessage.ClickedChangeItem({ nodeId: node.id })))
                    .children(
                      at === undefined ? null : h.time.class("todos__time").children(formatClock(at)),
                      who === null ? null : h.span.class("todos__assignee").children(who),
                      node.due === undefined ? null : h.span.class("todos__due").children(node.due),
                      h.span.class("todos__text").children(node.todoStatus === "完了" ? `完了：${node.text}` : node.text),
                    ),
                );
            }),
          ),
    );
}

function changeList<Msg>(h: Html.H<Msg>, model: MapSurfaceModel, toMsg: (m: MapSurfaceMessage) => Msg): View.Content<Msg> {
  return h.aside
    .class("changes")
    .attr("aria-labelledby", "changes-heading")
    .children(
      h.h2.id("changes-heading").children("変わったこと"),
      h.ul.children(
        [...model.snapshot.changes].reverse().map((c) =>
          h.li
            .key(`${c.round}-${c.node}-${c.change}`)
            .class("changes__item")
            .children(
              h.button
                .attr("type", "button")
                .class("changes__button")
                .on("click", toMsg(MapSurfaceMessage.ClickedChangeItem({ nodeId: c.node })))
                .children(
                  h.time.class("changes__time").children(formatClock(c.at)),
                  h.span.class("changes__type").children(c.change),
                  h.span.class("changes__kind").children(c.kind),
                  h.span.class("changes__text").children(c.text),
                ),
            ),
        ),
      ),
    );
}

export const view = <Msg>(h: Html.H<Msg>, model: MapSurfaceModel, toMsg: (message: MapSurfaceMessage) => Msg, reframe?: ReframePanelInput<Msg>): View.Input<Msg, Html.Host> => {
  const selected = Option.isSome(model.viewing.selection);
  const children = () => [...(reframe === undefined ? [] : [reframePanel(h, reframe)]), evidencePanel(h, model, toMsg), todoList(h, model, toMsg), changeList(h, model, toMsg)];
  if (model.viewing.sideHidden) {
    return selected ? h.div.id("side-panel").class("side side--selected side--hidden").children(children()) : null;
  }
  return Collapsible(h, {
    key: "side-panel",
    props: { open: true },
    view: (parts) => parts.panel(h.div.id("side-panel").class(selected ? "side side--selected" : "side"))!.children(children()),
  });
};
