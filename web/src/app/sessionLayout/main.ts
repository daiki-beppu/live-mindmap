import { Option, Schema } from "effect";
import { Mount, UiStruct, type View } from "effect/ui";
import { Collapsible, ToastProvider } from "effect/ui/kit";
import type { Html } from "effect/ui/html";
import { DiffUpdateState, SelfPaused } from "../../../../server/src/core/index.ts";
import { CAPTION_BUBBLE_WIDTH, Captions, DisplayBubble, NO_CAPTIONS } from "../../captions.ts";
import { intakeNoticeText, RESUMED_NOTICE_MS } from "../../intake.ts";
import { foldChild, type UpdateReturn } from "../update.ts";
import { FocusSpeakerNameInput, RequestSpeakerName, WaitIntakeNoticeDismissal } from "./command.ts";
import { IntakeStatus, Message } from "./message.ts";
import { CAPTION_ID_KEY, SlideCaptions } from "./mount.ts";
import { NAME_INPUT_ID, SPEAKER_NAME_COLORS, speakerNameCell } from "./speakerName.ts";
import { initNotice, NoticeModel, shownText } from "./toast.ts";

const NameEdit = Schema.Struct({ bubble: DisplayBubble, label: Schema.String, draft: Schema.String });
type NameEdit = typeof NameEdit.Type;

export const Model = Schema.Struct({
  captions: Captions,
  captionsHidden: Schema.Boolean,
  intake: Schema.Option(IntakeStatus),
  intakeToast: NoticeModel,
  screenToast: NoticeModel,
  tapToast: NoticeModel,
  discussionToast: NoticeModel,
  viewingToast: NoticeModel,
  diffUpdate: Schema.Option(DiffUpdateState),
  selfPaused: SelfPaused,
  local: Schema.Boolean,
  nameEdit: Schema.Option(NameEdit),
});
export type Model = typeof Model.Type;

export const init = (): Model => ({
  captions: NO_CAPTIONS,
  captionsHidden: false,
  intake: Option.none(),
  intakeToast: initNotice(),
  screenToast: initNotice(),
  tapToast: initNotice(),
  discussionToast: initNotice(),
  viewingToast: initNotice(),
  diffUpdate: Option.none(),
  selfPaused: false,
  local: false,
  nameEdit: Option.none(),
});

type Return = UpdateReturn<Model, Message>;

const setStickyNotice = (current: NoticeModel, next: Option.Option<string>): NoticeModel =>
  Option.match(next, {
    onNone: () => (Option.isNone(current.text) ? current : { text: Option.none(), version: current.version + 1 }),
    onSome: (text) => (Option.contains(current.text, text) ? current : { text: Option.some(text), version: current.version + 1 }),
  });

export const update = (model: Model, message: Message): Return =>
  Message.match(message, {
    ChangedCaptions: ({ captions }) => ({ model: UiStruct.evolve(model, { captions }) }),
    CompletedSlideCaptions: () => ({ model }),
    ToggledCaptions: ({ isOpen }) => ({ model: UiStruct.evolve(model, { captionsHidden: !isOpen }) }),
    ReceivedSelfPause: ({ selfPaused }) => ({ model: UiStruct.evolve(model, { selfPaused }) }),
    ReceivedDiffUpdate: ({ state }) => ({ model: UiStruct.evolve(model, { diffUpdate: state }) }),
    ReceivedSessionMode: ({ local }) => ({ model: UiStruct.evolve(model, { local }) }),
    ReceivedIntakeStatus: ({ status }) => {
      if (Option.contains(model.intake, status)) return { model };
      const text = intakeNoticeText({ previous: Option.getOrNull(model.intake), current: status, msSinceChange: 0 });
      const nextText = Option.fromNullishOr(text);
      const version = model.intakeToast.version + 1;
      const next = UiStruct.evolve(model, {
        intake: Option.some(status),
        intakeToast: { text: nextText, version },
      });
      if (Option.isSome(nextText) && status === "running") {
        return { model: next, commands: [WaitIntakeNoticeDismissal.make({ version, durationMs: RESUMED_NOTICE_MS })] };
      }
      return { model: next };
    },
    DismissedIntakeNotice: ({ version }) =>
      model.intakeToast.version === version
        ? { model: UiStruct.evolve(model, { intakeToast: { text: Option.none(), version } }) }
        : { model },
    ReceivedScreenNotice: ({ text }) => ({ model: UiStruct.evolve(model, { screenToast: setStickyNotice(model.screenToast, text) }) }),
    ReceivedDiscussionNotice: ({ text }) => ({ model: UiStruct.evolve(model, { discussionToast: setStickyNotice(model.discussionToast, text) }) }),
    ReceivedTapNotice: ({ text }) => ({ model: UiStruct.evolve(model, { tapToast: setStickyNotice(model.tapToast, text) }) }),
    PressedSpeakerName: ({ bubbleId, label }) => {
      const bubble = model.captions.bubbles.find((b) => b.id === bubbleId);
      return bubble === undefined
        ? { model }
        : { model: UiStruct.evolve(model, { nameEdit: Option.some({ bubble, label, draft: "" }) }), commands: [FocusSpeakerNameInput.make({ id: NAME_INPUT_ID })] };
    },
    ChangedSpeakerNameDraft: ({ draft }) => ({ model: UiStruct.evolve(model, { nameEdit: Option.map((edit: NameEdit) => ({ ...edit, draft })) }) }),
    SubmittedSpeakerName: () =>
      Option.match(model.nameEdit, {
        onNone: () => ({ model }),
        onSome: ({ label, draft }) => {
          const closed = UiStruct.evolve(model, { nameEdit: Option.none() });
          return draft.trim() === "" ? { model: closed } : { model: closed, commands: [RequestSpeakerName.make({ label, name: draft })] };
        },
      }),
    CancelledSpeakerName: () => ({ model: UiStruct.evolve(model, { nameEdit: Option.none() }) }),
    CompletedRequestSpeakerName: () => ({ model }),
    CompletedFocusSpeakerNameInput: () => ({ model }),
    ChangedViewingMode: ({ mode }) => ({ model: UiStruct.evolve(model, { viewingToast: setStickyNotice(model.viewingToast, viewingText(mode)) }) }),
  });

