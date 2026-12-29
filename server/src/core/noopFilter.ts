const normalizeNoopText = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replace(/[\s、。,.!！?？ー～…]+/g, "");

const EXACT_NOOP = new Set([
  "はい",
  "うん",
  "ええ",
  "なるほど",
  "そうですね",
  "了解です",
  "お願いします",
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

const IMPORTANT = /(?:決定|決め|todo|やります|やる|します|しましょう|にする|依頼|頼|必要|思います|考え|ますか|\?|？|おすすめ|特徴|理由|大変|課題|懸念|質問|問題|提案|画面|共有|映|見え|(?:ます|ました|でした|です)$|[0-9０-９])/i;

const editSimilarity = (a: string, b: string): number => {
  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return 1 - previous[b.length]! / Math.max(a.length, b.length);
};

const important = (raw: string, normalized: string): boolean => /[?？]/.test(raw) || IMPORTANT.test(normalized);

const restatement = (text: string, previous: readonly string[]): boolean => {
  const normalized = normalizeNoopText(text);
  if (normalized.length < 8 || important(text, normalized)) return false;
  return previous.slice(-3).some((candidate) => {
    const other = normalizeNoopText(candidate);
    if (other.length < 8 || important(candidate, other)) return false;
    const shorter = Math.min(normalized.length, other.length);
    const longer = Math.max(normalized.length, other.length);
    if ((normalized.includes(other) || other.includes(normalized)) && shorter / longer >= 0.8) return true;
    return editSimilarity(normalized, other) >= 0.85;
  });
};

export const isConservativeNoop = (text: string, previous: readonly string[]): boolean => {
  const normalized = normalizeNoopText(text);
  if (EXACT_NOOP.has(normalized)) return true;
  return restatement(text, previous);
};
