#!/usr/bin/env bash
# Renders one exercise on the mannequin from its spec in exercises/<slug>.json.
#   tools/mannequin/render.sh squat --sheet          checks the motion and writes a four-frame contact sheet
#   tools/mannequin/render.sh squat                  checks it and writes tools/mannequin/renders/squat.mp4 and .webp
#   tools/mannequin/render.sh squat --view back      the same from behind, as squat-rear
#   tools/mannequin/render.sh squat --sheet --angle 90   a contact sheet from the side (0 is front, 90 the figure's right)
#   tools/mannequin/render.sh squat --sheet --focus LeftHand   close-ups that follow one bone
# OUT=<folder> writes somewhere other than tools/mannequin/renders. publish.sh uploads renders to R2;
# they are never committed or put under public/.
set -euo pipefail

slug="${1:?Usage: render.sh <slug> [--sheet] [--view front|back]}"
shift
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
if [[ "$slug" == --library ]]; then
  views="$(cd "$root" && bun -e '
    import { RENDERED_SLUGS, demoFor } from "./src/domain/demos"
    for (const slug of RENDERED_SLUGS) {
      for (const view of demoFor(slug).views) console.log(slug, view)
    }
  ')"
  while read -r exercise view; do
    "$here/render.sh" "$exercise" --view "$view" "$@" </dev/null
  done <<< "$views"
  exit 0
fi

spec="$here/exercises/$slug.json"
if [[ "$slug" != --verify-rig && ! -f "$spec" ]]; then
  echo "No spec at $spec" >&2
  exit 2
fi

check="" palette="" sheet="" view="front" suffix="" angle=() focus=() distance=()
while (($#)); do
  case "$1" in
    --sheet) sheet="--sheet" ;;
    --palette) palette="--palette" ;;
    --check-only) check="--check-only" ;;
    --angle) angle=(--angle "$2"); suffix="$suffix-$2"; shift ;;
    --focus-distance) distance=(--focus-distance "$2"); suffix="$suffix-d$2"; shift ;;
    --focus) focus=(--focus "$2"); suffix="$suffix-$2"; shift ;;
    --view) view="$2"; shift; [[ "$view" =~ ^(front|back)$ ]] || { echo "Unknown view: $view" >&2; exit 2; }; [[ "$view" == back ]] && suffix="$suffix-rear" ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

# Isolate different rig builds across worktrees. Publish only a complete .blend.
cache="${XDG_DATA_HOME:-$HOME/.local/share}/gym-trainer"
mkdir -p "$cache"
export MANNEQUIN_CACHE="$cache"

# Blender keeps extensions per version. After an upgrade, use the newest installed MPFB until it is added again.
if [[ -z "${BLENDER_USER_EXTENSIONS:-}" ]]; then
  config="${XDG_CONFIG_HOME:-$HOME/.config}/blender"
  version="$(blender --version | sed -nE '1s/^Blender ([0-9]+\.[0-9]+).*/\1/p')"
  if [[ ! -d "$config/$version/extensions/blender_org/mpfb" ]]; then
    found="$(ls -d "$config"/*/extensions/blender_org/mpfb 2>/dev/null | sort -V | tail -n 1 || true)"
    [[ -n "$found" ]] || { echo "Install the MPFB extension in Blender first (see README.md)" >&2; exit 1; }
    export BLENDER_USER_EXTENSIONS="${found%/blender_org/mpfb}"
  fi
fi

# The muscle atlas (BodyParts3D, CC BY 4.0), downloaded once.
fetch_atlas() {
  local atlas="$cache/bodyparts3d" from=https://dbarchive.biosciencedbc.jp/data/bodyparts3d/LATEST work
  [[ ! -f "$atlas/.complete" ]] || return 0
  echo "Fetching the BodyParts3D atlas (136 MB, once)" >&2
  work="$(mktemp -d "$cache/bodyparts3d.XXXXXX")"
  curl -fsSL -o "$work/atlas.zip" "$from/isa_BP3D_4.0_obj_99.zip"
  curl -fsSL -o "$work/isa_element_parts.txt" "$from/isa_element_parts.txt"
  sha256sum --check --quiet <<< "ac7d9ab0b3d75b4c75445f0f39e3782f309bbb321d2191f449773107ae504793  $work/atlas.zip"
  mkdir -p "$atlas/obj"
  unzip -qojd "$atlas/obj" "$work/atlas.zip" '*.obj'
  mv "$work/isa_element_parts.txt" "$atlas/"
  rm -rf "$work"
  touch "$atlas/.complete"
}
poses=(fist fist)
if [[ "$slug" != --verify-rig ]]; then
  pair="$(bun -e 'const s=await Bun.file(process.argv[1]).json(); console.log(["Left","Right"].map(side=>s.hands?.[side] ?? "fist").join(" "))' "$spec")"
  read -r -a poses <<< "$pair"
