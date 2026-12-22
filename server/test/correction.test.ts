import { describe, expect, it } from "vitest";
import { correctRemark, inspectTermMatch, placeCorrectionForCaptions, type VocabularyWord, type Word } from "../src/core/index.ts";

// 語の読み（romaji）は、実際の CFStringTokenizer（ja）が返した値（macOS で確認）を使う。

type Token = readonly [surface: string, romaji: string];

const utterance = (...tokens: Token[]): { text: string; words: Word[] } => {
  let location = 0;
  const words = tokens.map(([surface, romaji]) => {
    const word = { surface, romaji, location, length: surface.length };
    location += surface.length;
    return word;
  });
  return { text: tokens.map(([surface]) => surface).join(""), words };
};

const vocab = (surface: string, romaji: string, source?: VocabularyWord["source"]): VocabularyWord =>
  source === undefined ? { surface, romaji } : { surface, romaji, source };

const correct = (vocabulary: VocabularyWord[], ...tokens: Token[]) => correctWith([], vocabulary, ...tokens);

const correctWith = (commonWords: readonly string[], vocabulary: VocabularyWord[], ...tokens: Token[]) => {
  const { text, words } = utterance(...tokens);
  return correctRemark(vocabulary, text, words, new Set(commonWords));
};

const PUNCT: Token = ["。", "｡"];

describe("correctRemark: 正しく直す", () => {
  it("自動で読みを直した漢字の語は同音の漢字を守り、カナを直す", () => {
    const learned = { ...vocab("三輪", "miwa", "carried"), autoRead: true };
    expect(correct([learned], ["美和", "miwa"], ["さん", "san"]).text).toBe("美和さん");
    expect(correct([learned], ["ミワ", "miwa"], ["さん", "san"]).text).toBe("三輪さん");
    expect(correct([vocab("三輪", "miwa", "user")], ["美和", "miwa"]).text).toBe("三輪");
  });

  const cases: Array<{
    name: string;
    vocabulary: VocabularyWord[];
    tokens: Token[];
    text: string;
    replacement: { location: number; length: number; span: string; surface: string; score: number };
  }> = [
    {
      name: "ノーション→Notion（長音記号を外した読みで完全一致）",
      vocabulary: [vocab("Notion", "nōshon")],
      tokens: [["ノー", "nō"], ["ション", "shon"], ["で", "de"], ["管理", "kanri"], ["し", "shi"], ["ます", "masu"], PUNCT],
      text: "Notionで管理します。",
      replacement: { location: 0, length: 5, span: "ノーション", surface: "Notion", score: 1 },
    },
    {
      name: "全デスク→Zendesk（2 語の区間。前後のひらがなの語は含めない）",
      vocabulary: [vocab("Zendesk", "zendesuku")],
      tokens: [["今日", "kyou"], ["は", "ha"], ["全", "zen"], ["デスク", "desuku"], ["で", "de"], ["確認", "kakunin"], ["し", "shi"], ["ます", "masu"], PUNCT],
      text: "今日はZendeskで確認します。",
      replacement: { location: 3, length: 4, span: "全デスク", surface: "Zendesk", score: 1 },
    },
    {
      name: "江南店→港南店（読みが同じ別の表記）",
      vocabulary: [vocab("港南店", "kounanten")],
      tokens: [["江南", "kounan"], ["店", "ten"], ["に", "ni"], ["行き", "iki"], ["ます", "masu"]],
      text: "港南店に行きます",
      replacement: { location: 0, length: 3, span: "江南店", surface: "港南店", score: 1 },
    },
    {
      name: "野野村→野々村（2 語に割れた区間を 1 語に直す）",
      vocabulary: [vocab("野々村", "nonomura")],
      tokens: [["野", "no"], ["野村", "nomura"], ["さん", "san"], ["です", "desu"]],
      text: "野々村さんです",
      replacement: { location: 0, length: 3, span: "野野村", surface: "野々村", score: 1 },
    },
    {
      name: "スワッガー→Swagger（小さいカナ。トークナイザの suwa~tsu を落として suwaga にそろえる）",
      vocabulary: [vocab("Swagger", "suwagā")],
      tokens: [["スワッ", "suwa~tsu"], ["ガー", "gā"], ["を", "wo"], ["作る", "tsukuru"]],
      text: "Swaggerを作る",
      replacement: { location: 0, length: 5, span: "スワッガー", surface: "Swagger", score: 1 },
    },
    {
      name: "トゥイッチ→Twitch（小さいカナの ~ を外した読みで完全一致）",
      vocabulary: [vocab("Twitch", "to~uitchi")],
      tokens: [["トゥイッチ", "to~uitchi"], ["を", "wo"], ["見る", "miru"]],
      text: "Twitchを見る",
      replacement: { location: 0, length: 5, span: "トゥイッチ", surface: "Twitch", score: 1 },
    },
    {
      name: "ou は o に寄せて比べる（長音の書き分けを同じ読みとして扱う）",
      vocabulary: [vocab("港南店", "kōnanten")],
      tokens: [["江南", "kounan"], ["店", "ten"]],
      text: "港南店",
      replacement: { location: 0, length: 3, span: "江南店", surface: "港南店", score: 1 },
    },
  ];

  it.each(cases)("$name", ({ vocabulary, tokens, text, replacement }) => {
    const result = correct(vocabulary, ...tokens);
    expect(result.text).toBe(text);
    expect(result.replacements).toEqual([replacement]);
  });

  it("5 語の区間まで直せる", () => {
    const result = correct([vocab("Quick", "kakikukeko")], ["カ", "ka"], ["キ", "ki"], ["ク", "ku"], ["ケ", "ke"], ["コ", "ko"]);
    expect(result.text).toBe("Quick");
    expect(result.replacements).toEqual([{ location: 0, length: 5, span: "カキクケコ", surface: "Quick", score: 1 }]);
  });

  it("補助平面の文字（UTF-16 で 2 コード単位）が前にあっても、置き換えの位置は UTF-16 で本文に合う", () => {
    const result = correct([vocab("港南店", "kounanten")], ["𠮷", ""], ["野家", "noe"], ["で", "de"], ["江南", "kounan"], ["店", "ten"]);
    expect(result.text).toBe("𠮷野家で港南店");
    expect(result.replacements).toEqual([{ location: 5, length: 3, span: "江南店", surface: "港南店", score: 1 }]);
  });

  it("離れた 2 か所は、それぞれ別の置き換えとして、元の本文の位置で返る", () => {
    const result = correct(
      [vocab("Zendesk", "zendesuku"), vocab("港南店", "kounanten")],
      ["全", "zen"], ["デスク", "desuku"], ["と", "to"], ["江南", "kounan"], ["店", "ten"],
    );
    expect(result.text).toBe("Zendeskと港南店");
    expect([...result.replacements].sort((a, b) => a.location - b.location)).toEqual([
      { location: 0, length: 4, span: "全デスク", surface: "Zendesk", score: 1 },
      { location: 5, length: 3, span: "江南店", surface: "港南店", score: 1 },
    ]);
  });
});

