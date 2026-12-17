import { Schema } from "effect";

export const decodeEmbeddedReviewEvents = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Unknown)));
