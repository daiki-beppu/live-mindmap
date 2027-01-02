import { Effect, Layer, Schema } from "effect";
import {
  CARRYOVER_TITLE,
  children,
  DiffUpdater,
  InferredSpeakerName,
  pointStatus,
  ROOT_ID,
  POSITION_STANCES,
  type DiffInput,
  type DiffOutput,
  type DiffUpdateError,
  type DiffUsage,
  type KatakanaAsk,
  type MeetingMap,
  type Remark,
  type SessionUsage,
} from "./core/index.ts";
import { digressionTopicsOf, supplementsOf } from "./localPrompt.ts";
import { nameOfSpeaker, remarkLine } from "./remarkLine.ts";

const MAX_ITEMS = 3;
const MAX_VISIBLE_OPEN_TOPICS = 4;
const MAX_ATTACHABLE_PARENTS = 6;
const CROWDED_TOPIC_CHILDREN = 8;
const LABELED_SPEAKER = /^相手 [A-Z]/;
const SIMILARITY_THRESHOLD = 0.65;
const OVERLAP_THRESHOLD = 0.75;
const blank = (text: string) => text.trim() === "" || /^(なし|無し|未定|不明|空文字|空|-|―|N\/A)$/i.test(text.trim());
const genericTrack = (text: string) => /^(相手|自分)$/.test(text.trim());
const normalizeText = (text: string) => text.replaceAll(/[\s。、.,!！?？]/g, "");

