import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const library = ".deps/webrtc-apm/lib/libwebrtc-audio-processing-2.a";

function withBuildFixture(check: (fixture: ReturnType<typeof buildFixture>) => void) {
  const dir = mkdtempSync(join(tmpdir(), "build-apm-"));
  try {
    check(buildFixture(join(dir, "helper")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function buildFixture(dir: string) {
  const bin = join(dir, "bin");
  const home = join(dir, "home");
  for (const path of [bin, home, join(dir, "scripts"), join(dir, "test-artifacts"), dirname(join(dir, library))]) {
    mkdirSync(path, { recursive: true });
  }
  copyFileSync(join(root, "helper/scripts/build-webrtc-apm.sh"), join(dir, "scripts/build-webrtc-apm.sh"));
  copyFileSync(join(root, "helper/package.json"), join(dir, "package.json"));
  writeFileSync(join(home, "empty.npmrc"), "");
  writeFileSync(join(bin, "swift"), `#!/bin/bash
set -eu
case " $* " in
  *" dump-package "*)
    if [ -f "$APM_TEST_ROOT/manifest-error" ]; then
      echo "invalid manifest" >&2
      exit 1
    fi
    cat "$APM_TEST_ROOT/manifest.json"
    ;;
  *" build "*) cat "$APM_TEST_ROOT/${library}" >> "$APM_TEST_ROOT/links" ;;
  *) echo "unexpected swift command: $*" >&2; exit 99 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, "git"), `#!/bin/bash
set -eu
case " $* " in
  *" rev-parse "*) exit 1 ;;
  *" init "*|*" fetch "*|*" checkout "*) exit 0 ;;
  *) echo "unexpected git command: $*" >&2; exit 99 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, "uvx"), `#!/bin/bash
set -eu
while [ "$#" -gt 0 ]; do
  case "$1" in
    setup)
      mkdir -p "$2" "$3/subprojects/abseil-cpp-fixture"
      exit 0
      ;;
    compile)
      printf '%s\\n' "$MACOSX_DEPLOYMENT_TARGET" >> "$APM_TEST_ROOT/compiles"
      if [ -f "$APM_TEST_ROOT/fail-compile" ]; then exit 37; fi
      printf '%s\\n' "$MACOSX_DEPLOYMENT_TARGET" > "$3/libwebrtc-audio-processing-2.a"
      exit 0
      ;;
  esac
  shift
done
echo "unexpected uvx command" >&2
exit 99
`, { mode: 0o755 });
  const env = {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    HOME: home,
    XDG_CONFIG_HOME: home,
    npm_config_userconfig: join(home, "empty.npmrc"),
    npm_config_globalconfig: join(home, "empty.npmrc"),
    PNPM_CONFIG_OFFLINE: "true",
    APM_TEST_ROOT: dir,
    RUNNER_TEMP: dir,
  };
  return {
    manifest(platform: string | null) {
      writeFileSync(join(dir, "Package.swift"), `// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "26.0", platforms: [${platform === null ? "" : `.macOS("${platform}")`}])
`);
      writeFileSync(join(dir, "manifest.json"), JSON.stringify({
        name: "26.0",
        platforms: platform === null ? [] : [{ options: [], platformName: "macos", version: platform }],
      }));
    },
    breakManifest() {
      writeFileSync(join(dir, "Package.swift"), "invalid swift manifest\n");
      writeFileSync(join(dir, "manifest-error"), "");
    },
    seedLibrary() { writeFileSync(join(dir, library), "unverified\n"); },
    failCompile() { writeFileSync(join(dir, "fail-compile"), ""); },
    allowCompile() { rmSync(join(dir, "fail-compile")); },
    compiledTargets() {
      return existsSync(join(dir, "compiles")) ? readFileSync(join(dir, "compiles"), "utf8").trim().split("\n") : [];
    },
    installedTarget() { return readFileSync(join(dir, library), "utf8").trim(); },
    runScript() {
      return spawnSync("bash", ["scripts/build-webrtc-apm.sh"], { cwd: dir, env, encoding: "utf8", timeout: 15_000, killSignal: "SIGKILL" });
    },
    runPackageScript() {
      const pnpm = process.env.npm_execpath;
      if (!pnpm) throw new Error("Run through the project's pnpm test script");
      const isJavaScript = /\.[cm]?js$/.test(pnpm);
      const command = isJavaScript ? process.execPath : pnpm;
      const args = isJavaScript ? [pnpm, "run", "build-apm"] : ["run", "build-apm"];
      return spawnSync(command, args, { cwd: dir, env, encoding: "utf8", timeout: 15_000, killSignal: "SIGKILL" });
    },
  };
}

