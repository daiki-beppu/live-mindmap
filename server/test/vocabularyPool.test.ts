import { describe, expect, it } from "@effect/vitest";
import { Effect, Stream } from "effect";
import {
  beginPoolSession,
  emptyPool,
  finishPoolSession,
  forgetPoolWord,
  noteModelReadings,
  provisionalScreenPoolWords,
  formatPoolTable,
  POOL_DROP_AFTER_SESSIONS,
  sessionVocabularyUsage,
  VOCABULARY_READING_UPDATE_SESSIONS,
  type SessionWordEvidence,
  type VocabularyPool,
} from "../src/core/vocabularyPool.ts";

const K = POOL_DROP_AFTER_SESSIONS;

type Usage = Parameters<typeof finishPoolSession>[1];
const word = (surface: string, flags: { spoken?: boolean; user?: boolean; romaji?: string | null; evidence?: SessionWordEvidence } = {}) => ({
  surface,
  romaji: flags.romaji === undefined ? `yomi-${surface}` : flags.romaji,
  spoken: flags.spoken ?? false,
  user: flags.user ?? false,
  ...(flags.evidence === undefined ? {} : { evidence: flags.evidence }),
});
const usageOf = (session: number, ...words: ReturnType<typeof word>[]): Usage => ({ session, words });
const surfaces = (pool: VocabularyPool) => pool.words.map((w) => w.surface).sort();
const entry = (pool: VocabularyPool, surface: string) => pool.words.find((w) => w.surface === surface);

const runSession = (pool: VocabularyPool, words: ReturnType<typeof word>[]) => {
  const begun = beginPoolSession(pool);
  return finishPoolSession(begun.pool, usageOf(begun.session, ...words));
};

describe("定数", () => {
  it("古くなった語を落とすセッション数は 20（置き値。1 か所の定数）", () => {
    expect(POOL_DROP_AFTER_SESSIONS).toBe(20);
  });
});

describe("beginPoolSession（開始）", () => {
  it("空の溜まりから始めると、セッションの番号は 1 で、始めたセッションの数が 1 になり、語は無い", () => {
    expect(beginPoolSession(emptyPool)).toEqual({ pool: { sessions: 1, words: [] }, session: 1, words: [] });
  });

  it("始めたセッションの数を 1 つ進め、溜まりの語を読みごとそのまま返す（語は変えない）", () => {
    const pool: VocabularyPool = {
      sessions: 4,
      words: [
        { surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 3 },
        { surface: "Zendesk", romaji: "zendesuku", source: "user", lastSpoken: 0 },
      ],
    };
    const begun = beginPoolSession(pool);
    expect(begun.session).toBe(5);
    expect(begun.pool).toEqual({ sessions: 5, words: pool.words });
    expect(begun.words).toEqual(pool.words);
  });
});