fi
key="$( { cat "$here/build.py" "$here/anatomy.py" | sha256sum; echo "${poses[*]}"; blender --version | head -n 1; } | sha256sum | cut -d' ' -f1)"
scene_dir="$cache/scenes/$key"
blend="$scene_dir/mannequin.blend"
mkdir -p "$scene_dir"
if [[ ! -f "$blend" ]]; then
  (
    flock 9
    [[ ! -f "$blend" ]] || exit 0
    # One download and one muscle bake, even when scenes for several hand poses are built together.
    exec 8>"$cache/anatomy.lock"
    flock 8
    fetch_atlas
    tmp="$(mktemp -d "$scene_dir/build.XXXXXX")"
    trap 'rm -rf "$tmp"' EXIT
    blender -b --python-exit-code 1 --python "$here/build.py" -- "$tmp/mannequin.blend" "${poses[@]}" > "$scene_dir/build.log" 2>&1 \
      || { tail -n 30 "$scene_dir/build.log"; exit 1; }
    mv "$tmp/mannequin.blend" "$blend"
  ) 9>"$scene_dir/build.lock"
fi
if [[ "$slug" == --verify-rig ]]; then
  for suite in verify-grips verify-elbows verify-shoulders verify-deadlift verify-cables verify-machines verify-props; do
    blender -b "$blend" --python-exit-code 1 --python "$here/$suite.py"
  done
  exit 0
fi

muscles="$(cd "$root" && bun -e '
  import { catalogBySlug } from "./src/domain/catalog"
  const slug = process.argv[1]
  const entry = catalogBySlug(slug)
  if (!entry) { console.error("No library entry with slug", slug); process.exit(2) }
  console.log(JSON.stringify({ primary: entry.primary, secondary: entry.secondary }))
' "$slug")"

work="$(mktemp -d "${TMPDIR:-$cache}/render-$slug.XXXXXX")"
trap 'rm -rf "$work"' EXIT
blender -b "$blend" --python-exit-code 1 --python "$here/animate.py" -- \
  "$spec" "$work" --muscles "$muscles" --view "$view" "${angle[@]}" "${focus[@]}" "${distance[@]}" $sheet $check $palette > "$work/blender.log" 2>&1 \
  || { grep -E "CHECK FAILED|check failures|Error|Traceback|line [0-9]+" "$work/blender.log" | head -40; exit 1; }
grep -E "CHECKS PASSED|GRIP CHECKS|ELBOW CHECKS|SHOULDER CHECKS" "$work/blender.log"

[[ -z "$check" ]] || exit 0

# Frames have a see-through background with only the shadows in it. This goes behind them.
backdrop="$(sed -nE 's/^BACKDROP = "#([0-9A-Fa-f]{6})".*/0x\1/p' "$here/build.py")"
behind="split[behind][figure];[behind]drawbox=color=$backdrop:thickness=fill:replace=1[behind];[behind][figure]overlay=format=gbrp"

out="${OUT:-$here/renders}"
mkdir -p "$out"
name="$slug$suffix"
if [[ -n "$palette" ]]; then
  inputs=() labels="" streams=""
  while read -r label; do
    i=$((${#inputs[@]} / 2))
    inputs+=(-i "$work/sheet-$i.png")
    labels+="[$i:v]pad=iw:ih+70:0:70:color=0x19191d@1,drawtext=text='$label':fontsize=32:fontcolor=white:x=(w-tw)/2:y=(70-th)/2[p$i];"
    streams+="[p$i]"
  done < <(sed -n 's/^PIGMENT //p' "$work/blender.log")
  ffmpeg -y -loglevel error "${inputs[@]}" -filter_complex "${labels}${streams}hstack=$((i+1)),$behind" "$out/$name-palette.png"
  echo "$out/$name-palette.png"
elif [[ -n "$sheet" ]]; then
  ffmpeg -y -loglevel error -i "$work/sheet-0.png" -i "$work/sheet-1.png" -i "$work/sheet-2.png" -i "$work/sheet-3.png" \
    -filter_complex "hstack=4,$behind,format=rgb24" "$out/$name-sheet.png"
  echo "$out/$name-sheet.png"
else
  # H.264 in MP4 plays inline on iPhone. yuv420p and even dimensions are required for that.
  staging="$(mktemp -d "$out/.encode-$name.XXXXXX")"
  trap 'rm -rf "$staging" "$work"' EXIT
  ffmpeg -y -loglevel error -framerate 30 -i "$work/frame-%04d.png" \
    -filter_complex "$behind,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" -colorspace bt709 -color_primaries bt709 -color_trc bt709 \
    -c:v libx264 -preset slow -crf 20 -movflags +faststart -an "$staging/$name.mp4"
  ffmpeg -y -loglevel error -i "$work/frame-0001.png" -filter_complex "$behind,format=rgb24" -quality 88 "$staging/$name.webp"
  mv "$staging/$name.webp" "$staging/$name.mp4" "$out/"
  ls -la "$out/$name".*
fi
