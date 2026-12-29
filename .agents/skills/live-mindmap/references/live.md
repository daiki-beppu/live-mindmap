# Live meetings

## Starting a meeting

1. Run `live-mindmap check` first (or `live-mindmap check --for share` if the user plans to share the live view during the meeting). Report any warnings. Do not delay start for non-blocking warnings.
2. Run `live-mindmap apps` if you need the meeting app's bundle ID. A configured `start.app` may already supply it.
3. For a browser meeting, ask the user to bring the meeting tab to the front before starting and to open the map view in a separate browser window.
4. Run `live-mindmap start` without adding flags to change recording or screen capture. Do not ask about recording before starting. Configured meeting-start defaults are user choices; do not override them. Pass `--no-audio` only when the user asks not to record this time, and `--no-screen` only when the user asks not to capture the screen this time. Pass `--screen-picker` only when the user asks to choose which window or display to capture. When using it, tell the user that macOS will show a screen-selection UI before capture and that they need to choose there; canceling falls back to the meeting app window. If the user asks to record or capture the screen but the configured default disables it, stop and ask before changing that persistent setting. Informing other participants is the user's decision.
5. Do not suggest `--criteria`, `--agenda`, `--continue`, or `--vocab` before starting. Write a file and pass `--criteria`, `--agenda`, or `--vocab` only when the user supplies criteria, a purpose with agenda items, or terms. Pass `--continue` only when the user asks to carry forward the previous session's leftovers and names or clearly identifies that session.
6. When `--continue` fits, pass the previous session folder (or its name under the sessions directory) rather than manually copying unresolved questions or TODOs into an agenda. If the user wants to review or edit the agenda before the next meeting, use the editable agenda handoff instead. Do not combine `--continue` with an agenda handoff that repeats the same items.
7. In the start report, name the diff-update model. State whether audio is being recorded only when you know the effective setting from the flags or configured defaults; do not infer it just because `--no-audio` was absent.

## Native start GUI

When the user explicitly asks to open the native meeting-start screen, run `live-mindmap start-gui` while the resident server is running. The start and settings entries open the same window with different initial tabs. Do not drive that GUI just to start a meeting yourself: use `live-mindmap start`, because the GUI is the user's way to review and adjust one run before starting. Opening either tab may contact multiple providers for model lists even when a local model is selected. Persistent choices belong in the settings tab or config, not in repeated manual GUI edits.

## Solo sessions (no meeting app)

When the user wants to think something through alone and names no meeting app, run `live-mindmap solo` instead of `start`. It transcribes only the user's microphone and never captures a shared screen. Do not pass `--app`; the CLI rejects it.

If `solo` fails because microphone permission is missing, report the reason and ask the user to grant permission to the terminal. Do not retry with different flags. Monitor, stop, and resume a solo session with `status`, `stop`, and `resume`, as for `start`.

When the user frames solo work as preparation for a later meeting, do not turn its conclusions into `--criteria`. After stopping, use the agenda handoff in `references/output.md` if they ask to carry the result forward.

## Room sessions (no web-meeting app)

When the user wants to record an in-person meeting or another meeting that does not use a web-meeting app, run `live-mindmap room` instead of `start` or `solo`. It transcribes the room audio reaching the Mac's microphone as one 相手 track and diarizes everyone audible, including the user; there is no separate 自分 track. Never treat this as a solo wall-thinking session.

If `room` fails because microphone permission is missing, report the reason and ask the user to grant permission to the terminal. Monitor, stop, and resume it with `status`, `stop`, and `resume`, as for `start`.

## Monitoring a meeting

Run `live-mindmap status` after starting a browser meeting and whenever checking session health:

- **Meeting tab.** Check the meeting tab title reported by `status`. If it captured the wrong tab (such as an email tab instead of the meeting), tell the user immediately. If `status` reports that the meeting tab is not in the front, tell the user to bring it back.
- **Diff updates.** If diff updates are paused, report the reason and next retry time. If `status` shows a last-failure message (such as an invalid key), report it so the user can fix it during the meeting.

## Model destination

If `start` fails or is rejected, do not retry by changing `--local`, `--model`, or `--judge`. Report the reason and ask how to proceed.

Vocabulary correction can add judge-model calls during the meeting in the routed Claude path: only settled remarks with a replacement candidate are sent, together with the candidate span and vocabulary source. Remarks without candidates do not cause these calls. If the judge is off, unavailable, or times out, correction falls back to the rule-based replacement; do not treat that fallback as a failure or change the model flags without asking.

## Renaming

When the user wants a different title after `start`, for example because the meeting started without one, run `live-mindmap title` on the running session. Do not stop and start again to change the title; that splits one meeting across two session folders.

## Resuming

When intake is in a stopped state, run `live-mindmap resume` on your own and report the result.

If `resume` is rejected because logs cannot be written or for another unrecoverable error, report the reason and leave the next step to the user. If it exits with code 3, ask before installing.

## Stopping

Run `live-mindmap stop` only when the user asks. If you notice long silence or that the meeting app closed, ask the user whether to stop instead of calling `stop`.

Read stderr even on exit code 0 and report any omitted outputs (for example, if `map.png`, the meeting-summary image, or `map-audio.html` could not be created).

Stopping can make final model calls with the same diff-update model to summarize the meeting. It can also check readings for active vocabulary terms; those calls send isolated term text, not remark text. When the user has configured or explicitly supplied summary direction or evaluation criteria, visual composition can add further calls beyond facts selection. Treat these documented calls as part of a user-requested stop, but do not invent that direction or those criteria yourself. When the user asks to avoid further model calls, or the meeting must not send more content to the model, check `stop --help` and disable the summary for that run instead of skipping the stop. If the output falls back to the deterministic summary layout, report the warning.
