import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { formatClock } from "../changes.ts";
import { KIND_COLOR } from "../kinds.ts";
import type { TimelineEntry, TimelineEvidence, TimelineSection } from "../../../server/src/core/reviewTimeline.ts";

export type TimelineActions<Msg> = {
  readonly hint: string;
  readonly entry: (entry: TimelineEntry) => Msg;
  readonly evidence: (entry: TimelineEntry, remark: TimelineEvidence) => Msg;
};

const evidenceView = <Msg>(h: Html.H<Msg>, entry: TimelineEntry, actions: TimelineActions<Msg>): View.Input<Msg> => {
  if (entry.evidence.length === 0) return null;
  return h.ul.class("timeline__evidence").children(
    entry.evidence.map((remark) =>
      h.li.key(remark.id).children(
        h.button
          .attr("type", "button")
          .class("timeline__evidence-button")
          .on("click", actions.evidence(entry, remark))
          .children(
            h.time.class("timeline__evidence-time").children(formatClock(remark.start)),
            h.span.class("timeline__speaker").children(remark.speaker),
            h.span.class("timeline__quote").children(remark.text.trim() === "" ? "発言の文字は含まれていません" : remark.text),
          ),
      ),
    ),
  );
};

const entryView = <Msg>(h: Html.H<Msg>, entry: TimelineEntry, actions: TimelineActions<Msg>): View.Content<Msg> =>
  h.li.key(entry.key).class("timeline__item").children(
    h.button
      .attr("type", "button")
      .class("timeline__entry")
      .on("click", actions.entry(entry))
      .children(
        h.time.class("timeline__time").children(formatClock(entry.at)),
        h.span.class("timeline__change").children(entry.change),
        h.span.class("timeline__kind").style({ "--kind-color": KIND_COLOR[entry.kind] }).children(entry.kind),
        h.span.class("timeline__text").children(entry.text),
      ),
    evidenceView(h, entry, actions),
  );

export const timelineView = <Msg>(h: Html.H<Msg>, sections: readonly TimelineSection[], actions: TimelineActions<Msg>): View.Content<Msg> =>
  h.div.class("timeline").attrs({ role: "region", "aria-labelledby": "timeline-heading" }).children(
    h.div.class("timeline__header").children(
      h.h2.id("timeline-heading").children("タイムライン"),
      h.p.class("timeline__hint").children(actions.hint),
    ),
    sections.length === 0
      ? h.p.class("timeline__empty").children("まだ時系列に並べる反映がありません")
      : sections.map((section, index) =>
          h.section.key(`${section.topic}-${index}`).class("timeline__chapter").children(
            h.header.class("timeline__chapter-header").children(
              h.h3.class("timeline__chapter-title").children(section.name),
              h.span.class("timeline__chapter-time").children(`${formatClock(section.start)}〜${formatClock(section.end)}`),
            ),
            section.entries.length === 0
              ? h.p.class("timeline__empty").children("この区切りでは反映がありません")
              : h.ol.class("timeline__entries").children(section.entries.map((entry) => entryView(h, entry, actions))),
          ),
        ),
  );