function bigrams(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i++) {
    const gram = text.slice(i, i + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

function isSimilarText(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 6 || b.length < 6) return false;
  const ga = bigrams(a);
  const gb = bigrams(b);
  let overlap = 0;
  for (const [gram, count] of ga) overlap += Math.min(count, gb.get(gram) ?? 0);
  const minLen = Math.min(a.length - 1, b.length - 1);
  if (minLen >= 7 && overlap / minLen >= OVERLAP_THRESHOLD) return true;
  return (2 * overlap) / (a.length - 1 + (b.length - 1)) >= SIMILARITY_THRESHOLD;
}

const FACILITATION_TODO = /画面の?共有/;
const DECISION_REWRITES: readonly (readonly [RegExp, ItemKind])[] = [
  [/(案|見積もり|見積)を出(す|します)$/, "TODO"],
  [/(決めないといけない|決める必要がある|決めたいことがある)$/, "論点"],
  [/(提案する|検討する|選択肢にしたい)$/, "案"],
  [/(指摘する|指摘した)$/, "課題"],
  [/(を開始する|の報告を行う)$/, "要点"],
];

function normalizeKind(
  item: ExtractItem,
  text: string,
): ItemKind | null {
  const trimmed = text.replace(/[。！!？?]+$/g, "");
  if (item.種類 === "TODO") {
    if (FACILITATION_TODO.test(trimmed)) return null;
    if (/(検討する|考える)$/.test(trimmed)) return "論点";
    const hasOwnerOrDue = (!blank(item.担当) && !genericTrack(item.担当)) || !blank(item.期限);
    return !hasOwnerOrDue && /確認する$/.test(trimmed) ? "要点" : item.種類;
  }
  if (item.種類 !== "決定") return item.種類;
  return DECISION_REWRITES.find(([pattern]) => pattern.test(trimmed))?.[1] ?? item.種類;
}

const BASE_SYSTEM = `あなたは会議のマインドマップを差分で更新する係です。
「新しい発言」だけから、マップに新しく残すべき重要な項目を 0〜3 件抽出してください。
重要: 「直前の1発言」や「現在のマップ」に既にある内容は二度出さない。相づち・つなぎ・会議の進行だけなら空配列 [] にする。発言の中に決定とTODOの両方があれば両方とも抽出する。

各項目の書き方:
1. 本文（45字以内）: その項目だけで意味が通るよう、省略された主語・対象を直前の1発言から補って要約する（例: 「見積もりを取ります」→「新プランの見積もりを取る」）。
2. 担当・期限（会議後に誰かがやる作業のときだけ）: 担当は文に出た個人名（無ければ ""。「相手」「自分」は入れない）、期限は文に出た期限（無ければ ""）。作業でなければどちらも ""。
3. 種類: 本文の内容と発言の意図に合うものを1つ選ぶ。担当や期限がある具体的な作業は必ずTODOにする。
   - 決定: 会議全体の方針・選択が実際に確定した結論（「〜に絞る」「〜を試す」「〜してもらおう」「〜は外す」「〜してからにする」）。まだ迷っていること（「〜決めないといけない」「〜を検討する」「〜を提案する」→論点・案）、誰かが後からやる作業（→TODO）、会議の開始・進行・議題読み上げ・報告開始（「〜を開始する」「〜の報告を行う」「巻き気味で行く」「〜を確認する」→要点または出さない）は決定にしない。ほとんどの回は決定なし。
   - TODO: 会議が終わった後に誰かがやる具体的な作業の引き受け・依頼（「〜を計算する」「〜の案を出す」「〜に話す」「〜に入れる」「〜を取る」「〜を数える」「〜を調べる」「〜を見てくる」）。会議の場での進行（「画面共有をお願いします」「グラフを出してください」「進捗を確認する」「宿題を確認する」）や抽象的な意向（「検討する」）はTODOにしない。ほとんどの回はTODOなし。
   - 論点: 会議で答えを出すべき問い。
   - 案: まだ決まっていない提案・アイデア（「〜してはどうか」「〜という手もある」）。
   - 課題: 問題・リスク・懸念の指摘。
   - 要点: 重要な事実・数字・状況・経緯の共有（必要なものだけ1〜2件）。
4. 親: 既存の論点・案・課題・要点を具体化・補足・理由づけ・反論する項目なら、その親ノードIDを選ぶ（議題直下に並べすぎず階層化する）。独立した新しい論点やTODOは「議題直下」。
5. 論点（決定のときだけ）: その決定が答えている既存の論点IDか短い問い。決定以外は ""。
6. 担当の話者（TODOのときだけ）: 名前が出ないまま話し手が自分から引き受けたとき（「私がやります」）だけその発言の話者（例 相手 A / 自分）を書く（それ以外は ""）。
7. 提案の条件・提案の懸念（種類が案のときだけ）: 提案自体に「予算内なら」のような条件があれば提案の条件へ、残っている懸念があれば提案の懸念へ短く書く。無ければ空文字か省略。案以外では使わない。

議題と済み:
- 既存の話し中の議題IDをそのまま使うのが基本。ただし1つの議題に子が8件以上たまり別の観点・店舗・テーマへ移ったら、詰め込まず「新しい議題」を選び、20字以内の議題名を「題」に書く。
- 新しい議題へ移るときは、終わった前の議題IDを「済み」に入れる。結論が出て終わった論点IDでもよい。終わっていなければ「なし」。

TODOの完了: 新しい発言が、現在のマップにあるTODOをやり終えた・完了したと明確に報告したときだけ、そのTODO idを配列に入れる。進行中や予定の確認だけでは入れない。なければ空配列。

立場: 新しい発言が「立場を付けられる案」への賛成・条件付き賛成・反対を明示したときだけ入れる。話した人の分だけ返し、全員分や未表明は返さない。条件には「予算内なら」のような条件、懸念には残っている懸念を短く書き、無ければ空文字。相づちだけ・沈黙・賛否の読み取れない感想では入れない。「いいですね」だけなら賛成にしない。案は一覧にある id だけを使う。`;

const SOLO_RULES = `
壁打ち: 一人で次の会議のアジェンダや論点を整理するセッション。議題は会議で扱う候補のまとまりとして簡潔に立て、論点・案・課題・要点の構造を優先する。決定とTODOは、話し手が明示的に方針を決めたとき、または後でやると言ったときだけ抽出する。`;

const SUPPLEMENT_RULES = `
補足: 会議の中で誤りだと言われた補足だけ、そのidを「補足の削除」に入れる。指摘されていない補足は残す。補足は作らず、子や根拠も足さない。`;

const DIGRESSION_RULES = `
脱線: 会議の目的に答えていない議題に付ける性質。迷うときや目的が未出のときは付けない。後の発言で関わりが分かれば外す。変更する議題だけ「脱線」に入れる。`;

const NAME_RULES = `
名前: 行頭の「相手 A」「相手 B」に付けられる名前。確かなときだけ入れ、無ければ空配列。根拠は本人の名乗り（「田中です」）と呼びかけ直後の応答（「田中さん、どうですか」の次の発言）の2つだけ。推測・複数呼びかけ・話題に出ただけの名前は入れない。`;

const itemKindSchema = Schema.Literals(["要点", "論点", "案", "課題", "決定", "TODO"]);
type ItemKind = (typeof itemKindSchema)["Type"];

type ExtractItem = {
  readonly 本文: string;
  readonly 担当: string;
  readonly 期限: string;
  readonly 種類: ItemKind;
  readonly 親?: string;
  readonly 論点: string;
  readonly 担当の話者: string;
  readonly 提案の条件?: string;
  readonly 提案の懸念?: string;
};

const makeItemSchema = (attachable: readonly string[]) => Schema.Struct({
  本文: Schema.NonEmptyString.check(Schema.isMaxLength(45)),
  担当: Schema.String.check(Schema.isMaxLength(15)),
  期限: Schema.String.check(Schema.isMaxLength(15)),
  種類: itemKindSchema,
  ...(attachable.length > 0 ? { 親: Schema.Literals(["議題直下", ...attachable]) } : {}),
  論点: Schema.String.check(Schema.isMaxLength(30)),
  担当の話者: Schema.String.check(Schema.isMaxLength(15)),
  提案の条件: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(90))),
  提案の懸念: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(90))),
});

