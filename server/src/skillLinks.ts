import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Config, Effect, FileSystem, Predicate, Schema, type PlatformError, type Scope } from "effect";
import { describe, fileReason } from "./truthFile.ts";

export class SkillLinkError extends Schema.TaggedError<SkillLinkError>()("SkillLinkError", {
  reason: Schema.Literals(["non-symlink", "bad-parent", "missing-source", "io"]),
  message: Schema.String,
}) {}

type TargetRole = "skill" | "bin";

type TargetSpec = {
  readonly role: TargetRole;
  readonly displayPath: string;
  readonly target: string;
};

type ParentResolution =
  | { readonly ok: true; readonly canonicalDir: string; readonly exists: boolean }
  | { readonly ok: false; readonly path: string; readonly reason: string };

type ParentProbe =
  | { readonly kind: "dir" }
  | { readonly kind: "missing" }
  | { readonly kind: "blocked"; readonly reason: string };

type EntryState =
  | { readonly kind: "absent" }
  | { readonly kind: "symlink"; readonly previousTarget: string }
  | { readonly kind: "conflict"; readonly path: string; readonly actual: string };

type PlannedTarget = {
  readonly role: TargetRole;
  readonly displayPath: string;
  readonly canonicalPath: string;
  readonly target: string;
  readonly state: Exclude<EntryState, { readonly kind: "conflict" }>;
};

type TargetBlocker = {
  readonly reason: "non-symlink" | "bad-parent";
  readonly detail: string;
};

type SkillLinkAction =
  | { readonly action: "created"; readonly linkPath: string; readonly target: string }
  | { readonly action: "replaced"; readonly linkPath: string; readonly target: string; readonly previousTarget: string };

type SkillInstallResult = {
  readonly skillRealPath: string;
  readonly links: ReadonlyArray<SkillLinkAction>;
};

type SkillRemovedLink = {
  readonly linkPath: string;
  readonly previousTarget: string;
};

type SkillUninstallResult = {
  readonly removed: ReadonlyArray<SkillRemovedLink>;
};

const DEFAULT_SKILL_SOURCE = resolve(import.meta.dirname, "../../.agents/skills/live-mindmap");
const DEFAULT_CLI_ENTRY = resolve(import.meta.dirname, "cli.ts");

const homeDirConfig = Config.String("HOME").pipe(
  Config.withDefault(homedir()),
  Config.map((value) => (value.trim() === "" ? homedir() : value)),
);

const errorCode = (error: PlatformError.PlatformError): string | undefined =>
  Predicate.hasProperty(error.cause, "code") && Predicate.isString(error.cause.code) ? error.cause.code : undefined;

const fileTypeLabel = (type: FileSystem.File.Type): string => {
  switch (type) {
    case "File": return "通常ファイル";
    case "Directory": return "ディレクトリ";
    case "SymbolicLink": return "symlink";
    case "BlockDevice": return "ブロックデバイス";
    case "CharacterDevice": return "キャラクタデバイス";
    case "FIFO": return "名前付きパイプ";
    case "Socket": return "ソケット";
    case "Unknown": return "不明なエントリ";
  }
};

const resolveHomeDir = homeDirConfig.pipe(
  Effect.mapError((error) => new SkillLinkError({ reason: "io", message: `HOME を読めません: ${describe(error)}` })),
);

const resolveSource = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  sourcePath: string,
  expectedType: "Directory" | "File",
  label: string,
): Effect.fn.Return<string, SkillLinkError> {
  const real = yield* fs.realPath(sourcePath).pipe(
    Effect.mapError((error) => new SkillLinkError({ reason: "missing-source", message: `${label}が見つかりません: ${sourcePath}（${fileReason(error)}）` })),
  );
  const info = yield* fs.stat(real).pipe(
    Effect.mapError((error) => new SkillLinkError({ reason: "missing-source", message: `${label}を確認できません: ${real}（${fileReason(error)}）` })),
  );
  if (info.type !== expectedType) {
    return yield* new SkillLinkError({ reason: "missing-source", message: `${label}が想定の種別ではありません: ${real}（${fileTypeLabel(info.type)}）` });
  }
  return real;
});

const probeNotFoundSegment = Effect.fnUntraced(function* (fs: FileSystem.FileSystem, current: string): Effect.fn.Return<ParentProbe> {
  // stat returns NotFound for both absent paths and broken symlinks; lstat separates the two.
  return yield* fs.lstat(current).pipe(
    Effect.map((info): ParentProbe =>
      info.type === "SymbolicLink"
        ? { kind: "blocked", reason: "壊れた symlink のため親ディレクトリとして使えません" }
        : { kind: "blocked", reason: `${fileTypeLabel(info.type)} があるため親ディレクトリを作れません` },
    ),
    Effect.catch((error): Effect.Effect<ParentProbe> => {
      const code = errorCode(error);
      if (error.reason._tag === "NotFound" || code === "ENOTDIR") return Effect.succeed({ kind: "missing" });
      if (code === "ELOOP") return Effect.succeed({ kind: "blocked", reason: "symlink が循環しています" });
      return Effect.succeed({ kind: "blocked", reason: fileReason(error) });
    }),
  );
});

