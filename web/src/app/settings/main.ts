import { Option, Schema } from "effect";
import type { Command, Component as UiComponent, View } from "effect/ui";
import { Html } from "effect/ui/html";
import { SettingsStatus } from "../../../../server/src/settingsProtocol.ts";
import { appHead } from "../appHead.ts";
import { ReadSettings, StartSettingsLoad, WriteSettings } from "./command.ts";
import { SettingsMessage } from "./message.ts";

export const SettingsModel = Schema.Struct({
  status: Schema.Option(SettingsStatus),
  draftModel: Schema.String,
  draftJudge: Schema.String,
  saving: Schema.Boolean,
  error: Schema.Option(Schema.String),
  notice: Schema.Option(Schema.String),
});
export type SettingsModel = typeof SettingsModel.Type;

type Return = {
  readonly model: SettingsModel;
  readonly commands?: ReadonlyArray<Command.Command<SettingsMessage | UiComponent.Noop, never>>;
};

export const init = (): SettingsModel => ({
  status: Option.none(),
  draftModel: "claude",
  draftJudge: "jev",
  saving: false,
  error: Option.none(),
  notice: Option.none(),
});

const loaded = (model: SettingsModel, status: SettingsStatus, notice: Option.Option<string>): SettingsModel => ({
  ...model,
  status: Option.some(status),
  draftModel: status.default,
  draftJudge: status.judge,
  saving: false,
  error: Option.none(),
  notice,
});

export const update = (model: SettingsModel, message: SettingsMessage): Return =>
  SettingsMessage.match(message, {
    LoadRequested: () => ({ model: { ...model, error: Option.none() }, commands: [ReadSettings.make()] }),
    LoadedSettings: ({ status }) => ({ model: loaded(model, status, Option.none()) }),
    FailedLoad: ({ message }) => ({ model: { ...model, saving: false, error: Option.some(message) } }),
    ChangedModel: ({ value }) => ({ model: { ...model, draftModel: value, notice: Option.none() } }),
    ChangedJudge: ({ value }) => ({ model: { ...model, draftJudge: value, notice: Option.none() } }),
    SubmittedSettings: () => {
      if (model.saving || Option.isNone(model.status) || !model.status.value.valid) return { model };
      return {
        model: { ...model, saving: true, error: Option.none(), notice: Option.none() },
        commands: [WriteSettings.make({ default: model.draftModel, judge: model.draftJudge })],
      };
    },
    SavedSettings: ({ status }) => ({ model: loaded(model, status, Option.some("保存しました")) }),
    FailedSave: ({ message }) => ({ model: { ...model, saving: false, error: Option.some(message) } }),
  });

const modelLabel = (choice: SettingsStatus["models"][number]): string =>
  choice.name === "apple" ? `${choice.name}（ローカル）` : choice.name === "local" ? `${choice.name}（ローカル）` : `${choice.name}（${choice.route}）`;

const judgeLabel = (choice: SettingsStatus["judges"][number]): string =>
  choice.name === "off" ? "off（判定なし）" : choice.name;

const overrideNote = (h: Html.H<SettingsMessage>, name: string, value: string | undefined): View.Input<SettingsMessage, Html.Host> =>
  value === undefined ? null : h.p.class("settings__override").children(`${name}=${value} が設定ファイルより優先されます`);

const errorNote = (h: Html.H<SettingsMessage>, error: Option.Option<string>): View.Input<SettingsMessage, Html.Host> =>
  Option.match(error, {
    onNone: () => null,
    onSome: (message) => h.p.class("settings__error").attr("role", "alert").children(message),
  });

const settingsForm = (h: Html.H<SettingsMessage>, model: SettingsModel, status: SettingsStatus): View.Content<SettingsMessage, Html.Host> =>
  h.form
    .class("settings__form")
    .on("submit", SettingsMessage.SubmittedSettings(), { preventDefault: true })
    .children(
      h.label.class("settings__field").children(
        h.span.class("settings__label").children("差分更新のモデル"),
        h.select
          .class("settings__select")
          .value(model.draftModel)
          .disabled(model.saving || !status.valid)
          .on("change", ({ value }) => SettingsMessage.ChangedModel({ value }))
          .children(status.models.map((choice) => h.option.attr("value", choice.name).children(modelLabel(choice)))),
      ),
      overrideNote(h, "LIVE_MINDMAP_MODEL", status.envModel),
      h.label.class("settings__field").children(
        h.span.class("settings__label").children("判定のモデル"),
        h.select
          .class("settings__select")
          .value(model.draftJudge)
          .disabled(model.saving || !status.valid)
          .on("change", ({ value }) => SettingsMessage.ChangedJudge({ value }))
          .children(status.judges.map((choice) => h.option.attr("value", choice.name).children(judgeLabel(choice)))),
      ),
      overrideNote(h, "LIVE_MINDMAP_JUDGE", status.envJudge),
      status.valid ? null : h.p.class("settings__error").attr("role", "alert").children(status.error ?? "設定ファイルが不正です"),
      h.div.class("settings__actions").children(
        h.button.attr("type", "submit").class("settings__save").disabled(model.saving || !status.valid).children(model.saving ? "保存しています…" : "保存する"),
      ),
    );

export const view = (h: Html.H<SettingsMessage>, model: SettingsModel): View.Content<SettingsMessage, Html.Host> =>
  h.main.class("settings").onMount(StartSettingsLoad()).children(
    h.header.class("settings__header").children(
      h.h1.class("settings__title").children("設定"),
      h.a.class("settings__back").attr("href", "/").children("会議の表示へ"),
    ),
    errorNote(h, model.error),
    Option.match(model.notice, {
      onNone: () => null,
      onSome: (notice) => h.p.class("settings__notice").children(notice),
    }),
    Option.match(model.status, {
      onNone: () => Option.isNone(model.error) ? h.p.class("settings__loading").children("設定を読んでいます…") : null,
      onSome: (status) => [
        h.p.class("settings__path").children("設定ファイル: ", h.code.children(status.path), status.exists ? "" : "（まだありません。保存すると作ります）"),
        settingsForm(h, model, status),
      ],
    }),
  );

export const Component = Html.component({
  name: "Settings",
  props: Schema.Struct({}),
  model: SettingsModel,
  message: SettingsMessage,
}).make({
  init,
  update: ($, message) => {
    const { model, commands = [] } = update($.model, message);
    return $.set(model).run(...commands);
  },
  head: appHead,
  view,
});
