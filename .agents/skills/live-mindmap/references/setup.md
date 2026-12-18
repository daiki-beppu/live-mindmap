# Setup, dependencies, and server

## Server connection

Run `live-mindmap check` at the start of a workflow. Because `check` queries the server, a stopped server surfaces a connection error instead of a transfer-token error from `start` or `recorded`. If a transfer-token error still appears, check whether the server is running and whether its storage configuration matches the CLI.

If the server is unreachable, start it on your own. Stop the server only when the user asks or when you started it yourself, using `live-mindmap server stop`. Never stop processes by pattern (such as `pkill`).

## Dependencies and updates

Ask before installing on exit code 3 or before updating on a version-mismatch warning. Include each item's name and size from `check` output.

- `speech-ja` is managed by macOS and has no size estimate in CLI output.
- `cloudflared` cannot be installed during an active session. Tell the user that installing it requires `stop` first.
- Version-mismatch warnings do not block meeting start. Right before a meeting, report the warning and start without updating first.

### Speaker-diarization models (clone workaround)

In a local clone, get user consent first, then run `bash helper/scripts/fetch-speaker-models.sh` while the server is running. The script does nothing if the models are already present. Without them, meetings still run without splitting remote speakers.

## Steps that require the user

Give clear instructions and wait for the user to finish:

- **`login chatgpt`.** Tell the user before running it that it opens the system browser and times out after 5 minutes.
- **OS permissions.** A denied microphone excludes the user's own voice. Missing screen recording falls back to audio only. Neither blocks `start`. Report warnings from `check` (which distinguish denied from undecided microphone) and let the user choose whether to fix permissions or continue.
- **Keys and tokens.** `ANTHROPIC_API_KEY` belongs in the server environment (`check` warns if it is missing on the `claude` route, without blocking other SDK authentication). `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` belong in the CLI environment. Judge model keys belong where the server reads them. Ask the user to set them. Never print keys or write them to files.
- **Devin CLI (`route: devin`).** If `models` or meeting start reports that Devin CLI is missing or unauthenticated, ask the user to install Devin CLI and complete `devin auth login`; it is an interactive browser sign-in. Never paste or store Devin tokens yourself. After the user finishes, re-check with `live-mindmap models` or the original command. Do not switch a meeting to Devin unless the user chose that model or approved the new destination.
- **Apple Intelligence (`--local`).** Follow the CLI message when `--local` is rejected.
