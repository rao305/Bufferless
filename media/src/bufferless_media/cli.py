"""Command line interface for the packaging pipeline."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from bufferless_media.catalog import find_title, load_catalog
from bufferless_media.packaging import PackagingError, documented_commands, package


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="bufferless-media",
        description="Package Blender open movies as aligned MPEG-DASH encodes.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("list", help="list catalog titles")

    pkg = sub.add_parser("package", help="package one title")
    pkg.add_argument("--title", required=True, help="catalog title id")
    pkg.add_argument("--source", required=True, type=Path, help="source video file")
    pkg.add_argument(
        "--output-dir",
        type=Path,
        default=None,
        help="output directory (default: media/out/<title>)",
    )
    pkg.add_argument(
        "--force", action="store_true", help="replace an existing output directory"
    )

    show = sub.add_parser("commands", help="print the FFmpeg commands for a title")
    show.add_argument("--source", default="source.mov")
    show.add_argument("--output-dir", default="media/out/<title>")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "list":
        for title in load_catalog():
            print(f"{title.id}\t{title.title}\t{title.license}\t{title.source_url}")
        return 0
    if args.command == "commands":
        for cmd in documented_commands(args.source, args.output_dir):
            print(" ".join(cmd))
        return 0

    try:
        title = find_title(args.title)
    except KeyError as exc:
        print(exc.args[0], file=sys.stderr)
        return 2
    out_dir = args.output_dir or Path("media/out") / title.id
    try:
        index = package(args.source, out_dir, title, force=args.force)
    except PackagingError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(f"wrote {index}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
