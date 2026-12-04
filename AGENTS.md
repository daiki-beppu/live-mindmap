# AGENTS.md

## Stack
- `server`: Effect 4 (see `server/node_modules/effect/AGENTS.md`).
- `web`: Foldkit + Effect 4 (`web/node_modules/foldkit/`) with plain BEM CSS in `web/src/styles.css` (no Tailwind, no CSS reset).

## Checks
- Local macOS pre-PR: `pnpm typecheck`, `pnpm test`, `pnpm test:it`.
- Linux / cloud: `bash scripts/setup-deps.sh`, `pnpm typecheck:linux`, `pnpm test:linux`, `pnpm test:it:linux` (skip helper/heavy IT/e2e; leave to CI).
- Merge locally with `gh pr merge --squash --auto`; in cloud leave merge to a human.

## README & Privacy
- `README.ja.md` is the source of truth for `できること`; update `README.md` only when an item is added/removed or its one-line summary changes.
- Inspect saved sessions by counts only (`cd server && node bench/sessionStats.ts <dir>...`), never quote remark text (`LC_ALL=C` when counting `log.jsonl`).