describe("correctRemark: 英字の略語（1 字ずつの読み）", () => {
  it("SKU（romaji: SKU）がカタカナの 1 字読み（エスケイユー）を置き換える", () => {
    const result = correct([vocab("SKU", "SKU")], ["エスケイユー", "esukeiyū"], ["を", "wo"], ["増やす", "fuyasu"]);
    expect(result.text).toBe("SKUを増やす");
    expect(result.replacements).toEqual([{ location: 0, length: 6, span: "エスケイユー", surface: "SKU", score: 1 }]);
  });

  it("SKU（romaji: SKU）が混在表記（スケU: suke + yū）を近似一致で置き換える", () => {
    const result = correct([vocab("SKU", "SKU")], ["スケ", "suke"], ["U", "yū"], ["ごと", "goto"]);
    expect(result.text).toBe("SKUごと");
    expect(result.replacements).toHaveLength(1);
    expect(result.replacements[0]).toMatchObject({ location: 0, length: 3, span: "スケU", surface: "SKU" });
    expect(result.replacements[0]!.score).toBeCloseTo(6 / 7, 10);
  });

  it("空白トークンを挟んだエスケ U を SKU に置き換える", () => {
    const result = correct([vocab("SKU", "SKU")], ["エスケ", "esuke"], [" ", ""], ["U", "yū"], ["ごと", "goto"]);
    expect(result.text).toBe("SKUごと");
    expect(result.replacements).toEqual([{ location: 0, length: 5, span: "エスケ U", surface: "SKU", score: 1 }]);
  });

  it("空白トークンを挟んだスケ U を SKU に置き換える", () => {
    const result = correct([vocab("SKU", "SKU")], ["スケ", "suke"], [" ", ""], ["U", "yū"], ["ごと", "goto"]);
    expect(result.text).toBe("SKUごと");
    expect(result.replacements).toHaveLength(1);
    expect(result.replacements[0]).toMatchObject({ location: 0, length: 4, span: "スケ U", surface: "SKU" });
    expect(result.replacements[0]!.score).toBeCloseTo(6 / 7, 10);
  });

  it("句読点を挟んだエスケ、U は区間を区切り置き換えない", () => {
    const result = correct([vocab("SKU", "SKU")], ["エスケ", "esuke"], ["、", "､"], ["U", "yū"], ["ごと", "goto"]);
    expect(result).toEqual({ text: "エスケ、Uごと", replacements: [] });
  });

  it("API（romaji: API）がカタカナの 1 字読み（エーピーアイ）を置き換える", () => {
    const result = correct([vocab("API", "API")], ["エーピーアイ", "ēpīai"], ["で", "de"], ["呼ぶ", "yobu"]);
    expect(result.text).toBe("APIで呼ぶ");
    expect(result.replacements).toEqual([{ location: 0, length: 6, span: "エーピーアイ", surface: "API", score: 1 }]);
  });

  it("すでに英字の略語が本文にある場合は大小文字を問わず直さない", () => {
    expect(correct([vocab("SKU", "SKU")], ["SKU", "SKU"], ["を", "wo"], ["見る", "miru"])).toEqual({
      text: "SKUを見る",
      replacements: [],
    });
    expect(correct([vocab("SKU", "SKU")], ["sku", "sku"], ["を", "wo"], ["見る", "miru"])).toEqual({
      text: "skuを見る",
      replacements: [],
    });
  });

  it("元の romaji キーによる一致も引き続き動く", () => {
    const result = correct([vocab("SQL", "shīkueru")], ["シークエル", "shīkueru"], ["を", "wo"], ["書く", "kaku"]);
    expect(result.text).toBe("SQLを書く");
    expect(result.replacements).toEqual([{ location: 0, length: 5, span: "シークエル", surface: "SQL", score: 1 }]);
  });

  it("大文字を 2 つ以上含む混在略語（PoC）がカタカナの 1 字読み（ピーオシー）を置き換える", () => {
    const result = correct([vocab("PoC", "po~tsuku")], ["ピー", "pī"], ["オ", "o"], ["シー", "shī"], ["を", "wo"], ["進める", "susumeru"]);
    expect(result.text).toBe("PoCを進める");
    expect(result.replacements).toEqual([{ location: 0, length: 5, span: "ピーオシー", surface: "PoC", score: 1 }]);
  });

  it("トークンが ASCII 大文字 1 字で romaji がそのままの語（U:U）は 1 字読みに展開して照合する（Uアパス→UiPath）", () => {
    const result = correct([vocab("UiPath", "yūpāsu")], ["U", "U"], ["ア", "a"], ["パス", "pasu"], ["で", "de"], ["自動", "jidou"]);
    expect(result.text).toBe("UiPathで自動");
    expect(result.replacements).toHaveLength(1);
    expect(result.replacements[0]).toMatchObject({ location: 0, length: 4, span: "Uアパス", surface: "UiPath" });
    expect(result.replacements[0]!.score).toBeCloseTo(6 / 7, 10);
  });

  it("大文字が 1 つ以下の通常の英単語（Slack・slack）には 1 字ずつの略語キーを付けない", () => {
    expect(correct([vocab("Slack", "surakku")], ["エスエルエイシーケイ", "esuerueishīkei"])).toEqual({
      text: "エスエルエイシーケイ",
      replacements: [],
    });
    expect(correct([vocab("slack", "surakku")], ["エスエルエイシーケイ", "esuerueishīkei"])).toEqual({
      text: "エスエルエイシーケイ",
      replacements: [],
    });
  });

  it("2 文字の略語（EC・CI）には 1 字ずつの略語キーを付けず、一般的な語（医師・試合）を置き換えない", () => {
    expect(correctWith(["医師"], [vocab("EC", "EC")], ["医師", "ishi"])).toEqual({
      text: "医師",
      replacements: [],
    });
    expect(correctWith(["試合"], [vocab("CI", "CI")], ["試合", "shiai"])).toEqual({
      text: "試合",
      replacements: [],
    });
  });

  it("3 文字以上の略語の 1 字読みでも、ふつうの語の一覧に載る語（しお）は CEO に置き換えない", () => {
    expect(correctWith(["しお"], [vocab("CEO", "CEO")], ["しお", "shio"])).toEqual({
      text: "しお",
      replacements: [],
    });
  });
});

