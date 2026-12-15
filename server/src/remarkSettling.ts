import { Effect } from "effect";
import { createRemarkSettler, createSpeakerAttribution, type HelperPartial, type SettledRemark, type SpeakerAttributionOptions, type SpeakerLogEvent } from "./core/index.ts";
import { createStopGate } from "./stopGate.ts";

export type RemarkSettlingOptions = { speakers?: SpeakerAttributionOptions };

export const createRemarkSettling = Effect.fnUntraced(function* <E = never>({ speakers }: RemarkSettlingOptions = {}) {
  const settler = createRemarkSettler();
  const attribution = createSpeakerAttribution(speakers);
  const gate = yield* createStopGate;
  const { unlessStopped } = gate;
  const preview = {
    unemittedTail: settler.unemittedTail,
    heldRemarks: attribution.heldRemarks,
    segments: attribution.previewSegments,
    label: attribution.previewLabel,
  };

  return {
    preview,
    emitTo: (emit: (remark: SettledRemark) => Effect.Effect<void, E>) => {
      const emitAll = (remarks: readonly SettledRemark[]) => Effect.forEach(remarks, emit, { discard: true });
      return {
        partial: (p: HelperPartial) => unlessStopped(Effect.suspend(() => emitAll(attribution.remarks(settler.partial(p), p.end * 1000)))),
        final: (r: SettledRemark) => unlessStopped(Effect.suspend(() => emitAll(attribution.remarks(settler.final(r), r.end * 1000)))),
        speaker: (event: SpeakerLogEvent) => unlessStopped(Effect.suspend(() => emitAll(attribution.speaker(event)))),
        renumbered: unlessStopped(Effect.suspend(() => emitAll(attribution.restart()))),
        drain: unlessStopped(Effect.suspend(() => emitAll([...attribution.remarks(settler.drain(), 0), ...attribution.drain()]))),
        preview,
        labels: attribution.labels,
        centroidOfLabel: attribution.centroidOfLabel,
        stop: gate.stop,
      };
    },
  };
});