export type RemarkExtract = {
  readonly 議題: { readonly id: string; readonly 題: string };
  readonly 済み: string;
  readonly 立場?: readonly { readonly 案: string; readonly 種類: (typeof POSITION_STANCES)[number]; readonly 条件: string; readonly 懸念: string }[];
  readonly 名前?: readonly InferredSpeakerName[];
  readonly 補足の削除?: readonly string[];
  readonly 脱線?: readonly { readonly id: string; readonly digression: boolean; readonly evidence: string }[];
  readonly TODOの完了?: readonly string[];
  readonly 項目: readonly ExtractItem[];
};

export type ExtractRequest = {
  readonly system: string;
  readonly prompt: string;
  readonly schema: Schema.Codec<RemarkExtract>;
  readonly jsonSchema: object;
};

export type VerifyVerdict =
  | { readonly 根拠: string; readonly 会議で合意済みか: boolean; readonly 種類: "決定" | "TODO" | "案" | "要点" | "不要" }
  | { readonly 根拠: string; readonly 会議後の宿題か: boolean; readonly 種類: "TODO" | "案" | "課題" | "要点" | "不要" };

export type VerifyRequest = {
  readonly system: string;
  readonly prompt: string;
  readonly schema: Schema.Codec<VerifyVerdict>;
  readonly jsonSchema: object;
};

export type ExtractResult = RemarkExtract & { readonly usage?: DiffUsage };
export type VerifyResult = VerifyVerdict & { readonly usage?: DiffUsage };
export type ExtractModel = {
  readonly extract: (request: ExtractRequest) => Effect.Effect<ExtractResult, DiffUpdateError>;
  readonly verify?: (request: VerifyRequest) => Effect.Effect<VerifyResult, DiffUpdateError>;
  readonly katakana: KatakanaAsk;
};

const MIN_TOPIC_CHILDREN = 4;

const VERIFY_DECISION_SYSTEM = `あなたは会議の発言を原文と照合して分類する係です。
まず「根拠」に原文中の決め手（例:「2つに絞る」「2割減らす」「宿題として残す」「会議の開始案内だけ」）を25字以内で書き、その後に「会議で合意済みか」と「種類」を答えてください。

- 決定: 会議として方向・選択・ルールが明確に合意された結論（「〜に絞る」「〜減らす」「〜を試す」「〜にする」「〜の場を設ける」「〜で行こう」「〜で決まり」）。
- TODO: 会議全体の方針ではなく、特定の人が会議後にやる宿題・作業（「〜を宿題として残す」「〜の案を出す」「〜の見積もりを取る」）。
- 案: まだ合意されていない提案・アイデア（「〜してはどうか」「〜かもしれない」）。
- 要点: 会議の開始・進行・議題読み上げ・過去の経緯や現状の説明・確認。
- 不要: 原文に根拠が無い内容。`;

const VERIFY_TODO_SYSTEM = `あなたは会議の発言から「会議後に誰かがやる具体的な宿題（TODO）」かどうかを原文と照合する係です。
まず「根拠」に原文中の該当表現（無ければ「原文に具体的な宿題なし」）を25字以内で書き、次に「会議後の宿題か」（boolean）、最後に「種類」を答えてください。

会議後の宿題か = true（種類は TODO）にする条件（すべて満たすこと）:
1. 原文に具体的な行動（「〜を出す」「〜を計算する」「〜を取る」「〜を数える」「〜を聞く」「〜にインタビューする」「〜を話す」「〜を宿題として残す」「〜を議題に入れる」）が実際に書かれている。
2. 会議の場での進行・時間配分（「20分後に〜」「〜を教えて」「確認します」「始めます」）ではなく、会議が終わった後にやる作業である。
3. 単なる感想・願望・仮説（「〜かもしれない」「〜したい」「〜してほしいことがある」）ではなく、誰かがやる作業として引き受け・依頼されている。

条件を満たさなければ 会議後の宿題か = false にし、案・課題・要点・不要 のいずれかを選ぶ。`;

