#!/usr/bin/env python3
"""Build 480 px square WebP thumbnails from the Janky high-resolution PNGs.

The input is a directory of RGBA PNGs named after the scientific name, one per
species (as produced for the Janky field-guide artwork). Each PNG is flattened
onto the same paper background the Fugleramme thumbnails use, scaled to fit a
480 px square without cropping or upscaling, and written to --dst as
<scientific-name>.webp together with an index.json.

Usage:
    python3 scripts/janky-thumbs.py --src DIR --dst DIR
    python3 scripts/janky-thumbs.py --src DIR --dst DIR --limit 5
    python3 scripts/janky-thumbs.py --src DIR --dst DIR --force

Requires Pillow.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from thumb_common import (
    INDEX_FILE,
    OUTPUT_SUFFIX,
    make_thumbnail,
    output_name,
    save_thumbnail,
    write_index,
)

SOURCE_SUFFIX = ".png"
ATTRIBUTION_FIELDS = ("source", "url", "license")


def text_value(value: object) -> str:
    """Return value when it is a string, so a hand-edited index stays parseable."""
    return value if isinstance(value, str) else ""


def read_existing_attribution(dst: Path) -> dict[str, dict[str, str]]:
    """Return the attribution of every entry in an existing index.json, if any.

    Re-running the script to add new thumbnails must not blank the attribution
    an earlier run wrote, so non-empty existing values survive unless the
    matching command line flag overrides them.
    """
    try:
        entries = json.loads((dst / INDEX_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(entries, list):
        return {}
    return {
        entry["filename"]: entry
        for entry in entries
        if isinstance(entry, dict) and isinstance(entry.get("filename"), str)
    }


def build_index(
    dst: Path,
    attribution: dict[str, str],
    existing: dict[str, dict[str, str]],
) -> list[dict[str, str]]:
    """Describe every thumbnail currently present in dst."""
    entries: list[dict[str, str]] = []
    for path in sorted(dst.glob(f"*{OUTPUT_SUFFIX}")):
        previous = existing.get(path.name, {})
        entries.append(
            {
                "filename": path.name,
                **{
                    field: text_value(attribution[field])
                    or text_value(previous.get(field))
                    for field in ATTRIBUTION_FIELDS
                },
            }
        )
    return entries


def find_collisions(sources: list[Path]) -> dict[str, list[str]]:
    """Return the output names that more than one source file would produce."""
    by_name: dict[str, list[str]] = {}
    for source in sources:
        by_name.setdefault(output_name(source.stem), []).append(source.name)
    return {name: files for name, files in by_name.items() if len(files) > 1}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build Janky thumbnails as WebP from high-resolution PNGs."
    )
    parser.add_argument(
        "--src", required=True, type=Path, help="directory with the RGBA PNGs"
    )
    parser.add_argument("--dst", required=True, type=Path, help="output directory")
    parser.add_argument("--limit", type=int, help="process at most N images")
    parser.add_argument(
        "--force", action="store_true", help="overwrite existing thumbnails"
    )
    parser.add_argument(
        "--source",
        default="",
        help="attribution source written to index.json (e.g. the artist name)",
    )
    parser.add_argument(
        "--source-url", default="", help="attribution URL written to index.json"
    )
    parser.add_argument(
        "--license", default="", help="license name written to index.json"
    )
    args = parser.parse_args(argv)

    if args.limit is not None and args.limit < 0:
        parser.error("--limit must not be negative")
    if not args.src.is_dir():
        parser.error(f"source directory does not exist: {args.src}")

    sources = sorted(
        path
        for path in args.src.iterdir()
        if path.is_file() and path.suffix.lower() == SOURCE_SUFFIX
    )
    if not sources:
        print(f"error: no {SOURCE_SUFFIX} files in {args.src}", file=sys.stderr)
        return 2

    # Two source files that normalise to the same target would silently drop one
    # species' artwork (the second is skipped as existing, or overwritten).
    collisions = find_collisions(sources)
    if collisions:
        for name, files in sorted(collisions.items()):
            print(
                f"error: {name} would be written from {', '.join(files)}",
                file=sys.stderr,
            )
        return 2

    args.dst.mkdir(parents=True, exist_ok=True)

    if args.limit is not None:
        sources = sources[: args.limit]

    okay = skipped = failed = 0
    for source in sources:
        filename = output_name(source.stem)
        target = args.dst / filename
        if target.is_file() and not args.force:
            print(f"skip  {filename} (exists)")
            skipped += 1
            continue

        try:
            image = make_thumbnail(source.read_bytes())
            save_thumbnail(image, target)
        except Exception as exc:  # noqa: BLE001 - report and keep going
            print(f"fail  {filename}: {exc}")
            failed += 1
            continue

        print(f"ok    {filename}")
        okay += 1

    index_path = write_index(
        args.dst,
        build_index(
            args.dst,
            {
                "source": args.source,
                "url": args.source_url,
                "license": args.license,
            },
            read_existing_attribution(args.dst),
        ),
    )

    print(f"\nok {okay}, skip {skipped}, fail {failed} — index: {index_path}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
