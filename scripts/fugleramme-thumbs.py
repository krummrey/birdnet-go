#!/usr/bin/env python3
"""Build 480 px square WebP thumbnails on a paper background from Fugleramme Classic artwork.

The manifest is read from GitHub, one image per species is downloaded (in memory
only), and the result is written to --dst as <scientific-name>.webp together with
an index.json. Usage: python3 fugleramme-thumbs.py --dst DIR [--limit N] [--force]

Requires Pillow. Artwork licence: CC BY-SA 4.0.
"""

from __future__ import annotations

import argparse
import http.client
import io
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path, PurePosixPath

from PIL import Image, ImageFilter, ImageOps

MANIFEST_URL = (
    "https://raw.githubusercontent.com/arnegiacomo/fugleramme/main/"
    "assets/artwork/classic/manifest.json"
)
IMAGE_BASE = (
    "https://raw.githubusercontent.com/arnegiacomo/fugleramme/main/"
    "assets/artwork/classic/"
)
LICENSE = "CC BY-SA 4.0"
THUMB_SIZE = 480
PAPER = (242, 237, 226)
USER_AGENT = "birdnet-go-fugleramme-thumbnailer/1.0"
TIMEOUT_SECONDS = 30
RETRIES = 1
VARIANT_SUFFIX = re.compile(r"-\d+$")


def fetch(url: str) -> bytes:
    """Download a URL with a User-Agent, a timeout and one retry."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    last_error: Exception | None = None
    for attempt in range(RETRIES + 1):
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                return response.read()
        except (
            urllib.error.URLError,
            http.client.HTTPException,
            TimeoutError,
            OSError,
        ) as exc:
            last_error = exc
            if attempt < RETRIES:
                time.sleep(1)
    raise RuntimeError(f"download failed for {url}: {last_error}") from last_error


def load_manifest() -> dict[str, dict[str, str]]:
    """Fetch and parse the artwork manifest."""
    manifest = json.loads(fetch(MANIFEST_URL))
    if not isinstance(manifest, dict):
        raise RuntimeError("manifest is not a JSON object")
    return manifest


def species_from_key(key: str) -> str | None:
    """Return the species stem for a birds/*.webp key, or None for other keys."""
    path = PurePosixPath(key)
    if not key.startswith("birds/") or path.suffix.lower() != ".webp":
        return None
    return VARIANT_SUFFIX.sub("", path.stem)


def select_variants(manifest: dict[str, dict[str, str]]) -> dict[str, str]:
    """Pick one manifest key per species: the suffix-less variant, else the lowest key."""
    groups: dict[str, list[str]] = {}
    for key in manifest:
        species = species_from_key(key)
        if species is not None:
            groups.setdefault(species, []).append(key)

    selected: dict[str, str] = {}
    for species, keys in groups.items():
        preferred = [key for key in keys if PurePosixPath(key).stem == species]
        selected[species] = preferred[0] if preferred else min(keys)
    return selected


def output_name(species: str) -> str:
    """Return the destination file name for a species."""
    return f"{species.lower().replace(' ', '-')}.webp"


def make_thumbnail(data: bytes) -> Image.Image:
    """Fit the image centred on an opaque paper square without cropping or upscaling."""
    with Image.open(io.BytesIO(data)) as source:
        source.load()
        image = ImageOps.exif_transpose(source).convert("RGBA")

    # Flatten onto opaque paper before resizing: LANCZOS would otherwise blend
    # in the RGB values of fully transparent pixels and leave a dark fringe.
    flattened = Image.new("RGBA", image.size, (*PAPER, 255))
    flattened.alpha_composite(image)
    image = flattened.convert("RGB")

    image.thumbnail((THUMB_SIZE, THUMB_SIZE), Image.Resampling.LANCZOS)

    canvas = Image.new("RGB", (THUMB_SIZE, THUMB_SIZE), PAPER)
    offset = ((THUMB_SIZE - image.width) // 2, (THUMB_SIZE - image.height) // 2)
    canvas.paste(image, offset)

    return canvas.filter(
        ImageFilter.UnsharpMask(radius=1.0, percent=100, threshold=3)
    )


def save_thumbnail(image: Image.Image, path: Path) -> None:
    """Write an opaque WebP atomically so an interrupted run leaves no partial file."""
    temporary = path.with_name(path.name + ".tmp")
    # Lossless keeps the flat paper background exactly at PAPER; lossy shifts it.
    image.save(temporary, "WEBP", lossless=True, method=6)
    temporary.replace(path)


def build_index(
    dst: Path, manifest: dict[str, dict[str, str]], selected: dict[str, str]
) -> list[dict[str, str]]:
    """Describe every species thumbnail currently present in dst."""
    entries: list[dict[str, str]] = []
    for species in sorted(selected):
        filename = output_name(species)
        if not (dst / filename).is_file():
            continue
        info = manifest.get(selected[species], {})
        entries.append(
            {
                "filename": filename,
                "source": info.get("source", ""),
                "url": info.get("url", ""),
                "license": LICENSE,
            }
        )
    return entries


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build Fugleramme Classic thumbnails as WebP."
    )
    parser.add_argument("--dst", required=True, type=Path, help="output directory")
    parser.add_argument("--limit", type=int, help="process at most N species")
    parser.add_argument(
        "--force", action="store_true", help="overwrite existing thumbnails"
    )
    args = parser.parse_args(argv)

    if args.limit is not None and args.limit < 0:
        parser.error("--limit must not be negative")

    try:
        manifest = load_manifest()
        selected = select_variants(manifest)
    except (RuntimeError, json.JSONDecodeError, ValueError) as exc:
        print(f"error: cannot load manifest: {exc}", file=sys.stderr)
        return 2

    args.dst.mkdir(parents=True, exist_ok=True)

    species_list = sorted(selected)
    if args.limit is not None:
        species_list = species_list[: args.limit]

    okay = skipped = failed = 0
    for species in species_list:
        filename = output_name(species)
        target = args.dst / filename
        if target.is_file() and not args.force:
            print(f"skip  {filename} (exists)")
            skipped += 1
            continue

        key = selected[species]
        try:
            url = IMAGE_BASE + urllib.parse.quote(key, safe="/")
            image = make_thumbnail(fetch(url))
            save_thumbnail(image, target)
        except Exception as exc:  # noqa: BLE001 - report and keep going
            print(f"fail  {filename}: {exc}")
            failed += 1
            continue

        print(f"ok    {filename}")
        okay += 1

    index = build_index(args.dst, manifest, selected)
    index_path = args.dst / "index.json"
    # Write atomically: a truncated index disables the provider until the script
    # is re-run, so an interrupted or full-disk run must keep the previous one.
    temporary = index_path.with_name(index_path.name + ".tmp")
    temporary.write_text(
        json.dumps(index, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    temporary.replace(index_path)

    print(f"\nok {okay}, skip {skipped}, fail {failed} — index: {index_path}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
