import { describe, expect, it } from "vitest";
import { SUPPLEMENT_SYSTEM } from "../src/supplementPrompt.ts";

describe("補足生成の確認の問い", () => {
  it("同じ言葉の食い違いを認知のズレとして出し、根拠2件と解消時の消去を指示する", () => {
    expect(SUPPLEMENT_SYSTEM).toContain("同じ語・期限・対象範囲");
    expect(SUPPLEMENT_SYSTEM).toContain("一般公開と社内テスト開始のどちらですか");
    expect(SUPPLEMENT_SYSTEM).toContain("2件以上");
    expect(SUPPLEMENT_SYSTEM).toContain("意見の相違、単なる訂正、同じ意味の言い換えには出しません");
    expect(SUPPLEMENT_SYSTEM).toContain("確認不要だと明示されたときは既存の確認をdelete");
    expect(SUPPLEMENT_SYSTEM).toContain("認知のズレだけは、targetsの根拠とrecentの発言からevidenceを選べます");
  });
});