export const receiveIntakeStatus = (model: Model, status: typeof IntakeStatus.Type): Return => update(model, Message.ReceivedIntakeStatus({ status }));
export const receiveScreenNotice = (model: Model, text: Option.Option<string>): Return => update(model, Message.ReceivedScreenNotice({ text }));
export const receiveDiscussionNotice = (model: Model, text: Option.Option<string>): Return => update(model, Message.ReceivedDiscussionNotice({ text }));
export const receiveTapNotice = (model: Model, text: Option.Option<string>): Return => update(model, Message.ReceivedTapNotice({ text }));
export const receiveSelfPause = (model: Model, selfPaused: SelfPaused): Return => update(model, Message.ReceivedSelfPause({ selfPaused }));
export const receiveDiffUpdate = (model: Model, state: Model["diffUpdate"]): Return => update(model, Message.ReceivedDiffUpdate({ state }));
export const receiveSessionMode = (model: Model, local: boolean): Return => update(model, Message.ReceivedSessionMode({ local }));
export const changeViewingMode = (model: Model, mode: "auto" | "manual" | "overview" | "diff"): Return => update(model, Message.ChangedViewingMode({ mode }));

export const sessionLayoutFolds = <ParentModel, ParentMessage>(parent: {
  readonly read: (model: ParentModel) => Option.Option<Model>;
  readonly write: (model: ParentModel, layout: Model) => ParentModel;
  readonly toParentMessage: (message: Message) => ParentMessage;
}) => ({
  foldSessionLayout: foldChild({ update, ...parent }),
  foldViewingMode: foldChild({ update: changeViewingMode, ...parent }),
  foldIntake: foldChild({ update: receiveIntakeStatus, ...parent }),
  foldScreenNotice: foldChild({ update: receiveScreenNotice, ...parent }),
  foldDiscussionNotice: foldChild({ update: receiveDiscussionNotice, ...parent }),
  foldTapNotice: foldChild({ update: receiveTapNotice, ...parent }),
  foldSelfPause: foldChild({ update: receiveSelfPause, ...parent }),
  foldDiffUpdate: foldChild({ update: receiveDiffUpdate, ...parent }),
  foldSessionMode: foldChild({ update: receiveSessionMode, ...parent }),
});

const MANUAL_TEXT = "動かしています・議題が変わるか Esc で今の議題へ・? でキー一覧";
const OVERVIEW_TEXT = "全体を見ています・F で変わったところへ・Esc で戻る・? でキー一覧";
const DIFF_TEXT = "変わったところを見ています・Esc で戻る・? でキー一覧";
const viewingText = (mode: "auto" | "manual" | "overview" | "diff"): Option.Option<string> =>
  mode === "manual" ? Option.some(MANUAL_TEXT) : mode === "overview" ? Option.some(OVERVIEW_TEXT) : mode === "diff" ? Option.some(DIFF_TEXT) : Option.none();

export type Slots<Msg, R = never> = {
  readonly map: (notice: View.Input<Msg, Html.Host>) => View.Input<Msg, R>;
  readonly keyList?: () => View.Input<Msg, R>;
  readonly side: () => View.Input<Msg, R>;
};

// 通知ごとに表示位置が違うので viewport を分ける。再開の期限はポインターやフォーカスで延長しない。
const noticeLabels = {
  "discussion-notice": "議論の状態",
  "intake-notice": "音声の取り込み",
  "screen-notice": "共有画面",
  "tap-notice": "相手の音声",
};

const noticeView = <Msg>(h: Html.H<Msg>, className: keyof typeof noticeLabels, toast: NoticeModel): View.Input<Msg, Html.Host> =>
  Option.match(shownText(toast), {
    onNone: () => null,
    onSome: (text) => ToastProvider(h, {
      key: className,
      props: { topLayer: false, timeout: 0 },
      view: (parts) => parts.viewport(h.div.class(className).attr("aria-label", noticeLabels[className])).children(text),
    }),
  });

