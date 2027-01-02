# live-mindmap

**English** | [日本語](README.ja.md)

A mind map that AI builds in real time from what is said in Japanese meetings.

> [!NOTE]
> **Built for meetings held in Japanese.** Speech recognition is Apple's on-device recognizer with the Japanese (ja-JP) locale only, on macOS 26 or later. The map, captions and CLI messages are in Japanese.

live-mindmap listens to your meeting app (Zoom, Google Meet, a webinar in the browser), transcribes it on your Mac, and keeps updating a mind map while people talk. Instead of reading AI minutes after the meeting, everyone discusses while looking at a map the AI updates after each remark.

LIVE, the first part of the name, is a recursive acronym: **L**IVE **I**nstantly **V**isualizes **E**xchanges.

## How it works

- **Transcribed on your Mac.** Audio from the meeting app and your microphone is captured and transcribed on the Mac. The audio itself does not leave the Mac.
- **Edited, not redrawn.** For each new remark, the AI applies small operations to the existing map (add, update, merge, move, resolve, delete, or nothing). Coming back to a topic extends the existing node instead of adding a new one.
- **Every node has its evidence.** Click a node to see the remarks, speaker and time it came from.

## What you can do

Read the [full descriptions in Japanese](README.ja.md#できること).

- **Notice circular discussions.** Receive a suggestion to clarify decision criteria when an unresolved question keeps accumulating children.

- **Share meeting criteria** (`start --criteria <file>`, `solo --criteria <file>`, `room --criteria <file>`, `recorded --criteria <file>`) and relate proposals, questions and decisions to them.

- **Prepare the meeting purpose and agenda** (`start --agenda <file>`, `solo --agenda <file>`, `room --agenda <file>`, `recorded --agenda <file>`). The initial map lists them before speech, digression checks use the purpose from the first update, and a timed agenda item reports when it runs 10 minutes over.

- **Carry unresolved points and incomplete TODOs forward** (`start --continue <previous session>`, `solo --continue <previous session>`, `room --continue <previous session>`). A carry-over branch is visible before the first remark, completion stays in the current session's record, and resolved items are not carried again.

- **Spot digressions.** The AI marks topics unrelated to the meeting's purpose and clears the mark when their relevance becomes clear; live and review maps use dashed, slightly faded borders.

- **Show blind spots as AI proposals.** In agenda-driven meetings, up to three unexamined perspectives appear as translucent dashed branches. They disappear once discussed as evidence-backed nodes, unwanted proposals can be rejected, and unused proposals stay out of exports and carry-over.

- **Map a meeting live** (`cli start`). Switch the live view between the map and a timeline of updates and evidence.
- **Think alone with your own voice** (`cli solo`). Start a session without a meeting app. It transcribes only your microphone and does not capture a shared screen. It does not start without microphone permission.
- **Record meetings without a web-meeting app** (`cli room`). Capture the room audio reaching the Mac's microphone as one 相手 track, diarize speakers, and build the normal meeting map; your own voice is one of the diarized speakers rather than a separate track.
- **Carry a solo agenda into the next meeting** (`cli export --format agenda`, then `start --agenda <file>`). Export agenda items and open questions as initial nodes rather than criteria.
- **Rename a running session** (`cli title`). The map root, open views and the files written by `cli stop` use the new title.
- **Tell speakers apart.** Your microphone is a separate track with echo cancellation; others are split into 相手 A–D on the Mac.
- **Name speakers.** Type a name on the caption, let the AI infer it, and carry named voices into the next session; list or forget them with `cli speaker`.
- **Pause your microphone.** Capture pauses when the meeting app is not using the microphone; you can also toggle it with M.
- **Use the shared screen as context.** Slides are sent to the AI and their words help fix proper nouns; pass `--screen-picker` to choose a specific window or display at start.
- **Fix proper nouns with a vocabulary** (`--vocab`, `cli vocab`). Use words from a file, the shared screen and past sessions, with repeated evidence automatically correcting readings and `cli vocab list` showing ineffective words and replacements of common words. In the routed Claude path, the judge reviews replacement candidates in context and can suppress false positives.
- **Follow long meetings.** Finished topics fold away and the camera follows the current one.
- **See what changed.** Press F during a meeting or review to switch between the whole map and the latest changes; Esc returns.
- **Reframe the map by a chosen lens** (prototype). Enter an instruction such as “group by faction, with pros and cons” in the meeting side panel, or hold R while the map window is focused and speak it, to switch the central map to a separate structure without changing the original map data. The original map keeps updating underneath and can be brought back; the instruction and result are not saved in the session log or exports.
- **Trace the evidence.** Select a node to see its source remarks, speakers and times.
- **Read automatic supplements.** Claude adds explanations alongside the next map update. See [できること](README.ja.md#できること).
- **Track TODOs.** A side panel lists TODOs with owner and due date; select one to see it on the map with its evidence.
- **Share the live view** (`cli share`). Limit access by email or domain.
- **Publish the review page** (`cli publish`). Use your own Cloudflare account, with an expiry and a passphrase by default.
- **List and withdraw publications** (`cli publish list`, `cli publish withdraw`). Inspect publication records or remove a published page before it expires.
- **Export and review** (`cli stop`, `cli review`, `cli summary`). Export Markdown, JSON, Drawnix, a whole-map PNG, a one-page meeting summary as SVG and PNG (optionally art-directed by AI from a configured direction and criteria, and regenerable with a different direction), and a seekable `map.html` with map and timeline views (with audio: `map-audio.html`). Meetings with recording and screen capture also keep a silent shared-screen video (`画面.mp4`) in the session folder.
- **Build from a recording** (`cli recorded`). Turn a recorded meeting into a session, or save corrected, speaker-labelled remarks without a model using `--no-map` and build the map later with `cli play`.
- **Replay** (`cli play`, `cli restore`). Replay transcripts or past sessions, or restore the map from its log.
- **Choose the model.** Use Claude (your Anthropic API key), a ChatGPT subscription, Antigravity (`agy` CLI), Devin CLI, or Apple Intelligence in local mode; judges (Jev or Clef) route updates by complexity and review vocabulary replacements in the routed Claude path. While `pnpm dev` is running, `cli settings` opens a native tabbed window for meeting-start defaults and the default diff-update and judge models, including no judge; `cli start-gui` opens its meeting-start tab.
- **Use through an AI agent** (`.agents/skills/live-mindmap/`, `cli skill install` / `cli skill uninstall`). Link the skill and `live-mindmap` command without a server, or remove only the skill links; the skill guides your agent on when to proceed and when to stop and ask.
- **Evaluate** (`cli eval` and bench tools). Measure map shape, recognition accuracy and latency, score proposers, assignees and inferred speaker names, and compare AEC3 settings on recorded audio. See [評価](README.ja.md#できること).

## Getting started

Requirements:

- A Mac with macOS 26 or later (local mode needs macOS 27 and Apple Intelligence)
- Node.js 26, the same major as CI (specified in `.nvmrc`; `pnpm bootstrap` stops on any other major), pnpm, the Swift toolchain (Xcode or Command Line Tools), git, and uv
- An Anthropic API key for Claude, or one of the other models

For Claude, set your API key in the terminal that starts the server:

```sh
export ANTHROPIC_API_KEY=sk-ant-...
git clone https://github.com/daiki-beppu/live-mindmap
cd live-mindmap
pnpm bootstrap      # once: installs packages, builds the WebRTC audio-processing library, fetches Swift packages, enables the pre-push hook
pnpm cli skill install  # once (no server needed): links the agent skill and ~/.local/bin/live-mindmap so you can run live-mindmap from any directory
pnpm dev            # builds the helper, starts the server and the view
```

In another terminal, from the same repository directory:

```sh
pnpm cli settings                  # optional: native settings window
pnpm cli start-gui                 # optional: native meeting-start window
bash helper/scripts/fetch-speaker-models.sh    # once: speaker-diarization models
pnpm cli install claude
pnpm cli install speech-ja       # Japanese speech recognition
pnpm cli install chromium        # optional: map.png
pnpm cli check

pnpm cli apps                    # find your meeting app's bundle id
pnpm cli start --app us.zoom.xos
# open http://localhost:5173 in a browser window separate from the meeting
pnpm cli stop                    # writes map.md, map.json, map.png, map-summary.svg/png, map.html, ...
```

Next: [model choice](README.ja.md#差分更新のモデルを選ぶ), [Claude authentication](README.ja.md#claude-の認証), [local mode](README.ja.md#ローカルモード), and all CLI commands in [live sessions](README.ja.md#ライブのセッション) (Japanese).

## Roadmap

Plans and progress live in GitHub issues: [specs](https://github.com/daiki-beppu/live-mindmap/issues?q=is%3Aissue+is%3Aopen+label%3Aspec), [maps in design](https://github.com/daiki-beppu/live-mindmap/issues?q=is%3Aissue+is%3Aopen+label%3Awayfinder%3Amap), and [ideas](https://github.com/daiki-beppu/live-mindmap/issues?q=is%3Aissue+is%3Aopen+label%3Aneeds-triage).

## License

[MIT](LICENSE). The `@anthropic-ai/claude-agent-sdk` installed by `cli install claude` is under Anthropic's terms.