const SOLO_DECISION_VERIFY_RULES = `
壁打ちのとき: 「会議で合意済みか」は、話し手が自分の方針として明確に決めたかを意味する。`;
const SOLO_TODO_VERIFY_RULES = `
壁打ちのとき: 「会議後」は、この壁打ちを終えた後を意味する。`;

const decisionVerifySchema = Schema.Struct({
  根拠: Schema.NonEmptyString.check(Schema.isMaxLength(30)),
  会議で合意済みか: Schema.Boolean,
  種類: Schema.Literals(["決定", "TODO", "案", "要点", "不要"]),
});

const todoVerifySchema = Schema.Struct({
  根拠: Schema.NonEmptyString.check(Schema.isMaxLength(30)),
  会議後の宿題か: Schema.Boolean,
  種類: Schema.Literals(["TODO", "案", "課題", "要点", "不要"]),
});

const decisionVerifyJsonSchema = Schema.toJsonSchemaDocument(decisionVerifySchema, { onExcessProperty: "error" }).schema;
const todoVerifyJsonSchema = Schema.toJsonSchemaDocument(todoVerifySchema, { onExcessProperty: "error" }).schema;

function verifyOutcomeRequest(kind: "決定" | "TODO", text: string, remark: Remark, recent: DiffInput["recent"], usage: SessionUsage): VerifyRequest {
  const prev = recent.at(-1);
  const isDec = kind === "決定";
  const prompt = [
    "## 直前の発言（参考）",
    prev ? prev.text : "（なし）",
    "",
    "## 対象の発言（原文）",
    remark.text,
    "",
    "## 検証する項目",
    `本文: ${text}`,
  ].join("\n");
  const baseSystem = isDec ? VERIFY_DECISION_SYSTEM : VERIFY_TODO_SYSTEM;
  const soloRules = isDec ? SOLO_DECISION_VERIFY_RULES : SOLO_TODO_VERIFY_RULES;
  return {
    system: `${baseSystem}${usage === "solo" ? soloRules : ""}`,
    prompt,
    schema: (isDec ? decisionVerifySchema : todoVerifySchema) as unknown as Schema.Codec<VerifyVerdict>,
    jsonSchema: isDec ? decisionVerifyJsonSchema : todoVerifyJsonSchema,
  };
}

function resolveVerifiedKind(original: "決定" | "TODO", verdict: VerifyVerdict): ItemKind | null {
  if (verdict.種類 === "不要") return null;
  if (original === "決定" && "会議で合意済みか" in verdict && !verdict.会議で合意済みか && verdict.種類 === "決定") return "案";
  if (original === "TODO" && "会議後の宿題か" in verdict && !verdict.会議後の宿題か && verdict.種類 === "TODO") return "要点";
  return verdict.種類;
}

function renderOpenMap(map: MeetingMap) {
  const openTopics = children(map, ROOT_ID).filter((node) => node.kind === "議題" && !node.talkStatus);
  const visibleTopics = openTopics.filter((node, index) => index >= openTopics.length - MAX_VISIBLE_OPEN_TOPICS || node.text === CARRYOVER_TITLE);
  const topics: string[] = [];
  const closable: string[] = [];
  const attachable: string[] = [];
  const todos: string[] = [];
  const lines = [`- root 会議: ${map.nodes[ROOT_ID]!.text}`];
  const appendChildren = (id: string, depth: number, detailed: boolean) => {
    const indent = "  ".repeat(depth);
    const kids = children(map, id).filter((node) => !node.talkStatus);
    const recentAttachIds = detailed
      ? new Set(kids.filter((n) => n.kind === "案" || n.kind === "要点" || n.kind === "課題").slice(-3).map((n) => n.id))
      : new Set<string>();
    for (const node of kids) {
      if (node.kind === "論点") {
        lines.push(`${indent}- ${node.id} 論点: ${node.text}`);
        closable.push(node.id);
        if (detailed) attachable.push(node.id);
        appendChildren(node.id, depth + 1, detailed);
      } else if (detailed && (node.kind === "決定" || node.kind === "TODO")) {
        lines.push(`${indent}- ${node.id} ${node.kind}: ${node.text}`);
        if (node.kind === "TODO" && node.todoStatus !== "完了") todos.push(node.id);
      } else if (recentAttachIds.has(node.id)) {
        lines.push(`${indent}- ${node.id} ${node.kind}: ${node.text}`);
        attachable.push(node.id);
      }
    }
  };
  visibleTopics.forEach((topic, idx) => {
    const directCount = children(map, topic.id).length;
    const crowdNote = directCount >= CROWDED_TOPIC_CHILDREN ? `（子${directCount}件・別話題は新しい議題へ）` : "";
    lines.push(`  - ${topic.id} 議題: ${topic.text}${crowdNote}`);
    topics.push(topic.id);
    closable.push(topic.id);
    appendChildren(topic.id, 2, topic.text === CARRYOVER_TITLE || idx >= visibleTopics.length - 2);
  });
  // 議題の「済み」は TODO の完了とは別。議題を再開せず完了報告だけ受け付ける。
  for (const topic of children(map, ROOT_ID)) {
    if (topic.kind !== "議題" || topic.text !== CARRYOVER_TITLE || !topic.talkStatus) continue;
    for (const node of children(map, topic.id)) {
      if (node.kind !== "TODO" || node.todoStatus === "完了") continue;
      lines.push(`  - ${node.id} TODO: ${node.text}`);
      todos.push(node.id);
    }
  }
  return { lines, topics, closable, attachable: attachable.slice(-MAX_ATTACHABLE_PARENTS), todos };
}