describe("correctRemark: 近さ（1 − 距離 ÷ 長い方の長さ）", () => {
  it("近さが 0.8 ちょうどなら置き換える。置き換えの一覧に近さが入る", () => {
    const result = correct([vocab("山田工房", "yamadakoubou")], ["ヤメダコブ", "yamedakobu"]);
    expect(result.text).toBe("山田工房");
    expect(result.replacements).toHaveLength(1);
    expect(result.replacements[0]!.score).toBeCloseTo(0.8, 10);
  });

  it("近さが 0.8 に届かなければ直さない", () => {
    const result = correct([vocab("山田工房", "yamadakoubou")], ["イエメダコブ", "yemedakobu"]);
    expect(result.text).toBe("イエメダコブ");
    expect(result.replacements).toEqual([]);
  });

  it("キーが 6 字以上なら、1 字違いの近似でも置き換える", () => {
    const result = correct([vocab("Swagger", "suwagā")], ["スワグー", "suwagū"]);
    expect(result.text).toBe("Swagger");
    expect(result.replacements[0]!.score).toBeCloseTo(5 / 6, 10);
  });

  it("キーが 3 字未満の区間は候補にしない", () => {
    const result = correct([vocab("ノ", "no")], ["ノ", "no"], ["ー", "-"]);
    expect(result.replacements).toEqual([]);
  });
});