const probeParentSegment = Effect.fnUntraced(function* (fs: FileSystem.FileSystem, current: string): Effect.fn.Return<ParentProbe> {
  return yield* fs.stat(current).pipe(
    Effect.map((info): ParentProbe =>
      info.type === "Directory"
        ? { kind: "dir" }
        : { kind: "blocked", reason: `${fileTypeLabel(info.type)} があるため親ディレクトリを作れません` },
    ),
    Effect.catch((error): Effect.Effect<ParentProbe> => {
      const code = errorCode(error);
      if (code === "ELOOP") return Effect.succeed({ kind: "blocked", reason: "symlink が循環しています" });
      if (code === "ENOTDIR") return Effect.succeed({ kind: "missing" });
      if (error.reason._tag === "NotFound") return probeNotFoundSegment(fs, current);
      return Effect.succeed({ kind: "blocked", reason: fileReason(error) });
    }),
  );
});

const resolveCanonicalParent = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  parentDir: string,
): Effect.fn.Return<ParentResolution> {
  let current = resolve(parentDir);
  const missingTail: string[] = [];

  while (true) {
    const probe = yield* probeParentSegment(fs, current);
    if (probe.kind === "blocked") return { ok: false, path: current, reason: probe.reason };
    if (probe.kind === "dir") break;
    const parent = dirname(current);
    if (parent === current) return { ok: false, path: current, reason: "親ディレクトリが見つかりません" };
    missingTail.unshift(basename(current));
    current = parent;
  }

  return yield* fs.realPath(current).pipe(
    Effect.map((canonical): ParentResolution => ({
      ok: true,
      canonicalDir: missingTail.length === 0 ? canonical : join(canonical, ...missingTail),
      exists: missingTail.length === 0,
    })),
    Effect.catch((error): Effect.Effect<ParentResolution> => Effect.succeed({
      ok: false,
      path: current,
      reason: errorCode(error) === "ELOOP" ? "symlink が循環しています" : fileReason(error),
    })),
  );
});

const inspectEntry = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  canonicalPath: string,
  displayPath: string,
  parentExists: boolean,
): Effect.fn.Return<EntryState, SkillLinkError> {
  if (!parentExists) return { kind: "absent" };
  const info = yield* fs.lstat(canonicalPath).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)),
    Effect.mapError((error) => new SkillLinkError({ reason: "io", message: `${displayPath} を確認できません: ${fileReason(error)}` })),
  );
  if (info === undefined) return { kind: "absent" };
  if (info.type !== "SymbolicLink") return { kind: "conflict", path: displayPath, actual: fileTypeLabel(info.type) };
  const previousTarget = yield* fs.readLink(canonicalPath).pipe(
    Effect.mapError((error) => new SkillLinkError({ reason: "io", message: `${displayPath} のリンク先を読めません: ${fileReason(error)}` })),
  );
  return { kind: "symlink", previousTarget };
});

const inspectTargets = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  specs: ReadonlyArray<TargetSpec>,
): Effect.fn.Return<ReadonlyArray<PlannedTarget>, SkillLinkError> {
  const blockers: TargetBlocker[] = [];
  const seenSkillPaths = new Set<string>();
  const planned: PlannedTarget[] = [];

  for (const spec of specs) {
    const parent = yield* resolveCanonicalParent(fs, dirname(spec.displayPath));
    if (!parent.ok) {
      blockers.push({ reason: "bad-parent", detail: `${parent.path}（${parent.reason}）` });
      continue;
    }
    const canonicalPath = join(parent.canonicalDir, basename(spec.displayPath));
    if (spec.role === "skill") {
      if (seenSkillPaths.has(canonicalPath)) continue;
      seenSkillPaths.add(canonicalPath);
    } else if (seenSkillPaths.has(canonicalPath)) {
      blockers.push({ reason: "bad-parent", detail: `${spec.displayPath}（skill の配置先と同じパスを指しています）` });
      continue;
    }
    const entry = yield* inspectEntry(fs, canonicalPath, spec.displayPath, parent.exists);
    if (entry.kind === "conflict") {
      blockers.push({ reason: "non-symlink", detail: `${entry.path}（${entry.actual}）` });
      continue;
    }
    planned.push({ role: spec.role, displayPath: spec.displayPath, canonicalPath, target: spec.target, state: entry });
  }

  if (blockers.length > 0) {
    const reason = blockers.some((blocker) => blocker.reason === "non-symlink") ? "non-symlink" : "bad-parent";
    return yield* new SkillLinkError({
      reason,
      message: `symlink 以外または不正な親があるため中止しました（何も変更していません）: ${blockers.map((blocker) => blocker.detail).join(" / ")}`,
    });
  }
  return planned;
});