function proposalTargets(map: MeetingMap): { readonly id: string; readonly text: string }[] {
  const open = map.order.flatMap((id) => {
    const node = map.nodes[id]!;
    if (node.kind !== "案" || node.planStatus === "却下") return [];
    for (let cur = node.parent; cur !== null; cur = map.nodes[cur]?.parent ?? null) {
      if (map.nodes[cur]?.talkStatus) return [];
    }
    return [{ id, text: node.text }];
  });
  return open.slice(-8);
}

const makeStanceSchema = (targets: readonly { readonly id: string }[]) => Schema.Struct({
  案: Schema.Literals(targets.map((target) => target.id)),
  種類: Schema.Literals(POSITION_STANCES),
  条件: Schema.String.check(Schema.isMaxLength(90)),
  懸念: Schema.String.check(Schema.isMaxLength(90)),
});

export function extractRequest(
  map: MeetingMap,
  recent: DiffInput["recent"],
  remark: Remark,
  speakerNames?: DiffInput["speakerNames"],
  usage: SessionUsage = "meeting",
): ExtractRequest {
  const { lines, topics, closable, attachable, todos } = renderOpenMap(map);
  const positionsTargets = proposalTargets(map);
  const lastRecent = recent.slice(-1);
  const hasLabeledSpeaker = [...lastRecent, remark].some((r) => r.speaker !== undefined && LABELED_SPEAKER.test(r.speaker));
  const supplements = supplementsOf(map);
  const digressionTopics = digressionTopicsOf(map);

  const fields = {
    議題: Schema.Struct({ id: Schema.Literals([...topics, "新しい議題"]), 題: Schema.String.check(Schema.isMaxLength(20)) }),
    済み: Schema.Literals(["なし", ...closable]),
    ...(hasLabeledSpeaker ? { 名前: Schema.Array(InferredSpeakerName) } : {}),
    ...(supplements.length > 0
      ? { 補足の削除: Schema.optionalKey(Schema.Array(Schema.Literals(supplements.map((node) => node.id)))) }
      : {}),
    ...(digressionTopics.length > 0
      ? {
          脱線: Schema.optionalKey(Schema.Array(Schema.Struct({
            id: Schema.Literals([...digressionTopics.map((n) => n.id), "新しい議題"]),
            digression: Schema.Boolean,
            evidence: Schema.Literal(remark.id),
          }))),
        }
      : {}),
    ...(todos.length > 0 ? { TODOの完了: Schema.optionalKey(Schema.Array(Schema.Literals(todos))) } : {}),
    ...(positionsTargets.length > 0 ? { 立場: Schema.optionalKey(Schema.Array(makeStanceSchema(positionsTargets)).check(Schema.isMaxLength(MAX_ITEMS))) } : {}),
    項目: Schema.Array(makeItemSchema(attachable)).check(Schema.isMaxLength(MAX_ITEMS)),
  };
  const schema = Schema.Struct(fields);

  const systemParts = [
    BASE_SYSTEM,
    ...(usage === "solo" ? [SOLO_RULES] : []),
    ...(supplements.length > 0 ? [SUPPLEMENT_RULES] : []),
    ...(digressionTopics.length > 0 ? [DIGRESSION_RULES] : []),
    ...(hasLabeledSpeaker ? [NAME_RULES] : []),
  ];

  const promptParts = [
    "## 現在のマップ（話し中・既存項目は二度出さない）",
    lines.join("\n"),
    "",
    ...(supplements.length > 0 ? ["## 補足（削除の確認用。親の情報を含む）", JSON.stringify(supplements), ""] : []),
    ...(digressionTopics.length > 0 ? ["## 脱線の確認用の議題（済みも含む）", JSON.stringify(digressionTopics), ""] : []),
    ...(positionsTargets.length > 0 ? ["## 立場を付けられる案", ...positionsTargets.map((target) => `- ${target.id} ${target.text}`), ""] : []),
    "## 直前の1発言（背景のみ・ここからは抽出しない）",
    lastRecent.length > 0 ? lastRecent.map((r) => remarkLine(r, { name: nameOfSpeaker(r, speakerNames) })).join("\n") : "（なし）",
    "",
    "## 新しい発言（ここからだけ抽出する）",
    remarkLine(remark, { name: nameOfSpeaker(remark, speakerNames) }),
  ];

  return {
    system: systemParts.join("\n"),
    prompt: promptParts.join("\n"),
    schema: schema as unknown as Schema.Codec<RemarkExtract>,
    jsonSchema: Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" }).schema,
  };
}

