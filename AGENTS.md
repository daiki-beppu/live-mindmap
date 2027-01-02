# AGENTS.md

## Stack
- `server`: Effect 4 (see `server/node_modules/effect/AGENTS.md`).
- `web`: Effect UI + Effect 4 (`web/node_modules/effect/dist/ui/`) with plain BEM CSS in `web/src/styles.css` (no Tailwind, no CSS reset).

## Checks
- Local macOS pre-PR: `pnpm typecheck`, `pnpm test`, `pnpm test:it`.
- Linux / cloud: `bash scripts/setup-deps.sh`, `pnpm typecheck:linux`, `pnpm test:linux`, `pnpm test:it:linux` (skip heavy IT/e2e — leave to CI; GitHub Actions does not use macOS runners, so helper is verified locally on macOS).
- After creating or pushing to a PR, run `pnpm ci:wait` (pass PR number if needed) and confirm `check` passes before reporting done.
- Merge locally with `gh pr merge --squash --auto`; in cloud leave merge to a human.

## README & Privacy
- `README.ja.md` is the source of truth for `できること`; update `README.md` only when an item is added/removed or its one-line summary changes.
- Inspect saved sessions by counts only (`cd server && node bench/sessionStats.ts <dir>...`), never quote remark text (`LC_ALL=C` when counting `log.jsonl`).

## 利用者のエージェント向けの skill

`.agents/skills/live-mindmap/` は利用者のエージェントが読む。持つのは `--help` と CLI の出力から分からない判断（いつ聞くか、終了コードごとの動き、流れ）だけで、フラグ・既定値・文面は写さない。事実は CLI の出力、判断は skill に従う。

PR が次のどれかに当たるときは、takt の PR でも、同じ PR で skill を直す。

- コマンドの追加・削除・改名、または skill が名指しするフラグの改名・削除
- 終了コードの追加、または意味の変更
- 外に出す範囲を広げる・導入する・モデルの呼び出しを増やす・送り先を変える、フラグの追加や既定値の変更
- skill が書いた流れの前提（順序、利用者の手が要る場面）の変更
- skill に回り道を書いた元の不足を直す変更（回り道を消す）

ほかの変更（上に当たらないフラグ・既定値・上限・文面）では skill を直さない。skill の同期に CI の検査やテストを足さない。

## Evals
- `skillEval`: `.agents/skills/live-mindmap/` の判断（聞くかどうか、終了コードごとの動き、流れ）を変えたら、当たる場面を前後で比べる（手順: `server/bench/README.md`）。
