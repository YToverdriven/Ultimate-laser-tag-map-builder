"""FastAPI application for Ultimate Laser Tag Map Builder."""

from __future__ import annotations

import json
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .geometry import (
    build_navigation_graph,
    compute_building_frame,
    compute_map_gps_bounds,
    evaluate_location,
    process_lidar_import,
)
from .schema import (
    SCHEMA_VERSION,
    Building,
    CreateMapRequest,
    FloorPlan,
    GeoReference,
    LatLng,
    LidarImportResponse,
    LidarWireframeImport,
    LocationEvaluationResult,
    LocationQuery,
    MapDocument,
    MapPreset,
    MapSummary,
    MasterExportBundle,
    new_id,
)
from .storage import MapStorage, sanitize_map_id

WEB_DIR = Path(__file__).resolve().parent / "web"
DEFAULT_MAPS_DIR = Path(__file__).resolve().parents[2] / "maps"


def _normalize_document(doc: MapDocument) -> MapDocument:
    """Keep derived building local footprints & GPS bounds consistent before saving."""
    for bldg in doc.buildings:
        if bldg.footprint_gps:
            if bldg.origin_gps is None or not bldg.footprint_local:
                origin, rot, local_pts = compute_building_frame(
                    bldg.footprint_gps,
                    rotation_override_deg=bldg.rotation_deg
                    if bldg.origin_gps is not None
                    else None,
                )
                bldg.origin_gps = origin
                bldg.rotation_deg = rot
                bldg.footprint_local = local_pts
    if doc.geo is not None:
        computed_bounds = compute_map_gps_bounds(doc)
        if computed_bounds is not None:
            doc.geo.bounds = computed_bounds
    return doc


def _build_master_summary(doc: MapDocument) -> dict[str, Any]:
    """Generate Master-friendly metadata matching Ultimate-laser-tag-software conventions."""
    bounds = compute_map_gps_bounds(doc)
    floors_index: list[dict[str, Any]] = []
    zones_index: list[dict[str, Any]] = []

    for z in doc.zones:
        zones_index.append(
            {
                "zone_id": z.zone_id,
                "name": z.name,
                "zone_kind": z.zone_kind,
                "environment": z.environment,
                "audio_profile": z.audio_profile,
                "building_id": z.building_id,
                "floor_id": z.floor_id,
            }
        )

    for b in doc.buildings:
        for fl in b.floors:
            floors_index.append(
                {
                    "building_id": b.id,
                    "building_name": b.name,
                    "floor_id": fl.id,
                    "floor_name": fl.name,
                    "level_index": fl.level_index,
                    "elevation_m": fl.elevation_m,
                    "ceiling_height_m": fl.ceiling_height_m,
                    "section_count": len(fl.sections),
                    "wall_count": len(fl.walls),
                    "door_count": len(fl.doors),
                    "stair_count": len(fl.stairs),
                    "room_count": len(fl.rooms),
                }
            )
            for r in fl.rooms:
                zones_index.append(
                    {
                        "zone_id": r.zone_id,
                        "name": r.name,
                        "zone_kind": "room",
                        "environment": r.environment,
                        "audio_profile": r.audio_profile,
                        "building_id": b.id,
                        "floor_id": fl.id,
                        "allowed_by_default": r.allowed_by_default,
                    }
                )

    return {
        "map_id": doc.id,
        "map_name": doc.name,
        "map_kind": doc.map_kind,
        "is_outdoor": doc.map_kind == "hybrid",
        "has_indoor_areas": any(b.has_interior or b.floors for b in doc.buildings),
        "gps_bounds": bounds.model_dump() if bounds else None,
        "default_environment": doc.default_environment,
        "supports_indoor_outdoor_audio": True,
        "supports_dynamic_oob": True,
        "supports_pathfinding_nav": True,
        "building_count": len(doc.buildings),
        "floor_count": len(floors_index),
        "zone_count": len(zones_index),
        "preset_count": len(doc.presets),
        "nav_graph": build_navigation_graph(doc),
        "presets": [
            {
                "id": p.id,
                "name": p.name,
                "min_players": p.min_players,
                "max_players": p.max_players,
                "dynamic_oob_count": len(p.dynamic_oob_zones),
                "oob_warning_buffer_m": p.oob_warning_buffer_m,
            }
            for p in doc.presets
        ],
        "floors": floors_index,
        "zones": zones_index,
    }