function openPoints(map: MeetingMap, topic: string): { id: string; text: string }[] {
  return children(map, topic).filter((node) => !node.talkStatus).flatMap((node) => [
    ...(node.kind === "論点" && pointStatus(map, node.id) === "未決" ? [{ id: node.id, text: node.text }] : []),
    ...openPoints(map, node.id),
  ]);
}

function workAssignment(item: ExtractItem) {
  return {
    ...(blank(item.担当) || genericTrack(item.担当) ? {} : { assignee: item.担当.trim() }),
    ...(blank(item.担当の話者) ? {} : { assigneeSpeaker: item.担当の話者.trim() }),
    ...(blank(item.期限) ? {} : { due: item.期限.trim() }),
  };
}

function resolveTopic(
  raw: RemarkExtract,
  hasItems: boolean,
  map: MeetingMap,
  evidence: string[],
  nextRef: () => string,
  usage: SessionUsage,
): { topic: string; topicOps: DiffOutput["ops"] } {
  if (raw.議題.id !== "新しい議題") return { topic: raw.議題.id, topicOps: [] };
  const title = raw.議題.題.trim();
  const openTopics = children(map, ROOT_ID).filter((node) => node.kind === "議題" && !node.talkStatus);
  if (!hasItems || title === "") {
    return { topic: openTopics.at(-1)?.id ?? ROOT_ID, topicOps: [] };
  }
  const titleNorm = normalizeText(title);
  const similarOpen = openTopics.find((node) => isSimilarText(titleNorm, normalizeText(node.text)));
  if (similarOpen) return { topic: similarOpen.id, topicOps: [] };
  const latestOpen = openTopics.at(-1);
  if (usage === "meeting" && latestOpen && raw.済み === "なし" && children(map, latestOpen.id).length < MIN_TOPIC_CHILDREN) {
    return { topic: latestOpen.id, topicOps: [] };
  }
  const ref = nextRef();
  const digression = raw.脱線?.find((item) => item.id === "新しい議題")?.digression;
  const op: DiffOutput["ops"][number] = {
    op: "add",
    ref,
    parent: ROOT_ID,
    kind: "議題",
    text: title,
    evidence,
    ...(digression === undefined ? {} : { digression }),
  };
  return { topic: ref, topicOps: [op] };
}

const ATTACHABLE_PARENT_KINDS = new Set(["論点", "案", "要点", "課題"]);

function resolveItemParent(
  item: ExtractItem,
  topic: string,
  points: Map<string, string>,
  map: MeetingMap,
): string {
  const explicit = item.親;
  if (explicit && explicit !== "議題直下") {
    const node = map.nodes[explicit];
    if (node && !node.talkStatus && ATTACHABLE_PARENT_KINDS.has(node.kind)) return explicit;
  }
  if ((item.種類 === "案" || item.種類 === "課題") && points.size >= 1) {
    return [...points.keys()].at(-1)!;
  }
  return topic;
}

const optionalDetail = (value: string | undefined): string | undefined => {
  if (value === undefined || blank(value)) return undefined;
  return value.trim();
};

const proposalPosition = (item: ExtractItem, evidence: string[]) => {
  if (item.種類 !== "案") return undefined;
  const condition = optionalDetail(item.提案の条件);
  const concern = optionalDetail(item.提案の懸念);
  if (condition === undefined && concern === undefined) return undefined;
  return {
    stance: condition === undefined ? "賛成" as const : "条件付き賛成" as const,
    evidence,
    ...(condition === undefined ? {} : { condition }),
    ...(concern === undefined ? {} : { concern }),
  };
};

