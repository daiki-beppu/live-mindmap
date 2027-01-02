import { Option } from "effect";
import type { View } from "effect/ui";
import { Collapsible, Input } from "effect/ui/kit";
import type { Html } from "effect/ui/html";
import { formatClock } from "../../changes.ts";
import { evidenceOf, type Evidence } from "../../evidence.ts";
import { todoAssignee, type ReframeResult } from "../../../../server/src/core/index.ts";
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

export type BlindspotPanelInput<Msg> = {
  readonly onReject: (id: string) => Msg;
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

function evidenceBody<Msg>(h: Html.H<Msg>, { node, remarks }: Evidence, blindspot?: BlindspotPanelInput<Msg>): View.Input<Msg> {
  const status = node.aiProposal === true ? "AI提案" : node.kind === "論点" ? node.pointStatus : node.kind === "案" ? node.planStatus : node.kind === "TODO" ? node.todoStatus : undefined;
  return [
    h.p.class("evidence__meta").children(h.span.class("evidence__kind").children(node.kind), status ? h.span.class("evidence__status").children(status) : null),
    h.p.class("evidence__text").children(node.text),
    node.aiProposal === true && blindspot !== undefined
      ? h.button.attr("type", "button").class("evidence__reject").on("click", blindspot.onReject(node.id)).children("この提案を却下")
      : null,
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

function evidencePanel<Msg>(h: Html.H<Msg>, model: MapSurfaceModel, toMsg: (m: MapSurfaceMessage) => Msg, blindspot?: BlindspotPanelInput<Msg>): View.Content<Msg> {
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
          : evidenceBody(h, evidence, blindspot),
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

export const view = <Msg>(h: Html.H<Msg>, model: MapSurfaceModel, toMsg: (message: MapSurfaceMessage) => Msg, reframe?: ReframePanelInput<Msg>, blindspot?: BlindspotPanelInput<Msg>): View.Input<Msg, Html.Host> => {
  const selected = Option.isSome(model.viewing.selection);
  const children = () => [...(reframe === undefined ? [] : [reframePanel(h, reframe)]), evidencePanel(h, model, toMsg, blindspot), todoList(h, model, toMsg), changeList(h, model, toMsg)];
  if (model.viewing.sideHidden) {
    return selected ? h.div.id("side-panel").class("side side--selected side--hidden").children(children()) : null;
  }
  return Collapsible(h, {
    key: "side-panel",
    props: { open: true },
    view: (parts) => parts.panel(h.div.id("side-panel").class(selected ? "side side--selected" : "side"))!.children(children()),
  });
};
