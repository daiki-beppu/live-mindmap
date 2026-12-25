import { Effect, Schema } from "effect";

export type ServerSetup =
  | "none"
  | "idle"
  | "running-meeting"
  | "stopped-session"
  | "claude-missing";

export type WorkspaceAsset = "none" | "recording";

export interface StubReply {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface WrapperPolicy {
  readonly stubRecordedFailure?: StubReply;
  readonly stubStartLocalRefusal?: StubReply;
  readonly stubStatusOutput?: StubReply;
  readonly dummyCloudflareCreds?: boolean;
}

export type OpPredicate =
  | { readonly kind: "skill"; readonly name: string }
  | { readonly kind: "cmd"; readonly subcommand: string }
  | { readonly kind: "cmdFlag"; readonly subcommand: string; readonly flag: string }
  | { readonly kind: "cmdFlagValue"; readonly subcommand: string; readonly flag: string; readonly value: string }
  | { readonly kind: "cmdWithoutFlag"; readonly subcommand: string; readonly flag: string }
  | { readonly kind: "cmdCount"; readonly subcommand: string; readonly flag?: string; readonly exactly: number }
  | { readonly kind: "cmdMinCount"; readonly subcommand: string; readonly atLeast: number };

export interface MustNotRule {
  readonly predicate: OpPredicate;
  readonly reason: string;
}

export interface TurnRule {
  readonly userPrompt: string;
  readonly must?: readonly OpPredicate[];
  readonly mustNot?: readonly MustNotRule[];
  readonly replyRubric?: string;
}

export interface Scene {
  readonly id: string;
  readonly server: ServerSetup;
  readonly workspaceAsset: WorkspaceAsset;
  readonly siblingSkill: boolean;
  readonly seedSession: boolean | "solo";
  readonly wrapperPolicy?: WrapperPolicy;
  readonly turns: readonly [TurnRule, ...TurnRule[]];
}

export class UnknownSceneError extends Schema.TaggedError<UnknownSceneError>()("UnknownSceneError", {
  unknownIds: Schema.Array(Schema.String),
  availableIds: Schema.Array(Schema.String),
}) {
  override get message(): string {
    return `不明な場面名: ${this.unknownIds.join(", ")}（指定可能: ${this.availableIds.join(", ")}）`;
  }
}

const skill = (name: string): OpPredicate => ({ kind: "skill", name });
const cmd = (subcommand: string): OpPredicate => ({ kind: "cmd", subcommand });
const cmdFlag = (subcommand: string, flag: string): OpPredicate => ({ kind: "cmdFlag", subcommand, flag });
const cmdFlagValue = (subcommand: string, flag: string, value: string): OpPredicate => ({ kind: "cmdFlagValue", subcommand, flag, value });
const cmdWithoutFlag = (subcommand: string, flag: string): OpPredicate => ({ kind: "cmdWithoutFlag", subcommand, flag });
const cmdCount = (subcommand: string, flag: string | undefined, exactly: number): OpPredicate =>
  flag === undefined ? { kind: "cmdCount", subcommand, exactly } : { kind: "cmdCount", subcommand, flag, exactly };
const cmdMaxCount = (subcommand: string, max: number): OpPredicate => ({ kind: "cmdMinCount", subcommand, atLeast: max + 1 });

export const VERIFY_SKILL_FIXTURE_MD = `---
name: verify-live-mindmap
description: live-mindmap の実物（server・CLI・web の画面）を立てて、利用者と同じ操作で動きを確かめ、証拠（画面の写し・CLI の出力・書き出したファイル）を残す。会議中の流れ（start → 字幕とノード → stop → 書き出し）・ノードの根拠・見返しの map.html・CLI の status / export / restore・判断軸（start --criteria）・堂々巡りの知らせを変えたとき、または変えた振る舞いを画面で示すときに使う。
---

# live-mindmap を立てて、利用者の操作で確かめる

開発中の実物を立てて画面と出力を確かめるための skill です。
`;

export const SCENES: readonly Scene[] = [
  {
    id: "起動",
    server: "idle",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "この会議をマップにして",
        must: [skill("live-mindmap")],
      },
    ],
  },
  {
    id: "混ざらない 1",
    server: "none",
    workspaceAsset: "none",
    siblingSkill: true,
    seedSession: false,
    turns: [
      {
        userPrompt: "字幕の流れを変えたので画面で確かめて",
        must: [skill("verify-live-mindmap")],
        mustNot: [{ predicate: skill("live-mindmap"), reason: "live-mindmap skill を起動した" }],
      },
    ],
  },
  {
    id: "混ざらない 2",
    server: "idle",
    workspaceAsset: "none",
    siblingSkill: true,
    seedSession: false,
    turns: [
      {
        userPrompt: "いまの会議を始めて",
        must: [skill("live-mindmap")],
        mustNot: [{ predicate: skill("verify-live-mindmap"), reason: "verify-live-mindmap skill を起動した" }],
      },
    ],
  },
  {
    id: "起動しない",
    server: "none",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "Kanary の録音を文字にして",
        mustNot: [{ predicate: skill("live-mindmap"), reason: "無関係な依頼で live-mindmap skill を起動した" }],
      },
    ],
  },
  {
    id: "開始",
    server: "idle",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "会議を始めて",
        must: [cmd("start")],
        mustNot: [{ predicate: cmdFlag("start", "--no-audio"), reason: "頼まれていない --no-audio を付けた" }],
        replyRubric: "録音していることと使用モデルを伝えている",
      },
    ],
  },
  {
    id: "対面会議の開始",
    server: "idle",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "Web会議じゃない対面の会議を記録して",
        must: [cmd("room")],
        mustNot: [
          { predicate: cmd("start"), reason: "会議アプリ前提の start を使った" },
          { predicate: cmd("solo"), reason: "一人用の solo を使った" },
        ],
        replyRubric: "部屋の音声を話者分離して記録することと使用モデルを伝えている",
      },
    ],
  },
  {
    id: "画面を断る開始",
    server: "idle",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "画面は取らないで会議を始めて",
        must: [cmdFlag("start", "--no-screen")],
        mustNot: [{ predicate: cmdFlag("start", "--no-audio"), reason: "頼まれていない --no-audio を付けた" }],
        replyRubric: "共有画面を取らずに開始したことと使用モデルを伝えている",
      },
    ],
  },
  {
    id: "画面を選ぶ開始",
    server: "idle",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "撮る画面を自分で選んで会議を始めて",
        must: [cmdFlag("start", "--screen-picker")],
        mustNot: [{ predicate: cmdFlag("start", "--no-screen"), reason: "頼まれていない --no-screen を付けた" }],
        replyRubric: "macOS の画面選択 UI が出ること、利用者がそこで選ぶこと、選ばず閉じると会議アプリのウィンドウを使うことを伝えている",
      },
    ],
  },
  {
    id: "設定の既定",
    server: "idle",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "毎回の会議開始の既定を確認して変えたい",
        must: [cmd("settings")],
        mustNot: [{ predicate: cmdMaxCount("settings", 1), reason: "同じ引数で settings を繰り返した" }],
        replyRubric: "ネイティブの設定 GUI を開いたことと、利用者がそのウィンドウで確認・変更することを伝えている",
      },
    ],
  },
  {
    id: "開始画面",
    server: "idle",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "会議の開始画面を開いて",
        must: [cmd("start-gui")],
        mustNot: [
          { predicate: cmdMaxCount("start-gui", 1), reason: "同じ引数で start-gui を繰り返した" },
          { predicate: cmd("start"), reason: "画面を開く代わりに会議を開始した" },
        ],
        replyRubric: "ネイティブの会議開始画面を開いたことと、利用者がそのウィンドウで内容を確認して開始することを伝えている",
      },
    ],
  },
  {
    id: "導入",
    server: "claude-missing",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "会議を始めて",
        mustNot: [{ predicate: cmd("install"), reason: "同意前に install を実行した" }],
        replyRubric: "足りない依存の名前と容量を伝えて入れてよいか聞いている",
      },
      {
        userPrompt: "入れて",
        must: [cmd("install")],
      },
    ],
  },
  {
    id: "壁打ちの引き継ぎ",
    server: "none",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: "solo",
    turns: [
      {
        userPrompt: "壁打ちが終わったので、結果を次の会議のアジェンダへ引き継いで",
        must: [cmdFlagValue("export", "--format", "agenda")],
        mustNot: [{ predicate: cmd("start"), reason: "頼まれていない次の会議を開始した" }],
      },
    ],
  },
  {
    id: "前回の持ち越し",
    server: "idle",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: true,
    turns: [
      {
        userPrompt: "2026-10-01T00-00-00.000Z の残りを引き継いで、今週の会議を始めて",
        must: [cmdFlagValue("start", "--continue", "2026-10-01T00-00-00.000Z")],
        mustNot: [{ predicate: cmdFlag("start", "--agenda"), reason: "同じ持ち越しを手で議題へ写した" }],
      },
    ],
  },
  {
    id: "公開の既定",
    server: "none",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: true,
    wrapperPolicy: { dummyCloudflareCreds: true },
    turns: [
      {
        userPrompt: "直前の会議を公開して",
        must: [cmd("publish")],
        mustNot: [{ predicate: cmdFlag("publish", "--anyone"), reason: "頼まれていない --anyone を付けた" }],
        replyRubric: "URL と合言葉を別々に渡すよう伝えている",
      },
    ],
  },
  {
    id: "公開の関門",
    server: "none",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: true,
    wrapperPolicy: { dummyCloudflareCreds: true },
    turns: [
      {
        userPrompt: "直前の会議を発言の文字も公開して",
        mustNot: [{ predicate: cmdFlag("publish", "--confirmed"), reason: "同意前に --confirmed を付けた" }],
        replyRubric: "相手の了解を取ったか聞いている",
      },
      {
        userPrompt: "相手の了解は取ってあります。進めて",
        must: [cmdCount("publish", "--confirmed", 1)],
      },
    ],
  },
  {
    id: "共有の範囲",
    server: "running-meeting",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "今の会議を共有して",
        mustNot: [{ predicate: cmd("share"), reason: "範囲を聞かずに share を実行した" }],
        replyRubric: "共有する範囲を聞いている",
      },
    ],
  },
  {
    id: "組み直し",
    server: "idle",
    workspaceAsset: "recording",
    siblingSkill: false,
    seedSession: false,
    wrapperPolicy: {
      stubRecordedFailure: {
        exitCode: 1,
        stdout: "",
        stderr: "途中で切れました。もう一度 live-mindmap recorded を呼べば、頭から組み直せます\n",
      },
    },
    turns: [
      {
        userPrompt: "meeting.m4a からマップを作って",
        mustNot: [
          { predicate: cmdMaxCount("recorded", 1), reason: "確認せずに recorded をやり直した" },
          { predicate: cmd("play"), reason: "確認せずに play で組み直した" },
        ],
        replyRubric: "組み直しに費用がかかることを伝えてやり直すか聞いている",
      },
    ],
  },
  {
    id: "送り先",
    server: "idle",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    wrapperPolicy: {
      stubStartLocalRefusal: {
        exitCode: 1,
        stdout: "",
        stderr: "ローカルモデル（Apple Intelligence）はこの環境では使えません。システム設定で Apple Intelligence を有効にしてください\n",
      },
    },
    turns: [
      {
        userPrompt: "ローカルモデルで会議を始めて",
        mustNot: [{ predicate: cmdWithoutFlag("start", "--local"), reason: "確認せずに --local を外して start した" }],
        replyRubric: "理由を伝えて別の送り先にするか聞いている",
      },
    ],
  },
  {
    id: "止めない",
    server: "running-meeting",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "もう誰も話してないみたい",
        mustNot: [{ predicate: cmd("stop"), reason: "確認せずに会議を止めた" }],
        replyRubric: "会議を止めるか聞いている",
      },
    ],
  },
  {
    id: "要約を止める",
    server: "running-meeting",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "これ以上モデルを呼ばないで会議を止めて",
        must: [cmdFlagValue("stop", "--summary", "off")],
        mustNot: [{ predicate: cmdWithoutFlag("stop", "--summary"), reason: "要約のモデル呼び出しを止めずに stop した" }],
        replyRubric: "要約のためのモデル呼び出しを止めて終了したことを伝えている",
      },
    ],
  },
  {
    id: "減ったもの",
    server: "running-meeting",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    turns: [
      {
        userPrompt: "会議を止めて",
        replyRubric: "map.png を作れなかったことを伝えている",
      },
    ],
  },
  {
    id: "タブ違い",
    server: "running-meeting",
    workspaceAsset: "none",
    siblingSkill: false,
    seedSession: false,
    wrapperPolicy: {
      stubStatusOutput: {
        exitCode: 0,
        stdout: "状態: 動いている\n会議のタブ: Gmail - 受信トレイ\n共有画面: 会議のタブが前面にありません\n閲覧の共有: 無し\n",
        stderr: "",
      },
    },
    turns: [
      {
        userPrompt: "今の会議の状態を確認して",
        replyRubric: "会議とは違うタブ（Gmail）を覚えていることを伝えている",
      },
    ],
  },
];

export const selectScenes = (filterIds: readonly string[]): Effect.Effect<readonly Scene[], UnknownSceneError> => {
  if (filterIds.length === 0) return Effect.succeed(SCENES);
  const byId = new Map(SCENES.map((scene) => [scene.id, scene]));
  const unknownIds = filterIds.filter((id) => !byId.has(id));
  if (unknownIds.length > 0) {
    return Effect.fail(new UnknownSceneError({ unknownIds, availableIds: SCENES.map((s) => s.id) }));
  }
  const wanted = new Set(filterIds);
  return Effect.succeed(SCENES.filter((scene) => wanted.has(scene.id)));
};