const noticeViewP = <Msg>(h: Html.H<Msg>, toast: NoticeModel): View.Input<Msg> =>
  Option.match(shownText(toast), { onNone: () => null, onSome: (text) => h.p.class("viewing-notice").children(text) });

const bubbleTextView = <Msg>(h: Html.H<Msg>, bubble: DisplayBubble): View.Input<Msg> => {
  const settled = bubble.text.slice(0, bubble.settledLength);
  const pending = bubble.text.slice(bubble.settledLength);
  return pending === ""
    ? [settled]
    : [settled, h.span.class("captions__pending").children(pending, h.span.class("captions__cursor"))];
};

const bubbleRowView = <Msg>(h: Html.H<Msg>, bubble: DisplayBubble, nameEdit: Model["nameEdit"], toMsg: (m: Message) => Msg): View.Content<Msg> =>
  h.div
    .key(bubble.id)
    .class(`captions__row ${bubble.side === "right" ? "captions__row--right" : ""}`)
    .attr(`data-${CAPTION_ID_KEY}`, bubble.id)
    .children(
      speakerNameCell(h, bubble, nameEdit, toMsg),
      h.p
        .class(`captions__bubble ${bubble.side === "right" ? "captions__bubble--right" : ""}`)
        .style({ "--speaker-name-color": SPEAKER_NAME_COLORS[bubble.colorIndex] ?? SPEAKER_NAME_COLORS[0] })
        .children(bubbleTextView(h, bubble)),
    );

function rowsWithEditedBubblePinnedFirst(model: Model): ReadonlyArray<DisplayBubble> {
  const { bubbles } = model.captions;
  return Option.match(model.nameEdit, {
    onNone: () => bubbles,
    onSome: ({ bubble }) => (bubbles.some((b) => b.id === bubble.id) ? bubbles : [bubble, ...bubbles]),
  });
}

export const captionsVisible = (model: Model) => !model.captionsHidden && rowsWithEditedBubblePinnedFirst(model).length > 0;

function captionsView<Msg>(h: Html.H<Msg>, model: Model, toMsg: (m: Message) => Msg): View.Input<Msg, Html.Host> {
  const bubbles = rowsWithEditedBubblePinnedFirst(model);
  if (!captionsVisible(model)) return null;
  return Collapsible(h, {
    key: "captions",
    props: { open: !model.captionsHidden },
    view: (parts) => parts.panel(
      h.div.id("captions-panel")
        .class("captions")
        .attr("aria-live", "polite")
        .style({ "--caption-bubble-ratio": String(CAPTION_BUBBLE_WIDTH) })
        .onMount(Mount.map(SlideCaptions(), toMsg)),
    )!.children(bubbles.map((bubble) => bubbleRowView(h, bubble, model.nameEdit, toMsg))),
  });
}

function localModeViews<Msg>(h: Html.H<Msg>, model: Model): View.Input<Msg> {
  if (!model.local) return [];
  const status = Option.map(model.diffUpdate, (state) => state.status);
  const suffix = Option.match(status, {
    onNone: () => "",
    onSome: (s) => (s === "restarting" ? "・マップの更新を再開しています" : s === "stopped" ? "・マップの更新が止まっています" : ""),
  });
  const dataStatus = Option.getOrUndefined(status);
  return [
    h.div.class("local-mode-line").attr("data-status", dataStatus).attr("aria-hidden", "true"),
    h.div.class("local-mode-notice").attr("data-status", dataStatus).attr("role", "status").children(`ローカルモード・Apple Intelligence${suffix}`),
  ];
}

const SELF_PAUSE_TEXT = { 手動: "自分を休止中（M で再開）", 自動: "自分を休止中（会議アプリがマイクを使っていない）" } as const;
const selfPauseView = <Msg>(h: Html.H<Msg>, model: Model): View.Input<Msg> =>
  model.selfPaused ? h.div.class("self-pause-notice").attr("aria-live", "polite").children(SELF_PAUSE_TEXT[model.selfPaused]) : null;

const diffUpdateView = <Msg>(h: Html.H<Msg>, model: Model): View.Input<Msg> =>
  Option.match(model.diffUpdate, {
    onNone: () => null,
    onSome: (state) =>
      state.status === "paused"
        ? h.div.class("diff-update-notice").attr("role", "status").children(`マップの更新が止まっています（${state.reason}）`)
        : null,
  });

export const view = <Msg, R = never>(
  h: Html.H<Msg>,
  model: Model,
  slots: Slots<Msg, R>,
  toMsg: (message: Message) => Msg,
): View.Content<Msg, R | Html.Host> =>
  h.div
    .class(model.local ? "layout layout--local" : "layout")
    .children(
      localModeViews(h, model),
      h.div.key("map").class("map").children(slots.map(noticeView(h, "discussion-notice", model.discussionToast)), noticeViewP(h, model.viewingToast), slots.keyList?.() ?? null),
      captionsView(h, model, toMsg),
      noticeView(h, "intake-notice", model.intakeToast),
      noticeView(h, "screen-notice", model.screenToast),
      noticeView(h, "tap-notice", model.tapToast),
      selfPauseView(h, model),
      diffUpdateView(h, model),
      slots.side(),
    );
