import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer, Stream } from "effect";
import { depsDirConfig } from "../../src/config.ts";
import { ManagedDeps, ManagedDepsFailed } from "../../src/managedDeps.ts";

export const temporaryDeps = Effect.acquireRelease(
  Effect.tryPromise(() => mkdtemp(join(tmpdir(), "live-mindmap-managed-deps-"))),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);

export const installed = { name: "chromium", need: "optional", state: "ready" } as const;

export const fakeNpm = Effect.fnUntraced(function* (dir: string) {
  const script = join(dir, "npm.cjs");
  yield* Effect.tryPromise(() => writeFile(script, `
const fs = require('node:fs');
const path = require('node:path');
const control = ${JSON.stringify(dir)};
const record = (kind, args) => fs.appendFileSync(path.join(control, 'calls.jsonl'), JSON.stringify({kind, args, cwd: process.cwd(), browsers: process.env.PLAYWRIGHT_BROWSERS_PATH}) + '\\n');
record('npm', process.argv.slice(2));
fs.writeFileSync(path.join(control, 'npm-pid'), String(process.pid));
const waiting = new Int32Array(new SharedArrayBuffer(4));
while (fs.existsSync(path.join(control, 'hold-npm'))) Atomics.wait(waiting, 0, 0, 10);
if (fs.existsSync(path.join(control, 'fail-npm'))) {
  console.error('npm failure first line');
  console.error('npm failure last line');
  process.exit(17);
}
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies['playwright-core'];
const pkg = path.join(process.cwd(), 'node_modules', 'playwright-core');
fs.mkdirSync(pkg, {recursive: true});
fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({name: 'playwright-core', version}));
fs.writeFileSync(path.join(pkg, 'browsers.json'), JSON.stringify({browsers: [{name: 'chromium-headless-shell', revision: '999', installByDefault: true, browserVersion: '999.0'}]}));
fs.writeFileSync(path.join(pkg, 'cli.js'), \`
const fs = require('node:fs');
const path = require('node:path');
const control = \${JSON.stringify(control)};
const observationFile = path.join(control, 'observe-browser.json');
const observation = fs.existsSync(observationFile) ? JSON.parse(fs.readFileSync(observationFile, 'utf8')) : undefined;
const current = observation === undefined ? undefined : fs.realpathSync(observation.current);
fs.appendFileSync(path.join(control, 'calls.jsonl'), JSON.stringify({kind: 'browser', args: process.argv.slice(2), cwd: process.cwd(), browsers: process.env.PLAYWRIGHT_BROWSERS_PATH, skipGc: process.env.PLAYWRIGHT_SKIP_BROWSER_GC ?? null, cli: __filename, current, oldExists: observation === undefined ? undefined : fs.existsSync(observation.old)}) + '\\\\n');
const browserCall = fs.readFileSync(path.join(control, 'calls.jsonl'), 'utf8').trim().split('\\\\n').map(line => JSON.parse(line)).filter(call => call.kind === 'browser').length;
fs.writeFileSync(path.join(control, 'browser-pid'), String(process.pid));
fs.writeFileSync(path.join(control, 'browser-started'), 'started');
(async () => {
  while (fs.existsSync(path.join(control, 'hold-browser'))) await new Promise(resolve => setTimeout(resolve, 10));
  if (fs.existsSync(path.join(control, 'fail-browser'))) { console.error('browser failed'); process.exit(19); }
  if (browserCall === 2 && fs.existsSync(path.join(control, 'fail-browser-second'))) {
    fs.writeFileSync(path.join(control, 'browser-second-failed'), current);
    console.error('browser GC failed');
    process.exit(23);
  }
  const dir = path.join(process.env.PLAYWRIGHT_BROWSERS_PATH, 'chromium_headless_shell-999');
  const binaries = ['chrome-headless-shell-mac-arm64/chrome-headless-shell', 'chrome-headless-shell-mac-x64/chrome-headless-shell', 'chrome-headless-shell-linux64/chrome-headless-shell'];
  for (const binary of binaries) {
    fs.mkdirSync(path.dirname(path.join(dir, binary)), {recursive: true});
    fs.writeFileSync(path.join(dir, binary), 'fake headless shell', {mode: 0o755});
  }
  if (!fs.existsSync(path.join(control, 'omit-marker'))) fs.writeFileSync(path.join(dir, 'INSTALLATION_COMPLETE'), '');
  fs.appendFileSync(path.join(control, 'browser-completed.jsonl'), JSON.stringify({cli: __filename}) + '\\\\n');
})();
\`);
`));
  return { command: process.execPath, args: [script] };
});

export const managedLayer = (root: string, npm?: { command: string; args: string[] }) =>
  ManagedDeps.layer(npm ? { root, npm } : { root }).pipe(Layer.provide(NodeServices.layer));

export const install = Effect.fnUntraced(function* () {
  const deps = yield* ManagedDeps;
  return yield* Stream.runCollect(deps.install(["chromium"]));
});

export const check = Effect.gen(function* () { return yield* (yield* ManagedDeps).check(["chromium"]); });

export const readyChromiumDeps = Layer.effect(ManagedDeps)(Effect.gen(function* () {
  if ((yield* check).some((item) => item.state !== "ready")) {
    return yield* new ManagedDepsFailed({ message: "Chromium がありません。pnpm cli install chromium で入る（LIVE_MINDMAP_DEPS で置き場所を変更できます）" });
  }
  return yield* ManagedDeps;
})).pipe(Layer.provide(Layer.unwrap(Effect.map(depsDirConfig, (root) => managedLayer(root)))));

export const calls = async (dir: string) => (await readFile(join(dir, "calls.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));

export const oldCurrent = async (root: string) => {
  const dir = join(root, "chromium");
  await mkdir(join(dir, "0.0.0-old"), { recursive: true });
  await writeFile(join(dir, "0.0.0-old", ".ready.json"), JSON.stringify({ version: "0.0.0", installedAt: "2026-01-01T00:00:00Z", hashes: {} }));
  await symlink("0.0.0-old", join(dir, "current"));
  return join(dir, "current");
};