describe("correctRemark: 直さない（守り）", () => {
  it("語彙が空なら、本文をそのまま返す", () => {
    const result = correct([], ["江南", "kounan"], ["店", "ten"]);
    expect(result).toEqual({ text: "江南店", replacements: [] });
  });

  it("1 文字の区間は、読みが一致しても直さない", () => {
    const result = correct([vocab("竜", "ryuu")], ["龍", "ryuu"], ["が", "ga"], ["来", "ki"], ["た", "ta"]);
    expect(result).toEqual({ text: "龍が来た", replacements: [] });
  });

  it("端の語がひらがなだけの区間は、近似一致（score < 1）なら直さない", () => {
    const result = correct([vocab("港南店", "kounanten")], ["こうな", "kouna"], ["店", "ten"], ["に", "ni"], ["行く", "iku"]);
    expect(result.text).toBe("こうな店に行く");
    expect(result.replacements).toEqual([]);
  });

  it("区間の最初の文字がひらがななら、語がひらがなだけでなくても近似一致（score < 1）は直さない", () => {
    const result = correct([vocab("野々村", "nonomura")], ["お野村", "nonomuru"]);
    expect(result).toEqual({ text: "お野村", replacements: [] });
  });

  it("区間の最後の文字がひらがななら、語がひらがなだけでなくても近似一致（score < 1）は直さない", () => {
    const result = correct([vocab("野々村", "nonomura")], ["野野村ん", "nonomuru"]);
    expect(result).toEqual({ text: "野野村ん", replacements: [] });
  });

  it("端がひらがなでも、読みが完全一致（score === 1）なら直す（みなポ→ミナポ）", () => {
    const result = correct([vocab("ミナポ", "minapo")], ["みな", "mina"], ["ポ", "po"]);
    expect(result.text).toBe("ミナポ");
    expect(result.replacements).toEqual([{ location: 0, length: 3, span: "みなポ", surface: "ミナポ", score: 1 }]);
  });

  it("ひらがなだけの区間でも、ふつうの語の一覧に無くて読みが完全一致（score === 1）なら直す（ゆず→ユズ）", () => {
    const result = correct([vocab("ユズ", "yuzu")], ["ゆず", "yuzu"]);
    expect(result.text).toBe("ユズ");
    expect(result.replacements).toEqual([{ location: 0, length: 2, span: "ゆず", surface: "ユズ", score: 1 }]);
  });

  it("すでに正しい表記の区間は直さない（置き換えの一覧にも出ない）", () => {
    const result = correct([vocab("野々村", "nonomura")], ["野々村", "nonomura"], ["さん", "san"]);
    expect(result).toEqual({ text: "野々村さん", replacements: [] });
  });

  it("すでに正しい表記かどうかは、NFKC と小文字でそろえて比べる", () => {
    const result = correct([vocab("Notion", "notion")], ["ＮＯＴＩＯＮ", "notion"], ["で", "de"]);
    expect(result).toEqual({ text: "ＮＯＴＩＯＮで", replacements: [] });
  });

  it("正しい表記を含む区間は、5 字以下の完全一致の条件で別の語が外れても直さない（港南店 を 港南店舗 にしない）", () => {
    const result = correct([vocab("港南", "kounan"), vocab("港南店舗", "kounantenpo")], ["港南", "kounan"], ["店", "ten"]);
    expect(result).toEqual({ text: "港南店", replacements: [] });
  });

  it("正しい表記を含む区間は、長さの比で別の語が外れても直さない（港南視点 を 湖南支店 にしない）", () => {
    const result = correct([vocab("港南", "kounan"), vocab("湖南支店", "kounanshiten")], ["港南", "kounan"], ["視点", "shiten"]);
    expect(result).toEqual({ text: "港南視点", replacements: [] });
  });

  it("区間の中のひらがなを落とす置き換え（出店の候補→出店候補）は直さない", () => {
    const result = correct([vocab("出店候補", "shuttenkouho")], ["出店", "shutten"], ["の", "no"], ["候補", "kouho"]);
    expect(result).toEqual({ text: "出店の候補", replacements: [] });
  });

  it("漢字の語の送り仮名は、置き換え先に無くても直す（運び図→ハコビズ）", () => {
    const result = correct([vocab("ハコビズ", "hakobizu")], ["運び", "hakobi"], ["図", "zu"], ["の", "no"], ["画面", "gamen"]);
    expect(result.text).toBe("ハコビズの画面");
    expect(result.replacements).toEqual([{ location: 0, length: 3, span: "運び図", surface: "ハコビズ", score: 1 }]);
  });

  it("読みが完全一致なら、置き換え先に無いひらがなだけの語を間に含む区間も直す（過ご楽→カゴラク）", () => {
    const result = correct([vocab("カゴラク", "kagoraku")], ["過", "ka"], ["ご", "go"], ["楽", "raku"], ["の", "no"], ["アプリ", "apuri"]);
    expect(result.text).toBe("カゴラクのアプリ");
    expect(result.replacements).toEqual([{ location: 0, length: 3, span: "過ご楽", surface: "カゴラク", score: 1 }]);
  });

  it("置き換え先がそのひらがなを含むなら、ひらがなを含む区間も直せる", () => {
    const result = correct([vocab("出店の候補", "shuttennokouho")], ["出店", "shutten"], ["の", "no"], ["公報", "kouhou"]);
    expect(result.text).toBe("出店の候補");
    expect(result.replacements).toEqual([{ location: 0, length: 5, span: "出店の公報", surface: "出店の候補", score: 1 }]);
  });

  it("読みのキーが 5 字以下の語は、キーの完全一致だけで置き換える（短い読みの近似は直さない）", () => {
    const near = correct([vocab("Notion", "nōshon")], ["ノー", "nō"], ["サン", "san"]);
    expect(near).toEqual({ text: "ノーサン", replacements: [] });
    const exact = correct([vocab("Notion", "nōshon")], ["ノー", "nō"], ["ション", "shon"]);
    expect(exact.text).toBe("Notion");
  });

  it("句読点をまたぐ区間は作らない", () => {
    const result = correct([vocab("港南店", "kounanten")], ["江南", "kounan"], ["、", "､"], ["店", "ten"]);
    expect(result).toEqual({ text: "江南、店", replacements: [] });
  });

  it("空白だけの語や空白だけの隙間はまたいで直せるが、空白以外の隙間はまたがない", () => {
    const withToken = correct([vocab("港南店", "kounanten")], ["江南", "kounan"], [" ", ""], ["店", "ten"]);
    expect(withToken.text).toBe("港南店");
    expect(withToken.replacements).toEqual([{ location: 0, length: 4, span: "江南 店", surface: "港南店", score: 1 }]);
    const words: Word[] = [
      { surface: "江南", romaji: "kounan", location: 0, length: 2 },
      { surface: "店", romaji: "ten", location: 3, length: 1 },
    ];
    expect(correctRemark([vocab("港南店", "kounanten")], "江南 店", words, new Set()).text).toBe("港南店");
    expect(correctRemark([vocab("港南店", "kounanten")], "江南・店", words, new Set())).toEqual({ text: "江南・店", replacements: [] });
  });

  it("読みが空の語（読みが無い語）を含む区間は作らない", () => {
    const result = correct([vocab("港南店", "kounanten")], ["江南", "kounan"], ["？", ""], ["店", "ten"]);
    expect(result.replacements).toEqual([]);
  });

  it("words が空なら、本文をそのまま返す", () => {
    expect(correctRemark([vocab("港南店", "kounanten")], "江南店", [], new Set())).toEqual({ text: "江南店", replacements: [] });
  });
});

