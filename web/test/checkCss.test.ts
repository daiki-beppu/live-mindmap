import { describe, expect, it } from "vitest";
import { findCssViolations } from "../scripts/check-css.ts";

describe("check-css", () => {
  it("accepts semantic BEM classes and dynamic h.Style values", () => {
    const css = ":root { --color-ink: #111111; }\n.panel__item { color: var(--color-ink); }\n";
    const files = [{ path: "web/src/a.ts", content: 'h.div([h.Class("panel__item"), h.Style({ width: `${w}px` })])' }];
    expect(findCssViolations(files, css)).toEqual([]);
  });

  it("rejects utility-like classes, reset CSS imports, dynamic BEM templates, and static-only h.Style", () => {
    const css = '@import "tailwindcss";\n.mt-8 { margin-top: 2rem; }\n.panel__item { color: red; }\n';
    const files = [
      {
        path: "web/src/a.ts",
        content: 'const a = "mt-8";\nconst b = `panel__${part}`;\nh.div([h.Class("panel__item"), h.Style({ display: "flex", padding: "8px" })]);\n',
      },
    ];
    const violations = findCssViolations(files, css);
    expect(violations.map((v) => v.message)).toEqual([
      "CSS にクラス panel__ がありません",
      "ユーティリティのようなクラス mt-8 は作らず、意味のクラス名（BEM）を使う",
      "リセット用の CSS（Tailwind/Preflight/normalize）は入れない",
      "BEM クラス名はテンプレートで組み立てず、完全な文字列リテラルで書く",
      "静的な値だけの h.Style は使わず、web/src/styles.css のクラスに書く",
    ]);
  });
});
