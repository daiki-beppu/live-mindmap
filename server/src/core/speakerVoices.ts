import { Schema } from "effect";
import { escapeCell } from "./markdownTable.ts";
import { LINK_MIN_SIMILARITY, speakerCosine } from "./speakers.ts";

export const SpeakerVoice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  centroid: Schema.Array(Schema.Finite),
  centroids: Schema.optionalKey(Schema.Array(Schema.Array(Schema.Finite))),
  updatedAt: Schema.String,
});
export type SpeakerVoice = typeof SpeakerVoice["Type"];

export const SpeakerVoiceStore = Schema.Struct({
  version: Schema.Literal(1),
  speakers: Schema.Array(SpeakerVoice),
});
export type SpeakerVoiceStore = typeof SpeakerVoiceStore["Type"];

export const emptySpeakerVoiceStore: SpeakerVoiceStore = { version: 1, speakers: [] };

// 0.9 に届かない会議アプリ間のずれは、同名の独立した見本が複数支え、ほかの登録と十分離れているときだけ引き継ぐ。
const VOICE_MATCH_MIN_SIMILARITY = 0.85;
const VOICE_MATCH_MIN_MARGIN = 0.05;
// 手で同じ名前を付けた声は、会議アプリごとのずれを別の見本として同じ登録へ足す。
const VOICE_SAMPLE_MIN_SIMILARITY = 0.8;
const VOICE_SAMPLE_MAX_COUNT = 8;

export type SpeakerVoiceMatch = { readonly voice: SpeakerVoice; readonly similarity: number };

const copyCentroid = (centroid: readonly number[]): number[] => [...centroid];

const voiceSamples = (voice: SpeakerVoice): readonly (readonly number[])[] =>
  voice.centroids !== undefined && voice.centroids.length > 0 ? voice.centroids : [voice.centroid];

const voiceSimilarity = (voice: SpeakerVoice, centroid: readonly number[]): number | undefined => {
  let best: number | undefined;
  for (const sample of voiceSamples(voice)) {
    const similarity = speakerCosine(centroid, sample);
    if (similarity !== undefined && (best === undefined || similarity > best)) best = similarity;
  }
  return best;
};

const voicesSimilarity = (a: SpeakerVoice, b: SpeakerVoice): number | undefined => {
  let best: number | undefined;
  for (const sample of voiceSamples(b)) {
    const similarity = voiceSimilarity(a, sample);
    if (similarity !== undefined && (best === undefined || similarity > best)) best = similarity;
  }
  return best;
};

const speakerVoiceScores = (store: SpeakerVoiceStore, centroid: readonly number[]): SpeakerVoiceMatch[] =>
  store.speakers.flatMap((voice) => {
    const similarity = voiceSimilarity(voice, centroid);
    return similarity === undefined ? [] : [{ voice, similarity }];
  }).toSorted((a, b) => b.similarity - a.similarity);

const speakerVoiceMatches = (store: SpeakerVoiceStore, centroid: readonly number[], threshold: number): SpeakerVoiceMatch[] =>
  speakerVoiceScores(store, centroid).filter((match) => match.similarity >= threshold);

const nearestSample = (sample: readonly number[], samples: readonly (readonly number[])[]) => {
  let nearest: { readonly index: number; readonly similarity: number } | undefined;
  for (const [index, existing] of samples.entries()) {
    const similarity = speakerCosine(sample, existing);
    if (similarity !== undefined && (nearest === undefined || similarity > nearest.similarity)) nearest = { index, similarity };
  }
  return nearest;
};

const supportingSamples = (store: SpeakerVoiceStore, centroid: readonly number[], name: string): readonly (readonly number[])[] =>
  store.speakers.flatMap((voice) =>
    voice.name !== name ? [] : voiceSamples(voice).filter((sample) => {
      const similarity = speakerCosine(centroid, sample);
      return similarity !== undefined && similarity >= VOICE_SAMPLE_MIN_SIMILARITY;
    })
  );

const sameNameSupportCount = (store: SpeakerVoiceStore, centroid: readonly number[], name: string): number => {
  const independent: (readonly number[])[] = [];
  for (const sample of supportingSamples(store, centroid, name)) {
    const nearest = nearestSample(sample, independent);
    if (nearest === undefined || nearest.similarity < LINK_MIN_SIMILARITY) independent.push(sample);
  }
  return independent.length;
};

export const uniqueSpeakerVoiceMatch = (store: SpeakerVoiceStore, centroid: readonly number[], threshold = VOICE_MATCH_MIN_SIMILARITY): SpeakerVoiceMatch | undefined => {
  const scores = speakerVoiceScores(store, centroid);
  const best = scores[0];
  if (best === undefined || best.similarity < threshold) return undefined;
  // 従来の 0.9 以上では従来どおり判定する。0.85〜0.9 の緩い一致は、同名で残っている独立した見本が複数支え、別名と十分離れているときだけにする。
  const ambiguityThreshold = best.similarity >= LINK_MIN_SIMILARITY ? LINK_MIN_SIMILARITY : threshold;
  const matches = scores.filter((match) => match.similarity >= ambiguityThreshold);
  if (matches.some((match) => match.voice.name !== best.voice.name)) return undefined;
  if (best.similarity < LINK_MIN_SIMILARITY) {
    if (sameNameSupportCount(store, centroid, best.voice.name) < 2) return undefined;
    const nearestDifferentName = scores.find((match) => match.voice.name !== best.voice.name);
    if (nearestDifferentName !== undefined && best.similarity - nearestDifferentName.similarity < VOICE_MATCH_MIN_MARGIN) return undefined;
  }
  return best;
};

