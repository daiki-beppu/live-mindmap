import { Effect, Schema } from "effect";
import { IntakeStatusReport } from "./core/intake.ts";
import { OcrSummary, RecordedEvent } from "./core/recordedProgress.ts";
import { Agenda } from "./core/agenda.ts";
import { Carryover } from "./core/carryover.ts";
import { ReframeResult } from "./core/reframe.ts";
import { SummaryStyleValue } from "./core/summary.ts";
import { OpenShareStatus, ShareMail, ShareStatus } from "./core/viewingShare.ts";
import { TransferredJudge } from "./judgeSelection.ts";
import { CheckReport, InstallBody, InstallEvent, Item, StartupWarnings, UpdateBody } from "./managedDepsProtocol.ts";
import { TransferredModel } from "./modelSelection.ts";
import { SettingsSaveBody, SettingsStatus } from "./settingsProtocol.ts";

const TrueByDefault = Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true)));
const FalseByDefault = Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false)));

const Vocabulary = Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<string>>([])));

const SessionStartCommon = {
  title: Schema.optionalKey(Schema.String),
  audio: TrueByDefault,
  vocab: Vocabulary,
  criteria: Schema.optionalKey(Schema.Array(Schema.String)),
  agenda: Schema.optionalKey(Agenda),
  carryover: Schema.optionalKey(Carryover),
  model: Schema.optionalKey(TransferredModel),
  judge: Schema.optionalKey(TransferredJudge),
};

// app を持つ本文は、solo が混ざっていても app の本文として読む（Union は先頭から判定する）
export const SessionStartBody = Schema.Union([
  Schema.Struct({ ...SessionStartCommon, app: Schema.NonEmptyString, screen: TrueByDefault, screenPicker: FalseByDefault }),
  Schema.Struct({ ...SessionStartCommon, solo: Schema.Literal(true) }),
  Schema.Struct({ ...SessionStartCommon, room: Schema.Literal(true) }),
]);

export const ConfiguredSessionStartBody = Schema.Struct({
  app: Schema.optionalKey(Schema.NonEmptyString),
  title: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.NonEmptyString),
  judge: Schema.optionalKey(Schema.NonEmptyString),
  effort: Schema.optionalKey(Schema.Literals(["low", "medium", "high", "xhigh", "max"])),
  vocab: Schema.optionalKey(Schema.String),
  criteria: Schema.optionalKey(Schema.String),
  agenda: Schema.optionalKey(Schema.String),
  audio: Schema.optionalKey(Schema.Boolean),
  screen: Schema.optionalKey(Schema.Boolean),
  screenPicker: Schema.optionalKey(Schema.Boolean),
});

export const SessionRecordedBody = Schema.Struct({
  file: Schema.NonEmptyString,
  noMap: Schema.optionalKey(Schema.Boolean),
  selfFile: Schema.optionalKey(Schema.NonEmptyString),
  title: Schema.optionalKey(Schema.String),
  vocab: Vocabulary,
  criteria: Schema.optionalKey(Schema.Array(Schema.String)),
  agenda: Schema.optionalKey(Agenda),
  realtime: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  model: Schema.optionalKey(TransferredModel),
  judge: Schema.optionalKey(TransferredJudge),
});

export const ShareOpenBody = Schema.Union([
  Schema.Struct({ anyone: Schema.optionalKey(Schema.Literal(true)) }),
  Schema.Struct({ mails: Schema.Array(ShareMail).check(Schema.isMinLength(1)) }),
]);

export const SelfPauseBody = Schema.Struct({ paused: Schema.Boolean });

export const SpeakerNameBody = Schema.Struct({ label: Schema.String, name: Schema.String });
export const BlindspotRejectBody = Schema.Struct({ id: Schema.NonEmptyString });

const TitleBody = Schema.Struct({ title: Schema.String });

