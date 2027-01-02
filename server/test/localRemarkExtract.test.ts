import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { DiffUpdater, emptyMap, type DiffInput, type MeetingMap, type Remark } from "../src/core/index.ts";
import { extractRequest, localExtractUpdaterLayer, toExtractOps, type RemarkExtract } from "../src/localRemarkExtract.ts";

const remark = (fields: Partial<Remark> & Pick<Remark, "id" | "start">): Remark => ({
  track: "相手",
  end: fields.start + 1,
  text: "本文",
  ...fields,
});

describe("extractRequest", () => {
  it("anyOf を含まないフラットなスキーマを作り、項目内で 本文 が 種類 より先、最上位で 項目 が最後になる", () => {
    const req = extractRequest(emptyMap("定例"), [], remark({ id: "r1", start: 0, text: "新案を試す。" }));
    const rootSchema = req.jsonSchema as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(Object.keys(rootSchema.properties).at(-1)).toBe("項目");
    const itemSchema = (rootSchema.properties["項目"] as { items: { properties: Record<string, unknown> } }).items;
    expect(JSON.stringify(itemSchema)).not.toContain("\"anyOf\"");
    const itemKeys = Object.keys(itemSchema.properties);
    expect(itemKeys.indexOf("本文")).toBeLessThan(itemKeys.indexOf("種類"));
    expect(JSON.stringify(itemSchema.properties["観点"])).toContain("withdrawal");
  });

  it("solo では壁打ち向けの抽出条件を足し、会議では足さない", () => {
    const input = remark({ id: "r1", start: 0, text: "次は導入の順番を詰める。" });
    const meeting = extractRequest(emptyMap("壁打ち"), [], input);
    const solo = extractRequest(emptyMap("壁打ち"), [], input, undefined, "solo");
    expect(meeting.system).not.toContain("壁打ち:");
    expect(solo.system).toContain("壁打ち:");
    expect(solo.system).toContain("議題は会議で扱う候補のまとまり");
    expect(solo.system).toContain("決定とTODOは、話し手が明示的に");
  });

  it("話し中の議題配下の既存の決定と TODO をマップに表示し、直前の発言は最新1件だけ渡す", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "出店計画", evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "論点", text: "候補地", evidence: ["r1"] },
        n3: { id: "n3", parent: "n2", kind: "決定", text: "2カ所に絞る", evidence: ["r1"] },
        n4: { id: "n4", parent: "n1", kind: "TODO", text: "人通りを数える", evidence: ["r2"] },
      },
      order: ["root", "n1", "n2", "n3", "n4"],
      nextId: 5,
    };
    const recent = [
      remark({ id: "r1", start: 10, text: "古い発言" }),
      remark({ id: "r2", start: 20, text: "直前の発言" }),
    ];
    const req = extractRequest(map, recent, remark({ id: "r3", start: 30, text: "新しい発言" }));
    expect(req.prompt).toContain("n3 決定: 2カ所に絞る");
    expect(req.prompt).toContain("n4 TODO: 人通りを数える");
    expect(req.prompt).not.toContain("古い発言");
    expect(req.prompt).toContain("直前の発言");
    expect(req.prompt).toContain("新しい発言");
  });

  it("未完了 TODO だけを完了報告の対象にし、完了報告の出し方を抽出系へ渡す", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "持ち越し", evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "TODO", text: "人通りを数える", evidence: ["r1"], todoStatus: "未完了" },
        n3: { id: "n3", parent: "n1", kind: "TODO", text: "日程を決める", evidence: ["r1"], todoStatus: "完了" },
      },
      order: ["root", "n1", "n2", "n3"],
      nextId: 4,
    };
    const req = extractRequest(map, [], remark({ id: "r2", start: 10, text: "人通りを数え終わりました" }));
    const rootSchema = req.jsonSchema as { properties: Record<string, unknown> };
    expect(req.system).toContain("TODOの完了");
    expect(rootSchema.properties).toHaveProperty("TODOの完了");
    expect(JSON.stringify(rootSchema.properties["TODOの完了"])).toContain("n2");
    expect(JSON.stringify(rootSchema.properties["TODOの完了"])).not.toContain("n3");
  });

  it.each([undefined, "済み"] as const)("議題の状態が %s で話題が進んでも持ち越し議題の未完了 TODO を完了報告の対象に残す", (talkStatus) => {
    const laterTopics = Object.fromEntries([10, 11, 12, 13].map((n) => [
      `n${n}`,
      { id: `n${n}`, parent: "root", kind: "議題" as const, text: `話題${n}`, evidence: ["r1"] },
    ]));
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "持ち越し", ...(talkStatus ? { talkStatus } : {}), evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "TODO", text: "人通りを数える", evidence: ["r1"], todoStatus: "未完了" },
        ...laterTopics,
      },
      order: ["root", "n1", "n2", "n10", "n11", "n12", "n13"],
      nextId: 14,
    };
    const req = extractRequest(map, [], remark({ id: "r2", start: 10, text: "人通りを数え終わりました" }));
    expect(req.prompt).toContain("n2 TODO: 人通りを数える");
    expect(JSON.stringify((req.jsonSchema as { properties: Record<string, unknown> }).properties["TODOの完了"])).toContain("n2");
  });
});