describe("correctRemark: 重なる区間の選び方", () => {
  const tokens: Token[] = [["カメラ", "kamera"], ["マン", "man"], ["ホース", "hosu"]];

  it("重なる区間は、近さの高い方を採る（短くても）", () => {
    const result = correct([vocab("CameraManHose", "kameramanhoso"), vocab("ManHose", "manhosu")], ...tokens);
    expect(result.text).toBe("カメラManHose");
    expect(result.replacements).toEqual([{ location: 3, length: 5, span: "マンホース", surface: "ManHose", score: 1 }]);
  });

  it("近さが同じなら、長い区間を採る", () => {
    const result = correct([vocab("ManHose", "manhosu"), vocab("CameraManHose", "kameramanhosu")], ...tokens);
    expect(result.text).toBe("CameraManHose");
    expect(result.replacements).toEqual([{ location: 0, length: 8, span: "カメラマンホース", surface: "CameraManHose", score: 1 }]);
  });

  it("同じ区間に複数の語が近いときは、一番近い語に置き換える", () => {
    const result = correct([vocab("港南炭", "kounantan"), vocab("港南店", "kounanten")], ["江南", "kounan"], ["店", "ten"]);
    expect(result.text).toBe("港南店");
  });
});

describe("correctRemark: ふつうの語の一覧の守り（Issue #641）", () => {
  const cases: Array<{ name: string; vocabulary: VocabularyWord[]; tokens: Token[]; kept: string }> = [
    { name: "開発（kaihatsu）を 改札（kaisatsu）にしない", vocabulary: [vocab("改札", "kaisatsu")], tokens: [["開発", "kaihatsu"]], kept: "開発" },
    { name: "相談（soudan）を 商談（shoudan）にしない", vocabulary: [vocab("商談", "shoudan")], tokens: [["相談", "soudan"]], kept: "相談" },
    { name: "時間（jikan）を 実感（jikkan）にしない", vocabulary: [vocab("実感", "jikkan")], tokens: [["時間", "jikan"]], kept: "時間" },
  ];

  it.each(cases)("一覧に載る区間は直さない: $name", ({ vocabulary, tokens, kept }) => {
    expect(correctWith(["開発", "相談", "時間"], vocabulary, ...tokens)).toEqual({ text: kept, replacements: [] });
  });

  it.each(cases)("同じ入力で一覧が空なら直る（守りが一覧で効いている）: $name", ({ vocabulary, tokens, kept }) => {
    const result = correctWith([], vocabulary, ...tokens);
    expect(result.text).not.toBe(kept);
    expect(result.replacements).toHaveLength(1);
  });

  it("一覧に載る区間でも、英字の語への書き換えは通す（ズーム→Zoom、エクセル→Excel）", () => {
    const common = ["ズーム", "エクセル"];
    const zoom = correctWith(common, [vocab("Zoom", "zūmu")], ["ズーム", "zūmu"]);
    expect(zoom.text).toBe("Zoom");
    expect(zoom.replacements).toEqual([{ location: 0, length: 3, span: "ズーム", surface: "Zoom", score: 1 }]);
    const excel = correctWith(common, [vocab("Excel", "ekuseru")], ["エクセル", "ekuseru"]);
    expect(excel.text).toBe("Excel");
    expect(excel.replacements).toEqual([{ location: 0, length: 4, span: "エクセル", surface: "Excel", score: 1 }]);
  });

  it("一覧に載る区間で英字の語と英字でない語がどちらも近いときは、英字の語に直る", () => {
    const result = correctWith(["ズーム"], [vocab("図務", "zūmu"), vocab("Zoom", "zūmu")], ["ズーム", "zūmu"]);
    expect(result.text).toBe("Zoom");
  });

  it("全角の英字だけの語（ＺＯＯＭ）も英字の語として通す（NFKC）", () => {
    expect(correctWith(["ズーム"], [vocab("ＺＯＯＭ", "zūmu")], ["ズーム", "zūmu"]).text).toBe("ＺＯＯＭ");
  });

  it("英字と数字が混じる語（Web3）は英字の語ではないので、一覧に載る区間は直さない", () => {
    const result = correctWith(["ウェブ"], [vocab("Web3", "uebu")], ["ウェブ", "uebu"]);
    expect(result).toEqual({ text: "ウェブ", replacements: [] });
  });

  it("一覧に載らない区間は、一覧に別の語があっても今までどおり直る（江南店→港南店）", () => {
    const result = correctWith(["江南", "開発"], [vocab("港南店", "kounanten")], ["江南", "kounan"], ["店", "ten"]);
    expect(result.text).toBe("港南店");
    expect(result.replacements).toEqual([{ location: 0, length: 3, span: "江南店", surface: "港南店", score: 1 }]);
  });

  it("一覧は区間の表記と丸ごと同じものだけに効く。区間を含むだけの語・区間の一部だけの語は守りにならない", () => {
    const result = correctWith(["江南店舗", "江南"], [vocab("港南店", "kounanten")], ["江南", "kounan"], ["店", "ten"]);
    expect(result.text).toBe("港南店");
  });

  it("一覧に載る区間でも、user 由来の語なら読みの完全一致で置き換える（江南→港南）", () => {
    const result = correctWith(["江南"], [vocab("港南", "kounan", "user")], ["江南", "kounan"]);
    expect(result.text).toBe("港南");
    expect(result.replacements).toEqual([{ location: 0, length: 2, span: "江南", surface: "港南", score: 1 }]);
  });

  it("一覧に載る区間では、user 由来の語でも近似一致（score < 1）は置き換えない", () => {
    const result = correctWith(["開発"], [vocab("改札", "kaisatsu", "user")], ["開発", "kaihatsu"]);
    expect(result).toEqual({ text: "開発", replacements: [] });
  });

  it("一覧に載るひらがなだけの区間は、user 由来の語で完全一致しても置き換えない（しよう→仕様にしない）", () => {
    const result = correctWith(["しよう"], [vocab("仕様", "shiyou", "user")], ["しよう", "shiyou"]);
    expect(result).toEqual({ text: "しよう", replacements: [] });
  });

  it.each<[string, VocabularyWord["source"]]>([
    ["carried", "carried"],
    ["screen", "screen"],
    ["source なし", undefined],
  ])("一覧に載る区間は %s 由来の語では完全一致でも置き換えない", (_label, source) => {
    const result = correctWith(["江南"], [vocab("港南", "kounan", source)], ["江南", "kounan"]);
    expect(result).toEqual({ text: "江南", replacements: [] });
  });

  it.each<{
    name: string;
    vocabulary: VocabularyWord[];
    tokens: Token[];
    common: string[];
    kept: string;
  }>([
    { name: "かと→カート", vocabulary: [vocab("カート", "kāto")], tokens: [["か", "ka"], ["と", "to"]], common: ["か", "と"], kept: "かと" },
    { name: "ていく→チェック", vocabulary: [vocab("チェック", "chekku")], tokens: [["て", "te"], ["いく", "iku"]], common: ["て", "いく"], kept: "ていく" },
    { name: "でえっと→Date", vocabulary: [vocab("Date", "deito")], tokens: [["で", "de"], ["えっ", "e"], ["と", "to"]], common: ["で", "えっ", "と"], kept: "でえっと" },
    { name: "最終→Service", vocabulary: [vocab("Service", "sābisu")], tokens: [["最終", "saishuu"]], common: ["最終"], kept: "最終" },
    { name: "スキップ→Skill", vocabulary: [vocab("Skill", "sukiru")], tokens: [["スキップ", "sukippu"]], common: ["スキップ"], kept: "スキップ" },
  ])("誤った形の書き換えをしない: $name", ({ vocabulary, tokens, common, kept }) => {
    expect(correctWith(common, vocabulary, ...tokens)).toEqual({ text: kept, replacements: [] });
  });

  it("一覧に載るひらがなを含む区間を、短い英字の語へ完全一致で書き換えない（入っ→HAI にしない）", () => {
    expect(correctWith(["入っ"], [vocab("HAI", "hai")], ["入っ", "hai"])).toEqual({ text: "入っ", replacements: [] });
  });

  it("正しい形の書き換えは通す（スクエア→Square、スラック→Slack、ないよう→内容）", () => {
    expect(correctWith(["スクエア"], [vocab("Square", "sukuea")], ["スクエア", "sukuea"]).text).toBe("Square");
    expect(correctWith(["スラック"], [vocab("Slack", "surakku")], ["スラック", "surakku"]).text).toBe("Slack");
    expect(correctWith(["ない", "よう"], [vocab("内容", "naiyou")], ["ない", "nai"], ["よう", "you"]).text).toBe("内容");
  });
});

