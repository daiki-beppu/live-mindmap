import { Context, Effect, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import { matchesModelTransferToken, MODEL_TRANSFER_HEADER } from "./modelTransferToken.ts";

export class ModelTransferToken extends Context.Service<ModelTransferToken, string>()("live-mindmap/http/ModelTransferToken") {}

export class ForbiddenModelTransfer extends Schema.TaggedError<ForbiddenModelTransfer>()("ForbiddenModelTransfer", {}) {
  override get message(): string {
    return "この操作を認可できません\nサーバーと同じ保存先設定で起動した CLI・ネイティブ画面から実行してください";
  }
}

export const requireModelTransfer = Effect.fnUntraced(function* () {
  const token = yield* ModelTransferToken;
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (!matchesModelTransferToken(token, request.headers[MODEL_TRANSFER_HEADER])) return yield* new ForbiddenModelTransfer();
});
