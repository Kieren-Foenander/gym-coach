"""Render, verify and encode one shot or all three lifts. Uses Blender's embedded NumPy."""

import argparse
import os
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUTPUT = HERE.parents[1] / "public" / "exercises"
SHOTS = {
    "bench-press": ["front", "muscles"],
    "squat": ["front", "rear", "muscles"],
    "deadlift": ["front", "rear", "muscles"],
}


def run(*cmd):
    subprocess.run(cmd, check=True)


def encode(folder, out, lift, view):
    # Use Blender for the pose schedule too, so the host Python needs no packages.
    run(
        "blender",
        "-b",
        "--factory-startup",
        "--python-exit-code",
        "1",
        "-P",
        HERE / "check.py",
        "--",
        lift,
        folder,
    )
    stem = lift + ("" if view == "front" else "-" + view)
    movie = folder / (stem + ".mp4")
    poster = folder / (stem + ".webp")
    ffmpeg = ["ffmpeg", "-loglevel", "error", "-xerror", "-y"]
    run(
        *ffmpeg,
        "-framerate",
        "28",
        "-i",
        folder / "rep/%03d.png",
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "slow",
        "-threads",
        "6",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        movie,
    )
    run(*ffmpeg, "-i", folder / "000.png", "-quality", "90", poster)
    run(*ffmpeg, "-i", movie, "-f", "null", "-")
    out.mkdir(parents=True, exist_ok=True)
    for asset in (movie, poster):
        os.replace(asset, out / asset.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lift", choices=[*SHOTS, "all"])
    parser.add_argument("--view", choices=["front", "rear", "muscles"])
    parser.add_argument("--out", type=Path, default=OUTPUT)
    args = parser.parse_args()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.out.parent) as tmp:
        library = Path(tmp) / "surface.so"
        run("g++", "-std=c++17", "-shared", "-O3", "-fPIC", HERE / "surface.cpp", "-o", library)
        os.environ.update(STUDIO_SURFACE=str(library.resolve()), OPENBLAS_NUM_THREADS="1")
        for lift, views in SHOTS.items():
            if args.lift not in ("all", lift):
                continue
            if args.view and args.view not in views and args.lift != "all":
                parser.error("No such view for " + lift)
            for view in views:
                if args.view and view != args.view:
                    continue
                folder = (Path(tmp) / (lift + "-" + view)).resolve()
                folder.mkdir()
                run(
                    "blender",
                    "-b",
                    "--factory-startup",
                    "-t",
                    "8",
                    "--python-exit-code",
                    "1",
                    "-P",
                    HERE / "film.py",
                    "--",
                    lift,
                    view,
                    folder,
                )
                encode(folder, args.out, lift, view)


if __name__ == "__main__":
    main()