describe("inspectTermMatch（語彙改善の診断）", () => {
  const inspectWith = (commonWords: readonly string[], word: VocabularyWord, ...tokens: Token[]) => {
    const { text, words } = utterance(...tokens);
    return inspectTermMatch(word, text, words, new Set(commonWords));
  };

  it("置き換えられる区間は match、読みが遠いときは reading-mismatch", () => {
    expect(inspectWith([], vocab("港南店", "kounanten"), ["江南", "kounan"], ["店", "ten"])).toEqual({ kind: "match", score: 1 });
    expect(inspectWith([], vocab("三輪", "sanrin"), ["サリリン", "saririn"], ["。", ""]).kind).toBe("reading-mismatch");
  });

  it("ふつうの語の一覧で止まる完全一致は common-words、守りで止まる近似は matching", () => {
    expect(inspectWith(["江南"], vocab("港南", "kounan"), ["江南", "kounan"])).toEqual({ kind: "common-words", score: 1 });
    expect(inspectWith([], vocab("野々村", "nonomura"), ["お野村", "nonomuru"])).toMatchObject({ kind: "matching", reason: "hiragana-edge" });
  });

  it("ふつうの語がつながった区間で止まる語も common-words と診断する", () => {
    expect(inspectWith(["か", "と"], vocab("カート", "kāto"), ["か", "ka"], ["と", "to"])).toEqual({ kind: "common-words", score: 1 });
  });

  it("診断には区間の本文を入れない", () => {
    const result = inspectWith(["江南"], vocab("港南", "kounan"), ["江南", "kounan"]);
    expect(JSON.stringify(result)).not.toContain("江南");
  });
});