const replaceSymlinkAtomically = Effect.fnUntraced(
  function* (
    fs: FileSystem.FileSystem,
    canonicalPath: string,
    target: string,
    displayPath: string,
  ): Effect.fn.Return<void, SkillLinkError, Scope.Scope> {
    const tempLink = join(dirname(canonicalPath), `.live-mindmap-${randomUUID()}.tmp`);
    yield* Effect.acquireRelease(
      fs.symlink(target, tempLink).pipe(
        Effect.mapError((error) => new SkillLinkError({ reason: "io", message: `${displayPath} の一時 symlink を作れません: ${fileReason(error)}` })),
      ),
      () => fs.remove(tempLink, { force: true }).pipe(
        Effect.ignore({ log: "Debug", message: "一時 symlink の掃除を諦めた" }),
      ),
    );
    yield* fs.rename(tempLink, canonicalPath).pipe(
      Effect.mapError((error) => new SkillLinkError({ reason: "io", message: `${displayPath} を置き換えられません: ${fileReason(error)}` })),
    );
  },
  Effect.scoped,
);

const skillSpecs = (home: string, target: string): ReadonlyArray<TargetSpec> => [
  { role: "skill", displayPath: join(home, ".agents", "skills", "live-mindmap"), target },
  { role: "skill", displayPath: join(home, ".claude", "skills", "live-mindmap"), target },
];

export const installSkill = Effect.fn("installSkill")(function* (): Effect.fn.Return<SkillInstallResult, SkillLinkError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* resolveHomeDir;
  const skillRealPath = yield* resolveSource(fs, DEFAULT_SKILL_SOURCE, "Directory", "skill ディレクトリ");
  const cliRealPath = yield* resolveSource(fs, DEFAULT_CLI_ENTRY, "File", "CLI の入口");
  const specs: ReadonlyArray<TargetSpec> = [
    ...skillSpecs(home, skillRealPath),
    { role: "bin", displayPath: join(home, ".local", "bin", "live-mindmap"), target: cliRealPath },
  ];
  const planned = yield* inspectTargets(fs, specs);
  const links: SkillLinkAction[] = [];

  for (const item of planned) {
    yield* fs.makeDirectory(dirname(item.canonicalPath), { recursive: true }).pipe(
      Effect.mapError((error) => new SkillLinkError({ reason: "io", message: `${dirname(item.displayPath)} を作れません: ${fileReason(error)}` })),
    );
    if (item.state.kind === "absent") {
      yield* fs.symlink(item.target, item.canonicalPath).pipe(
        Effect.mapError((error) => new SkillLinkError({ reason: "io", message: `${item.displayPath} を作れません: ${fileReason(error)}` })),
      );
      links.push({ action: "created", linkPath: item.displayPath, target: item.target });
    } else {
      yield* replaceSymlinkAtomically(fs, item.canonicalPath, item.target, item.displayPath);
      links.push({ action: "replaced", linkPath: item.displayPath, target: item.target, previousTarget: item.state.previousTarget });
    }
  }

  return { skillRealPath, links };
});

export const uninstallSkill = Effect.fn("uninstallSkill")(function* (): Effect.fn.Return<SkillUninstallResult, SkillLinkError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* resolveHomeDir;
  const planned = yield* inspectTargets(fs, skillSpecs(home, ""));
  const removed: SkillRemovedLink[] = [];

  for (const item of planned) {
    if (item.state.kind !== "symlink") continue;
    yield* fs.remove(item.canonicalPath).pipe(
      Effect.mapError((error) => new SkillLinkError({ reason: "io", message: `${item.displayPath} を削除できません: ${fileReason(error)}` })),
    );
    removed.push({ linkPath: item.displayPath, previousTarget: item.state.previousTarget });
  }

  return { removed };
});

export const formatSkillInstall = (result: SkillInstallResult): string => [
  `skill の実パス: ${result.skillRealPath}`,
  ...result.links.map((link) =>
    link.action === "created"
      ? `作成: ${link.linkPath} -> ${link.target}`
      : `置き換え: ${link.linkPath} -> ${link.target}（以前: ${link.previousTarget}）`,
  ),
].join("\n") + "\n";

export const formatSkillUninstall = (result: SkillUninstallResult): string =>
  result.removed.length === 0
    ? "削除する skill のリンクはありません\n"
    : result.removed.map((item) => `削除: ${item.linkPath}（リンク先: ${item.previousTarget}）`).join("\n") + "\n";
