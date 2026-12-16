"""FastAPI endpoint tests for Map Builder CRUD, presets, OOB evaluation, Master export, and LiDAR."""

from __future__ import annotations

import sys
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from mapbuilder.api import create_app  # noqa: E402


def _make_client(tmp_path: Path) -> TestClient:
    app = create_app(maps_dir=tmp_path, seed_samples=True)
    return TestClient(app)


def test_health_and_seeded_samples(tmp_path: Path):
    client = _make_client(tmp_path)
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"

    maps = client.get("/api/maps").json()
    ids = {m["id"] for m in maps}
    assert "sample_neighborhood_hybrid" in ids
    assert "sample_indoor_arena" in ids


def test_create_update_export_import_delete_map(tmp_path: Path):
    client = _make_client(tmp_path)

    created = client.post(
        "/api/maps",
        json={"name": "Oak Street Block", "map_kind": "hybrid", "display_unit": "ft"},
    )
    assert created.status_code == 201
    doc = created.json()
    map_id = doc["id"]
    assert doc["map_kind"] == "hybrid"
    assert len(doc["presets"]) == 0
    assert doc["active_preset_id"] is None
    assert doc["metadata"].get("has_been_saved") is False

    # Add a building with GPS footprint and save
    doc["buildings"].append(
        {
            "id": "bldg_test",
            "name": "Test House",
            "footprint_gps": [
                {"lat": 30.2673, "lng": -97.7432},
                {"lat": 30.2673, "lng": -97.7430},
                {"lat": 30.2671, "lng": -97.7430},
                {"lat": 30.2671, "lng": -97.7432},
            ],
            "has_interior": True,
            "default_policy": "allowed",
            "floors": [{"id": "1F", "name": "1st Floor", "level_index": 0}],
        }
    )
    saved = client.put(f"/api/maps/{map_id}", json=doc)
    assert saved.status_code == 200
    saved_doc = saved.json()
    # Backend auto-computes local frame & origin from GPS footprint
    assert saved_doc["buildings"][0]["origin_gps"] is not None
    assert len(saved_doc["buildings"][0]["footprint_local"]) == 4

    # Export Master bundle
    exp = client.get(f"/api/maps/{map_id}/export-master")
    assert exp.status_code == 200
    bundle = exp.json()
    assert bundle["export_format"] == "ultimate_laser_tag_map_v1"
    assert bundle["master_summary"]["is_outdoor"] is True
    assert bundle["master_summary"]["supports_indoor_outdoor_audio"] is True
    assert bundle["master_summary"]["supports_dynamic_oob"] is True

    # Import Master bundle back into library
    imp = client.post("/api/maps/import", json=bundle)
    assert imp.status_code == 201
    assert imp.json()["id"] != map_id
    assert "(Imported)" in imp.json()["name"]

    # Delete original
    deleted = client.delete(f"/api/maps/{map_id}")
    assert deleted.status_code == 200
    assert client.get(f"/api/maps/{map_id}").status_code == 404


def test_lidar_import_endpoint_and_location_eval(tmp_path: Path):
    client = _make_client(tmp_path)

    # Import a LiDAR scan onto the indoor arena 1F
    res = client.post(
        "/api/maps/sample_indoor_arena/buildings/bldg_indoor_main/floors/1F/import-lidar",
        json={
            "scanner_app": "unit_test_lidar",
            "unit": "ft",
            "snap_endpoints_m": 0.15,
            "snap_orthogonal_deg": 5.0,
            "walls": [
                {
                    "start": {"x_m": -10, "y_m": -5},
                    "end": {"x_m": 10, "y_m": -5},
                    "wall_type": "interior",
                    "confidence": 0.91,
                }
            ],
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["imported_count"] == 1
    assert body["walls"][0]["source"] == "lidar_scan"
    # 20 ft wall converted to ~6.096 m
    w = body["walls"][0]
    assert abs((w["end"]["x_m"] - w["start"]["x_m"]) - 6.096) < 0.05

    # Evaluate live location on hybrid sample
    eval_res = client.post(
        "/api/maps/sample_neighborhood_hybrid/evaluate-location",
        json={"preset_id": "preset_full_block", "lat": 30.30756, "lng": -97.75177},
    )
    assert eval_res.status_code == 200
    data = eval_res.json()
    assert data["in_bounds"] is False
    assert data["building_id"] == "bldg_neighbor_house"
    assert data["environment"] == "indoor"


def test_serves_frontend_index(tmp_path: Path):
    client = _make_client(tmp_path)
    r = client.get("/")
    assert r.status_code == 200
    assert "Ultimate Laser Tag" in r.text
