#!/bin/sh
# Prepares the pinned uv the sandbox provisions its private Python with, for each architecture
# being built (Xcode's $ARCHS), and combines them into one universal executable when there are
# several. Same pins as apps/vulcanus-ui/scripts/prepare-sandbox.ts: the official immutable
# release's archive SHA-256, and the SHA-256 of the extracted executable. Only the one known
# archive member is extracted, never arbitrary paths. Verified downloads are cached.
# Usage: prepare-uv.sh "<archs>" <output dir>
set -eu

VERSION="0.13.7"
ARCHS_IN="$1"
OUT="$2"
CACHE="$OUT/cache"
mkdir -p "$CACHE"

pins() {
	case "$1" in
	aarch64) echo "81b811b57e4624df7ed3aac148e0359100d9962f3d9dce00aec533dc2e086731 0f333833a6d011710d3edc0e45b55d3d934aef15bb83a25b29848c241ac513b4" ;;
	x86_64) echo "20c47e4c1f630b8abaff8c291fa9b9aa300fef92c4fbff95adf198b55287cda7 b345904c70c5bb715cda5a58cb74b6c53158346e806258e270a774fdaa3d7739" ;;
	*) echo "Unsupported architecture for the sandbox runtime: $1" >&2; return 1 ;;
	esac
}

sha() { shasum -a 256 "$1" | cut -d ' ' -f 1; }

slices=""
for xcode_arch in $ARCHS_IN; do
	case "$xcode_arch" in
	arm64) arch=aarch64 ;;
	x86_64) arch=x86_64 ;;
	*) echo "Unsupported architecture for the sandbox runtime: $xcode_arch" >&2; exit 1 ;;
	esac
	set -- $(pins "$arch")
	archive_sha="$1"
	executable_sha="$2"
	cached="$CACHE/uv-$arch"
	if [ ! -f "$cached" ] || [ "$(sha "$cached")" != "$executable_sha" ]; then
		name="uv-$arch-apple-darwin"
		url="https://github.com/astral-sh/uv/releases/download/$VERSION/$name.tar.gz"
		work="$(mktemp -d "$CACHE/download.XXXXXX")"
		trap 'rm -rf "$work"' EXIT
		curl --fail --silent --show-error --location --output "$work/archive.tar.gz" "$url"
		if [ "$(sha "$work/archive.tar.gz")" != "$archive_sha" ]; then
			echo "SHA-256 mismatch for $url; refusing to package uv" >&2
			exit 1
		fi
		tar -xzOf "$work/archive.tar.gz" "$name/uv" > "$work/uv"
		if [ "$(sha "$work/uv")" != "$executable_sha" ]; then
			echo "Extracted uv SHA-256 mismatch; refusing to package uv" >&2
			exit 1
		fi
		chmod 755 "$work/uv"
		mv "$work/uv" "$cached"
		rm -rf "$work"
		trap - EXIT
	fi
	slices="$slices $cached"
done

count=$(echo $slices | wc -w | tr -d ' ')
if [ "$count" -eq 1 ]; then
	cp -f $slices "$OUT/uv"
else
	lipo -create $slices -output "$OUT/uv"
fi
chmod 755 "$OUT/uv"

cat > "$OUT/LICENSE-uv" <<'LICENSE'
MIT License

Copyright (c) 2025 Astral Software Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
LICENSE
printf '{\n  "version": "%s",\n  "archs": "%s"\n}\n' "$VERSION" "$(echo $ARCHS_IN)" > "$OUT/manifest.json"
