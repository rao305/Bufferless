"""Catalog of approved titles and their attribution."""

from __future__ import annotations

import json
from dataclasses import dataclass
from importlib import resources
from typing import Any


@dataclass(frozen=True)
class Title:
    id: str
    title: str
    year: int
    copyright: str
    attribution: str
    license: str
    license_url: str
    source_page: str
    source_url: str
    source_file: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "year": self.year,
            "copyright": self.copyright,
            "attribution": self.attribution,
            "license": self.license,
            "license_url": self.license_url,
            "source_page": self.source_page,
            "source_url": self.source_url,
        }


def load_catalog() -> list[Title]:
    text = (
        resources.files("bufferless_media")
        .joinpath("catalog.json")
        .read_text(encoding="utf-8")
    )
    data = json.loads(text)
    return [Title(**item) for item in data["titles"]]


def find_title(title_id: str) -> Title:
    for title in load_catalog():
        if title.id == title_id:
            return title
    known = ", ".join(t.id for t in load_catalog())
    raise KeyError(f"unknown title '{title_id}'; known titles: {known}")
