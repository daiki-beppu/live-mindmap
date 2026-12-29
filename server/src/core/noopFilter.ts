const normalizeNoopText = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replace(/[\s、。,.!！?？～…]+/g, "");

const EXACT_NOOP = new Set([
  "はい",
  "うん",
  "ええ",
  "なるほど",
  "そうですね",
  "了解です",
  "ありがとうございます",
  "お疲れさまでした",
  "お疲れさまです",
  "助かります",
  "それで合ってます",
  "はいわかりました",
  "覚えておきます",
  "参考になります",
  "いいなあ",
  "なるほどほう",
  "それは大きいですね",
]);

const IMPORTANT = /(?:決定|決め|todo|やります|やる|します|しましょう|にする|依頼|頼|必要|思います|考え|ますか|\?|？|おすすめ|特徴|理由|大変|課題|懸念|質問|問題|提案|画面|共有|映|見え|(?:ます|ました|でした|です)ー*$|[0-9０-９])/i;

const important = (raw: string, normalized: string): boolean => /[?？]/.test(raw) || IMPORTANT.test(normalized);

const restatement = (text: string, previous: readonly string[]): boolean => {
  const normalized = normalizeNoopText(text);
  if (normalized.length < 8 || important(text, normalized)) return false;
  return previous.slice(-3).some((candidate) => {
    const other = normalizeNoopText(candidate);
    if (other.length < 8 || important(candidate, other)) return false;
    return normalized === other;
  });
};

export const isConservativeNoop = (text: string, previous: readonly string[]): boolean => {
  const normalized = normalizeNoopText(text);
  if (!/[?？]/.test(text) && EXACT_NOOP.has(normalized)) return true;
  return restatement(text, previous);
};
