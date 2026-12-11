#!/bin/sh
# Xcode build phase: copies what the app needs at runtime into its Resources folder.
#   skills/              the repository's bundled skills
#   mcp-capabilities/    capability manifests (the same ones the Tauri app bundles)
#   sandbox-runtime/     the pinned uv and bun, verified (see prepare-uv.sh, prepare-bun.sh)
#   apps/                single-file builds of the Bun gateway and memory server, run by that bun
# Without network, Debug builds continue without uv/bun (the app then uses them from PATH);
# Release builds fail, so a shipped app always carries its verified runtimes.
set -eu

REPO="$SRCROOT/../.."
DEST="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
mkdir -p "$DEST"

rsync -a --delete --exclude '.DS_Store' "$REPO/skills/" "$DEST/skills/"
# Collected from apps/ on every build, as the Tauri build.rs does (the generic manifest wins over vulcanus-mcp.json).
# Not copied from the Tauri build's mcp-capabilities/: that folder is only refreshed by a cargo build, so a removed
# project's manifest stayed there and kept reappearing in the app.
rm -rf "$DEST/mcp-capabilities"
mkdir -p "$DEST/mcp-capabilities"
for project in "$REPO"/apps/*/; do
	name="$(basename "$project")"
	for manifest in vulcanus-capability.json vulcanus-mcp.json; do
		if [ -f "$project$manifest" ]; then
			cp -f "$project$manifest" "$DEST/mcp-capabilities/$name.json"
			break
		fi
	done
done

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

if "$SRCROOT/scripts/prepare-bun.sh" "$ARCHS" "$RUNTIME"; then
	mkdir -p "$DEST/sandbox-runtime"
	for file in bun LICENSE-bun.md bun-manifest.json; do cp -f "$RUNTIME/$file" "$DEST/sandbox-runtime/$file"; done
elif [ "$CONFIGURATION" = "Release" ]; then
	echo "error: could not prepare the pinned bun" >&2
	exit 1
else
	echo "warning: could not prepare the pinned bun; this Debug build uses bun from PATH" >&2
	rm -f "$DEST/sandbox-runtime/bun"
fi

# The Bun gateway and memory server as single files (no node_modules). vulcanus-ort stays external:
# without it the gateway searches by keywords and memory recalls through FTS5.
BUN="$(command -v bun || true)"
[ -n "$BUN" ] || BUN="$DEST/sandbox-runtime/bun"
rm -rf "$DEST/apps"
for app in gateway memory; do
	case "$app" in gateway) entry=src/main.ts ;; *) entry=src/index.ts ;; esac
	mkdir -p "$DEST/apps/$app/dist"
	if ! (cd "$REPO/apps/$app" && "$BUN" build "$entry" --outfile "$DEST/apps/$app/dist/index.js" --target bun --external vulcanus-ort --minify >/dev/null); then
		if [ "$CONFIGURATION" = "Release" ]; then
			echo "error: could not build the bundled $app (run bun install at the repository root)" >&2
			exit 1
		fi
		echo "warning: could not build the bundled $app; this Debug build finds it in the checkout" >&2
		rm -rf "$DEST/apps/$app"
		continue
	fi
	printf '{ "name": "vulcanus-%s", "type": "module", "private": true }\n' "$app" > "$DEST/apps/$app/package.json"
	[ -f "$REPO/apps/$app/vulcanus-mcp.json" ] && cp -f "$REPO/apps/$app/vulcanus-mcp.json" "$DEST/apps/$app/"
done