describe("finishPoolSession（終了）", () => {
  it("話された語は、読みと最後に話されたセッションの番号つきで溜まりに入る（出どころ spoken）", () => {
    const pool = finishPoolSession({ sessions: 1, words: [] }, usageOf(1, word("港南店", { spoken: true, romaji: "kounanten" })));
    expect(pool).toEqual({ sessions: 1, words: [{ surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 1 }] });
  });

  it("共有画面に映っただけで話されなかった語（話された印も足した印も無い語）は溜まりに入らない", () => {
    const pool = finishPoolSession({ sessions: 1, words: [] }, usageOf(1, word("Zendesk"), word("港南店", { spoken: true })));
    expect(surfaces(pool)).toEqual(["港南店"]);
  });

  it("利用者が足した語は、話されなくても溜まりに入る（出どころ user、最後に話されたセッションは 0）", () => {
    const pool = finishPoolSession({ sessions: 1, words: [] }, usageOf(1, word("葛西", { user: true, romaji: "kasai" })));
    expect(pool).toEqual({ sessions: 1, words: [{ surface: "葛西", romaji: "kasai", source: "user", lastSpoken: 0 }] });
  });

  it("足した語は、話されなくても、何セッションたっても溜まりから落ちない", () => {
    let pool = runSession(emptyPool, [word("葛西", { user: true })]);
    for (let n = 0; n < K * 3; n++) pool = runSession(pool, [word("葛西")]);
    expect(pool.sessions).toBe(K * 3 + 1);
    expect(entry(pool, "葛西")).toMatchObject({ source: "user" });
  });

  it("話された語は、続く K−1 セッション話されなくても残り、K セッション話されなかった終了時に落ちる", () => {
    let pool = runSession(emptyPool, [word("港南店", { spoken: true })]);
    for (let n = 2; n <= K; n++) {
      pool = runSession(pool, [word("港南店")]);
      expect(entry(pool, "港南店")).toBeDefined();
    }
    pool = runSession(pool, [word("港南店")]);
    expect(entry(pool, "港南店")).toBeUndefined();
    expect(pool.sessions).toBe(K + 1);
  });

  it("溜まりの語が、そのセッションのログに現れなくても、同じ規則で古くなって落ちる", () => {
    let pool: VocabularyPool = { sessions: 1, words: [{ surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 1 }] };
    for (let n = 2; n <= K; n++) pool = runSession(pool, []);
    expect(entry(pool, "港南店")).toBeDefined();
    pool = runSession(pool, []);
    expect(entry(pool, "港南店")).toBeUndefined();
  });

  it("途中でもう一度話された語は、最後に話されたセッションの番号が更新され、その分だけ長く残る", () => {
    let pool = runSession(emptyPool, [word("港南店", { spoken: true })]);
    for (let n = 2; n < K; n++) pool = runSession(pool, []);
    pool = runSession(pool, [word("港南店", { spoken: true })]);
    expect(entry(pool, "港南店")).toMatchObject({ lastSpoken: K });
    for (let n = K + 1; n < 2 * K; n++) pool = runSession(pool, []);
    expect(entry(pool, "港南店")).toBeDefined();
    pool = runSession(pool, []);
    expect(entry(pool, "港南店")).toBeUndefined();
  });

  it("足した語が話されると、最後に話されたセッションが更新される。足した語の印は残る（落ちない）", () => {
    let pool = runSession(emptyPool, [word("葛西", { user: true })]);
    pool = runSession(pool, [word("葛西", { spoken: true })]);
    expect(entry(pool, "葛西")).toMatchObject({ source: "user", lastSpoken: 2 });
  });

  it("話された語を、あとで利用者が足すと、足した語になって落ちなくなる", () => {
    let pool = runSession(emptyPool, [word("港南店", { spoken: true })]);
    pool = runSession(pool, [word("港南店", { user: true })]);
    expect(entry(pool, "港南店")).toMatchObject({ source: "user", lastSpoken: 1 });
    for (let n = 0; n < K * 2; n++) pool = runSession(pool, []);
    expect(entry(pool, "港南店")).toBeDefined();
  });

  it("溜まりにすでに読みがある語は、その読みを使う（今回の読みで上書きしない）。無い語は今回の読みを使う", () => {
    const pool = finishPoolSession(
      { sessions: 2, words: [{ surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 1 }] },
      usageOf(2, word("港南店", { spoken: true, romaji: "別の読み" }), word("Zendesk", { spoken: true, romaji: "zendesuku" })),
    );
    expect(entry(pool, "港南店")).toMatchObject({ romaji: "kounanten", lastSpoken: 2 });
    expect(entry(pool, "Zendesk")).toMatchObject({ romaji: "zendesuku" });
  });

  it("読みが作れなかった語（romaji が null）でも、話された語なら読みの証拠を集めるため溜まりに入る。話されなければ入らない", () => {
    const pool = finishPoolSession(emptyPool, usageOf(1, word("謎", { spoken: true, romaji: null })));
    expect(pool.words).toEqual([{ surface: "謎", romaji: null, source: "spoken", lastSpoken: 1 }]);
    expect(finishPoolSession(emptyPool, usageOf(1, word("画面だけ", { romaji: null }))).words).toEqual([]);
  });

  it("読みが作れなかった足した語は、romaji null の足した語として溜まりに残り、何セッションたっても落ちない。user でなくなれば今までどおり除く", () => {
    let pool = finishPoolSession(emptyPool, usageOf(1, word("足した", { user: true, romaji: null })));
    expect(pool.words).toEqual([{ surface: "足した", romaji: null, source: "user", lastSpoken: 0 }]);
    for (let n = 0; n < K * 3; n++) pool = runSession(pool, []);
    expect(entry(pool, "足した")).toMatchObject({ romaji: null, source: "user", lastSpoken: 0 });
  });

  it("溜まりに romaji null の足した語があるとき、後のセッションで読みが分かればその読みで埋まる。user の読みが null なら溜まりの読みを保つ", () => {
    const pool = finishPoolSession(
      { sessions: 2, words: [{ surface: "葛西", romaji: null, source: "user", lastSpoken: 0 }, { surface: "港南店", romaji: "kounanten", source: "user", lastSpoken: 0 }] },
      usageOf(2, word("葛西", { user: true, romaji: "kasai" }), word("港南店", { user: true, romaji: null })),
    );
    expect(entry(pool, "葛西")).toMatchObject({ romaji: "kasai", source: "user" });
    expect(entry(pool, "港南店")).toMatchObject({ romaji: "kounanten" });
  });

  it("利用者が読みつきで足した語（user かつ romaji が非 null）は、溜まりの既存の読みを上書きする", () => {
    const pool = finishPoolSession(
      {
        sessions: 2,
        words: [
          { surface: "新羽", romaji: "shinba", source: "spoken", lastSpoken: 1 },
          { surface: "久我", romaji: "kuga-old", source: "user", lastSpoken: 0 },
        ],
      },
      usageOf(2, word("新羽", { user: true, romaji: "nippa" }), word("久我", { user: true, romaji: "kuga" })),
    );
    expect(entry(pool, "新羽")).toMatchObject({ romaji: "nippa", source: "user", lastSpoken: 1 });
    expect(entry(pool, "久我")).toMatchObject({ romaji: "kuga", source: "user", lastSpoken: 0 });
  });

  it("始めたセッションの数は、溜まりの数とログのセッション番号の大きい方になる", () => {
    expect(finishPoolSession({ sessions: 5, words: [] }, usageOf(3)).sessions).toBe(5);
    expect(finishPoolSession({ sessions: 0, words: [] }, usageOf(3)).sessions).toBe(3);
  });

  it("同じ使われ方で 2 回終えても結果が変わらない（cli restore を繰り返しても溜まりは同じ）", () => {
    const start: VocabularyPool = { sessions: 7, words: [{ surface: "古い", romaji: "furui", source: "spoken", lastSpoken: 2 }] };
    const usage = usageOf(7, word("港南店", { spoken: true }), word("葛西", { user: true }), word("Zendesk"));
    const once = finishPoolSession(start, usage);
    expect(finishPoolSession(once, usage)).toEqual(once);
  });

  it("語数に上限は設けない（落ちない語を 500 語入れても全部残る）", () => {
    const many = Array.from({ length: 500 }, (_, i) => word(`語${i}`, { spoken: true }));
    expect(finishPoolSession(emptyPool, usageOf(1, ...many)).words).toHaveLength(500);
  });

  it("入力の溜まりを書き換えない", () => {
    const start: VocabularyPool = { sessions: 1, words: [{ surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 1 }] };
    const snapshot = structuredClone(start);
    finishPoolSession(start, usageOf(2, word("葛西", { user: true })));
    expect(start).toEqual(snapshot);
  });
});

