#!/bin/sh
# Prepares the pinned bun that runs the Bun capabilities (gateway, memory) when bun is not on the
# user's PATH, for each architecture being built (Xcode's $ARCHS), combined into one universal
# executable when there are several. Same pins as apps/vulcanus-ui/scripts/prepare-bun.ts: the
# official release's SHASUMS256.txt archive digest, and the SHA-256 of the extracted executable.
# Only the one known archive member is extracted. Verified downloads are cached.
# Usage: prepare-bun.sh "<archs>" <output dir>
set -eu

VERSION="1.4.5"
ARCHS_IN="$1"
OUT="$2"
CACHE="$OUT/cache"
LICENSE_FILE="$(cd "$(dirname "$0")/../../vulcanus-ui/scripts" && pwd)/bun-LICENSE.md"
mkdir -p "$CACHE"

pins() {
	case "$1" in
	aarch64) echo "bun-darwin-aarch64 b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10 e2984124f1514e1e6bbda20adedbf07a02c443c6a5828853a15c7c7abf78e19f" ;;
	x64) echo "bun-darwin-x64 a4972e778cce4b6a194d7d289f326aa61576d71d80b7a53e9da2f3739566e5fd 88f97645b270aef20f9f9442f1658461cab3e7128e658af4615144e3396f084a" ;;
	*) echo "Unsupported architecture for bun: $1" >&2; return 1 ;;
	esac
}

sha() { shasum -a 256 "$1" | cut -d ' ' -f 1; }

slices=""
for xcode_arch in $ARCHS_IN; do
	case "$xcode_arch" in
	arm64) arch=aarch64 ;;
	x86_64) arch=x64 ;;
	*) echo "Unsupported architecture for bun: $xcode_arch" >&2; exit 1 ;;
	esac
	set -- $(pins "$arch")
	name="$1"
	archive_sha="$2"
	executable_sha="$3"
	cached="$CACHE/bun-$arch"
	if [ ! -f "$cached" ] || [ "$(sha "$cached")" != "$executable_sha" ]; then
		url="https://github.com/oven-sh/bun/releases/download/bun-v$VERSION/$name.zip"
		work="$(mktemp -d "$CACHE/download.XXXXXX")"
		trap 'rm -rf "$work"' EXIT
		curl --fail --silent --show-error --location --output "$work/archive.zip" "$url"
		if [ "$(sha "$work/archive.zip")" != "$archive_sha" ]; then
			echo "SHA-256 mismatch for $url; refusing to package bun" >&2
			exit 1
		fi
		unzip -p "$work/archive.zip" "$name/bun" > "$work/bun"
		if [ "$(sha "$work/bun")" != "$executable_sha" ]; then
			echo "Extracted bun SHA-256 mismatch; refusing to package bun" >&2
			exit 1
		fi
		chmod 755 "$work/bun"
		mv "$work/bun" "$cached"
		rm -rf "$work"
		trap - EXIT
	fi
	slices="$slices $cached"
done

count=$(echo $slices | wc -w | tr -d ' ')
if [ "$count" -eq 1 ]; then
	cp -f $slices "$OUT/bun"
else
	lipo -create $slices -output "$OUT/bun"
fi
chmod 755 "$OUT/bun"
cp -f "$LICENSE_FILE" "$OUT/LICENSE-bun.md"
printf '{\n  "version": "%s",\n  "archs": "%s"\n}\n' "$VERSION" "$(echo $ARCHS_IN)" > "$OUT/bun-manifest.json"
