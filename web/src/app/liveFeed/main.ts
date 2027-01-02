import { Option, Schema } from "effect";
import { UiStruct } from "effect/ui";
import { DiffUpdateState, SelfPaused, SessionIntakeStatus, Snapshot } from "../../../../server/src/core/index.ts";
import { CaptionState } from "../../captions.ts";
import { applyCaptionDeadline, applyClose, applyFrame, applyOpen, createFeedState, type FeedState } from "../../liveFeed.ts";
import { LiveFeedMessage } from "./message.ts";

export const LiveFeedModel = Schema.Struct({
  snapshot: Schema.Option(Snapshot),
  captions: CaptionState,
  intake: SessionIntakeStatus,
  screenNotice: Schema.Option(Schema.String),
  tapNotice: Schema.Option(Schema.String),
  discussionNotice: Schema.Option(Schema.String),
  diffUpdate: Schema.Option(DiffUpdateState),
  local: Schema.Boolean,
  room: Schema.Boolean,
  canRejectBlindspots: Schema.Boolean,
  session: Schema.Option(Schema.String),
  selfPaused: SelfPaused,
  speakerNames: Schema.Record(Schema.String, Schema.String),
});
export type LiveFeedModel = typeof LiveFeedModel.Type;

const toModel = (feed: FeedState): LiveFeedModel => ({
  snapshot: Option.fromNullishOr(feed.snapshot),
  captions: feed.captions,
  intake: feed.intake,
  screenNotice: Option.fromNullishOr(feed.screenNotice),
  tapNotice: Option.fromNullishOr(feed.tapNotice),
  discussionNotice: Option.fromNullishOr(feed.discussionNotice),
  diffUpdate: Option.fromNullishOr(feed.diffUpdate),
  local: feed.local,
  room: feed.room ?? false,
  canRejectBlindspots: feed.canRejectBlindspots ?? false,
  session: Option.fromNullishOr(feed.session),
  selfPaused: feed.selfPaused,
  speakerNames: feed.speakerNames,
});

const toFeed = (model: LiveFeedModel): FeedState => ({
  snapshot: Option.getOrNull(model.snapshot),
  captions: model.captions,
  intake: model.intake,
  screenNotice: Option.getOrNull(model.screenNotice),
  tapNotice: Option.getOrNull(model.tapNotice),
  discussionNotice: Option.getOrNull(model.discussionNotice),
  diffUpdate: Option.getOrNull(model.diffUpdate),
  local: model.local,
  room: model.room,
  canRejectBlindspots: model.canRejectBlindspots,
  session: Option.getOrNull(model.session),
  selfPaused: model.selfPaused,
  speakerNames: model.speakerNames,
});

export const init = (): LiveFeedModel => toModel(createFeedState());

type Return = { readonly model: LiveFeedModel };

const apply = (model: LiveFeedModel, step: (feed: FeedState) => FeedState): Return => {
  const next = toModel(step(toFeed(model)));
  return {
    model: UiStruct.evolve(model, {
      snapshot: next.snapshot,
      captions: next.captions,
      intake: next.intake,
      screenNotice: next.screenNotice,
      tapNotice: next.tapNotice,
      discussionNotice: next.discussionNotice,
      diffUpdate: next.diffUpdate,
      local: next.local,
      room: next.room,
      canRejectBlindspots: next.canRejectBlindspots,
      session: next.session,
      selfPaused: next.selfPaused,
      speakerNames: next.speakerNames,
    }),
  };
};

export const update = (model: LiveFeedModel, message: LiveFeedMessage): Return =>
  LiveFeedMessage.match(message, {
    ConnectedLiveFeed: () => apply(model, applyOpen),
    ReceivedLiveFrame: ({ frame, receivedAt }) => apply(model, (feed) => applyFrame(feed, frame, receivedAt)),
    ReachedCaptionDeadline: ({ at }) => apply(model, (feed) => applyCaptionDeadline(feed, at)),
    DisconnectedLiveFeed: () => apply(model, applyClose),
  });