describe("finishPoolSession の自動改善（Issue #2271）", () => {
  const speech = (romaji: string): SessionWordEvidence => ({ exactReadings: [romaji] });

  it("古いログを再適用しても新しい証拠の回数と最終セッションを戻さない", () => {
    const usage = (session: number) => usageOf(session, word("三輪", { spoken: true, evidence: {
      screen: true, exactReadings: ["miwa"], speechReadings: ["miwa"], missed: { reading: true }, replacements: { total: 3, common: 2 },
    } }));
    const pool = finishPoolSession(finishPoolSession(emptyPool, usage(1)), usage(2));
    expect(finishPoolSession(pool, usage(1))).toEqual(pool);
    expect(formatPoolTable(pool)).toContain("共通語の置換 4");
  });

  it("正しい表記が発言に出た読みが 1 セッションだけでは読みを変えず、証拠のセッション数だけを残す。同じ終了を2回適用しても数え直さない", () => {
    const usage = usageOf(2, word("三輪", { spoken: true, romaji: "sanrin", evidence: speech("miwa") }));
    const once = finishPoolSession({ sessions: 1, words: [{ surface: "三輪", romaji: "sanrin", source: "spoken", lastSpoken: 1 }] }, usage);
    expect(entry(once, "三輪")).toMatchObject({
      romaji: "sanrin",
      evidence: { exactReadings: [{ romaji: "miwa", sessions: 1, lastSession: 2 }] },
    });
    expect(finishPoolSession(once, usage)).toEqual(once);
  });

  it("正しい表記の読みとモデルの読みが一致し、別の 2 セッションで確かまれば読みを自動修正し、古い読みを履歴に残す", () => {
    let pool: VocabularyPool = { sessions: 1, words: [{ surface: "三輪", romaji: "sanrin", source: "spoken", lastSpoken: 1 }] };
    pool = noteModelReadings(pool, 1, ["三輪"], new Map([["三輪", "miwa"]]));
    pool = finishPoolSession(pool, usageOf(2, word("三輪", { spoken: true, romaji: "sanrin", evidence: speech("miwa") })));
    const second = usageOf(3, word("三輪", { spoken: true, romaji: "sanrin", evidence: speech("miwa") }));
    pool = finishPoolSession(pool, second);
    expect(entry(pool, "三輪")).toEqual({
      surface: "三輪",
      romaji: "miwa",
      source: "spoken",
      lastSpoken: 3,
      evidence: { readingModelCheckedSession: 1 },
      autoRead: true,
      readingHistory: [{ romaji: "sanrin", untilSession: 3, reason: "auto-reading" }],
    });
    expect(finishPoolSession(pool, second)).toEqual(pool);
  });

  it("正しい表記に付く読みだけでは自動修正しない（tokenizer の読みを単独の証拠にしない）", () => {
    let pool: VocabularyPool = { sessions: 1, words: [{ surface: "三輪", romaji: "sanrin", source: "spoken", lastSpoken: 1 }] };
    pool = finishPoolSession(pool, usageOf(2, word("三輪", { spoken: true, romaji: "sanrin", evidence: speech("miwa") })));
    pool = finishPoolSession(pool, usageOf(3, word("三輪", { spoken: true, romaji: "sanrin", evidence: speech("miwa") })));
    expect(entry(pool, "三輪")).toMatchObject({ romaji: "sanrin" });
    expect(entry(pool, "三輪")?.autoRead).toBeUndefined();
  });

  it("自動修正には別のセッションの証拠が要る（同じセッションで何回観測しても 1 と数える設計なので変わらない）", () => {
    expect(VOCABULARY_READING_UPDATE_SESSIONS).toBe(2);
    const pool = finishPoolSession(
      { sessions: 1, words: [{ surface: "三輪", romaji: "sanrin", source: "spoken", lastSpoken: 1 }] },
      usageOf(2, word("三輪", { spoken: true, romaji: "sanrin", evidence: speech("miwa") })),
    );
    expect(entry(pool, "三輪")).toMatchObject({ romaji: "sanrin" });
    expect(entry(pool, "三輪")?.autoRead).toBeUndefined();
  });

  it("読みの証拠が割れているときは自動修正しない", () => {
    const pool = finishPoolSession(
      {
        sessions: 3,
        words: [{
          surface: "三輪",
          romaji: "sanrin",
          source: "spoken",
          lastSpoken: 3,
          evidence: {
            exactReadings: [
              { romaji: "miwa", sessions: 2, lastSession: 3 },
              { romaji: "minowa", sessions: 2, lastSession: 3 },
            ],
          },
        }],
      },
      usageOf(4, word("三輪", { spoken: true, romaji: "sanrin" })),
    );
    expect(entry(pool, "三輪")).toMatchObject({ romaji: "sanrin" });
    expect(entry(pool, "三輪")?.autoRead).toBeUndefined();
  });

  it("利用者が足した語の読みは、発言の証拠がそろっても自動で上書きしない", () => {
    let pool: VocabularyPool = { sessions: 1, words: [{ surface: "新羽", romaji: "shinba", source: "user", lastSpoken: 0 }] };
    pool = finishPoolSession(pool, usageOf(2, word("新羽", { user: true, romaji: "shinba", evidence: speech("nippa") })));
    pool = finishPoolSession(pool, usageOf(3, word("新羽", { user: true, romaji: "shinba", evidence: speech("nippa") })));
    expect(entry(pool, "新羽")).toMatchObject({ romaji: "shinba", source: "user" });
    expect(entry(pool, "新羽")?.autoRead).toBeUndefined();
  });

  it("読みが無い語でも、正しい表記の読みとモデルの読みが 2 セッションで一致すれば読みを埋める", () => {
    let pool = finishPoolSession(emptyPool, usageOf(1, word("謎", { spoken: true, romaji: null, evidence: speech("nazo") })));
    pool = noteModelReadings(pool, 1, ["謎"], new Map([["謎", "nazo"]]));
    expect(entry(pool, "謎")).toMatchObject({ romaji: null });
    pool = finishPoolSession(pool, usageOf(2, word("謎", { spoken: true, romaji: null, evidence: speech("nazo") })));
    expect(entry(pool, "謎")).toMatchObject({
      romaji: "nazo",
      autoRead: true,
      readingHistory: [{ romaji: null, untilSession: 2, reason: "auto-reading" }],
    });
  });

  it("モデルが示した読みに、発音らしさの裏付けが別の 2 セッションあれば読みを自動修正する", () => {
    let pool: VocabularyPool = { sessions: 1, words: [{ surface: "三輪", romaji: "sanrin", source: "spoken", lastSpoken: 1 }] };
    pool = noteModelReadings(pool, 2, ["三輪"], new Map([["三輪", "miwa"]]));
    expect(entry(pool, "三輪")?.evidence).toMatchObject({
      readingModelCheckedSession: 2,
      readingCandidates: [{ romaji: "miwa", modelSessions: 1, lastModelSession: 2 }],
    });
    pool = finishPoolSession(pool, usageOf(3, word("三輪", { spoken: true, romaji: "sanrin", evidence: { speechReadings: ["miwa"] } })));
    expect(entry(pool, "三輪")).toMatchObject({ romaji: "sanrin" });
    const second = usageOf(4, word("三輪", { spoken: true, romaji: "sanrin", evidence: { speechReadings: ["miwa"] } }));
    pool = finishPoolSession(pool, second);
    expect(entry(pool, "三輪")).toMatchObject({ romaji: "miwa", autoRead: true });
    expect(finishPoolSession(pool, second)).toEqual(pool);
  });

  it("画面の候補は確かめるまで次回の語彙へ持ち越さず、発音の裏付けで読みが確かまれば持ち越す語になる", () => {
    let pool: VocabularyPool = {
      sessions: 1,
      words: [{
        surface: "三輪",
        romaji: "sanrin",
        source: "screen",
        lastSpoken: 0,
        evidence: { readingCandidates: [{ romaji: "miwa", modelSessions: 1, lastModelSession: 1, speechSessions: 1, lastSpeechSession: 1 }] },
      }],
    };
    expect(beginPoolSession(pool).words).toEqual([]);
    pool = finishPoolSession(pool, usageOf(2, word("三輪", { romaji: "sanrin", evidence: { speechReadings: ["miwa"] } })));
    expect(entry(pool, "三輪")).toMatchObject({ source: "spoken", romaji: "miwa", autoRead: true });
    expect(beginPoolSession(pool).words.map((w) => w.surface)).toEqual(["三輪"]);
  });

  it("画面に出ただけの語は、モデルの読みが今の読みと違うときだけ確かめる候補として残す", () => {
    const usage = usageOf(1,
      word("三輪", { romaji: "sanrin", evidence: { screen: true } }),
      word("港南", { romaji: "kounan", evidence: { screen: true } }),
    );
    const provisional = provisionalScreenPoolWords(usage, 1, new Map([["三輪", "miwa"], ["港南", "kounan"]]));
    expect(provisional).toEqual([{
      surface: "三輪",
      romaji: "sanrin",
      source: "screen",
      lastSpoken: 0,
      evidence: {
        screenSessions: 1,
        lastScreenSession: 1,
        readingModelCheckedSession: 1,
        readingCandidates: [{ romaji: "miwa", modelSessions: 1, lastModelSession: 1 }],
      },
    }]);
  });

  it("発音らしさだけでは読みを変えず、モデルが候補を返した読みだけが自動修正に使える", () => {
    let pool: VocabularyPool = { sessions: 1, words: [{ surface: "三輪", romaji: "sanrin", source: "spoken", lastSpoken: 1 }] };
    pool = finishPoolSession(pool, usageOf(2, word("三輪", { spoken: true, romaji: "sanrin", evidence: { speechReadings: ["miwa"] } })));
    pool = finishPoolSession(pool, usageOf(3, word("三輪", { spoken: true, romaji: "sanrin", evidence: { speechReadings: ["miwa"] } })));
    expect(entry(pool, "三輪")).toMatchObject({ romaji: "sanrin" });
    expect(entry(pool, "三輪")?.autoRead).toBeUndefined();
  });
});

