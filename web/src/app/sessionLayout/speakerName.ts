import { Option } from "effect";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { Input } from "effect/ui/kit";
import type { DisplayBubble } from "../../captions.ts";
import { SessionLayoutMessage } from "./message.ts";

export const SPEAKER_NAME_COLORS = [
  "var(--color-gray-500)",
  "#2f6fb3",
  "#b3622f",
  "#2f8f6a",
  "#8a4fb3",
] as const;

type NameEdit = { readonly bubble: DisplayBubble; readonly label: string; readonly draft: string };

export const NameInput = Html.ref("SpeakerName", "input");

const cellClass = (bubble: DisplayBubble): string =>
  `captions__name ${bubble.nameState === "provisional" ? "captions__name--provisional" : ""}`;

// 確定は form の submit にする（日本語入力の変換中の Enter で途中の文字を送らない）
const nameInputView = <Msg>(h: Html.H<Msg>, bubble: DisplayBubble, edit: NameEdit, toMsg: (m: SessionLayoutMessage) => Msg): View.Content<Msg> =>
  h.div
    .class(`${cellClass(bubble)} captions__name--editing`)
    .style({ "--speaker-name-color": SPEAKER_NAME_COLORS[bubble.colorIndex] ?? SPEAKER_NAME_COLORS[0] })
    .children(
      h.form
        .class("captions__name-form")
        .on("submit", toMsg(SessionLayoutMessage.SubmittedSpeakerName()), { preventDefault: true })
        .children(
          Input(h, {
            props: { value: edit.draft },
            onUpdate: ({ value }) => toMsg(SessionLayoutMessage.ChangedSpeakerNameDraft({ draft: value })),
          })
            .id("speaker-name-input").ref(NameInput)
            .class("captions__name-input")
            .attr("aria-label", "話者の名前")
            .on("blur", toMsg(SessionLayoutMessage.CancelledSpeakerName()))
            .on("keydown", ({ key }) => (key === "Escape" ? toMsg(SessionLayoutMessage.CancelledSpeakerName()) : undefined), { preventDefault: true }),
        ),
    );

export const speakerNameCell = <Msg>(h: Html.H<Msg>, bubble: DisplayBubble, nameEdit: Option.Option<NameEdit>, toMsg: (m: SessionLayoutMessage) => Msg): View.Content<Msg> => {
  const text = Option.match(bubble.name, { onNone: () => null, onSome: (name) => name });
  const editing = Option.filter(nameEdit, (edit) => edit.bubble.id === bubble.id);
  if (Option.isSome(editing)) return nameInputView(h, bubble, editing.value, toMsg);
  return Option.match(bubble.label, {
    onNone: () =>
      h.div
        .class(cellClass(bubble))
        .style({ "--speaker-name-color": SPEAKER_NAME_COLORS[bubble.colorIndex] ?? SPEAKER_NAME_COLORS[0] })
        .children(text),
    onSome: (label) =>
      h.button
        .attr("type", "button")
        .class(`${cellClass(bubble)} captions__name--editable`)
        .style({ "--speaker-name-color": SPEAKER_NAME_COLORS[bubble.colorIndex] ?? SPEAKER_NAME_COLORS[0] })
        .attr("aria-label", `${label}に名前を付ける`)
        .on("click", toMsg(SessionLayoutMessage.PressedSpeakerName({ bubbleId: bubble.id, label })))
        .children(text),
  });
};