function itemToOps(
  item: ExtractItem,
  topic: string,
  points: Map<string, string>,
  map: MeetingMap,
  evidence: string[],
  nextRef: () => string,
): DiffOutput["ops"] {
  const body = item.本文.trim();
  if (item.種類 === "決定") {
    const target = item.論点.trim();
    const matched = points.has(target)
      ? target
      : [...points.entries()].find(([, text]) => normalizeText(text) === normalizeText(target))?.[0];
    const pointId = matched ?? nextRef();
    const addedPoint: DiffOutput["ops"] = matched
      ? []
      : [{ op: "add", ref: pointId, parent: topic, kind: "論点", text: target || body, evidence }];
    points.delete(pointId);
    return [...addedPoint, { op: "add", ref: nextRef(), parent: pointId, kind: "決定", text: body, evidence }];
  }
  if (item.種類 === "TODO") {
    return [{ op: "add", ref: nextRef(), parent: topic, kind: "TODO", text: body, evidence, ...workAssignment(item) }];
  }
  const parent = resolveItemParent(item, topic, points, map);
  const ref = nextRef();
  if (item.種類 === "論点") points.set(ref, body);
  const position = proposalPosition(item, evidence);
  return [{ op: "add", ref, parent, kind: item.種類, text: body, evidence, ...(position === undefined ? {} : { positions: [position] }) }];
}

function findSimilarNode(
  norm: string,
  kind: string,
  existingNodes: readonly { id: string; kind: string; norm: string; open: boolean }[],
) {
  const exact = existingNodes.find((n) => n.norm === norm);
  if (exact) return exact;
  return existingNodes.find((n) => n.kind === kind && n.open && isSimilarText(norm, n.norm));
}

function partitionItems(items: RemarkExtract["項目"], map: MeetingMap, evidence: string[]) {
  const existingNodes = map.order.flatMap((id) => {
    const node = map.nodes[id]!;
    const norm = normalizeText(node.text);
    return norm ? [{ id, kind: node.kind, norm, open: !node.talkStatus }] : [];
  });
  const seenNorms: string[] = [];
  const uniqueItems: ExtractItem[] = [];
  const evidenceUpdates: DiffOutput["ops"] = [];
  const updatedIds = new Set<string>();
  for (const rawItem of items) {
    const body = rawItem.本文.trim();
    const norm = normalizeText(body);
    if (!norm || seenNorms.some((s) => isSimilarText(norm, s))) continue;
    seenNorms.push(norm);
    const kind = normalizeKind(rawItem, body);
    if (kind === null) continue;
    const item = kind === rawItem.種類 ? rawItem : { ...rawItem, 種類: kind };
    const existing = findSimilarNode(norm, kind, existingNodes);
    if (!existing) {
      uniqueItems.push(item);
      continue;
    }
    if (existing.kind === kind && existing.open && !updatedIds.has(existing.id)) {
      updatedIds.add(existing.id);
      evidenceUpdates.push({ op: "update", node: existing.id, evidence });
    }
  }
  return { uniqueItems, evidenceUpdates };
}

const stanceOps = (raw: RemarkExtract, remark: Remark, map: MeetingMap): DiffOutput["ops"] => {
  const targets = new Set(proposalTargets(map).map((target) => target.id));
  const byTarget = new Map<string, NonNullable<RemarkExtract["立場"]>[number][]>();
  for (const stance of raw.立場 ?? []) {
    if (!targets.has(stance.案)) continue;
    byTarget.set(stance.案, [...(byTarget.get(stance.案) ?? []), stance]);
  }
  return [...byTarget.entries()].map(([node, stances]) => ({
    op: "update" as const,
    node,
    evidence: [remark.id],
    positions: stances.map((stance) => ({
      stance: stance.種類,
      evidence: [remark.id],
      ...(blank(stance.条件) ? {} : { condition: stance.条件.trim() }),
      ...(blank(stance.懸念) ? {} : { concern: stance.懸念.trim() }),
    })),
  }));
};

const rawUpdateOps = (raw: RemarkExtract, map: MeetingMap, evidence: readonly string[]): DiffOutput["ops"] => [
  ...(raw.脱線 ?? []).flatMap((item) => item.id === "新しい議題" ? [] : [{ op: "update" as const, node: item.id, digression: item.digression, evidence: [item.evidence] }]),
  ...[...new Set(raw.TODOの完了 ?? [])].flatMap((node) => map.nodes[node]?.todoStatus === "完了" ? [] : [{ op: "update" as const, node, todoStatus: "完了" as const, evidence: [...evidence] }]),
  ...[...new Set(raw.補足の削除 ?? [])].map((node) => ({ op: "delete" as const, node })),
];

