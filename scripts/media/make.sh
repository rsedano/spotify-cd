#!/usr/bin/env bash
# Renders the listing images (assets/) and the README animation (docs/demo.gif) from the real
# panel code, with made-up album covers. Needs Google Chrome and ffmpeg. Run from anywhere:
#   scripts/media/make.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$root/assets" "$root/docs" "$here/build"

# The panel as the browser runs it. tsc reports the missing Orca globals but still emits.
(cd "$root" && npx tsc src/panel.ts --outDir "$here/build" --target ES2022 --module ESNext \
  --lib ES2022,DOM --skipLibCheck >/dev/null 2>&1 || true)
# Browsers need the extension Orca adds for you.
sed -i '' -E "s#from '\./([a-z-]+)'#from './\1.js'#g" "$here/build/panel.js"

shot() { # shot <url query> <width> <height> <out.png> [scale] [extra flags]
  "$chrome" --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files \
    --force-device-scale-factor="${5:-2}" --window-size="$2,$3" --virtual-time-budget=2500 \
    ${6:-} --screenshot="$4" "file://$here/$1" >/dev/null 2>&1
}

# Cover: 1600×1000, rendered at 2x and scaled down for crisp text.
shot "scene.html?scene=hero&zoom=1.1111" 1600 1000 "$tmp/cover.png"
ffmpeg -loglevel error -y -i "$tmp/cover.png" -vf scale=1600:1000:flags=lanczos -q:v 3 "$root/assets/cover.jpg"

for scene in panel agent mac lyrics wave artists setup; do
  shot "scene.html?scene=$scene" 1440 900 "$tmp/$scene.png"
  ffmpeg -loglevel error -y -i "$tmp/$scene.png" -vf scale=1440:900:flags=lanczos -q:v 3 \
    "$root/assets/screenshot-$scene.jpg"
done

# Icon: 256×256 PNG with a transparent background.
shot "icon.html" 512 512 "$tmp/icon.png" 1 "--default-background-color=00000000"
ffmpeg -loglevel error -y -i "$tmp/icon.png" -vf scale=256:256:flags=lanczos "$root/assets/icon.png"

# README animation: one full turn, sped up, cropped to the panel.
for i in $(seq 0 59); do
  shot "panel.html?state=playing&cover=neon&lyrics=off&angle=$((i * 6))&beat=$((i * 67))" 520 560 "$tmp/frame-$(printf %02d "$i").png" 1
done
ffmpeg -loglevel error -y -framerate 15 -i "$tmp/frame-%02d.png" \
  -vf "crop=380:490:70:0,split[a][b];[a]palettegen=max_colors=160[p];[b][p]paletteuse=dither=bayer:bayer_scale=4" \
  -loop 0 "$root/docs/demo.gif"

ls -l "$root/assets" "$root/docs/demo.gif" | awk '{print $5, $NF}'
