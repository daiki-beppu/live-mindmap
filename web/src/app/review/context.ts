import { Option, Schema } from "effect";
import type { Screen } from "../keys/table.ts";
import { AUDIO_RATES, PLAYBACK_RATES, type PlaybackContext } from "../../reviewPlayback.ts";
import { buildReviewTimeline, reviewChapters, reviewMarks, reviewTimelineSections, type Chapter, type Mark, type ReviewTimeline, type TimelineSection } from "../../../../server/src/core/reviewTimeline.ts";
import { StartEvent } from "../../../../server/src/core/session.ts";

export type Context = { timeline: ReviewTimeline; playback: PlaybackContext; usage: "meeting" | "solo" | undefined; isMac: boolean; maybeAudioUrl: Option.Option<string>; chapters: readonly Chapter[]; marks: readonly Mark[]; timelineSections: readonly TimelineSection[] };

const decodeStart = Schema.decodeUnknownOption(StartEvent);

const usageOf = (events: readonly unknown[]): "meeting" | "solo" | undefined => {
  for (const event of events) {
    const start = decodeStart(event);
    if (Option.isSome(start)) return start.value.usage;
  }
  return undefined;
};

export const makeContext = (events: readonly unknown[], { isMac = false, maybeAudioUrl = Option.none<string>() }: { isMac?: boolean; maybeAudioUrl?: Option.Option<string> } = {}): Context => {
  const timeline = buildReviewTimeline(events);
  return { timeline, playback: { duration: timeline.duration, reflectionTimes: timeline.reflectionTimes, rates: Option.isSome(maybeAudioUrl) ? AUDIO_RATES : PLAYBACK_RATES }, usage: usageOf(events), isMac, maybeAudioUrl, chapters: reviewChapters(timeline), marks: reviewMarks(timeline), timelineSections: reviewTimelineSections(timeline) };
};

export const reviewScreenOf = (context: Context): Screen => (Option.isSome(context.maybeAudioUrl) ? "reviewAudio" : "review");
