import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const webRoot = join(import.meta.dirname, "..");
const repoRoot = join(webRoot, "..");
const read = (...path: string[]) => readFileSync(join(...path), "utf8");
const manifest = (dir: string) => JSON.parse(read(dir, "package.json")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const web = manifest(webRoot);
const all = { ...web.dependencies, ...web.devDependencies };
const serverEffect = manifest(join(repoRoot, "server")).dependencies?.effect;

const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

describe("web の Effect UI 依存（exact 固定）", () => {
  it("effect を server の effect と同じ版の exact で持ち、Foldkit 依存が無い", () => {
    expect(serverEffect).toMatch(EXACT_VERSION);
    expect(web.dependencies?.effect).toBe(serverEffect);
    for (const name of ["foldkit", "@foldkit/ui", "@foldkit/vite-plugin", "@foldkit/oxlint-plugin"]) {
      expect(all[name], name).toBeUndefined();
    }
  });
});

describe("束ねる effect は 1 つ（lockfile）", () => {
  const lock = read(repoRoot, "pnpm-lock.yaml");

  it("解決された effect の実体は server の effect の版だけ", () => {
    const entries = [...lock.matchAll(/^ {2}'?(effect@[^:'\s]+)'?:/gm)].map((m) => m[1]);
    expect(new Set(entries)).toEqual(new Set([`effect@${serverEffect}`]));
  });
});

describe("web の Vite の設定", () => {
  it("tsconfig.json に JSX の設定（jsx）が無い", () => {
    expect(read(webRoot, "tsconfig.json")).not.toMatch(/"jsx"\s*:/);
  });
});

describe("React と React 用の依存は web に無い（Issue #829）", () => {
  const REMOVED = ["react", "react-dom", "@xyflow/react", "@videojs/react", "@tanstack/react-hotkeys", "@tanstack/hotkeys", "@types/react", "@types/react-dom", "@vitejs/plugin-react"];

  it("web/package.json の dependencies・devDependencies に無い", () => {
    for (const name of REMOVED) expect(all[name], name).toBeUndefined();
  });

  it("pnpm-lock.yaml の web の importer に無い（package.json だけ直して lockfile を古いままにしない）", () => {
    const lines = read(repoRoot, "pnpm-lock.yaml").split("\n");
    const start = lines.findIndex((line) => line === "  web:");
    expect(start, "importers の web:").toBeGreaterThanOrEqual(0);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => /^ {2}\S/.test(line) || /^\S/.test(line));
    const block = end === -1 ? rest : rest.slice(0, end);
    const declared = block.map((line) => /^ {6}'?([^':]+)'?:$/.exec(line)?.[1]).filter((name): name is string => name !== undefined);
    expect(declared).toContain("effect");
    for (const name of [...REMOVED, "foldkit", "@foldkit/ui", "@foldkit/vite-plugin", "@foldkit/oxlint-plugin"]) expect(declared, name).not.toContain(name);
  });

  it("web/src と web/test に、.tsx のファイルも、React・@xyflow・@videojs/react・@tanstack の import も無い", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    const sources = [...files(join(webRoot, "src")), ...files(join(webRoot, "test"))].filter((path) => path !== import.meta.filename);
    expect(sources.filter((path) => path.endsWith(".tsx"))).toEqual([]);
    const IMPORT = /(?:from|import)\s*\(?\s*["'](react|react-dom|react\/[^"']*|react-dom\/[^"']*|@xyflow\/[^"']*|@videojs\/react[^"']*|@tanstack\/[^"']*)["']/;
    const importing = sources.filter((path) => path.endsWith(".ts") && IMPORT.test(read(path)));
    expect(importing).toEqual([]);
  });

  it("入口は .tsx ではなく Effect UI だけで起動する web/src/main.ts で、index.html がそれを指す", () => {
    expect(existsSync(join(webRoot, "src", "main.tsx"))).toBe(false);
    expect(existsSync(join(webRoot, "src", "main.ts"))).toBe(true);
    const html = read(webRoot, "index.html");
    expect(html).toContain('src="/src/main.ts"');
    expect(html).not.toContain("main.tsx");
  });

  it("照合のための一時の印（window の __LIVE_MINDMAP_RENDERER__）が web・server・e2e のどこにも残っていない", () => {
    const MARK = ["__LIVE_MINDMAP", "RENDERER__"].join("_");
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name === "node_modules" || entry.name === ".e2e" || entry.name === "dist" || entry.name.startsWith(".")) return [];
        const path = join(dir, entry.name);
        return entry.isDirectory() ? files(path) : [path];
      });
    const holders = ["web", "server", "e2e"]
      .flatMap((dir) => files(join(repoRoot, dir)))
      .filter((path) => path !== import.meta.filename && /\.(ts|tsx|html|css|json)$/.test(path))
      .filter((path) => read(path).includes(MARK));
    expect(holders).toEqual([]);
  });
});
