#!/usr/bin/env bash
# Renders one exercise demonstration and encodes it as a looping video with a poster image.
#   tools/blender/render.sh dumbbell-curl            the trainer with his skin on
#   tools/blender/render.sh dumbbell-curl --muscles  the muscle layer, saved as dumbbell-curl-muscles
#   tools/blender/render.sh squat --rear             rear view, saved as squat-rear
set -euo pipefail

exercise="${1:?Usage: render.sh <exercise> [--rear] [--muscles]}"
shift
rear=""
layer=""
options=()
for option in "$@"; do
  case "$option" in
    --rear) rear="-rear"; export TRAINER_ANGLE="${TRAINER_ANGLE:-130}" ;;
    --muscles) layer="-muscles"; options=(--muscles) ;;
    *) echo "Unknown option: $option" >&2; exit 2 ;;
  esac
done
name="$exercise$rear$layer"
root="$(cd "$(dirname "$0")/../.." && pwd)"
# All invocations share a lock, including separate terminals. A new Blender
# process per clip returns its entire scene and render memory to the OS.
exec 9>"$root/.render.lock"
flock 9
# /tmp is a RAM-backed filesystem on this machine. Put frames on disk.
scratch="${XDG_CACHE_HOME:-$HOME/.cache}/gym-renders"
mkdir -p "$scratch"
frames="$(mktemp -d "$scratch/render.XXXXXXXX")"
child=""
cleanup() {
  if [[ -n "$child" ]]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  rm -rf -- "$frames"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

run() {
  "$@" &
  child=$!
  local result=0
  wait "$child" || result=$?
  child=""
  return "$result"
}

out="$root/public/exercises"
mkdir -p "$out"

# Limit worker pools as well as running only one scene at a time.
export OMP_NUM_THREADS="${TRAINER_THREADS:-4}"
export OPENBLAS_NUM_THREADS="$OMP_NUM_THREADS"
run blender -b -t "$OMP_NUM_THREADS" --python-exit-code 1 --python "$root/tools/blender/trainer.py" -- "$exercise" "$frames" "${options[@]}" > "$frames/blender.log" 2>&1 \
  || { tail -n 30 "$frames/blender.log"; exit 1; }
grep -E '^(MOTION|HINGE|SUPPORT|FRAMING)' "$frames/blender.log" || true

# H.264 in MP4 plays inline on iPhone. yuv420p and even dimensions are required for that.
run ffmpeg -y -loglevel error -framerate 30 -i "$frames/frame-%04d.png" \
  -c:v libx264 -threads "$OMP_NUM_THREADS" -preset slow -crf 21 -pix_fmt yuv420p -movflags +faststart -an "$frames/$name.mp4"
run ffmpeg -y -loglevel error -i "$frames/frame-0001.png" -quality 88 "$frames/$name.webp"

# Publish only after both encodes succeed, preserving previous good renders
# if Blender, encoding, or cancellation interrupts this run.
mv -- "$frames/$name.mp4" "$frames/$name.webp" "$out/"
ls -la "$out/$name".*