describe("溜まりの性質（Formal Spec: invPoolOnlySpokenOrUser・invAgedOutDropped・invUserMarkOnlyInPool・invBounded）", () => {
  const lcg = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

  it.each([1, 2, 3, 4, 5, 6, 7, 8])("乱数の系列 %i: どのセッションの終了後でも 4 つの性質が成り立つ", (seed) => {
    const random = lcg(seed);
    const names = ["a", "b", "c", "d", "e", "f"];
    let pool: VocabularyPool = emptyPool;
    for (let n = 1; n <= K * 3; n++) {
      const begun = beginPoolSession(pool);
      expect(begun.session).toBe(n);
      const present = new Set(begun.words.map((w) => w.surface));
      const words = names.flatMap((name) => {
        const user = random() < 0.08;
        const spoken = random() < 0.2;
        const onScreen = random() < 0.3;
        if (!user && !spoken && !onScreen && !present.has(name)) return [];
        return [word(name, { user, spoken })];
      });
      pool = finishPoolSession(begun.pool, usageOf(begun.session, ...words));
      expect(pool.sessions).toBe(n);
      for (const w of pool.words) expect(w.lastSpoken).toBeGreaterThanOrEqual(0);
      for (const w of pool.words) expect(w.lastSpoken).toBeLessThanOrEqual(pool.sessions);
      for (const w of pool.words) expect(w.source === "user" || w.lastSpoken > 0).toBe(true);
      for (const w of pool.words) if (w.source !== "user") expect(pool.sessions - w.lastSpoken).toBeLessThan(K);
      expect(new Set(pool.words.map((w) => w.surface)).size).toBe(pool.words.length);
    }
  });
});

