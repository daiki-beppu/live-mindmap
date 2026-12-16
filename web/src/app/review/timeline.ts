import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { formatClock } from "../../changes.ts";
import { KIND_COLOR } from "../../kinds.ts";
import type { TimelineEntry } from "../../reviewTimeline.ts";
import type { Context } from "./context.ts";
import { ReviewMessage } from "./message.ts";

type H = Html.H<ReviewMessage>;

const evidenceView = (h: H, entry: TimelineEntry): View.Input<ReviewMessage> => {
  if (entry.evidence.length === 0) return null;
  return h.ul.class("timeline__evidence").children(
    entry.evidence.map((remark) =>
      h.li.key(remark.id).children(
        h.button
          .attr("type", "button")
          .class("timeline__evidence-button")
          .on("click", ReviewMessage.JumpedToTime({ time: remark.start }))
          .children(
            h.time.class("timeline__evidence-time").children(formatClock(remark.start)),
            h.span.class("timeline__speaker").children(remark.speaker),
            h.span.class("timeline__quote").children(remark.text.trim() === "" ? "発言の文字は含まれていません" : remark.text),
          ),
      ),
    ),
  );
};

const entryView = (h: H, entry: TimelineEntry): View.Content<ReviewMessage> =>
  h.li.key(entry.key).class("timeline__item").children(
    h.button
      .attr("type", "button")
      .class("timeline__entry")
      .on("click", ReviewMessage.JumpedToTime({ time: entry.at }))
      .children(
        h.time.class("timeline__time").children(formatClock(entry.at)),
        h.span.class("timeline__change").children(entry.change),
        h.span.class("timeline__kind").style({ "--kind-color": KIND_COLOR[entry.kind] }).children(entry.kind),
        h.span.class("timeline__text").children(entry.text),
      ),
    evidenceView(h, entry),
  );

export const timelineView = (h: H, context: Context): View.Content<ReviewMessage> =>
  h.div.class("timeline").attrs({ role: "region", "aria-labelledby": "timeline-heading" }).children(
    h.div.class("timeline__header").children(
      h.h2.id("timeline-heading").children("タイムライン"),
      h.p.class("timeline__hint").children("項目や根拠の発言を選ぶと、その時刻へ移動します"),
    ),
    context.timelineSections.length === 0
      ? h.p.class("timeline__empty").children("まだ時系列に並べる反映がありません")
      : context.timelineSections.map((section) =>
          h.section.key(`${section.topic}-${section.start}`).class("timeline__chapter").children(
            h.header.class("timeline__chapter-header").children(
              h.h3.class("timeline__chapter-title").children(section.name),
              h.span.class("timeline__chapter-time").children(`${formatClock(section.start)}〜${formatClock(section.end)}`),
            ),
            section.entries.length === 0
              ? h.p.class("timeline__empty").children("この区切りでは反映がありません")
              : h.ol.class("timeline__entries").children(section.entries.map((entry) => entryView(h, entry))),
          ),
        ),
  );
