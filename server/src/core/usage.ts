import { Schema } from "effect";

export const DiffUsage = Schema.Struct({
  input: Schema.Int,
  cacheWrite: Schema.optionalKey(Schema.Int),
  cacheRead: Schema.optionalKey(Schema.Int),
  output: Schema.Int,
  model: Schema.String,
});
export type DiffUsage = typeof DiffUsage["Type"];
