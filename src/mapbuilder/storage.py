"""Local filesystem JSON storage for Ultimate Laser Tag Map Builder."""

from __future__ import annotations

import json
import re
from pathlib import Path

from .sample_maps import build_sample_indoor_map, build_sample_neighborhood_map
from .schema import MapDocument, MapSummary, utc_now_iso

SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")


def sanitize_map_id(map_id: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", map_id.strip()).strip("_")
    if not cleaned:
        raise ValueError("Map ID must contain alphanumeric characters")
    return cleaned[:80]


class MapStorage:
    """Manages .ltmap.json files inside a local maps directory."""

    def __init__(self, maps_dir: Path, seed_samples: bool = True) -> None:
        self.maps_dir = Path(maps_dir)
        self.maps_dir.mkdir(parents=True, exist_ok=True)
        if seed_samples and not any(self.maps_dir.glob("*.ltmap.json")):
            self.save_map(build_sample_indoor_map())
            self.save_map(build_sample_neighborhood_map())

    def _path_for(self, map_id: str) -> Path:
        if not SAFE_ID_RE.match(map_id):
            raise ValueError(f"Invalid map_id: {map_id!r}")
        return self.maps_dir / f"{map_id}.ltmap.json"

    def list_maps(self) -> list[MapSummary]:
        summaries: list[MapSummary] = []
        for path in sorted(self.maps_dir.glob("*.ltmap.json")):
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                doc = MapDocument.model_validate(raw)
                summaries.append(
                    MapSummary(
                        id=doc.id,
                        name=doc.name,
                        description=doc.description,
                        map_kind=doc.map_kind,
                        display_unit=doc.display_unit,
                        building_count=len(doc.buildings),
                        preset_count=len(doc.presets),
                        updated_at=doc.updated_at,
                    )
                )
            except Exception:
                continue
        summaries.sort(key=lambda s: s.updated_at, reverse=True)
        return summaries

    def load_map(self, map_id: str) -> MapDocument | None:
        path = self._path_for(map_id)
        if not path.exists():
            return None
        raw = json.loads(path.read_text(encoding="utf-8"))
        return MapDocument.model_validate(raw)

    def save_map(self, doc: MapDocument) -> MapDocument:
        doc.id = sanitize_map_id(doc.id)
        doc.updated_at = utc_now_iso()
        path = self._path_for(doc.id)
        tmp_path = path.with_suffix(".ltmap.json.tmp")
        tmp_path.write_text(
            json.dumps(doc.model_dump(mode="json"), indent=2),
            encoding="utf-8",
        )
        tmp_path.replace(path)
        return doc

    def delete_map(self, map_id: str) -> bool:
        path = self._path_for(map_id)
        if not path.exists():
            return False
        path.unlink()
        return True