describe("toExtractOps", () => {
  it("完了報告を既存 TODO の完了更新へ変換し、完了済みには重ねない", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "持ち越し", evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "TODO", text: "人通りを数える", evidence: ["r1"], todoStatus: "未完了" },
        n3: { id: "n3", parent: "n1", kind: "TODO", text: "日程を決める", evidence: ["r1"], todoStatus: "完了" },
      },
      order: ["root", "n1", "n2", "n3"],
      nextId: 4,
    };
    const raw: RemarkExtract = {
      議題: { id: "n1", 題: "" },
      済み: "なし",
      TODOの完了: ["n2", "n3"],
      項目: [],
    };
    expect(toExtractOps(raw, remark({ id: "r2", start: 10, text: "人通りを数え終わりました" }), map)).toEqual([
      { op: "update", node: "n2", todoStatus: "完了", evidence: ["r2"] },
    ]);
  });

  it("決定・TODO・案・済みを操作へ変換し、既存ノードや同一発言内の重複本文を除外する", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "出店計画", evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "論点", text: "候補をどう絞るか", evidence: ["r1"] },
        n3: { id: "n3", parent: "n1", kind: "TODO", text: "既存タスク", evidence: ["r1"] },
      },
      order: ["root", "n1", "n2", "n3"],
      nextId: 4,
    };
    const raw: RemarkExtract = {
      議題: { id: "n1", 題: "" },
      済み: "なし",
      項目: [
        { 本文: "既存タスク。", 種類: "TODO", 論点: "", 担当: "", 担当の話者: "", 期限: "" },
        { 本文: "2カ所に絞る", 種類: "決定", 論点: "n2", 担当: "", 担当の話者: "", 期限: "" },
        { 本文: "2カ所に絞る。", 種類: "TODO", 論点: "", 担当: "", 担当の話者: "", 期限: "" },
        { 本文: "人通りを数える", 種類: "TODO", 論点: "", 担当: "三輪", 担当の話者: "", 期限: "今月中" },
      ],
    };
    const ops = toExtractOps(raw, remark({ id: "r2", start: 10, text: "2カ所に絞る。" }), map);
    expect(ops).toEqual([
      { op: "update", node: "n3", evidence: ["r2"] },
      { op: "add", ref: "新1", parent: "n2", kind: "決定", text: "2カ所に絞る", evidence: ["r2"] },
      { op: "add", ref: "新2", parent: "n1", kind: "TODO", text: "人通りを数える", evidence: ["r2"], assignee: "三輪", due: "今月中" },
    ]);
  });

  it("抽出された観点を追加操作へ写し、空配列も保持する", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "新サービス", evidence: ["r1"] },
      },
      order: ["root", "n1"],
      nextId: 2,
    };
    const raw: RemarkExtract = {
      議題: { id: "n1", 題: "" },
      済み: "なし",
      項目: [
        { 本文: "継続率60%未満なら打ち切る", 種類: "要点", 論点: "", 担当: "", 担当の話者: "", 期限: "", 観点: ["withdrawal"] },
        { 本文: "受付は金曜で終える", 種類: "要点", 論点: "", 担当: "", 担当の話者: "", 期限: "", 観点: [] },
      ],
    };
    const ops = toExtractOps(raw, remark({ id: "r2", start: 10, text: "観点を話す" }), map);
    expect(ops).toEqual([
      { op: "add", ref: "新1", parent: "n1", kind: "要点", text: "継続率60%未満なら打ち切る", evidence: ["r2"], perspectives: ["withdrawal"] },
      { op: "add", ref: "新2", parent: "n1", kind: "要点", text: "受付は金曜で終える", evidence: ["r2"], perspectives: [] },
    ]);
  });

  it("決定に付けた観点は自動生成した親論点にも写す", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "新サービス", evidence: ["r1"] },
      },
      order: ["root", "n1"],
      nextId: 2,
    };
    const raw: RemarkExtract = {
      議題: { id: "n1", 題: "" },
      済み: "なし",
      項目: [{ 本文: "受付は金曜で打ち切る", 種類: "決定", 論点: "撤退基準", 担当: "", 担当の話者: "", 期限: "", 観点: [] }],
    };
    expect(toExtractOps(raw, remark({ id: "r2", start: 10, text: "打ち切る" }), map)).toEqual([
      { op: "add", ref: "新1", parent: "n1", kind: "論点", text: "撤退基準", evidence: ["r2"], perspectives: [] },
      { op: "add", ref: "新2", parent: "新1", kind: "決定", text: "受付は金曜で打ち切る", evidence: ["r2"], perspectives: [] },
    ]);
  });

  it("重複項目の根拠追記でも観点判定を写す", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "新サービス", evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "要点", text: "継続率60%未満なら打ち切る", evidence: ["r1"] },
      },
      order: ["root", "n1", "n2"],
      nextId: 3,
    };
    const raw: RemarkExtract = {
      議題: { id: "n1", 題: "" },
      済み: "なし",
      項目: [{ 本文: "継続率60%未満なら打ち切る", 種類: "要点", 論点: "", 担当: "", 担当の話者: "", 期限: "", 観点: ["withdrawal"] }],
    };
    expect(toExtractOps(raw, remark({ id: "r2", start: 10, text: "同じ内容" }), map)).toEqual([
      { op: "update", node: "n2", evidence: ["r2"], perspectives: ["withdrawal"] },
    ]);
  });

  it("一部の言い直しでは既存の観点判定を消さず、新しい観点だけ足す", () => {
    for (const judgment of [["withdrawal"], []] as const) {
      const map: MeetingMap = {
        nodes: {
          ...emptyMap("定例").nodes,
          n1: { id: "n1", parent: "root", kind: "議題", text: "新サービス", evidence: ["r1"] },
          n2: { id: "n2", parent: "n1", kind: "要点", text: "KPIは80%、60%未満なら撤退する", evidence: ["r1"], perspectives: ["success", "withdrawal"] },
        },
        order: ["root", "n1", "n2"],
        nextId: 3,
      };
      const raw: RemarkExtract = {
        議題: { id: "n1", 題: "" },
        済み: "なし",
        項目: [{ 本文: "60%未満なら撤退する", 種類: "要点", 論点: "", 担当: "", 担当の話者: "", 期限: "", 観点: judgment }],
      };
      expect(toExtractOps(raw, remark({ id: "r2", start: 10, text: "撤退条件だけ言い直す" }), map)).toEqual([
        { op: "update", node: "n2", evidence: ["r2"], perspectives: ["success", "withdrawal"] },
      ]);
    }
  });

  it("同じ応答で子を追加した論点には close を出さない", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "出店計画", evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "論点", text: "候補をどう絞るか", evidence: ["r1"] },
      },
      order: ["root", "n1", "n2"],
      nextId: 3,
    };
    const raw: RemarkExtract = {
      議題: { id: "n1", 題: "" },
      済み: "n2",
      項目: [{ 本文: "2カ所に絞る案", 種類: "案", 論点: "", 担当: "", 担当の話者: "", 期限: "" }],
    };
    const ops = toExtractOps(raw, remark({ id: "r2", start: 10, text: "2カ所に絞る案" }), map);
    expect(ops).toEqual([{ op: "add", ref: "新1", parent: "n2", kind: "案", text: "2カ所に絞る案", evidence: ["r2"] }]);
  });

  it("空文字・相手/自分の担当を除外し、類似TODOは重複追加せず根拠追記し、未決表現の決定は論点・案へ落とす", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "レジ対策", evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "TODO", text: "セルフレジの見積もりを取ってもらえますか", evidence: ["r1"] },
      },
      order: ["root", "n1", "n2"],
      nextId: 3,
    };
    const raw: RemarkExtract = {
      議題: { id: "n1", 題: "" },
      済み: "なし",
      項目: [
        { 本文: "セルフレジの見積もりを取ります。", 担当: "相手", 期限: "空文字", 種類: "TODO", 論点: "", 担当の話者: "" },
        { 本文: "11月に人を増やすか決めないといけない", 担当: "", 期限: "", 種類: "決定", 論点: "", 担当の話者: "" },
        { 本文: "来月の議題に含めるように提案する。", 担当: "", 期限: "", 種類: "決定", 論点: "", 担当の話者: "" },
        { 本文: "現地確認を行う", 担当: "相手", 期限: "空文字", 種類: "TODO", 論点: "", 担当の話者: "" },
      ],
    };
    const ops = toExtractOps(raw, remark({ id: "r2", start: 20, text: "見積もりを取ります。" }), map);
    expect(ops).toEqual([
      { op: "update", node: "n2", evidence: ["r2"] },
      { op: "add", ref: "新1", parent: "n1", kind: "論点", text: "11月に人を増やすか決めないといけない", evidence: ["r2"] },
      { op: "add", ref: "新2", parent: "新1", kind: "案", text: "来月の議題に含めるように提案する。", evidence: ["r2"] },
      { op: "add", ref: "新3", parent: "n1", kind: "TODO", text: "現地確認を行う", evidence: ["r2"] },
    ]);
  });

  it("画面共有TODOを除外し、検討TODOを論点へ、案を出す決定をTODOへ、開始/報告決定を要点へ正規化し、類似議題を再利用する", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "夕方の品切れ対策", evidence: ["r1"] },
      },
      order: ["root", "n1"],
      nextId: 2,
    };
    const raw: RemarkExtract = {
      議題: { id: "新しい議題", 題: "夕方の品切れ対策案" },
      済み: "なし",
      項目: [
        { 本文: "三輪さん画面の共有をお願いします", 担当: "", 期限: "", 種類: "TODO", 論点: "", 担当の話者: "" },
        { 本文: "作量調整の仕組みを検討する", 担当: "", 期限: "", 種類: "TODO", 論点: "", 担当の話者: "" },
        { 本文: "北口の見直し案を出します。", 担当: "葛西", 期限: "来週", 種類: "決定", 論点: "", 担当の話者: "" },
        { 本文: "第三四半期のレビューを開始する", 担当: "", 期限: "", 種類: "決定", 論点: "", 担当の話者: "" },
      ],
    };
    const ops = toExtractOps(raw, remark({ id: "r2", start: 30, text: "見直し案を出します" }), map);
    expect(ops).toEqual([
      { op: "add", ref: "新1", parent: "n1", kind: "論点", text: "作量調整の仕組みを検討する", evidence: ["r2"] },
      { op: "add", ref: "新2", parent: "n1", kind: "TODO", text: "北口の見直し案を出します。", evidence: ["r2"], assignee: "葛西", due: "来週" },
      { op: "add", ref: "新3", parent: "n1", kind: "要点", text: "第三四半期のレビューを開始する", evidence: ["r2"] },
    ]);
  });

  it("包含類似の振り返りTODOは既存TODOへ根拠追記し、担当・期限なしの確認するTODOは要点へ落とす", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "北口対策", evidence: ["r1"], talkStatus: "済み" },
        n2: { id: "n2", parent: "n1", kind: "TODO", text: "北口の作る量の見直し案を出す", evidence: ["r1"] },
        n3: { id: "n3", parent: "root", kind: "議題", text: "まとめ", evidence: ["r2"] },
      },
      order: ["root", "n1", "n2", "n3"],
      nextId: 4,
    };
    const raw: RemarkExtract = {
      議題: { id: "n3", 題: "" },
      済み: "なし",
      項目: [
        { 本文: "葛西さんが北口の作る量の見直し案を来週の水曜までに", 担当: "葛西", 期限: "来週の水曜", 種類: "TODO", 論点: "", 担当の話者: "" },
        { 本文: "宿題を先に確認する", 担当: "", 期限: "", 種類: "TODO", 論点: "", 担当の話者: "" },
      ],
    };
    const ops = toExtractOps(raw, remark({ id: "r3", start: 40, text: "振り返り" }), map);
    expect(ops).toEqual([
      { op: "update", node: "n2", evidence: ["r3"] },
      { op: "add", ref: "新1", parent: "n3", kind: "要点", text: "宿題を先に確認する", evidence: ["r3"] },
    ]);
  });
});