def create_app(maps_dir: Path | None = None, seed_samples: bool = True) -> FastAPI:
    storage = MapStorage(maps_dir or DEFAULT_MAPS_DIR, seed_samples=seed_samples)
    app = FastAPI(
        title="Ultimate Laser Tag Map Builder",
        version=SCHEMA_VERSION,
        description="Hybrid GPS/Satellite + Multi-Level Indoor Floor Plan Builder",
    )

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "schema_version": SCHEMA_VERSION,
            "maps_dir": str(storage.maps_dir),
        }

    @app.get("/api/maps", response_model=list[MapSummary])
    def list_maps() -> list[MapSummary]:
        return storage.list_maps()

    @app.post("/api/maps", response_model=MapDocument, status_code=201)
    def create_map(req: CreateMapRequest) -> MapDocument:
        map_id = new_id("map")

        if req.map_kind == "indoor_only":
            main_bldg = Building(
                id=new_id("bldg"),
                name=req.name,
                has_interior=True,
                default_policy="allowed",
                color="#38bdf8",
                floors=[
                    FloorPlan(
                        id="1F",
                        name="1st Floor",
                        level_index=0,
                        elevation_m=0.0,
                        default_environment="indoor",
                    )
                ],
            )
            doc = MapDocument(
                id=map_id,
                name=req.name,
                description=req.description,
                map_kind="indoor_only",
                display_unit=req.display_unit,
                default_environment="indoor",
                geo=None,
                buildings=[main_bldg],
                presets=[],
                active_preset_id=None,
                metadata={"has_been_saved": False},
            )
        else:
            geo = GeoReference(
                center=req.center or LatLng(lat=39.8283, lng=-98.5795),
                default_zoom=19 if req.center else 5,
            )
            doc = MapDocument(
                id=map_id,
                name=req.name,
                description=req.description,
                map_kind="hybrid",
                display_unit=req.display_unit,
                default_environment="outdoor",
                geo=geo,
                presets=[],
                active_preset_id=None,
                metadata={"has_been_saved": False},
            )

        return storage.save_map(_normalize_document(doc))

    @app.get("/api/maps/{map_id}", response_model=MapDocument)
    def get_map(map_id: str) -> MapDocument:
        try:
            doc = storage.load_map(map_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not doc:
            raise HTTPException(status_code=404, detail="Map not found")
        return doc

    @app.put("/api/maps/{map_id}", response_model=MapDocument)
    def update_map(map_id: str, doc: MapDocument) -> MapDocument:
        try:
            doc.id = sanitize_map_id(map_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return storage.save_map(_normalize_document(doc))

    @app.delete("/api/maps/{map_id}")
    def delete_map(map_id: str) -> dict[str, Any]:
        try:
            deleted = storage.delete_map(map_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not deleted:
            raise HTTPException(status_code=404, detail="Map not found")
        return {"deleted": True, "id": map_id}

    @app.post("/api/maps/import", response_model=MapDocument, status_code=201)
    def import_map(payload: dict[str, Any]) -> MapDocument:
        """Import either a raw MapDocument JSON or a MasterExportBundle JSON."""
        raw_map = payload.get("map") if isinstance(payload, dict) and "map" in payload else payload
        try:
            doc = MapDocument.model_validate(raw_map)
        except Exception as exc:
            raise HTTPException(status_code=422, detail=f"Invalid map JSON: {exc}") from exc

        doc.metadata["has_been_saved"] = True
        # Avoid overwriting an existing map with the exact same ID unless intended;
        # generate a fresh ID if colliding with a sample or existing file.
        if storage.load_map(doc.id) is not None:
            doc.id = new_id("map")
            if not doc.name.endswith("(Imported)"):
                doc.name = f"{doc.name} (Imported)"
        return storage.save_map(_normalize_document(doc))

    @app.get("/api/maps/{map_id}/export-master", response_model=MasterExportBundle)
    def export_master_bundle(map_id: str) -> JSONResponse:
        doc = storage.load_map(map_id)
        if not doc:
            raise HTTPException(status_code=404, detail="Map not found")
        doc = _normalize_document(doc)
        bundle = MasterExportBundle(
            master_summary=_build_master_summary(doc),
            map=doc,
        )
        headers = {
            "Content-Disposition": f'attachment; filename="{doc.id}.ltmap.json"'
        }
        return JSONResponse(content=bundle.model_dump(mode="json"), headers=headers)

    @app.post(
        "/api/maps/{map_id}/evaluate-location",
        response_model=LocationEvaluationResult,
    )
    def evaluate_map_location(
        map_id: str, query: LocationQuery
    ) -> LocationEvaluationResult:
        doc = storage.load_map(map_id)
        if not doc:
            raise HTTPException(status_code=404, detail="Map not found")
        return evaluate_location(doc, query)

    @app.post(
        "/api/maps/{map_id}/buildings/{building_id}/floors/{floor_id}/import-lidar",
        response_model=LidarImportResponse,
    )
    def import_lidar_wireframe(
        map_id: str,
        building_id: str,
        floor_id: str,
        payload: LidarWireframeImport,
    ) -> LidarImportResponse:
        """Convert a smartphone LiDAR wireframe wall scan into standard editable floor walls."""
        doc = storage.load_map(map_id)
        if not doc:
            raise HTTPException(status_code=404, detail="Map not found")

        bldg = next((b for b in doc.buildings if b.id == building_id), None)
        if not bldg:
            raise HTTPException(status_code=404, detail="Building not found")

        floor = next((f for f in bldg.floors if f.id == floor_id), None)
        if not floor:
            raise HTTPException(status_code=404, detail="Floor not found")

        scanned_walls = process_lidar_import(payload)
        if payload.replace_existing_lidar_walls:
            floor.walls = [w for w in floor.walls if w.source != "lidar_scan"]
        floor.walls.extend(scanned_walls)
        bldg.has_interior = True

        saved = storage.save_map(_normalize_document(doc))
        return LidarImportResponse(
            imported_count=len(scanned_walls),
            walls=scanned_walls,
            map_document=saved,
        )

    @app.get("/api/geocode")
    def geocode_address(q: str = Query(..., min_length=2, max_length=200)) -> list[dict[str, Any]]:
        """Free OpenStreetMap Nominatim address/place lookup (no API key required)."""
        url = (
            "https://nominatim.openstreetmap.org/search?"
            + urllib.parse.urlencode({"q": q, "format": "json", "limit": 5})
        )
        req = urllib.request.Request(
            url,
            headers={"User-Agent": "UltimateLaserTagMapBuilder/1.0 (local-tool)"},
        )
        try:
            with urllib.request.urlopen(req, timeout=8) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            raise HTTPException(
                status_code=503,
                detail=f"Address lookup unavailable (offline or Nominatim unreachable): {exc}",
            ) from exc

        results: list[dict[str, Any]] = []
        for item in data:
            try:
                results.append(
                    {
                        "display_name": item.get("display_name", ""),
                        "lat": float(item["lat"]),
                        "lng": float(item["lon"]),
                    }
                )
            except (KeyError, ValueError):
                continue
        return results

    if WEB_DIR.exists():
        app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")

        @app.get("/")
        def index() -> FileResponse:
            return FileResponse(WEB_DIR / "index.html")

    return app


app = create_app()
