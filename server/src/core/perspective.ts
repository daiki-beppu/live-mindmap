import { Schema } from "effect";

export const PERSPECTIVE_KEYS = ["withdrawal", "success", "scope", "risk", "owner", "cost", "timing"] as const;
export type Perspective = (typeof PERSPECTIVE_KEYS)[number];
export const Perspective = Schema.Literals(PERSPECTIVE_KEYS);

export const PERSPECTIVE_TEXT: Record<Perspective, string> = {
  withdrawal: "撤退・中止の基準",
  success: "成功指標と測り方",
  scope: "対象範囲と除外条件",
  risk: "失敗時のリスクと対策",
  owner: "運用の担当と判断者",
  cost: "費用・料金と予算の上限",
  timing: "開始時期と判断期限",
};
