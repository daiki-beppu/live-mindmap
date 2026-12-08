import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readSources, reportViolations, type SourceFile } from "./sourceFiles.ts";

export type Violation = { path: string; line?: number; message: string };

type PackageJson = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const FOLDKIT_EXACT = new Set(["foldkit", "@foldkit/ui", "@foldkit/vite-plugin", "@foldkit/oxlint-plugin"]);
const BANNED_SUPPRESSION_REASON = /\b(?:false\s+positive|fix\s+later|todo)\b/i;

const allDeps = (pkg: PackageJson): Array<[string, string]> => [
  ...Object.entries(pkg.dependencies ?? {}),
  ...Object.entries(pkg.devDependencies ?? {}),
];

const lineOf = (text: string, needle: string): number => {
  const index = text.split("\n").findIndex((line) => line.includes(needle));
  return index >= 0 ? index + 1 : 1;
};

const checkExactPins = (path: string, raw: string, predicate: (name: string) => boolean): Violation[] => {
  const pkg = JSON.parse(raw) as PackageJson;
  return allDeps(pkg)
    .filter(([name, version]) => predicate(name) && !EXACT_SEMVER.test(version))
    .map(([name, version]) => ({
      path,
      line: lineOf(raw, `"${name}"`),
      message: `${name} (${version}) must be exact-pinned without range prefixes`,
    }));
};

export const checkPackagePins = (files: {
  rootPkg: string;
  fallowRc: string;
  serverPkg: string;
  webPkg: string;
}): Violation[] => {
  const violations: Violation[] = [
    ...checkExactPins("package.json", files.rootPkg, (n) => n === "fallow"),
    ...checkExactPins("server/package.json", files.serverPkg, (n) => n === "effect" || n.startsWith("@effect/")),
    ...checkExactPins("web/package.json", files.webPkg, (n) => n === "effect" || n.startsWith("@effect/") || FOLDKIT_EXACT.has(n)),
  ];

  const serverEffect = (JSON.parse(files.serverPkg) as PackageJson).dependencies?.effect;
  const webEffect = (JSON.parse(files.webPkg) as PackageJson).dependencies?.effect;
  if (serverEffect && webEffect && serverEffect !== webEffect) {
    violations.push({
      path: "web/package.json",
      line: lineOf(files.webPkg, '"effect"'),
      message: `web effect (${webEffect}) must match server effect (${serverEffect})`,
    });
  }

  const fallowVersion = (JSON.parse(files.rootPkg) as PackageJson).devDependencies?.fallow;
  const schema = (JSON.parse(files.fallowRc) as { $schema?: string }).$schema ?? "";
  if (fallowVersion && !schema.includes(`/v${fallowVersion}/`)) {
    violations.push({
      path: ".fallowrc.json",
      line: lineOf(files.fallowRc, "$schema"),
      message: `.fallowrc.json $schema must match root fallow version v${fallowVersion}`,
    });
  }
  return violations;
};

export const checkTsconfigOutdatedApi = (configs: ReadonlyArray<SourceFile>): Violation[] =>
  configs.flatMap(({ path, content }) =>
    /"outdatedApi"\s*:\s*"error"/.test(content)
      ? []
      : [{ path, message: 'tsconfig.json must keep @effect/language-service "outdatedApi": "error"' }],
  );