export const ReframeBody = Schema.Struct({ instruction: Schema.NonEmptyString.check(Schema.isMaxLength(500)) });
export const SessionStopBody = Schema.Struct({
  summary: Schema.optionalKey(SummaryStyleValue),
  summaryNote: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  summaryDirection: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  summaryCriteria: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(180))).check(Schema.isMaxLength(12))),
});
export const ReframeVoiceBody = Schema.Struct({ active: Schema.Boolean, at: Schema.Finite });

const StartedSession = Schema.Struct({ dir: Schema.String, ...StartupWarnings.fields });
const ConfiguredStartCheck = Schema.Struct({ valid: Schema.Literal(true) });
const StoppedSession = Schema.Struct({ paths: Schema.Array(Schema.String), ocrSummary: OcrSummary, kind: Schema.Literals(["live", "recorded"]), ...StartupWarnings.fields });
const ServerIdentity = Schema.Struct({ pid: Schema.Int.check(Schema.isGreaterThan(0)) });
const ServerStopResult = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("accepted"), pid: Schema.Int.check(Schema.isGreaterThan(0)) }),
  Schema.Struct({ outcome: Schema.Literals(["session", "transition"]) }),
]);

export type ServerRoute = {
  readonly method: "GET" | "POST";
  readonly path: `/${string}`;
  readonly body?: Schema.Top;
  readonly response: Schema.Top;
};

export const ServerRoutes = {
  apps: { method: "GET", path: "/apps", response: Schema.Unknown },
  sessionStart: { method: "POST", path: "/session/start", body: SessionStartBody, response: StartedSession },
  sessionConfiguredStart: { method: "POST", path: "/session/start-configured", body: ConfiguredSessionStartBody, response: StartedSession },
  sessionConfiguredStartCheck: { method: "POST", path: "/session/start-configured/check", body: ConfiguredSessionStartBody, response: ConfiguredStartCheck },
  sessionRecorded: { method: "POST", path: "/session/recorded", body: SessionRecordedBody, response: RecordedEvent },
  sessionStop: { method: "POST", path: "/session/stop", body: SessionStopBody, response: StoppedSession },
  sessionStatus: { method: "GET", path: "/session/status", response: IntakeStatusReport },
  sessionResume: { method: "POST", path: "/session/resume", response: StartupWarnings },
  sessionSelfPause: { method: "POST", path: "/session/self-pause", body: SelfPauseBody, response: Schema.Void },
  sessionSpeakerName: { method: "POST", path: "/session/speaker-name", body: SpeakerNameBody, response: Schema.Void },
  sessionBlindspotReject: { method: "POST", path: "/session/blindspot-reject", body: BlindspotRejectBody, response: Schema.Void },
  sessionTitle: { method: "POST", path: "/session/title", body: TitleBody, response: Schema.Void },
  sessionReframe: { method: "POST", path: "/session/reframe", body: ReframeBody, response: ReframeResult },
  sessionReframeVoice: { method: "POST", path: "/session/reframe-voice", body: ReframeVoiceBody, response: Schema.Void },
  shareOpen: { method: "POST", path: "/share/open", body: ShareOpenBody, response: OpenShareStatus },
  shareClose: { method: "POST", path: "/share/close", response: ShareStatus },
  shareStatus: { method: "GET", path: "/share/status", response: ShareStatus },
  server: { method: "GET", path: "/server", response: ServerIdentity },
  serverStop: { method: "POST", path: "/server/stop", response: ServerStopResult },
  check: { method: "GET", path: "/check", response: CheckReport },
  depsCheck: { method: "GET", path: "/deps/check", response: Schema.Array(Item) },
  depsInstall: { method: "POST", path: "/deps/install", body: InstallBody, response: InstallEvent },
  update: { method: "POST", path: "/update", body: UpdateBody, response: InstallEvent },
  settings: { method: "GET", path: "/settings/config", response: SettingsStatus },
  settingsSave: { method: "POST", path: "/settings/config", body: SettingsSaveBody, response: SettingsStatus },
  feed: { method: "GET", path: "/ws", response: Schema.Void },
} as const satisfies Record<string, ServerRoute>;
