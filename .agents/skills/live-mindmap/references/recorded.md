# Recorded meetings, replay, and restore

## Choosing the command

- **`recorded`.** Build a session from a recorded audio or video file. Use `--no-map` when the user wants only corrected, speaker-labelled remarks saved without calling a map model.
- **`play`.** Build a map from a transcript file or replay a past session folder (including one saved with `recorded --no-map`).
- **`restore`.** Rebuild the map from the latest session's log without calling the diff-update model.

Run `live-mindmap check --for recorded` (with `--no-map` when skipping map generation) or `live-mindmap check --for play` before starting.

## Cost, re-runs, and model destination

- Do not ask about model cost before a user-requested `recorded` or `play`. Finishing a recorded session can include the same vocabulary-reading check as stopping a live session; it sends isolated term text, not remark text. In the routed Claude path, vocabulary replacement judging can additionally send only remarks that have replacement candidates to the judge model while the session is built.
- Ask before proposing a re-run or a model comparison, because it adds model calls.
- If `recorded` fails and the CLI message notes that you can rebuild from the start by running `recorded` again, treat that as a fact and ask the user before re-running.
- If a run fails or is rejected, do not retry by changing `--local`, `--model`, or `--judge`. Report the reason and ask how to proceed.

## Bench judges on past sessions

The semantic judges under `server/bench` are manual evaluation tools, not part of reviewing or restoring a meeting. Do not run them just because a past session exists. When the user asks for semantic evaluation of a real meeting replay, use only the judge documented for real meetings; the judges documented as synthetic-only must not see real meeting content. Treat a judge-backend change as a model-destination change and ask first. In particular, a Devin judge sends the evaluated node text to the user's Devin account, so confirm that destination before using it on a real meeting.
