import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Clock, Config, DateTime, Effect, FileSystem, Schema } from "effect";
import { emptySpeakerVoiceStore, forgetSpeakerVoice, mergeSpeakerVoiceDuplicates, SpeakerVoiceStore, upsertSpeakerVoice } from "./core/index.ts";
import { withFileLock } from "./fileLock.ts";
import { errorMessage } from "./truthFile.ts";

const SPEAKER_VOICES_FILE = "speakers.json";

const homeConfig = Config.String("HOME").pipe(Config.withDefault(homedir()));

export const speakerVoicesPath = Effect.gen(function* () {
  const configured = yield* Config.String("LIVE_MINDMAP_SPEAKER_VOICES").pipe(Config.withDefault(""));
  if (configured.trim() !== "") return configured;
  const home = yield* homeConfig;
  return join(home, ".live-mindmap", SPEAKER_VOICES_FILE);
});

const decodeStore = Schema.decodeUnknownEffect(Schema.fromJsonString(SpeakerVoiceStore));

export const readSpeakerVoices = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(path))) return emptySpeakerVoiceStore;
  return mergeSpeakerVoiceDuplicates(yield* decodeStore(yield* fs.readFileString(path)));
});

export const writeSpeakerVoices = Effect.fnUntraced(function* (path: string, store: SpeakerVoiceStore) {
  const fs = yield* FileSystem.FileSystem;
  // 0700 は新規作成時だけ指定し、既存の親ディレクトリの権限は変えない。
  yield* fs.makeDirectory(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  yield* Effect.addFinalizer(() => fs.remove(temporary, { force: true }).pipe(Effect.orDie));
  yield* fs.writeFileString(temporary, JSON.stringify(store), { flag: "wx", mode: 0o600 });
  yield* fs.rename(temporary, path);
  yield* fs.chmod(path, 0o600);
}, Effect.scoped);

export const rememberSpeakerVoices = Effect.fnUntraced(function* (path: string, entries: ReadonlyArray<{ readonly name: string; readonly centroid: readonly number[]; readonly updateId?: string; readonly requiredId?: string; readonly excludeIds?: readonly string[] }>) {
  if (entries.length === 0) return;
  yield* withFileLock(path, Effect.gen(function* () {
    let store = yield* readSpeakerVoices(path);
    // 先に引き継ぎ元を訂正し、同じ会議で別名を付けた登録は類似照合で上書きしない。
    const claimed = new Map<string, string>();
    for (const voice of entries.toSorted((a, b) => Number(b.updateId !== undefined) - Number(a.updateId !== undefined))) {
      const id = randomUUID();
      const before = store.speakers;
      const excludedIds = new Set([
        ...[...claimed].filter(([, name]) => name !== voice.name).map(([id]) => id),
        ...(voice.excludeIds ?? []),
      ]);
      store = upsertSpeakerVoice(store, {
        id,
        name: voice.name,
        centroid: voice.centroid,
        updatedAt: DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis)),
      }, { updateId: voice.updateId, requiredId: voice.requiredId, excludedIds });
      const written = store.speakers.find((speaker, index) => speaker !== before[index]);
      if (written !== undefined) claimed.set(written.id, written.name);
    }
    yield* writeSpeakerVoices(path, store);
  }));
});

export const rememberSpeakerVoice = Effect.fnUntraced(function* (path: string, name: string, centroid: readonly number[], updateId?: string) {
  yield* rememberSpeakerVoices(path, [{ name, centroid, updateId }]);
});

export const forgetStoredSpeakerVoice = Effect.fnUntraced(function* (path: string, target: string) {
  return yield* withFileLock(path, Effect.gen(function* () {
    const store = yield* readSpeakerVoices(path);
    const matches = store.speakers.filter((voice) =>
      target !== "" && (voice.name === target || voice.id.startsWith(target))
    );
    if (matches.length > 1) return "ambiguous" as const;
    const voice = matches[0];
    if (voice === undefined) return undefined;
    const forgotten = forgetSpeakerVoice(store, voice.id);
    if (forgotten === undefined) return undefined;
    yield* writeSpeakerVoices(path, forgotten);
    return voice;
  }));
});

export const speakerVoicesUnavailableMessage = (reason: unknown): string =>
  `話者の声の特徴を使えません（${SPEAKER_VOICES_FILE}）: ${errorMessage(reason)}`;