export const checkWebViteConfig = (path: string, content: string): Violation[] => {
  const violations: Violation[] = [];
  if (!/@foldkit\/vite-plugin/.test(content) || !/\bfoldkit\s*\(/.test(content)) {
    violations.push({ path, message: "web/vite.config.ts must enable @foldkit/vite-plugin foldkit()" });
  }
  if (/freezeModel\s*:\s*false/.test(content)) {
    violations.push({ path, line: lineOf(content, "freezeModel"), message: "Do not disable freezeModel in @foldkit/vite-plugin" });
  }
  if (/\bretry\s*:\s*[1-9]\d*/.test(content)) {
    violations.push({ path, line: lineOf(content, "retry"), message: "Vitest retry must remain 0" });
  }
  return violations;
};

export const checkNoVitestRetry = (path: string, content: string): Violation[] =>
  /\bretry\s*:\s*[1-9]\d*/.test(content)
    ? [{ path, line: lineOf(content, "retry"), message: "Vitest retry must remain 0" }]
    : [];

export const checkWebNoSchemaDeclare = (files: ReadonlyArray<SourceFile>): Violation[] =>
  files.flatMap(({ path, content }) =>
    content.split("\n").flatMap((line, index) =>
      !line.trimStart().startsWith("//") && /\bSchema\.declare\b/.test(line)
        ? [{ path, line: index + 1, message: "Use real Effect Schema definitions in web/src instead of Schema.declare" }]
        : [],
    ),
  );

export const checkSuppressionComments = (files: ReadonlyArray<SourceFile>): Violation[] =>
  files.flatMap(({ path, content }) =>
    content.split("\n").flatMap((line, index) => {
      const violations: Violation[] = [];
      const expectedUnused = line.match(/@expected-unused\b(.*)/);
      if (expectedUnused && !/#\d+/.test(expectedUnused[1] ?? "")) {
        violations.push({ path, line: index + 1, message: "@expected-unused must reference an open issue number (#123)" });
      }
      const suppression = line.match(/(?:fallow-ignore-next-line|@expected-unused)\b(.*)/);
      if (suppression && BANNED_SUPPRESSION_REASON.test(suppression[1] ?? "")) {
        violations.push({ path, line: index + 1, message: 'Suppression reason must explain what worsens on rewrite, not "false positive" / "fix later" / "TODO"' });
      }
      return violations;
    }),
  );

const workspaceLockDoc = (lockfile: string): string => {
  const docs = lockfile.split(/^---\r?\n/m).filter((doc) => doc.length > 0);
  return docs.at(-1) ?? "";
};

export const checkInstalledLockfile = (input: {
  rootLock: string;
  installedLock: string | null;
}): Violation[] => {
  if (input.installedLock === null) {
    return [{
      path: "node_modules/.pnpm/lock.yaml",
      message: "node_modules/.pnpm/lock.yaml is missing; run pnpm install --frozen-lockfile (or bash scripts/setup-deps.sh)",
    }];
  }
  if (workspaceLockDoc(input.rootLock) !== workspaceLockDoc(input.installedLock)) {
    return [{
      path: "node_modules/.pnpm/lock.yaml",
      message: "node_modules/.pnpm/lock.yaml does not match pnpm-lock.yaml; run pnpm install --frozen-lockfile (or bash scripts/setup-deps.sh)",
    }];
  }
  return [];
};

if (import.meta.main) {
  const root = join(import.meta.dirname, "../..");
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");
  const readOptional = (rel: string): string | null => {
    const full = join(root, rel);
    return existsSync(full) ? readFileSync(full, "utf8") : null;
  };
  const isTest = (f: SourceFile) => /\.test\.tsx?$/.test(f.path);
  const webSrc = readSources(root, "web/src", [".ts", ".tsx"]).filter((f) => !isTest(f));
  const allCode = [
    ...readSources(root, "server/src", [".ts"]),
    ...readSources(root, "server/bench", [".ts"]),
    ...webSrc,
    ...readSources(root, "e2e", [".ts"]),
  ];

  reportViolations([
    ...checkInstalledLockfile({
      rootLock: read("pnpm-lock.yaml"),
      installedLock: readOptional("node_modules/.pnpm/lock.yaml"),
    }),
    ...checkPackagePins({
      rootPkg: read("package.json"),
      fallowRc: read(".fallowrc.json"),
      serverPkg: read("server/package.json"),
      webPkg: read("web/package.json"),
    }),
    ...checkTsconfigOutdatedApi([
      { path: "server/tsconfig.json", content: read("server/tsconfig.json") },
      { path: "web/tsconfig.json", content: read("web/tsconfig.json") },
    ]),
    ...checkWebViteConfig("web/vite.config.ts", read("web/vite.config.ts")),
    ...checkNoVitestRetry("server/vitest.config.ts", read("server/vitest.config.ts")),
    ...checkWebNoSchemaDeclare(webSrc),
    ...checkSuppressionComments(allCode),
  ]);
}
