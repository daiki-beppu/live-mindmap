import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const helper = resolve(import.meta.dirname, "..");
const cwd = dirname(helper);
const fluidAudio = "https://github.com/FluidInference/FluidAudio.git";
const checkout = join(helper, ".build", "checkouts", "FluidAudio");
const lockfile = join(helper, "Package.resolved");

function git(args) {
  return execFileSync("git", args, { cwd: helper, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function lockedRevision() {
  if (existsSync(checkout) || existsSync(join(helper, ".swiftpm"))
    || process.env.SWIFTPM_MIRROR_CONFIG || process.env.GIT_CONFIG_COUNT || process.env.GIT_CONFIG_PARAMETERS) return;
  try {
    const { pins } = JSON.parse(readFileSync(lockfile, "utf8"));
    if (pins.length !== 1) return;
    const [pin] = pins;
    const revision = pin.state.revision;
    if (pin.kind === "remoteSourceControl" && pin.identity === "fluidaudio" && pin.location === fluidAudio
      && typeof revision === "string" && /^[0-9a-f]{40}$/.test(revision)
      && git(["ls-remote", "--get-url", fluidAudio]) === fluidAudio) return revision;
  } catch {
    // SwiftPM reports an unreadable or invalid lockfile.
  }
}

export function resolveSwiftDependencies(extraArgs = []) {
  const args = ["package", "resolve", "--package-path", "helper", "--force-resolved-versions", ...extraArgs];
  const revision = lockedRevision();
  if (revision) {
    let temp;
    try {
      temp = mkdtempSync(join(tmpdir(), "live-mindmap-swift-"));
      const mirror = join(temp, "FluidAudio.git");
      git(["init", "--bare", "--quiet", mirror]);
      git(["--git-dir", mirror, "-c", "http.lowSpeedLimit=1024", "-c", "http.lowSpeedTime=15",
        "fetch", "--depth=1", "--no-tags", fluidAudio, revision]);
      if (git(["--git-dir", mirror, "rev-parse", "FETCH_HEAD"]) !== revision) {
        throw new Error("FluidAudio revision differs from Package.resolved");
      }
      git(["--git-dir", mirror, "update-ref", "HEAD", revision]);
      // Limit the URL rewrite to this resolution. Keep the shallow repository out of the shared SwiftPM cache.
      const result = spawnSync("swift", [...args, "--disable-dependency-cache"], {
        cwd, stdio: "inherit",
        env: {
          ...process.env,
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: `url.${pathToFileURL(mirror).href}.insteadOf`,
          GIT_CONFIG_VALUE_0: fluidAudio,
        },
      });
      if (result.status === 0 || result.signal) return result;
    } catch {
      // Some Git servers and configurations do not allow a shallow fetch by revision.
    } finally {
      if (temp) rmSync(temp, { recursive: true, force: true });
    }
    process.stderr.write("Shallow FluidAudio resolution failed. Retrying with SwiftPM.\n");
  }
  return spawnSync("swift", args, { cwd, stdio: "inherit" });
}

if (import.meta.main) {
  const result = resolveSwiftDependencies(process.argv.slice(2));
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
