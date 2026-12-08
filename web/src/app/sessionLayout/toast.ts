import { Option, Schema } from "effect";

export const NoticeModel = Schema.Struct({
  text: Schema.Option(Schema.String),
  version: Schema.Finite,
});
export type NoticeModel = typeof NoticeModel.Type;

export const initNotice = (): NoticeModel => ({ text: Option.none(), version: 0 });

export const shownText = (notice: NoticeModel): Option.Option<string> => notice.text;
