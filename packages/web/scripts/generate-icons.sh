#!/bin/sh
# Renders the raster icons in public/ from the SVG sources.
# Requires rsvg-convert (librsvg) and ImageMagick.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

rsvg-convert -w 180 -h 180 scripts/apple-touch-icon.svg -o public/apple-touch-icon.png
# An ICO cannot follow the color scheme: use a blue that shows on both light and dark tabs.
sed 's/#1957bb/#3f83ee/g; s/#7db0ff/#3f83ee/g' public/favicon.svg > "$tmp/favicon.svg"
for size in 16 32 48; do
	rsvg-convert -w "$size" -h "$size" "$tmp/favicon.svg" -o "$tmp/$size.png"
done
magick "$tmp/16.png" "$tmp/32.png" "$tmp/48.png" public/favicon.ico
