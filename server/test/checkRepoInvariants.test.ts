import { describe, expect, it } from "vitest";
import {
  checkInstalledLockfile,
  checkNoVitestRetry,
  checkPackagePins,
  checkSuppressionComments,
  checkTsconfigOutdatedApi,
  checkWebNoSchemaDeclare,
  checkWebViteConfig,
} from "../scripts/check-repo-invariants.ts";

const validPins = {
  rootPkg: JSON.stringify({ devDependencies: { fallow: "3.39.0" } }),
  fallowRc: JSON.stringify({ $schema: "https://raw.githubusercontent.com/fallow-rs/fallow/v3.39.0/schema.json" }),
  serverPkg: JSON.stringify({ dependencies: { effect: "4.1.2", "@effect/platform-node": "4.1.2" } }),
  webPkg: JSON.stringify({ dependencies: { effect: "4.1.2", foldkit: "0.170.0", "@foldkit/ui": "0.170.0" }, devDependencies: { "@foldkit/vite-plugin": "0.29.0", "@foldkit/oxlint-plugin": "0.15.4" } }),
};

describe("check-repo-invariants", () => {
  it("accepts exact-pinned effect, foldkit, and fallow versions that match across packages", () => {
    expect(checkPackagePins(validPins)).toEqual([]);
  });

  it("rejects range prefixes, mismatched effect versions, and mismatched fallow $schema", () => {
    const violations = checkPackagePins({
      rootPkg: JSON.stringify({ devDependencies: { fallow: "^3.39.0" } }),
      fallowRc: JSON.stringify({ $schema: "https://raw.githubusercontent.com/fallow-rs/fallow/v3.38.0/schema.json" }),
      serverPkg: JSON.stringify({ dependencies: { effect: "4.1.2", "@effect/platform-node": "^4.1.2" } }),
      webPkg: JSON.stringify({ dependencies: { effect: "4.1.1", foldkit: "~0.170.0" } }),
    });
    expect(violations.map((v) => v.path)).toEqual(["package.json", "server/package.json", "web/package.json", "web/package.json", ".fallowrc.json"]);
  });

  it("requires outdatedApi error in tsconfig", () => {
    expect(checkTsconfigOutdatedApi([{ path: "server/tsconfig.json", content: '{ "outdatedApi": "error" }' }])).toEqual([]);
    expect(checkTsconfigOutdatedApi([{ path: "server/tsconfig.json", content: '{ "outdatedApi": "warn" }' }])).toHaveLength(1);
  });

  it("enforces foldkit vite plugin, freezeModel, and retry 0", () => {
    expect(checkWebViteConfig("web/vite.config.ts", 'import { foldkit } from "@foldkit/vite-plugin"; export default defineConfig(() => ({ plugins: foldkit() }));')).toEqual([]);
    expect(checkWebViteConfig("web/vite.config.ts", "export default defineConfig({ test: { retry: 2 } })")).toHaveLength(2);
    expect(checkWebViteConfig("web/vite.config.ts", 'import { foldkit } from "@foldkit/vite-plugin"; foldkit({ freezeModel: false });')).toHaveLength(1);
    expect(checkNoVitestRetry("server/vitest.config.ts", "export default { test: { retry: 1 } }")).toHaveLength(1);
  });

  it("forbids Schema.declare in web/src", () => {
    expect(checkWebNoSchemaDeclare([{ path: "web/src/a.ts", content: "// Schema.declare\nconst x = Schema.String;\n" }])).toEqual([]);
    expect(checkWebNoSchemaDeclare([{ path: "web/src/a.ts", content: "const x = Schema.declare(() => true);\n" }])).toHaveLength(1);
  });

  it("requires issue numbers on @expected-unused and rejects banned suppression reasons", () => {
    expect(checkSuppressionComments([{ path: "server/src/a.ts", content: "// @expected-unused #1234 pending consumer\n// fallow-ignore-next-line code-duplication — separate wire boundary\n" }])).toEqual([]);
    expect(checkSuppressionComments([{ path: "server/src/a.ts", content: "// @expected-unused temporary\n" }])).toHaveLength(1);
    expect(checkSuppressionComments([{ path: "server/src/a.ts", content: "// fallow-ignore-next-line complexity — false positive\n" }])).toHaveLength(1);
  });

  it("checks that installed pnpm lockfile matches pnpm-lock.yaml workspace document", () => {
    const workspaceDoc = "lockfileVersion: '9.0'\n\nimporters:\n  .:\n    devDependencies:\n      fallow:\n        version: 3.39.0\n";
    const multiDocRoot = `---\nlockfileVersion: '9.0'\n\nimporters:\n  .:\n    packageManagerDependencies:\n      pnpm:\n        version: 12.11.2\n---\n${workspaceDoc}`;
    expect(checkInstalledLockfile({ rootLock: multiDocRoot, installedLock: workspaceDoc })).toEqual([]);
    expect(checkInstalledLockfile({ rootLock: workspaceDoc, installedLock: workspaceDoc })).toEqual([]);
    expect(checkInstalledLockfile({ rootLock: multiDocRoot, installedLock: null })).toHaveLength(1);
    expect(
      checkInstalledLockfile({
        rootLock: multiDocRoot,
        installedLock: workspaceDoc.replace("3.39.0", "3.33.1"),
      }),
    ).toHaveLength(1);
  });
});