const closestPair = (samples: readonly number[][]) => {
  let nearest: { readonly first: number; readonly similarity: number } | undefined;
  for (const [first, sample] of samples.entries()) {
    const match = nearestSample(sample, samples.slice(first + 1));
    if (match !== undefined && (nearest === undefined || match.similarity > nearest.similarity)) nearest = { first, similarity: match.similarity };
  }
  return nearest;
};

const compactSamples = (samples: readonly (readonly number[])[]): number[][] => {
  const compacted: number[][] = [];
  for (const sample of samples) {
    const nearest = nearestSample(sample, compacted);
    if (nearest !== undefined && nearest.similarity >= LINK_MIN_SIMILARITY) compacted.splice(nearest.index, 1);
    compacted.push(copyCentroid(sample));
  }
  while (compacted.length > VOICE_SAMPLE_MAX_COUNT) compacted.splice(closestPair(compacted)?.first ?? 0, 1);
  return compacted;
};

const mergeVoices = (first: SpeakerVoice, second: SpeakerVoice): SpeakerVoice => {
  const latest = second.updatedAt > first.updatedAt ? second : first;
  return {
    ...first,
    centroid: copyCentroid(latest.centroid),
    centroids: compactSamples([...voiceSamples(first), ...voiceSamples(second)]),
    updatedAt: latest.updatedAt,
  };
};

export const mergeSpeakerVoiceDuplicates = (store: SpeakerVoiceStore): SpeakerVoiceStore => {
  const speakers: SpeakerVoice[] = store.speakers.map((voice) => ({ ...voice, centroids: compactSamples(voiceSamples(voice)) }));
  let merged = true;
  while (merged) {
    merged = false;
    for (const [firstIndex, first] of speakers.entries()) {
      const secondIndex = speakers.findIndex((second, index) =>
        index > firstIndex && second.name === first.name && (voicesSimilarity(first, second) ?? 0) >= VOICE_SAMPLE_MIN_SIMILARITY
      );
      if (secondIndex === -1) continue;
      speakers[firstIndex] = mergeVoices(first, speakers[secondIndex]!);
      speakers.splice(secondIndex, 1);
      merged = true;
      break;
    }
  }
  return { version: 1, speakers };
};

export const upsertSpeakerVoice = (
  store: SpeakerVoiceStore,
  entry: { readonly id: string; readonly name: string; readonly centroid: readonly number[]; readonly updatedAt: string },
  options: {
    readonly updateId?: string;
    readonly requiredId?: string;
    readonly excludedIds?: ReadonlySet<string>;
  } = {},
): SpeakerVoiceStore => {
  const { updateId, requiredId, excludedIds } = options;
  const exists = (id: string) => store.speakers.some((voice) => voice.id === id);
  if ((updateId !== undefined && !exists(updateId)) || (requiredId !== undefined && !exists(requiredId))) return store;
  // 引き継ぎ元で確定できないときは同名の登録だけを育て、別名の登録は声が近くても書き換えない。
  const sameNameMatches = speakerVoiceMatches(store, entry.centroid, VOICE_SAMPLE_MIN_SIMILARITY).filter((match) => match.voice.name === entry.name && !excludedIds?.has(match.voice.id));
  const sameNameMatch = sameNameMatches.length === 0 ? undefined : sameNameMatches.reduce((nearest, match) => match.similarity > nearest.similarity ? match : nearest).voice;
  const explicitMatch = updateId === undefined ? undefined : store.speakers.find((voice) => voice.id === updateId);
  const explicit = explicitMatch !== undefined && !excludedIds?.has(explicitMatch.id) ? explicitMatch : undefined;
  const matchedVoice = explicit ?? sameNameMatch;
  if (matchedVoice === undefined || excludedIds?.has(matchedVoice.id)) {
    return { version: 1, speakers: [...store.speakers, { id: entry.id, name: entry.name, centroid: copyCentroid(entry.centroid), centroids: [copyCentroid(entry.centroid)], updatedAt: entry.updatedAt }] };
  }
  // 訂正で別人に付け替えたときは登録を張り替える。同名の再登録では会議アプリごとのずれを見本として残す。
  const centroids = explicit !== undefined ? [copyCentroid(entry.centroid)] : compactSamples([...voiceSamples(matchedVoice), entry.centroid]);
  return {
    version: 1,
    speakers: store.speakers.map((voice) =>
      voice.id === matchedVoice.id ? { ...voice, name: entry.name, centroid: copyCentroid(entry.centroid), centroids, updatedAt: entry.updatedAt } : voice
    ),
  };
};

export const forgetSpeakerVoice = (store: SpeakerVoiceStore, id: string): SpeakerVoiceStore | undefined =>
  store.speakers.some((voice) => voice.id === id) ? { version: 1, speakers: store.speakers.filter((voice) => voice.id !== id) } : undefined;

export const formatSpeakerVoiceTable = (store: SpeakerVoiceStore): string => {
  if (store.speakers.length === 0) return "残っている声の特徴がありません\n";
  const line = (cells: string[]) => `| ${cells.map(escapeCell).join(" | ")} |`;
  const header = ["id", "名前", "更新"];
  const idPrefix = (id: string): string => {
    for (let length = 8; length < id.length; length++) {
      const prefix = id.slice(0, length);
      if (store.speakers.every((voice) => voice.id === id || (voice.name !== prefix && !voice.id.startsWith(prefix)))) return prefix;
    }
    return id;
  };
  const rows = store.speakers.map((voice) => [idPrefix(voice.id), voice.name, voice.updatedAt.replace("T", " ").slice(0, 16)]);
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n") + "\n";
};