function expectSuccess(result: ReturnType<typeof spawnSync>) {
  expect(result.error).toBeUndefined();
  expect(result.status, String(result.stderr)).toBe(0);
}

function expectFailure(result: ReturnType<typeof spawnSync>) {
  expect(result.error).toBeUndefined();
  expect(result.status, String(result.stdout)).not.toBeNull();
  expect(result.status, String(result.stdout)).not.toBe(0);
}


describe("APM の macOS 配備先", () => {
  it("パッケージ名ではなく macOS の宣言値をビルドと配置済みライブラリに反映する", () => {
    withBuildFixture((fixture) => {
      fixture.manifest("27.0");
      expectSuccess(fixture.runScript());
      expect(fixture.installedTarget()).toBe("27.0");
      expectSuccess(fixture.runScript());
      expect(fixture.compiledTargets()).toEqual(["27.0"]);
      expect(fixture.installedTarget()).toBe("27.0");
    });
  });

  it("build-apm は同じ版を再利用し、同じキャッシュで版を上げたら既存ライブラリを作り直す", () => {
    withBuildFixture((fixture) => {
      fixture.manifest("26.0");
      expectSuccess(fixture.runPackageScript());
      expect(fixture.installedTarget()).toBe("26.0");
      expectSuccess(fixture.runPackageScript());
      expect(fixture.compiledTargets()).toEqual(["26.0"]);
      fixture.manifest("27.0");
      expectSuccess(fixture.runPackageScript());
      expect(fixture.compiledTargets()).toEqual(["26.0", "27.0"]);
      expect(fixture.installedTarget()).toBe("27.0");
    });
  });

  it.each(["missing", "empty"])("配備先が %s なら既存ライブラリがあっても失敗し、ビルドを始めない", (kind) => {
    withBuildFixture((fixture) => {
      fixture.manifest(kind === "missing" ? null : "");
      fixture.seedLibrary();
      expectFailure(fixture.runScript());
      expect(fixture.compiledTargets()).toEqual([]);
      expect(fixture.installedTarget()).toBe("unverified");
    });
  });

  it("成功したキャッシュがあっても manifest の評価失敗を隠さない", () => {
    withBuildFixture((fixture) => {
      fixture.manifest("26.0");
      expectSuccess(fixture.runScript());
      fixture.breakManifest();
      expectFailure(fixture.runScript());
      expect(fixture.compiledTargets()).toEqual(["26.0"]);
      expect(fixture.installedTarget()).toBe("26.0");
    });
  });

  it("成功印がないライブラリは再利用せずビルドする", () => {
    withBuildFixture((fixture) => {
      fixture.manifest("26.0");
      fixture.seedLibrary();
      expectSuccess(fixture.runScript());
      expect(fixture.compiledTargets()).toEqual(["26.0"]);
      expect(fixture.installedTarget()).toBe("26.0");
    });
  });

  it("版変更後のビルド失敗で古い成功印を無効化し、元の版に戻しても再ビルドする", () => {
    withBuildFixture((fixture) => {
      fixture.manifest("26.0");
      expectSuccess(fixture.runScript());
      fixture.manifest("27.0");
      fixture.failCompile();
      expectFailure(fixture.runScript());
      fixture.allowCompile();
      fixture.manifest("26.0");
      expectSuccess(fixture.runScript());
      expect(fixture.compiledTargets()).toEqual(["26.0", "27.0", "26.0"]);
      expect(fixture.installedTarget()).toBe("26.0");
    });
  });
});
