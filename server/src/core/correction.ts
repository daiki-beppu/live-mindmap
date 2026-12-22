import type { Word, WordTime } from "./words.ts";

export type VocabularyWord = { readonly surface: string; readonly romaji: string; readonly autoRead?: boolean; readonly source?: "user" | "screen" | "carried" };

export type Replacement = {
  readonly location: number;
  readonly length: number;
  readonly span: string;
  readonly surface: string;
  readonly score: number;
};

export type Correction = { readonly text: string; readonly replacements: readonly Replacement[] };

const MAX_SPAN_WORDS = 5;
const MIN_SPAN_KEY_LENGTH = 3;
const MIN_SCORE = 0.8;
const MIN_LENGTH_RATIO = 0.6;
const MAX_LENGTH_RATIO = 1.6;
const EXACT_ONLY_KEY_LENGTH = 5;

const KEY_REWRITES: ReadonlyArray<readonly [string, string]> = [
  ["~tsu", ""], ["~", ""],
  ["sh", "s"], ["ch", "t"], ["ts", "t"], ["j", "z"], ["dz", "z"], ["f", "h"], ["l", "r"], ["v", "b"], ["-", ""], ["'", ""],
];

const LETTER_ROMAJI: Readonly<Record<string, string>> = {
  A: "ei", B: "bi", C: "shi", D: "di", E: "i", F: "efu", G: "ji", H: "eichi", I: "ai", J: "jei",
  K: "kei", L: "eru", M: "emu", N: "enu", O: "ou", P: "pi", Q: "kyu", R: "aru", S: "esu", T: "ti",
  U: "yu", V: "bui", W: "daburyu", X: "ekkusu", Y: "wai", Z: "zetto",
};

const ACRONYM_LETTERS = /^[A-Za-z]{3,5}$/;
const TWO_UPPER = /[A-Z].*[A-Z]/;
const SINGLE_UPPER = /^[A-Z]$/;

function acronymKey(surface: string): string | undefined {
  const normalized = surface.normalize("NFKC");
  if (!ACRONYM_LETTERS.test(normalized) || !TWO_UPPER.test(normalized)) return undefined;
  return matchKey([...normalized].map((c) => LETTER_ROMAJI[c.toUpperCase()]!).join(""));
}

function wordRomaji(word: Word): string {
  return SINGLE_UPPER.test(word.surface) && word.romaji === word.surface
    ? (LETTER_ROMAJI[word.surface] ?? word.romaji)
    : word.romaji;
}

export function matchKey(romaji: string): string {
  let s = romaji.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  for (const [from, to] of KEY_REWRITES) s = s.replaceAll(from, to);
  const out: string[] = [];
  for (const c of s) {
    if (!/[\p{L}\p{N}]/u.test(c)) continue;
    const last = out[out.length - 1];
    if (last === c) continue;
    if (c === "u" && last === "o") continue;
    if (c === "i" && last === "e") continue;
    out.push(c);
  }
  return out.join("");
}

