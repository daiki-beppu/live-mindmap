import { Effect, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

export class InvalidBody extends Schema.TaggedError<InvalidBody>()("InvalidBody", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

export const bodyOf = <A, RD>(schema: Schema.ConstraintDecoder<A, RD>, options?: Parameters<typeof HttpServerRequest.schemaBodyJson>[1]) =>
  HttpServerRequest.schemaBodyJson(schema, options).pipe(Effect.mapError((failure) => new InvalidBody({ detail: failure.message })));

export const optionalBodyOf = Effect.fnUntraced(function* <A, RD>(schema: Schema.ConstraintDecoder<A, RD>) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const text = yield* request.text;
  const raw: unknown = text.trim() === "" ? {} : yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text);
  return yield* Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(raw);
}, Effect.mapError((failure: { readonly message: string }) => new InvalidBody({ detail: failure.message })));

export const jsonOf = <A>(schema: Schema.ConstraintCodec<A, unknown, unknown, never>) => {
  const encode = HttpServerResponse.schemaJson(schema);
  return (body: A, options?: Parameters<typeof encode>[1]) => encode(body, options).pipe(Effect.orDie);
};
