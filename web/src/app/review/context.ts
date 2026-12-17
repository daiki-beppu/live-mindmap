import { Option } from "effect";
import type { Screen } from "../keys/table.ts";
import { AUDIO_RATES, PLAYBACK_RATES, type PlaybackContext } from "../../reviewPlayback.ts";
import { buildReviewTimeline, reviewChapters, reviewMarks, reviewTimelineSections, type Chapter, type Mark, type ReviewTimeline, type TimelineSection } from "../../../../server/src/core/reviewTimeline.ts";

export type Context = { timeline: ReviewTimeline; playback: PlaybackContext; usage: "meeting" | "solo" | undefined; isMac: boolean; maybeAudioUrl: Option.Option<string>; chapters: readonly Chapter[]; marks: readonly Mark[]; timelineSections: readonly TimelineSection[] };

export const makeContext = (events: readonly unknown[], { isMac = false, maybeAudioUrl = Option.none<string>() }: { isMac?: boolean; maybeAudioUrl?: Option.Option<string> } = {}): Context => {
  const timeline = buildReviewTimeline(events);
  return { timeline, playback: { duration: timeline.duration, reflectionTimes: timeline.reflectionTimes, rates: Option.isSome(maybeAudioUrl) ? AUDIO_RATES : PLAYBACK_RATES }, usage: timeline.decodedEvents.find((event) => event?.type === "start")?.usage, isMac, maybeAudioUrl, chapters: reviewChapters(timeline), marks: reviewMarks(timeline), timelineSections: reviewTimelineSections(timeline) };
};

export const reviewScreenOf = (context: Context): Screen => (Option.isSome(context.maybeAudioUrl) ? "reviewAudio" : "review");
