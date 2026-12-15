import { Schema } from "effect";
import { escapeCell } from "./markdownTable.ts";
import { LINK_MIN_SIMILARITY, speakerCosine } from "./speakers.ts";

export const SpeakerVoice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  centroid: Schema.Array(Schema.Finite),
  updatedAt: Schema.String,
});
export type SpeakerVoice = typeof SpeakerVoice["Type"];

export const SpeakerVoiceStore = Schema.Struct({
  version: Schema.Literal(1),
  speakers: Schema.Array(SpeakerVoice),
});
export type SpeakerVoiceStore = typeof SpeakerVoiceStore["Type"];

export const emptySpeakerVoiceStore: SpeakerVoiceStore = { version: 1, speakers: [] };

export type SpeakerVoiceMatch = { readonly voice: SpeakerVoice; readonly similarity: number };

const speakerVoiceMatches = (store: SpeakerVoiceStore, centroid: readonly number[], threshold = LINK_MIN_SIMILARITY): SpeakerVoiceMatch[] =>
  store.speakers.flatMap((voice) => {
    const similarity = speakerCosine(centroid, voice.centroid);
    return similarity !== undefined && similarity >= threshold ? [{ voice, similarity }] : [];
  });

export const uniqueSpeakerVoiceMatch = (store: SpeakerVoiceStore, centroid: readonly number[], threshold = LINK_MIN_SIMILARITY): SpeakerVoiceMatch | undefined => {
  const matches = speakerVoiceMatches(store, centroid, threshold);
  if (matches.length === 0) return undefined;
  const best = matches.reduce((nearest, match) => match.similarity > nearest.similarity ? match : nearest);
  return matches.every((match) => match.voice.name === best.voice.name) ? best : undefined;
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
  const sameNameMatches = speakerVoiceMatches(store, entry.centroid).filter((match) => match.voice.name === entry.name && !excludedIds?.has(match.voice.id));
  const sameNameMatch = sameNameMatches.length === 0 ? undefined : sameNameMatches.reduce((nearest, match) => match.similarity > nearest.similarity ? match : nearest).voice;
  const explicitMatch = updateId === undefined ? undefined : store.speakers.find((voice) => voice.id === updateId);
  const matchedVoice = explicitMatch !== undefined && !excludedIds?.has(explicitMatch.id) ? explicitMatch : sameNameMatch;
  if (matchedVoice === undefined || excludedIds?.has(matchedVoice.id)) {
    return { version: 1, speakers: [...store.speakers, { id: entry.id, name: entry.name, centroid: [...entry.centroid], updatedAt: entry.updatedAt }] };
  }
  return {
    version: 1,
    speakers: store.speakers.map((voice) =>
      voice.id === matchedVoice.id ? { ...voice, name: entry.name, centroid: [...entry.centroid], updatedAt: entry.updatedAt } : voice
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