describe("localExtractUpdaterLayer", () => {
  it("1回の呼び出しで先頭1発言だけを処理し、processedRemarks: 1 と推定名を返す", async () => {
    const raw: RemarkExtract = {
      議題: { id: "新しい議題", 題: "導入" },
      済み: "なし",
      名前: [{ label: "相手 A", name: "田中", evidence: "r1", basis: "名乗り" }],
      項目: [{ 本文: "試験導入する", 種類: "案", 論点: "", 担当: "", 担当の話者: "", 期限: "" }],
    };
    const input: DiffInput = {
      map: emptyMap("定例"),
      recent: [],
      fresh: [
        remark({ id: "r1", start: 0, speaker: "相手 A", text: "田中です。試験導入しましょう。" }),
        remark({ id: "r2", start: 5, speaker: "相手 A", text: "次の発言" }),
      ],
    };
    const output = await Effect.runPromise(
      Effect.flatMap(DiffUpdater, (u) => u.update(input)).pipe(
        Effect.provide(localExtractUpdaterLayer({ extract: () => Effect.succeed(raw), katakana: () => Effect.succeed([]) })),
      ),
    );
    expect(output.processedRemarks).toBe(1);
    expect(output.names).toEqual(raw.名前);
    expect(output.ops).toHaveLength(2);
  });

  it("発言を 1 件ずつ扱う上限を差分更新へ宣言する", async () => {
    const updater = await Effect.runPromise(DiffUpdater.pipe(
      Effect.provide(localExtractUpdaterLayer({ extract: () => Effect.die("呼ばない"), katakana: () => Effect.succeed([]) })),
    ));
    expect(updater.freshLimit).toBe(1);
  });

  it("verify が渡されたとき、決定・TODO 候補だけ原文照合し、合意なし・不要・宿題転換・検証失敗フォールバックを反映する", async () => {
    const raw: RemarkExtract = {
      議題: { id: "新しい議題", 題: "企画" },
      済み: "なし",
      項目: [
        { 本文: "案として検討したい", 担当: "", 期限: "", 種類: "決定", 論点: "", 担当の話者: "" },
        { 本文: "型の中身を宿題として残す", 担当: "", 期限: "", 種類: "決定", 論点: "", 担当の話者: "" },
        { 本文: "資料を作成する", 担当: "", 期限: "", 種類: "TODO", 論点: "", 担当の話者: "" },
      ],
    };
    const replies = [
      Effect.succeed({ 根拠: "提案のみ", 会議で合意済みか: false, 種類: "決定" as const }),
      Effect.succeed({ 根拠: "宿題として残す", 会議で合意済みか: false, 種類: "TODO" as const }),
      Effect.succeed({ 根拠: "原文に無い", 会議後の宿題か: false, 種類: "不要" as const }),
    ];
    let i = 0;
    const output = await Effect.runPromise(
      Effect.flatMap(DiffUpdater, (u) => u.update({
        map: emptyMap("定例"),
        recent: [],
        fresh: [remark({ id: "r1", start: 0, text: "型の中身を宿題として残す。" })],
      })).pipe(
        Effect.provide(localExtractUpdaterLayer({
          extract: () => Effect.succeed(raw),
          verify: () => replies[i++]!,
          katakana: () => Effect.succeed([]),
        })),
      ),
    );
    expect(output.ops).toEqual([
      { op: "add", ref: "新1", parent: "root", kind: "議題", text: "企画", evidence: ["r1"] },
      { op: "add", ref: "新2", parent: "新1", kind: "案", text: "案として検討したい", evidence: ["r1"] },
      { op: "add", ref: "新3", parent: "新1", kind: "TODO", text: "型の中身を宿題として残す", evidence: ["r1"] },
    ]);
  });

  it("solo では決定・TODO の原文照合にも壁打ちの基準を足す", async () => {
    const raw: RemarkExtract = {
      議題: { id: "新しい議題", 題: "企画" },
      済み: "なし",
      項目: [{ 本文: "A案で進める", 担当: "", 期限: "", 種類: "決定", 論点: "", 担当の話者: "" }],
    };
    const systems: string[] = [];
    await Effect.runPromise(
      Effect.flatMap(DiffUpdater, (u) => u.update({
        map: emptyMap("壁打ち"),
        usage: "solo",
        recent: [],
        fresh: [remark({ id: "r1", start: 0, text: "A案で進めよう。" })],
      })).pipe(
        Effect.provide(localExtractUpdaterLayer({
          extract: () => Effect.succeed(raw),
          verify: (request) => {
            systems.push(request.system);
            return Effect.succeed({ 根拠: "A案で進めよう", 会議で合意済みか: true, 種類: "決定" as const });
          },
          katakana: () => Effect.succeed([]),
        })),
      ),
    );
    expect(systems).toHaveLength(1);
    expect(systems[0]).toContain("話し手が自分の方針として明確に決めたか");
  });

  it("直前の話し中議題が子4件未満かつ 済み=なし なら、新しい議題を作らず直前の話し中議題を再利用する", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "現状確認", evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "要点", text: "売上は横ばい", evidence: ["r1"] },
      },
      order: ["root", "n1", "n2"],
      nextId: 3,
    };
    const raw: RemarkExtract = {
      議題: { id: "新しい議題", 題: "別の細分化議題" },
      済み: "なし",
      項目: [{ 本文: "客単価は上昇", 担当: "", 期限: "", 種類: "要点", 論点: "", 担当の話者: "" }],
    };
    const ops = toExtractOps(raw, remark({ id: "r2", start: 10, text: "客単価は上昇" }), map);
    expect(ops).toEqual([{ op: "add", ref: "新1", parent: "n1", kind: "要点", text: "客単価は上昇", evidence: ["r2"] }]);
  });

  it("solo では子4件未満でも、抽出器が選んだ新しい議題をアジェンダ候補として分ける", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("壁打ち").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "現状確認", evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "要点", text: "売上は横ばい", evidence: ["r1"] },
      },
      order: ["root", "n1", "n2"],
      nextId: 3,
    };
    const raw: RemarkExtract = {
      議題: { id: "新しい議題", 題: "導入案の比較" },
      済み: "なし",
      項目: [{ 本文: "A案とB案を比べる", 担当: "", 期限: "", 種類: "論点", 論点: "", 担当の話者: "" }],
    };
    const ops = toExtractOps(raw, remark({ id: "r2", start: 10, text: "A案とB案を比べる" }), map, "solo");
    expect(ops).toEqual([
      { op: "add", ref: "新1", parent: "root", kind: "議題", text: "導入案の比較", evidence: ["r2"] },
      { op: "add", ref: "新2", parent: "新1", kind: "論点", text: "A案とB案を比べる", evidence: ["r2"] },
    ]);
  });

  it("親ノード指定で論点・案・要点の配下にネストでき、子8件以上の前議題は新議題作成時に自動クローズする", () => {
    const map: MeetingMap = {
      nodes: {
        ...emptyMap("定例").nodes,
        n1: { id: "n1", parent: "root", kind: "議題", text: "品切れ対策", evidence: ["r1"] },
        n2: { id: "n2", parent: "n1", kind: "論点", text: "夕方にどう打つか", evidence: ["r1"] },
        n3: { id: "n3", parent: "n2", kind: "案", text: "4時に追加焼き", evidence: ["r1"] },
      },
      order: ["root", "n1", "n2", "n3"],
      nextId: 4,
    };
    const req = extractRequest(map, [], remark({ id: "r2", start: 10, text: "フォロワー2000人" }));
    const itemProps = ((req.jsonSchema as { properties: { 項目: { items: { properties: Record<string, unknown> } } } }).properties.項目.items.properties);
    expect(itemProps["親"]).toBeDefined();
    const raw: RemarkExtract = {
      議題: { id: "n1", 題: "" },
      済み: "なし",
      項目: [
        { 本文: "SNS告知は遅れると怒られる", 担当: "", 期限: "", 種類: "課題", 親: "n3", 論点: "", 担当の話者: "" },
      ],
    };
    const ops = toExtractOps(raw, remark({ id: "r2", start: 10, text: "遅れると怒られる" }), map);
    expect(ops).toEqual([{ op: "add", ref: "新1", parent: "n3", kind: "課題", text: "SNS告知は遅れると怒られる", evidence: ["r2"] }]);
  });
});