describe("sessionVocabularyUsage（ログの行から、そのセッションの語の使われ方を導く）", () => {
  const start = { type: "start", title: "t" };
  const remark = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ type: "remark", remark: { id, track: "相手", start: 0, end: 1, text }, ...extra });
  const vocab = (...words: { surface: string; romaji: string | null; source: "user" | "screen" | "carried"; autoRead?: boolean }[]) => ({ type: "vocab", words });
  const usageFromLog = (events: ReadonlyArray<unknown>, commonWords: ReadonlySet<string> = new Set(), candidateReadings: ReadonlyMap<string, ReadonlyArray<string>> = new Map()) => sessionVocabularyUsage(Stream.fromIterable(events), commonWords, candidateReadings);
  const utterance = (...tokens: ReadonlyArray<readonly [string, string]>) => {
    let location = 0;
    const words = tokens.map(([surface, romaji]) => {
      const word = { surface, romaji, location, length: surface.length };
      location += surface.length;
      return word;
    });
    return { raw: tokens.map(([surface]) => surface).join(""), words };
  };
  const byName = (words: ReadonlyArray<{ surface: string; evidence?: SessionWordEvidence }>) => Object.fromEntries(words.map((w) => [w.surface, w]));

  it.effect("空の表記は読みの検索対象にしない", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "", romaji: null, source: "screen" }),
      remark("r1", "三輪", utterance(["三輪", "miwa"])),
    ]);
    expect(usage?.words).toEqual([]);
  }));

  it.effect("vocab-pool の行のセッション番号と、vocab の行の語ごとの「話された／足した」を返す。補正で出た語は今の規則で再現できるときだけ話された語にする", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 3 },
      vocab({ surface: "港南店", romaji: "kounanten", source: "screen" }),
      remark("r1", "港南店に行きます", utterance(["江南", "kounan"], ["店", "ten"], ["に", "ni"], ["行き", "iki"], ["ます", "masu"])),
      vocab(
        { surface: "Zendesk", romaji: "zendesuku", source: "screen" },
        { surface: "葛西", romaji: "kasai", source: "user" },
        { surface: "渋谷", romaji: null, source: "carried" },
      ),
    ]);
    expect(usage?.session).toBe(3);
    const words = byName(usage!.words);
    expect(words["港南店"]).toEqual({ surface: "港南店", romaji: "kounanten", spoken: true, user: false, evidence: { screen: true, replacements: { total: 1, common: 0 } } });
    expect(words["Zendesk"]).toMatchObject({ surface: "Zendesk", romaji: "zendesuku", spoken: false, user: false });
    expect(words["葛西"]).toEqual({ surface: "葛西", romaji: "kasai", spoken: false, user: true });
    expect(words["渋谷"]).toEqual({ surface: "渋谷", romaji: null, spoken: false, user: false });
    expect(usage!.words).toHaveLength(4);
  }));

  it.effect("vocab の行が発言より後ろにあっても、それより前の発言で話された語と判定する", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([start, { type: "vocab-pool", session: 1 }, remark("r1", "港南店に行きます"), vocab({ surface: "港南店", romaji: "kounanten", source: "user" })]);
    expect(byName(usage!.words)["港南店"]).toMatchObject({ spoken: true, user: true });
  }));

  it.effect("直さずに正しい表記で出た語（raw も words も無い発言）も話された語になる", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([start, { type: "vocab-pool", session: 1 }, vocab({ surface: "港南店", romaji: "kounanten", source: "screen" }), remark("r1", "港南店に行きます")]);
    expect(byName(usage!.words)["港南店"]).toMatchObject({ spoken: true });
  }));

  it.effect("直す前の本文（raw）にしか無い語は話された語にしない（直した後の発言で決める）", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([start, { type: "vocab-pool", session: 1 }, vocab({ surface: "江南店", romaji: "kounanten", source: "screen" }), remark("r1", "港南店に行きます", { raw: "江南店に行きます" })]);
    expect(byName(usage!.words)["江南店"]).toMatchObject({ spoken: false });
  }));

  it.effect("今の規則で再現できない誤った補正でしか出ない語は、話された語にしない", () => Effect.gen(function* () {
    const original = utterance(["で", "de"], ["えっ", "e"], ["と", "to"]);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "Date", romaji: "deito", source: "screen" }),
      remark("r1", "Date", original),
    ], new Set(["で", "えっ", "と"]));
    expect(byName(usage!.words)["Date"]).toMatchObject({ spoken: false });
  }));

  it.effect("正しく再現できる補正で出た語は、話された語に残す", () => Effect.gen(function* () {
    const original = utterance(["ズーム", "zūmu"], ["で", "de"]);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "Zoom", romaji: "zūmu", source: "screen" }),
      remark("r1", "Zoomで", original),
    ], new Set(["ズーム"]));
    expect(byName(usage!.words)["Zoom"]).toMatchObject({ spoken: true });
  }));

  it.effect("読みを自動修正した持ち越し語の保護も再補正に使い、同音の画面語の正しい補正を話された語に残す", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab(
        { surface: "三輪", romaji: "miwa", source: "carried", autoRead: true },
        { surface: "美和", romaji: "miwa", source: "screen" },
      ),
      remark("r1", "美和", utterance(["三和", "miwa"])),
    ]);
    expect(byName(usage!.words)["美和"]).toMatchObject({ spoken: true });
  }));

  it.effect("読みを手動で上書きした持ち越し語は autoRead を外して再補正し、漢字から漢字への補正を話された語に残す", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "三輪", romaji: "miwa", source: "carried", autoRead: true }),
      vocab({ surface: "三輪", romaji: "miwa", source: "user" }),
      remark("r1", "三輪", utterance(["美和", "miwa"])),
    ]);
    expect(byName(usage!.words)["三輪"]).toMatchObject({ spoken: true });
  }));

  it.effect("読みを手動で上書きした持ち越し語は、実際の補正と同じく同点候補の後ろへ移して再補正する", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "三輪", romaji: "miwa", source: "carried", autoRead: true }),
      vocab({ surface: "美和", romaji: "miwa", source: "screen" }),
      vocab({ surface: "三輪", romaji: "miwa", source: "user" }),
      remark("r1", "美和", utterance(["三和", "miwa"])),
    ]);
    expect(byName(usage!.words)["美和"]).toMatchObject({ spoken: true });
  }));

  it.effect("再補正と保存本文が一致する長い発言でも英字の補正語を残す", () => Effect.gen(function* () {
    const suffix = "あ".repeat(1000);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "Zoom", romaji: "zūmu", source: "screen" }),
      remark("r1", "Zoom" + suffix, utterance(["ズーム", "zūmu"], [suffix, "a"])),
    ]);
    expect(byName(usage!.words)["Zoom"]).toMatchObject({ spoken: true });
  }));

  it.effect("再補正と別の位置にしかない漢字の補正語は残さない", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "美和", romaji: "miwa", source: "screen" }),
      remark("r1", "三和と美和", utterance(["三和", "miwa"], ["と", "to"], ["未明", "mimei"])),
    ]);
    expect(byName(usage!.words)["美和"]).toMatchObject({ spoken: false });
  }));

  it.effect("隣の語の補正が変わっても、位置が合う漢字の補正語は残す", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "美和", romaji: "miwa", source: "screen" }),
      remark("r1", "和美和", utterance(["三和", "miwa"], ["美", "mi"])),
    ]);
    expect(byName(usage!.words)["美和"]).toMatchObject({ spoken: true });
  }));

  it.effect("隣の語の読み修正で再現が変わっても、位置が合う英字の補正語は残す", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab(
        { surface: "Zoom", romaji: "zūmu", source: "screen" },
        { surface: "Note", romaji: "nooto", source: "screen" },
      ),
      remark("r1", "ZoomNoteと", utterance(["ズーム", "zūmu"], ["MN", "emenu"], ["と", "to"])),
    ]);
    expect(byName(usage!.words)["Zoom"]).toMatchObject({ spoken: true });
  }));

  it.effect("省略記号で正規化後の位置がずれても、位置が合う英字の補正語は残す", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab(
        { surface: "Zoom", romaji: "zūmu", source: "screen" },
        { surface: "HAI", romaji: "hai", source: "screen" },
      ),
      remark("r1", "……Zoomで会議にHAIた", utterance(["……", ""], ["ズーム", "zūmu"], ["で", "de"], ["会議", "kaigi"], ["に", "ni"], ["入っ", "hai"], ["た", "ta"])),
    ], new Set(["入っ"]));
    expect(byName(usage!.words)["Zoom"]).toMatchObject({ spoken: true });
  }));

  it.effect("後の読み修正で再現できる補正でも、保存本文の別の英字語の一部なら残さない", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "HAI", romaji: "hai", source: "screen" }),
      remark("r1", "OpenHAIハイ", utterance(["OpenHAI", "openhai"], ["ハイ", "hai"])),
    ]);
    expect(byName(usage!.words)["HAI"]).toMatchObject({ spoken: false });
  }));

  it.effect("正しい補正の直後に英数字が続いても、再現できる語は話された語に残す", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "Zoom", romaji: "zūmu", source: "screen" }),
      remark("r1", "ZoomAPI", utterance(["ズーム", "zūmu"], ["API", "api"])),
    ]);
    expect(byName(usage!.words)["Zoom"]).toMatchObject({ spoken: true });
  }));

  it.effect("隣の誤補正が現在の規則で戻っても、位置が合う正しい英字語は話された語に残す", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab(
        { surface: "Zoom", romaji: "zūmu", source: "screen" },
        { surface: "HAI", romaji: "hai", source: "screen" },
      ),
      remark("r1", "ZoomHAIた", utterance(["ズーム", "zūmu"], ["入っ", "hai"], ["た", "ta"])),
    ], new Set(["入っ"]));
    expect(byName(usage!.words)["Zoom"]).toMatchObject({ spoken: true });
    expect(byName(usage!.words)["HAI"]).toMatchObject({ spoken: false });
  }));

  it.effect("後続の英字と文字が重なっても、正しく補正された語は話された語に残す", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "Zoom", romaji: "zūmu", source: "screen" }),
      remark("r1", "Zoomonline", utterance(["ズーム", "zūmu"], ["online", "online"])),
    ]);
    expect(byName(usage!.words)["Zoom"]).toMatchObject({ spoken: true });
  }));

  it.effect("記号を含む語彙が隣にあっても、位置が合う英字語は話された語に残す", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab(
        { surface: "Zoom", romaji: "zūmu", source: "screen" },
        { surface: "C++", romaji: "cpp", source: "screen" },
      ),
      remark("r1", "ZoomC++", utterance(["ズーム", "zūmu"], ["未明", "mimei"])),
    ]);
    expect(byName(usage!.words)["Zoom"]).toMatchObject({ spoken: true });
  }));

  it.effect("補正語に続く句読点だけでは、別の英字語の一部とみなさない", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "Zoom", romaji: "zūmu", source: "screen" }),
      remark("r1", "Zoom!", utterance(["ズーム", "zūmu"], ["未明", "mimei"])),
    ]);
    expect(byName(usage!.words)["Zoom"]).toMatchObject({ spoken: true });
  }));

  it.effect("再補正した語が保存本文では別の英字語の一部なら、話された語にしない", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "HAI", romaji: "hai", source: "screen" }),
      remark("r1", "CHAI", utterance(["ハイ", "hai"])),
    ]);
    expect(byName(usage!.words)["HAI"]).toMatchObject({ spoken: false });
  }));

  it.effect("再補正が別の位置で出した英字語と、保存本文の部分一致を混同しない", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "HAI", romaji: "hai", source: "screen" }),
      remark("r1", "ハイ CHAI", utterance(["ハイ", "hai"], [" ", " "], ["CHAI", "chai"])),
    ]);
    expect(byName(usage!.words)["HAI"]).toMatchObject({ spoken: false });
  }));

  it.effect("英字の語は、別の英単語の一部に出ただけでは話された語にしない", () => Effect.gen(function* () {
    const partial = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "AI", romaji: "ai", source: "screen" }),
      remark("r1", "OpenAIを使う"),
    ]);
    expect(byName(partial!.words)["AI"]).toMatchObject({ spoken: false });
    const standalone = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "AI", romaji: "ai", source: "screen" }),
      remark("r1", "AIを使う"),
    ]);
    expect(byName(standalone!.words)["AI"]).toMatchObject({ spoken: true });
  }));

  it.effect("共有画面の lines に出ただけの語は話された語にならない", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "Zendesk", romaji: "zendesuku", source: "screen" }),
      { type: "screen", start: 1, image: null, lines: ["Zendesk 導入"] },
      remark("r1", "別の話をします"),
    ]);
    expect(byName(usage!.words)["Zendesk"]).toMatchObject({ spoken: false, user: false });
  }));

  it.effect("表記は NFKC・小文字でそろえて比べる（全角・大文字小文字の違いは同じ語）", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([start, { type: "vocab-pool", session: 1 }, vocab({ surface: "Zendesk", romaji: "zendesuku", source: "user" }), remark("r1", "ｚｅｎｄｅｓｋを使います")]);
    expect(byName(usage!.words)["Zendesk"]).toMatchObject({ spoken: true, user: true });
  }));

  it.effect("同じ語が複数の vocab の行に出たら、足した行が 1 つでもあれば足した語で、読みは最初に出た null でない値", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 2 },
      vocab({ surface: "葛西", romaji: null, source: "carried" }),
      vocab({ surface: "葛西", romaji: "kasai", source: "user" }),
      vocab({ surface: "葛西", romaji: "別", source: "screen" }),
    ]);
    expect(usage!.words).toEqual([{ surface: "葛西", romaji: "kasai", spoken: false, user: true, evidence: { screen: true } }]);
  }));

  it.effect("carried に古い読みがあっても、同じセッションの user の行に非 null の読みがあれば user の読みで上書きする", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 2 },
      vocab({ surface: "新羽", romaji: "shinba", source: "carried" }),
      vocab({ surface: "新羽", romaji: "nippa", source: "user" }),
    ]);
    expect(usage!.words).toEqual([{ surface: "新羽", romaji: "nippa", spoken: false, user: true }]);
  }));

  it.effect("正しい表記が raw に出たとき、語ごとの romaji を読みの証拠にする。vocab の行より前の発言でも集める", () => Effect.gen(function* () {
    const original = utterance(["三輪", "miwa"], ["さん", "san"]);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      remark("r1", "三輪さん", original),
      vocab({ surface: "三輪", romaji: "sanrin", source: "screen" }),
    ]);
    expect(byName(usage!.words)["三輪"]).toMatchObject({ evidence: { screen: true, exactReadings: ["miwa"] } });
  }));

  it.effect("同じ発言で読みが 2 通りに切れるときは、そのセッションの読みの証拠にしない", () => Effect.gen(function* () {
    const original = utterance(["三輪", "miwa"], ["三輪", "minowa"]);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "三輪", romaji: "sanrin", source: "screen" }),
      remark("r1", "三輪三輪", original),
    ]);
    expect(byName(usage!.words)["三輪"]?.evidence?.exactReadings).toBeUndefined();
  }));

  it.effect("読みが近いのに補正の下限へ届かない語は、効かなかった理由を読み違いとして集める", () => Effect.gen(function* () {
    const original = utterance(["サリリン", "saririn"], ["。", ""]);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "三輪", romaji: "sanrin", source: "screen" }),
      remark("r1", "サリリン。", original),
    ]);
    expect(byName(usage!.words)["三輪"]?.evidence?.missed).toEqual({ reading: true });
  }));

  it.effect("読みは合うのにふつうの語の一覧で止められた語は、理由を共通語として集める", () => Effect.gen(function* () {
    const original = utterance(["江南", "kounan"], ["に", "ni"]);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "港南", romaji: "kounan", source: "screen" }),
      remark("r1", "江南に", original),
    ], new Set(["江南"]));
    expect(byName(usage!.words)["港南"]?.evidence?.missed).toEqual({ common: true });
  }));

  it.effect("読みは近いのに補正の守りで止められた語は、理由を突合不足として集める", () => Effect.gen(function* () {
    const original = utterance(["お野村", "nonomuru"]);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "野々村", romaji: "nonomura", source: "screen" }),
      remark("r1", "お野村", original),
    ]);
    expect(byName(usage!.words)["野々村"]?.evidence?.missed).toEqual({ matching: true });
  }));

  it.effect("ふつうの語の区間を書き換えた語は、置き換えの証拠と共通語への置き換え数を集める。区間の本文は証拠に残さない", () => Effect.gen(function* () {
    const original = utterance(["ズーム", "zūmu"], ["で", "de"]);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "Zoom", romaji: "zūmu", source: "screen" }),
      remark("r1", "Zoomで", original),
    ], new Set(["ズーム"]));
    expect(byName(usage!.words)["Zoom"]?.evidence).toMatchObject({ replacements: { total: 1, common: 1 } });
    expect(JSON.stringify(byName(usage!.words)["Zoom"]?.evidence)).not.toContain("ズーム");
  }));

  it.effect("語彙に入る前の発言は、効かなかった理由の証拠にしない", () => Effect.gen(function* () {
    const original = utterance(["江南", "kounan"]);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      remark("r1", "江南", original),
      vocab({ surface: "港南", romaji: "kounan", source: "screen" }),
    ], new Set(["江南"]));
    expect(byName(usage!.words)["港南"]?.evidence?.missed).toBeUndefined();
  }));

  it.effect("モデルが示した読みに近い誤認識があれば、その読みを発音の証拠にする。正しい表記が強く読み取れる発言では証拠にしない", () => Effect.gen(function* () {
    const misheard = utterance(["宮", "miya"], ["さん", "san"]);
    const correct = utterance(["三輪", "sanrin"], ["さん", "san"]);
    const candidates = new Map([["三輪", ["miwa"]]]);
    const usage = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "三輪", romaji: "sanrin", source: "screen" }),
      remark("r1", "宮さん", misheard),
      remark("r2", "三輪さん", correct),
    ], new Set(), candidates);
    expect(byName(usage!.words)["三輪"]?.evidence?.speechReadings).toEqual(["miwa"]);
    const withoutCandidate = yield* usageFromLog([
      start,
      { type: "vocab-pool", session: 1 },
      vocab({ surface: "三輪", romaji: "sanrin", source: "screen" }),
      remark("r1", "宮さん", misheard),
    ]);
    expect(byName(withoutCandidate!.words)["三輪"]?.evidence?.speechReadings).toBeUndefined();
  }));

  it.effect("vocab-pool の行が無いログ（play のフォルダ・古いログ）は undefined を返す", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([start, vocab({ surface: "港南店", romaji: "kounanten", source: "user" }), remark("r1", "港南店")]);
    expect(usage).toBeUndefined();
  }));

  it.effect("知らない種類の行は読み飛ばす", () => Effect.gen(function* () {
    const usage = yield* usageFromLog([start, { type: "jev" }, { type: "vocab-pool", session: 2 }, { type: "intake-restarted", trigger: "auto" }]);
    expect(usage).toEqual({ session: 2, words: [] });
  }));

  it.effect("項目が壊れた vocab の行は、その行の位置つきで InvalidLogEvent になる", () => Effect.gen(function* () {
    const error = yield* Effect.flip(usageFromLog([start, { type: "vocab-pool", session: 1 }, { type: "vocab", words: "壊れた" }]));
    expect(error).toMatchObject({ _tag: "InvalidLogEvent", index: 2 });
  }));
});

