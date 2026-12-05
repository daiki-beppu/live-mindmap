#!/usr/bin/env bash
set -euo pipefail

HELPER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HELPER="$HELPER_DIR/.build/release/live-mindmap-helper"

if [ ! -x "$HELPER" ]; then
  node "$HELPER_DIR/scripts/build-release.mjs"
fi

"$HELPER" install-speaker-models