const closeOpsFor = (raw: RemarkExtract, topic: string, topicOps: DiffOutput["ops"], map: MeetingMap, ops: DiffOutput["ops"]): DiffOutput["ops"] => {
  const touchedNodes = new Set(ops.flatMap((op) => (op.op === "add" ? [op.parent] : op.op === "update" ? [op.node] : [])));
  if (raw.済み !== "なし" && raw.済み !== topic && !touchedNodes.has(raw.済み)) return [{ op: "close", node: raw.済み }];
  if (topicOps.length === 0 || raw.済み !== "なし") return [];
  const prevOpen = children(map, ROOT_ID).filter((node) => node.kind === "議題" && !node.talkStatus).at(-1);
  if (prevOpen === undefined || children(map, prevOpen.id).length < CROWDED_TOPIC_CHILDREN || touchedNodes.has(prevOpen.id)) return [];
  return [{ op: "close", node: prevOpen.id }];
};

export function toExtractOps(raw: RemarkExtract, remark: Remark, map: MeetingMap, usage: SessionUsage = "meeting"): DiffOutput["ops"] {
  let sequence = 0;
  const nextRef = () => `新${++sequence}`;
  const evidence = [remark.id];
  const { uniqueItems, evidenceUpdates } = partitionItems(raw.項目, map, evidence);

  const { topic, topicOps } = resolveTopic(raw, uniqueItems.length > 0, map, evidence, nextRef, usage);
  const ops: DiffOutput["ops"] = [...topicOps, ...evidenceUpdates];
  const points = new Map(openPoints(map, topic).map((p) => [p.id, p.text]));
  for (const item of uniqueItems) {
    ops.push(...itemToOps(item, topic, points, map, evidence, nextRef));
  }
  ops.push(...stanceOps(raw, remark, map));
  ops.push(...rawUpdateOps(raw, map, evidence));
  ops.push(...closeOpsFor(raw, topic, topicOps, map, ops));
  return ops;
}

const sumUsage = (usages: readonly DiffUsage[]): DiffUsage | undefined => {
  const first = usages[0];
  if (first === undefined) return undefined;
  const sumOptional = (pick: (usage: DiffUsage) => number | undefined) =>
    usages.every((usage) => pick(usage) !== undefined)
      ? usages.reduce((sum, usage) => sum + (pick(usage) ?? 0), 0)
      : undefined;
  const cacheWrite = sumOptional((usage) => usage.cacheWrite);
  const cacheRead = sumOptional((usage) => usage.cacheRead);
  return {
    input: usages.reduce((sum, usage) => sum + usage.input, 0),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    ...(cacheRead === undefined ? {} : { cacheRead }),
    output: usages.reduce((sum, usage) => sum + usage.output, 0),
    model: first.model,
  };
};

const verifyItems = Effect.fnUntraced(function* (
  items: RemarkExtract["項目"],
  remark: Remark,
  recent: DiffInput["recent"],
  verify: NonNullable<ExtractModel["verify"]>,
  usage: SessionUsage,
) {
  const verified: ExtractItem[] = [];
  const usages: DiffUsage[] = [];
  for (const item of items) {
    const body = item.本文.trim();
    const kind = normalizeKind(item, body);
    if (kind === null) continue;
    if (kind !== "決定" && kind !== "TODO") {
      verified.push(kind === item.種類 ? item : { ...item, 種類: kind });
      continue;
    }
    const verdict = yield* verify(verifyOutcomeRequest(kind, body, remark, recent, usage)).pipe(
      Effect.catch(() => Effect.succeed(null)),
    );
    if (verdict?.usage !== undefined) usages.push(verdict.usage);
    const finalKind = verdict === null ? kind : resolveVerifiedKind(kind, verdict);
    if (finalKind !== null) verified.push({ ...item, 種類: finalKind });
  }
  return { verified, usages };
});

export const localExtractUpdaterLayer = ({ extract, verify, katakana }: ExtractModel) => Layer.succeed(DiffUpdater, DiffUpdater.of({
  freshLimit: 1,
  update: Effect.fnUntraced(function* ({ map, recent, fresh, speakerNames, usage }: DiffInput): Effect.fn.Return<DiffOutput, DiffUpdateError> {
    const remark = fresh[0]!;
    const raw = yield* extract(extractRequest(map, recent, remark, speakerNames, usage ?? "meeting"));
    const checked = verify ? yield* verifyItems(raw.項目, remark, recent, verify, usage ?? "meeting") : { verified: raw.項目, usages: [] };
    const verified = { ...raw, 項目: checked.verified };
    const ops = toExtractOps(verified, remark, map, usage ?? "meeting");
    const names = [...(raw.名前 ?? [])];
    const totalUsage = sumUsage([...(raw.usage === undefined ? [] : [raw.usage]), ...checked.usages]);
    return { ops, processedRemarks: 1, ...(names.length > 0 ? { names } : {}), ...(totalUsage === undefined ? {} : { usage: totalUsage }) };
  }),
  katakana,
}));
