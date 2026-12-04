export type KatakanaAnswer = { readonly surface: string; readonly katakana: string };

const ABBREVIATION = /^[A-Z]{1,5}$/;
const LATIN = /^[A-Za-z0-9]+$/;
const HAS_LETTER = /[A-Za-z]/;
const KATAKANA_READING = /^[ァ-ヺー・]+$/;

export const isAbbreviation = (surface: string): boolean => ABBREVIATION.test(surface.normalize("NFKC"));

const isLatinWord = (surface: string): boolean => {
  const normalized = surface.normalize("NFKC");
  return LATIN.test(normalized) && HAS_LETTER.test(normalized);
};

export const wordsForKatakana = (surfaces: ReadonlyArray<string>): string[] =>
  surfaces.filter((surface) => isLatinWord(surface) && !isAbbreviation(surface));

export const katakanaTable = (asked: ReadonlyArray<string>, answered: ReadonlyArray<KatakanaAnswer>): ReadonlyMap<string, string> => {
  const askedSet = new Set(asked);
  const first = new Map<string, string>();
  for (const answer of answered) {
    if (askedSet.has(answer.surface) && !first.has(answer.surface)) first.set(answer.surface, answer.katakana);
  }
  return new Map([...first].filter(([, katakana]) => KATAKANA_READING.test(katakana)));
};

export const parseVocabEntry = (raw: string): { readonly surface: string; readonly reading?: string } | undefined => {
  const [head = "", second] = raw.split("\t");
  const surface = head.trim();
  if (surface === "") return undefined;
  const reading = second?.trim() ?? "";
  return reading === "" ? { surface } : { surface, reading };
};
