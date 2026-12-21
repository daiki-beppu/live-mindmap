# Review, export, share, and publish

## Choosing the command

- **`export`.** Print the latest session's map to stdout without creating files.
- **`export --format agenda`.** Use this handoff when the user asks to carry a solo session's agenda or open questions into a later meeting and wants an editable agenda. Run it immediately after that solo session, before another session becomes the latest. Save stdout to an agenda file, let the user edit it when they want changes, and pass that file to a later `start`, `solo`, or `room` only when they ask to start it. When the user instead wants the previous meeting's unresolved points and incomplete TODOs carried over unchanged, use the `--continue` handoff described in `references/live.md`; do not duplicate the same items through both handoffs.
- **`review`.** Regenerate local review HTML (`map.html`, and `map-audio.html` when recordings exist) from a session's log. Pass `--self-only` only when the user asks for their own voice track alone.
- **`summary`.** Use this when the user wants a finished meeting summarized again after seeing the first image, especially with a different direction or evaluation criteria. Do not manually edit the generated SVG; carry the user's revised direction or criteria into the regeneration. Treat its documented model calls as part of the requested regeneration.
- **`share`.** Share the live view from this Mac during a meeting.
- **`publish`.** Upload a review page to the user's Cloudflare account with an expiry so viewers can open it without this Mac running.

## Local-mode sessions

If `share` or `publish` is rejected on a local-mode session, relay the rejection as-is. Do not switch modes or work around it.

## Sending a finished meeting to chat

When the user wants a quick channel post after a meeting, prefer the meeting-summary PNG over the whole-map PNG or review HTML. The whole-map image is often too small to read, and Slack-style previews need the PNG rather than the SVG. Do not upload or post either image unless the user asked for that destination.

## Sharing the live view (`share`)

Never guess viewer scope. Use only emails or domains the user gave, or the default in `LIVE_MINDMAP_SHARE_ALLOW`. If neither is present, ask who should have access before calling `share`.

Pass `--anyone` only when the user explicitly asks to allow anyone with the link. Run `live-mindmap share --stop` when asked to close sharing.

## Publishing a review page (`publish`)

Never publish unless the user asks.

- **Default publish.** When asked to publish without specifying content or access, run `live-mindmap publish` at its default level (`--content map`, passphrase-protected, default expiry). Report the URL and passphrase and remind the user to send them separately.
- **No passphrase.** Pass `--anyone` only when the user explicitly asks for no passphrase.
- **Remarks or audio (`--content remarks` or `audio`).** Ask whether the user has participants' consent (for a closed meeting) or event rules and speakers' permission (for an event). On exit code 4, ask the confirmation questions from the CLI message. Pass `--confirmed` only once, immediately after receiving confirmation for that meeting. Consent never carries over to another session.

## Listing and withdrawing (`publish list`, `publish withdraw`)

- `publish list` prints passphrases. Report them only to the user and do not copy them into files or other outputs.
- Run `live-mindmap publish withdraw` when asked to remove a published page before it expires.