function editDistance(a: string, b: string): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (ca === b.charCodeAt(j - 1) ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

function similarity(a: string, b: string): number {
  return 1 - editDistance(a, b) / Math.max(a.length, b.length);
}

const HIRAGANA = /^[ぁ-ゟ]+$/;
const KATAKANA = /^(?:\p{Script=Katakana}|ー)+$/u;
const PUNCTUATION_OR_SPACE = /^[\p{P}\s]*$/u;
const WHITESPACE_ONLY = /^\s+$/;
const OPTIONAL_WHITESPACE = /^\s*$/;
export const normalizeSurface = (s: string): string => s.normalize("NFKC").toLowerCase();
const isHiraganaOnly = (s: string): boolean => HIRAGANA.test(s);
const isKatakanaOnly = (s: string): boolean => KATAKANA.test(s);
const isLatinOnly = (s: string): boolean => /^[A-Za-z]+$/.test(s.normalize("NFKC"));

type Term = { readonly surface: string; readonly key: string; readonly user: boolean; readonly protectKanji: boolean };
type Candidate = { readonly location: number; readonly length: number; readonly span: string; readonly term: Term; readonly score: number };

function spanOf(terms: readonly Term[], text: string, words: readonly Word[], i: number, j: number): { location: number; length: number; span: string; hiraganaEdge: boolean } | undefined {
  const first = words[i]!;
  const word = words[j]!;
  const location = first.location;
  const length = word.location + word.length - location;
  const span = text.slice(location, location + length);
  const chars = [...span];
  if (chars.length < 2) return undefined;
  const normalizedSpan = normalizeSurface(span);
  if (terms.some((term) => normalizedSpan.includes(normalizeSurface(term.surface)))) return undefined;
  const hiraganaEdge =
    isHiraganaOnly(first.surface) ||
    isHiraganaOnly(word.surface) ||
    isHiraganaOnly(chars[0]!) ||
    isHiraganaOnly(chars[chars.length - 1]!);
  return { location, length, span, hiraganaEdge };
}

type CommonProtection = {
  readonly exact: boolean;
  readonly hiraganaSequence: boolean;
};

const commonProtectionOf = (span: string, spanWords: readonly Word[], commonWords: ReadonlySet<string>): CommonProtection => {
  const surfaces = spanWords.map((word) => word.surface).filter((surface) => !WHITESPACE_ONLY.test(surface));
  return {
    exact: commonWords.has(span),
    hiraganaSequence: surfaces.length >= 2 && surfaces.every((surface) => isHiraganaOnly(surface) && commonWords.has(surface)),
  };
};

const loanwordSurface = (surface: string): boolean => isLatinOnly(surface) || isKatakanaOnly(surface);

const blockedByCommonProtection = (term: Term, common: CommonProtection, score: number, hiraganaOnly: boolean, katakanaOnly: boolean): boolean => {
  const userExact = term.user && score === 1;
  if (common.hiraganaSequence && loanwordSurface(term.surface) && !userExact) return true;
  if (!common.exact) return false;
  if (hiraganaOnly) return true;
  if (isLatinOnly(term.surface)) return (!katakanaOnly || score < 1) && !userExact;
  return !userExact;
};

function scoreOf(term: Term, spanKey: string, common: CommonProtection, hiraganaEdge: boolean, hiraganaOnly: boolean, katakanaOnly: boolean): number | undefined {
  const ratio = spanKey.length / term.key.length;
  if (ratio < MIN_LENGTH_RATIO || ratio > MAX_LENGTH_RATIO) return undefined;
  const score = similarity(spanKey, term.key);
  if (blockedByCommonProtection(term, common, score, hiraganaOnly, katakanaOnly)) return undefined;
  if (hiraganaEdge && score < 1) return undefined;
  if (term.key.length <= EXACT_ONLY_KEY_LENGTH && score < 1) return undefined;
  return score < MIN_SCORE ? undefined : score;
}

const kanjiOnly = /^\p{Script=Han}+$/u;
const protectsSpelling = (term: Term, span: string) => term.protectKanji && kanjiOnly.test(span);

function bestTerm(terms: readonly Term[], span: string, spanKey: string, spanWords: readonly Word[], kanaWords: readonly string[], commonWords: ReadonlySet<string>, hiraganaEdge: boolean): { term: Term; score: number } | undefined {
  let best: { term: Term; score: number } | undefined;
  const common = commonProtectionOf(span, spanWords, commonWords);
  const hiraganaOnly = isHiraganaOnly(span);
  const katakanaOnly = isKatakanaOnly(span);
  for (const term of terms) {
    if (protectsSpelling(term, span)) continue;
    const score = scoreOf(term, spanKey, common, hiraganaEdge, hiraganaOnly, katakanaOnly);
    if (score !== undefined && (best === undefined || score > best.score)) best = { term, score };
  }
  if (best === undefined) return undefined;
  return best.score < 1 && kanaWords.some((word) => !best.term.surface.includes(word)) ? undefined : best;
}

function stepSpan(text: string, words: readonly Word[], i: number, j: number): "break" | "skip" | "take" {
  const word = words[j]!;
  if (j > i) {
    const gap = text.slice(words[j - 1]!.location + words[j - 1]!.length, word.location);
    if (!OPTIONAL_WHITESPACE.test(gap)) return "break";
    if (WHITESPACE_ONLY.test(word.surface)) return "skip";
  }
  return word.romaji === "" || PUNCTUATION_OR_SPACE.test(word.surface) ? "break" : "take";
}

type PhoneticSpan = { readonly first: number; readonly last: number; readonly spanKey: string };

function phoneticSpansFrom(text: string, words: readonly Word[], i: number): PhoneticSpan[] {
  const spans: PhoneticSpan[] = [];
  let romaji = "";
  let count = 0;
  for (let j = i; j < words.length && count < MAX_SPAN_WORDS; j++) {
    const step = stepSpan(text, words, i, j);
    if (step === "break") break;
    if (step === "skip") continue;
    count++;
    romaji += wordRomaji(words[j]!);
    const spanKey = matchKey(romaji);
    if (spanKey.length >= MIN_SPAN_KEY_LENGTH) spans.push({ first: i, last: j, spanKey });
  }
  return spans;
}

function candidatesFrom(terms: readonly Term[], text: string, words: readonly Word[], commonWords: ReadonlySet<string>, i: number): Candidate[] {
  const found: Candidate[] = [];
  for (const span of phoneticSpansFrom(text, words, i)) {
    const area = spanOf(terms, text, words, span.first, span.last);
    const spanWords = words.slice(span.first, span.last + 1);
    const kanaWords = spanWords.map((w) => w.surface).filter(isHiraganaOnly);
    const best = area && bestTerm(terms, area.span, span.spanKey, spanWords, kanaWords, commonWords, area.hiraganaEdge);
    if (area && best) found.push({ location: area.location, length: area.length, span: area.span, term: best.term, score: best.score });
  }
  return found;
}

function findCandidates(terms: readonly Term[], text: string, words: readonly Word[], commonWords: ReadonlySet<string>): Candidate[] {
  return words.flatMap((_, i) => candidatesFrom(terms, text, words, commonWords, i));
}

function termsOf(v: VocabularyWord): Term[] {
  const key = matchKey(v.romaji);
  const protectKanji = v.autoRead === true && kanjiOnly.test(v.surface);
  const user = v.source === "user";
  const result: Term[] = key === "" ? [] : [{ surface: v.surface, key, user, protectKanji }];
  const spoken = acronymKey(v.surface);
  if (spoken !== undefined && spoken !== "" && spoken !== key) {
    result.push({ surface: v.surface, key: spoken, user, protectKanji });
  }
  return result;
}

export function correctRemark(vocabulary: readonly VocabularyWord[], text: string, words: readonly Word[], commonWords: ReadonlySet<string>): Correction {
  const terms: Term[] = vocabulary.flatMap(termsOf);
  if (terms.length === 0 || words.length === 0) return { text, replacements: [] };

  const ranked = findCandidates(terms, text, words, commonWords).sort((a, b) => (a.score !== b.score ? b.score - a.score : b.length - a.length));
  const picked: Candidate[] = [];
  for (const c of ranked) {
    if (!picked.some((p) => c.location < p.location + p.length && p.location < c.location + c.length)) picked.push(c);
  }
  picked.sort((a, b) => a.location - b.location);

  let corrected = text;
  for (const c of [...picked].reverse()) {
    corrected = corrected.slice(0, c.location) + c.term.surface + corrected.slice(c.location + c.length);
  }
  return {
    text: corrected,
    replacements: picked.map((c) => ({ location: c.location, length: c.length, span: c.span, surface: c.term.surface, score: c.score })),
  };
}

export type TermInspection =
  | { readonly kind: "match"; readonly score: number }
  | { readonly kind: "reading-mismatch"; readonly score: number }
  | { readonly kind: "common-words"; readonly score: number }
  | { readonly kind: "matching"; readonly score: number; readonly reason: "length-ratio" | "hiragana-edge" | "short-reading" | "hiragana-part" | "kanji" }
  | { readonly kind: "no-span"; readonly score: 0 };

type ScoredSpan = {
  readonly term: Term;
  readonly span: string;
  readonly score: number;
  readonly ratio: number;
  readonly common: CommonProtection;
  readonly hiraganaOnly: boolean;
  readonly katakanaOnly: boolean;
  readonly hiraganaEdge: boolean;
  readonly kanaWords: readonly string[];
};

const blockedByCommonWords = (span: ScoredSpan) => blockedByCommonProtection(span.term, span.common, span.score, span.hiraganaOnly, span.katakanaOnly);

const inspectionOf = (span: ScoredSpan): TermInspection => {
  if (span.ratio < MIN_LENGTH_RATIO || span.ratio > MAX_LENGTH_RATIO) return { kind: "matching", reason: "length-ratio", score: span.score };
  if (span.score < MIN_SCORE) return { kind: "reading-mismatch", score: span.score };
  if (protectsSpelling(span.term, span.span)) return { kind: "matching", reason: "kanji", score: span.score };
  if (blockedByCommonWords(span)) return { kind: "common-words", score: span.score };
  if (span.hiraganaEdge && span.score < 1) return { kind: "matching", reason: "hiragana-edge", score: span.score };
  if (span.term.key.length <= EXACT_ONLY_KEY_LENGTH && span.score < 1) return { kind: "matching", reason: "short-reading", score: span.score };
  if (span.score < 1 && span.kanaWords.some((word) => !span.term.surface.includes(word))) return { kind: "matching", reason: "hiragana-part", score: span.score };
  return { kind: "match", score: span.score };
};

const inspectionRank = (inspection: TermInspection): number => {
  switch (inspection.kind) {
    case "match": return 4;
    case "common-words": return 3;
    case "matching": return 2;
    case "reading-mismatch": return 1;
    case "no-span": return 0;
  }
};

const bigramsOf = (key: string): ReadonlySet<string> => {
  const chars = [...key];
  if (chars.length === 1) return new Set([key]);
  return new Set(chars.slice(0, -1).map((c, i) => c + chars[i + 1]!));
};

const betterInspection = (a: TermInspection | undefined, b: TermInspection): TermInspection => {
  if (a === undefined) return b;
  if (a.score !== b.score) return a.score > b.score ? a : b;
  return inspectionRank(a) >= inspectionRank(b) ? a : b;
};

// 事後の語彙改善だけに使う診断。直す対象の本文や区間は返さず、読み・守りのどこで外れたかを返す。
// 音の 2 文字が 1 つも合わない語は、その発言のどの区間とも結び付けられないので、詳しく突き合わせる対象から外す。
export function inspectVocabularyMatches(vocabulary: readonly VocabularyWord[], text: string, words: readonly Word[], commonWords: ReadonlySet<string>): ReadonlyMap<string, TermInspection> {
  const entries = vocabulary.flatMap((word) => termsOf(word).map((term) => ({ word, term })));
  const allTerms = entries.map((entry) => entry.term);
  if (entries.length === 0 || words.length === 0) return new Map();
  const byBigram = new Map<string, number[]>();
  const keyBigrams = entries.map((entry) => bigramsOf(entry.term.key));
  for (const [index, bigrams] of keyBigrams.entries()) {
    for (const bigram of bigrams) byBigram.set(bigram, [...byBigram.get(bigram) ?? [], index]);
  }
  const best = new Map<string, TermInspection>();
  const consider = (entryIndex: number, spanKey: string, area: NonNullable<ReturnType<typeof spanOf>>, spanWords: readonly Word[]) => {
    const entry = entries[entryIndex]!;
    const ratio = spanKey.length / entry.term.key.length;
    if (ratio < MIN_LENGTH_RATIO || ratio > MAX_LENGTH_RATIO) {
      // 長さだけで外れる場合も、近い読みの手がかりがあるときは突合不足として残す。
      if (![...bigramsOf(spanKey)].some((bigram) => keyBigrams[entryIndex]!.has(bigram))) return;
    }
    const scored: ScoredSpan = {
      term: entry.term,
      span: area.span,
      score: similarity(spanKey, entry.term.key),
      ratio,
      common: commonProtectionOf(area.span, spanWords, commonWords),
      hiraganaOnly: isHiraganaOnly(area.span),
      katakanaOnly: isKatakanaOnly(area.span),
      hiraganaEdge: area.hiraganaEdge,
      kanaWords: spanWords.map((w) => w.surface).filter(isHiraganaOnly),
    };
    best.set(entry.word.surface, betterInspection(best.get(entry.word.surface), inspectionOf(scored)));
  };
  const phonetics = words.flatMap((_, i) => phoneticSpansFrom(text, words, i));
  const candidateIndexes = (spanKey: string): ReadonlySet<number> => new Set(
    [...bigramsOf(spanKey)].flatMap((bigram) => byBigram.get(bigram) ?? []),
  );
  for (const phonetic of phonetics) {
    const area = spanOf(allTerms, text, words, phonetic.first, phonetic.last);
    if (area === undefined) continue;
    const candidates = candidateIndexes(phonetic.spanKey);
    if (candidates.size === 0) continue;
    const spanWords = words.slice(phonetic.first, phonetic.last + 1);
    for (const index of candidates) consider(index, phonetic.spanKey, area, spanWords);
  }
  return best;
}

export function inspectTermMatch(vocabulary: VocabularyWord, text: string, words: readonly Word[], commonWords: ReadonlySet<string>): TermInspection {
  return inspectVocabularyMatches([vocabulary], text, words, commonWords).get(vocabulary.surface) ?? { kind: "no-span", score: 0 };
}

export function bestPhoneticScore(romaji: string, text: string, words: readonly Word[]): number {
  const key = matchKey(romaji);
  if (key === "" || words.length === 0) return 0;
  let best = 0;
  for (const [i] of words.entries()) {
    for (const span of phoneticSpansFrom(text, words, i)) {
      best = Math.max(best, similarity(span.spanKey, key));
    }
  }
  return best;
}

export type CaptionCorrection = { readonly text: string; readonly wordTimes: readonly WordTime[] };

type BubbleId = string;
type DisplayedBubbleOf = (run: WordTime) => BubbleId | undefined;
type MinCharsOf = (bubble: BubbleId | undefined) => number;

type CoveredRuns = {
  readonly replacement: Replacement;
  readonly head: WordTime | undefined;
  readonly boundaryRuns: readonly WordTime[];
  readonly absorbedRuns: readonly WordTime[];
};

type ApplicableReplacement = CoveredRuns & {
  readonly surfaceChars: readonly string[];
  readonly minChars: readonly number[];
};

type PlacedReplacement = {
  readonly replacement: Replacement;
  readonly absorbedRuns: readonly WordTime[];
  readonly size: number;
  readonly codeUnitsBefore: readonly number[];
  readonly boundaryOffsets: ReadonlyMap<number, number>;
};

function opensBubble(run: WordTime, runs: readonly WordTime[], bubbleOf: DisplayedBubbleOf): boolean {
  const bubble = bubbleOf(run);
  const before = runs[runs.indexOf(run) - 1];
  return bubble !== undefined && bubble !== (before === undefined ? undefined : bubbleOf(before));
}

function runsCoveredBy(replacement: Replacement, runs: readonly WordTime[], bubbleOf: DisplayedBubbleOf): CoveredRuns {
  const end = replacement.location + replacement.length;
  const inner = runs.filter((run) => replacement.location < run.location && run.location < end);
  const boundaryRuns = inner.filter((run) => opensBubble(run, runs, bubbleOf));
  return {
    replacement,
    head: runs.findLast((run) => run.location <= replacement.location),
    boundaryRuns,
    absorbedRuns: inner.filter((run) => !boundaryRuns.includes(run)),
  };
}

function bubbleHoldingEachRun(runs: readonly WordTime[], replacements: readonly Replacement[], bubbleOf: DisplayedBubbleOf): (BubbleId | undefined)[] {
  const isInside = (position: number) => replacements.some((r) => r.location < position && position < r.location + r.length);
  const holders: (BubbleId | undefined)[] = [];
  for (const [i, run] of runs.entries()) holders.push(bubbleOf(run) ?? (i > 0 && isInside(run.location) ? holders[i - 1] : undefined));
  return holders;
}

function bubblesWithTextOutside(text: string, runs: readonly WordTime[], replacements: readonly Replacement[], holders: readonly (BubbleId | undefined)[]): Set<BubbleId> {
  const isCovered = (position: number) => replacements.some((r) => r.location <= position && position < r.location + r.length);
  const withOutside = new Set<BubbleId>();
  for (const [i, run] of runs.entries()) {
    const bubble = holders[i];
    if (bubble === undefined) continue;
    for (let p = i === 0 ? 0 : run.location; p < (runs[i + 1]?.location ?? text.length); p++) {
      if (!isCovered(p) && text[p]!.trim() !== "") {
        withOutside.add(bubble);
        break;
      }
    }
  }
  return withOutside;
}

function minCharsPerBubble(text: string, runs: readonly WordTime[], replacements: readonly Replacement[], bubbleOf: DisplayedBubbleOf): MinCharsOf {
  const withOutside = bubblesWithTextOutside(text, runs, replacements, bubbleHoldingEachRun(runs, replacements, bubbleOf));
  return (bubble) => (bubble === undefined || withOutside.has(bubble) ? 0 : 1);
}

function fitSurface(covered: CoveredRuns, minCharsOf: MinCharsOf, bubbleOf: DisplayedBubbleOf): ApplicableReplacement | undefined {
  const surfaceChars = [...covered.replacement.surface];
  const minChars = [covered.head, ...covered.boundaryRuns].map((run) => minCharsOf(run === undefined ? undefined : bubbleOf(run)));
  return minChars.reduce((sum, n) => sum + n, 0) > surfaceChars.length ? undefined : { ...covered, surfaceChars, minChars };
}

function boundaryOffsets(replacement: Replacement, size: number, boundaryRuns: readonly WordTime[], minChars: readonly number[]): Map<number, number> {
  const values = boundaryRuns.map((run) => Math.round(((run.location - replacement.location) * size) / replacement.length));
  let floor = 0;
  for (let i = 0; i < values.length; i++) {
    values[i] = Math.max(values[i]!, floor + minChars[i]!);
    floor = values[i]!;
  }
  let ceiling = size;
  for (let i = values.length - 1; i >= 0; i--) {
    values[i] = Math.min(values[i]!, ceiling - minChars[i + 1]!);
    ceiling = values[i]!;
  }
  return new Map(boundaryRuns.map((run, i) => [run.location, values[i]!]));
}

function distributeSurface({ replacement, boundaryRuns, absorbedRuns, surfaceChars, minChars }: ApplicableReplacement): PlacedReplacement {
  const size = surfaceChars.length;
  return {
    replacement,
    absorbedRuns,
    size,
    codeUnitsBefore: surfaceChars.reduce<number[]>((acc, c) => [...acc, acc[acc.length - 1]! + c.length], [0]),
    boundaryOffsets: boundaryOffsets(replacement, size, boundaryRuns, minChars),
  };
}

function applyToText(text: string, placed: readonly PlacedReplacement[]): string {
  let corrected = text;
  for (const { replacement: r } of [...placed].reverse()) corrected = corrected.slice(0, r.location) + r.surface + corrected.slice(r.location + r.length);
  return corrected;
}

function absorbRuns(runs: readonly WordTime[], placed: readonly PlacedReplacement[]): WordTime[] {
  const absorbed = new Set(placed.flatMap((p) => p.absorbedRuns));
  const kept: WordTime[] = [];
  for (const run of runs) {
    const last = kept.at(-1);
    if (last !== undefined && absorbed.has(run)) kept[kept.length - 1] = { ...last, length: Math.max(last.length, run.location + run.length - last.location), end: Math.max(last.end, run.end) };
    else kept.push(run);
  }
  return kept;
}

function positionAfter(placed: readonly PlacedReplacement[], position: number): number {
  let shift = 0;
  for (const { replacement: r, size, codeUnitsBefore, boundaryOffsets: offsets } of placed) {
    if (position >= r.location + r.length) {
      shift += r.surface.length - r.length;
      continue;
    }
    if (position <= r.location) break;
    const entries = [...offsets];
    const lower = entries.findLast(([location]) => location <= position)?.[1] ?? 0;
    const upper = entries.find(([location]) => location >= position)?.[1] ?? size;
    const offset = offsets.get(position) ?? Math.min(Math.max(Math.round(((position - r.location) * size) / r.length), lower), upper);
    return r.location + shift + codeUnitsBefore[offset]!;
  }
  return position + shift;
}

function shiftRun(run: WordTime, placed: readonly PlacedReplacement[]): WordTime {
  const location = positionAfter(placed, run.location);
  return { ...run, location, length: positionAfter(placed, run.location + run.length) - location };
}

export function placeCorrectionForCaptions(text: string, wordTimes: readonly WordTime[], replacements: readonly Replacement[], bubbleOf: DisplayedBubbleOf): CaptionCorrection {
  const runs = [...wordTimes].sort((a, b) => a.location - b.location);
  const covered = replacements.map((replacement) => runsCoveredBy(replacement, runs, bubbleOf));
  const minCharsOf = minCharsPerBubble(text, runs, replacements, bubbleOf);
  const placed = covered.flatMap((c) => fitSurface(c, minCharsOf, bubbleOf) ?? []).map(distributeSurface);
  return {
    text: applyToText(text, placed),
    wordTimes: absorbRuns(runs, placed).map((run) => shiftRun(run, placed)),
  };
}