describe("forgetPoolWord（Issue #646: forget）", () => {
  const pool: VocabularyPool = {
    sessions: 5,
    words: [
      { surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 4 },
      { surface: "Zendesk", romaji: "zendesuku", source: "user", lastSpoken: 0 },
    ],
  };

  it("表記が完全一致した語だけを除き、始めたセッションの数とほかの語はそのまま", () => {
    expect(forgetPoolWord(pool, "港南店")).toEqual({ sessions: 5, words: [pool.words[1]] });
    expect(forgetPoolWord(pool, "Zendesk")).toEqual({ sessions: 5, words: [pool.words[0]] });
  });

  it("入力の溜まりを書き換えない", () => {
    const before = JSON.stringify(pool);
    forgetPoolWord(pool, "港南店");
    expect(JSON.stringify(pool)).toBe(before);
  });

  it("溜まりに無い語は undefined", () => {
    expect(forgetPoolWord(pool, "葛西")).toBeUndefined();
    expect(forgetPoolWord(emptyPool, "港南店")).toBeUndefined();
  });

  it("正規化（NFKC・小文字）までは広げない: 大小・全角半角が違う表記は別の語で、undefined", () => {
    expect(forgetPoolWord(pool, "zendesk")).toBeUndefined();
    expect(forgetPoolWord(pool, "Ｚendesk")).toBeUndefined();
  });

  it("消した語を覚えない: 除いた後に話されれば、終了時に溜まりへ入り直す", () => {
    const forgotten = forgetPoolWord(pool, "港南店")!;
    const begun = beginPoolSession(forgotten);
    expect(begun.words.map((w) => w.surface)).toEqual(["Zendesk"]);
    const finished = finishPoolSession(begun.pool, usageOf(begun.session, word("港南店", { spoken: true, romaji: "kounanten" })));
    expect(entry(finished, "港南店")).toEqual({ surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 6 });
  });

  it("消した語は、話されも足されもしなければ、終了時にも溜まりへ入らない", () => {
    const forgotten = forgetPoolWord(pool, "港南店")!;
    const finished = runSession(forgotten, [word("港南店")]);
    expect(surfaces(finished)).toEqual(["Zendesk"]);
  });
});

