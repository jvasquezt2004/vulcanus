#!/bin/sh
# Xcode build phase: copies what the app needs at runtime into its Resources folder.
#   skills/              the repository's bundled skills
#   mcp-capabilities/    capability manifests (the same ones the Tauri app bundles)
#   sandbox-runtime/     the pinned uv, verified (see prepare-uv.sh)
# Without network, Debug builds continue without uv (the sandbox then uses uv from PATH);
# Release builds fail, so a shipped app always carries its verified runtime.
set -eu

REPO="$SRCROOT/../.."
DEST="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
mkdir -p "$DEST"

rsync -a --delete --exclude '.DS_Store' "$REPO/skills/" "$DEST/skills/"
rsync -a --delete --include '*.json' --exclude '*' "$REPO/apps/vulcanus-ui/src-tauri/mcp-capabilities/" "$DEST/mcp-capabilities/"

RUNTIME="$SRCROOT/build/sandbox-runtime"
mkdir -p "$RUNTIME"
if "$SRCROOT/scripts/prepare-uv.sh" "$ARCHS" "$RUNTIME"; then
	mkdir -p "$DEST/sandbox-runtime"
	for file in uv LICENSE-uv manifest.json; do cp -f "$RUNTIME/$file" "$DEST/sandbox-runtime/$file"; done
elif [ "$CONFIGURATION" = "Release" ]; then
	echo "error: could not prepare the pinned uv for the sandbox runtime" >&2
	exit 1
else
	echo "warning: could not prepare the pinned uv; this Debug build uses uv from PATH" >&2
	rm -rf "$DEST/sandbox-runtime"
fi
