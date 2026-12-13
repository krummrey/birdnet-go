"""Shared helpers for the local thumbnail generator scripts.

Both generators render one 480 px square, lossless WebP per species on the
paper background the dashboard expects, and write an index.json beside the
images. Only the source of the artwork differs, so the rendering, naming and
index writing live here.
"""

from __future__ import annotations

import io
import json
from pathlib import Path

from PIL import Image, ImageFilter, ImageOps

THUMB_SIZE = 480
PAPER = (242, 237, 226)
OUTPUT_SUFFIX = ".webp"
INDEX_FILE = "index.json"


def output_name(stem: str) -> str:
    """Return the thumbnail file name for a species stem."""
    return f"{stem.strip().lower().replace(' ', '-')}{OUTPUT_SUFFIX}"


def make_thumbnail(data: bytes) -> Image.Image:
    """Fit an image centred on an opaque paper square without cropping or upscaling.

    RGBA artwork must be flattened before resizing: converting to RGB without
    compositing first paints the transparent background black, and LANCZOS
    would otherwise leave a dark fringe by blending the RGB values of fully
    transparent edge pixels into the visible ones.
    """
    with Image.open(io.BytesIO(data)) as source:
        source.load()
        image = ImageOps.exif_transpose(source).convert("RGBA")

    flattened = Image.new("RGBA", image.size, (*PAPER, 255))
    flattened.alpha_composite(image)
    image = flattened.convert("RGB")

    image.thumbnail((THUMB_SIZE, THUMB_SIZE), Image.Resampling.LANCZOS)

    canvas = Image.new("RGB", (THUMB_SIZE, THUMB_SIZE), PAPER)
    offset = ((THUMB_SIZE - image.width) // 2, (THUMB_SIZE - image.height) // 2)
    canvas.paste(image, offset)

    return canvas.filter(ImageFilter.UnsharpMask(radius=1.0, percent=100, threshold=3))


def save_thumbnail(image: Image.Image, path: Path) -> None:
    """Write an opaque WebP atomically so an interrupted run leaves no partial file."""
    temporary = path.with_name(path.name + ".tmp")
    # Lossless keeps the flat paper background exactly at PAPER; lossy shifts it.
    image.save(temporary, "WEBP", lossless=True, method=6)
    temporary.replace(path)


def write_index(dst: Path, entries: list[dict[str, str]]) -> Path:
    """Write index.json atomically, keeping the previous one if the write fails."""
    index_path = dst / INDEX_FILE
    temporary = index_path.with_name(index_path.name + ".tmp")
    temporary.write_text(
        json.dumps(entries, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    temporary.replace(index_path)
    return index_path