describe("formatPoolTable（Issue #646: list）", () => {
  const table = (pool: VocabularyPool) => formatPoolTable(pool).split("\n");

  it("ヘッダ・区切り・語ごとの行の Markdown 表で、末尾は改行。行は溜まりの順", () => {
    const text = formatPoolTable({
      sessions: 10,
      words: [
        { surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 7 },
        { surface: "Zendesk", romaji: "zendesuku", source: "spoken", lastSpoken: 10 },
      ],
    });
    expect(text).toBe([
      "| 表記 | 読み | 出どころ | 最後に話されてからのセッション数 | 自動改善 |",
      "| --- | --- | --- | --- | --- |",
      "| 港南店 | kounanten | 話された語 | 3 | - |",
      "| Zendesk | zendesuku | 話された語 | 0 | - |",
      "",
    ].join("\n"));
  });

  it("足した語は「足した語」。一度も話されていない（lastSpoken 0）語は数ではなく「未」、話されたことのある足した語は数", () => {
    const rows = table({
      sessions: 4,
      words: [
        { surface: "葛西", romaji: "kasai", source: "user", lastSpoken: 0 },
        { surface: "港南店", romaji: "kounanten", source: "user", lastSpoken: 2 },
      ],
    });
    expect(rows.slice(2, 4)).toEqual(["| 葛西 | kasai | 足した語 | 未 | - |", "| 港南店 | kounanten | 足した語 | 2 | - |"]);
  });

  it("溜まりが空なら、表ではなく空だと分かる 1 行（末尾は改行）", () => {
    const text = formatPoolTable(emptyPool);
    expect(text.endsWith("\n")).toBe(true);
    expect(text.trimEnd().split("\n")).toHaveLength(1);
    expect(text).not.toContain("|");
    expect(text.trim().length).toBeGreaterThan(0);
  });

  it("表記の `|` はセルを壊さないようエスケープする", () => {
    const rows = table({ sessions: 1, words: [{ surface: "a|b", romaji: null, source: "user", lastSpoken: 0 }] });
    expect(rows[2]).toBe("| a\\|b | 不明 | 足した語 | 未 | - |");
  });
});