describe("placeCorrectionForCaptions", () => {
  const all = (w: { location: number }) => String(w.location);
  const time = (location: number, length: number, start: number, end: number) => ({ location, length, start, end });
  const replacement = (location: number, length: number, surface: string) => ({ location, length, span: "", surface, score: 1 });
  const pieces = (result: { text: string; wordTimes: readonly { location: number; length: number }[] }) => result.wordTimes.map((w) => result.text.slice(w.location, w.location + w.length));

  it("置き換えが無ければ、本文も位置もそのまま", () => {
    const wordTimes = [time(0, 3, 10, 12), time(3, 4, 12, 14)];

    expect(placeCorrectionForCaptions("あいうえおかき", wordTimes, [], all)).toEqual({ text: "あいうえおかき", wordTimes });
  });

  it("置き換えの先頭から始まる語の位置は保ち、後ろの語は長さの差だけずらす", () => {
    const wordTimes = [time(0, 3, 10, 12), time(3, 2, 12, 14), time(5, 2, 14, 15)];
    const result = placeCorrectionForCaptions("あいうえおかき", wordTimes, [replacement(3, 2, "Zendesk")], all);

    expect(result.text).toBe("あいうZendeskかき");
    expect(result.wordTimes.map((w) => w.location)).toEqual([0, 3, 10]);
    expect(pieces(result)).toEqual(["あいう", "Zendesk", "かき"]);
  });

  it("置き換えの内側から始まる語にも、直した表記の文字を 1 文字以上割り当てる（空にしない）", () => {
    const wordTimes = [time(0, 1, 10, 11), time(1, 3, 11, 12), time(4, 1, 12, 13)];
    const result = placeCorrectionForCaptions("あいうえお", wordTimes, [replacement(0, 4, "Zendesk")], all);

    expect(result.text).toBe("Zendeskお");
    expect(result.wordTimes.map((w) => w.location)).toEqual([0, 2, 7]);
    expect(pieces(result)).toEqual(["Ze", "ndesk", "お"]);
  });

  it("境目をまたぐ置き換え（野|野村 → 野々村）は、2 つの run に文字を分ける", () => {
    const result = placeCorrectionForCaptions("野野村", [time(0, 1, 10, 11), time(1, 2, 11, 12)], [replacement(0, 3, "野々村")], all);

    expect(pieces(result)).toEqual(["野", "々村"]);
  });

  it("1 文字が必要な区間の数が表記の文字数を超える置き換えは適用しない（イ|ワシ → 鰯）", () => {
    const wordTimes = [time(0, 1, 10, 11), time(1, 2, 11, 12)];

    expect(placeCorrectionForCaptions("イワシ", wordTimes, [replacement(0, 3, "鰯")], all)).toEqual({ text: "イワシ", wordTimes });
  });

  it("1 文字が必要な区間の数が表記の文字数ちょうどなら適用する", () => {
    const result = placeCorrectionForCaptions("イワシ", [time(0, 1, 10, 11), time(1, 2, 11, 12)], [replacement(0, 3, "いわし")], all);

    expect(pieces(result)).toEqual(["い", "わし"]);
  });

  it("適用できない置き換えが混ざっても、後ろの語は適用した置き換えの差だけずらす", () => {
    const wordTimes = [time(0, 1, 10, 11), time(1, 2, 11, 12), time(3, 1, 12, 13), time(4, 2, 13, 14), time(6, 1, 14, 15)];
    const result = placeCorrectionForCaptions("イワシのあいを", wordTimes, [replacement(0, 3, "鰯"), replacement(4, 2, "Zendesk")], all);

    expect(result.text).toBe("イワシのZendeskを");
    expect(result.wordTimes.map((w) => w.location)).toEqual([0, 1, 3, 4, 11]);
    expect(pieces(result)).toEqual(["イ", "ワシ", "の", "Zendesk", "を"]);
  });

  it("サロゲートペアを含む表記は、ペアを割らない", () => {
    const result = placeCorrectionForCaptions("よしのや", [time(0, 1, 10, 11), time(1, 1, 11, 12), time(2, 2, 12, 13)], [replacement(0, 4, "𠮷野家")], all);

    expect(result.text).toBe("𠮷野家");
    expect(result.wordTimes.map((w) => w.location)).toEqual([0, 2, 3]);
    expect(pieces(result)).toEqual(["𠮷", "野", "家"]);
  });

  it("表示済みの吹き出しに属する run が無い（bubbleOf が常に undefined）なら、除いた run の文字と終わりの時刻を直前の run が引き継ぐ", () => {
    const result = placeCorrectionForCaptions("イワシ", [time(0, 1, 10, 11), time(1, 2, 11, 12)], [replacement(0, 3, "鰯")], () => undefined);

    expect(result.text).toBe("鰯");
    expect(result.wordTimes).toEqual([time(0, 1, 10, 12)]);
  });

  it("一部の run だけ残すと、残す run の位置で分け、除いた run の文字は直前の run に入る", () => {
    const wordTimes = [time(0, 1, 10, 11), time(1, 1, 11, 12), time(2, 2, 12, 13)];
    const result = placeCorrectionForCaptions("よしのや", wordTimes, [replacement(0, 4, "𠮷野家")], (w) => (w.location === 2 ? "B" : "A"));

    expect(result.wordTimes.map((w) => w.location)).toEqual([0, 3]);
    expect(pieces(result)).toEqual(["𠮷野", "家"]);
    expect(result.wordTimes[0]!.end).toBe(12);
  });

  it("1 文字が必要な区間の数が表記の文字数を超える置き換えは、残す run だけを数えて適用しない", () => {
    const wordTimes = [time(0, 1, 10, 11), time(1, 2, 11, 12)];

    expect(placeCorrectionForCaptions("イワシ", wordTimes, [replacement(0, 3, "鰯")], (w) => (w.location === 1 ? "B" : "A"))).toEqual({ text: "イワシ", wordTimes });
  });

  const bubbles = (table: Record<number, string>) => (w: { location: number }) => table[w.location];

  it("後ろの吹き出しが置き換えの外の文字を持つなら適用する（意|和志す → 鰯す）", () => {
    const result = placeCorrectionForCaptions("意和志す", [time(0, 1, 10, 11), time(1, 3, 11, 12)], [replacement(0, 3, "鰯")], bubbles({ 0: "A", 1: "B" }));

    expect(result.text).toBe("鰯す");
    expect(pieces(result)).toEqual(["鰯", "す"]);
  });

  it("前の吹き出しが置き換えより前の文字を持つなら適用する（あ意|和志 → あ鰯）", () => {
    const result = placeCorrectionForCaptions("あ意和志", [time(0, 2, 10, 11), time(2, 2, 11, 12)], [replacement(1, 3, "鰯")], bubbles({ 0: "A", 2: "B" }));

    expect(result.text).toBe("あ鰯");
    expect(pieces(result)).toEqual(["あ", "鰯"]);
  });

  it("残す run の次の run が同じ吹き出しなら、その run の外の文字も吹き出しのものとして数える", () => {
    const result = placeCorrectionForCaptions("意和志す", [time(0, 1, 10, 11), time(1, 2, 11, 12), time(3, 1, 12, 13)], [replacement(0, 3, "鰯")], bubbles({ 0: "A", 1: "B", 3: "B" }));

    expect(result.text).toBe("鰯す");
    expect(pieces(result)).toEqual(["鰯", "", "す"]);
  });

  it("同じ吹き出しの続きの run は残さず、必要な文字数が表記の文字数ちょうどなら適用する", () => {
    const wordTimes = [time(0, 1, 10, 11), time(1, 1, 11, 12), time(2, 2, 12, 13)];

    expect(placeCorrectionForCaptions("よしのや", wordTimes, [replacement(0, 4, "𠮷野")], bubbles({ 0: "A", 1: "B", 2: "B" })).text).toBe("𠮷野");
    expect(placeCorrectionForCaptions("よしのや", wordTimes, [replacement(0, 4, "𠮷野")], bubbles({ 0: "A", 1: "B", 2: "C" }))).toEqual({ text: "よしのや", wordTimes });
  });

  it("別の置き換えの区間は外の文字に数えず、互いに適用しない。外の文字があるなら適用する", () => {
    const wordTimes = [time(0, 1, 10, 11), time(1, 3, 11, 12), time(4, 2, 12, 13)];
    const both = placeCorrectionForCaptions("意和志イワシ", wordTimes, [replacement(0, 3, "鰯"), replacement(3, 3, "鰯")], bubbles({ 0: "A", 1: "B", 4: "C" }));

    expect(both.text).toBe("意和志イワシ");
    expect(pieces(both).every((piece) => piece !== "")).toBe(true);
    const first = placeCorrectionForCaptions("意和志イワシ", wordTimes, [replacement(0, 3, "鰯")], bubbles({ 0: "A", 1: "B", 4: "C" }));
    expect(pieces(first)).toEqual(["鰯", "イ", "ワシ"]);
  });

  it("後ろの吹き出しの外の文字が空白だけなら適用しない（意|和志␠ → 鰯）", () => {
    const wordTimes = [time(0, 1, 10, 11), time(1, 3, 11, 12)];

    expect(placeCorrectionForCaptions("意和志 ", wordTimes, [replacement(0, 3, "鰯")], bubbles({ 0: "A", 1: "B" }))).toEqual({ text: "意和志 ", wordTimes });
  });

  it("前の吹き出しの外の文字が空白だけなら適用しない（␠意|和志 → 鰯）", () => {
    const wordTimes = [time(0, 2, 10, 11), time(2, 2, 11, 12)];

    expect(placeCorrectionForCaptions(" 意和志", wordTimes, [replacement(1, 3, "鰯")], bubbles({ 0: "A", 2: "B" }))).toEqual({ text: " 意和志", wordTimes });
  });

  it("外の文字が空白と空白以外の両方なら適用する（意|和志␠す → 鰯␠す）", () => {
    const result = placeCorrectionForCaptions("意和志 す", [time(0, 1, 10, 11), time(1, 4, 11, 12)], [replacement(0, 3, "鰯")], bubbles({ 0: "A", 1: "B" }));

    expect(result.text).toBe("鰯 す");
    expect(pieces(result)).toEqual(["鰯", " す"]);
    expect(pieces(result)[1]!.trim()).toBe("す");
  });

  it("表示されていない先頭の run は 1 文字を求めない", () => {
    const result = placeCorrectionForCaptions("意和志", [time(0, 1, 10, 11), time(1, 2, 11, 12)], [replacement(0, 3, "鰯")], bubbles({ 1: "B" }));

    expect(pieces(result)).toEqual(["", "鰯"]);
  });
});
