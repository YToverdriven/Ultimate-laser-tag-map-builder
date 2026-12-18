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


def test_floor_sections_loft_walls_and_spiral_curved_stairs_roundtrip(tmp_path: Path):
    client = _make_client(tmp_path)
    doc = client.get("/api/maps/sample_indoor_arena").json()
    fl2 = next(f for f in doc["buildings"][0]["floors"] if f["id"] == "2F")

    # Add two split-height floor sections on 2F (10 ft and 7 ft like sketch)
    fl2["sections"] = [
        {
            "id": "sec_left",
            "name": "Floor 2 Left",
            "polygon": [
                {"x_m": -6.0, "y_m": -4.0},
                {"x_m": -1.0, "y_m": -4.0},
                {"x_m": -1.0, "y_m": 4.0},
                {"x_m": -6.0, "y_m": 4.0},
            ],
            "elevation_m": 3.048,
            "ceiling_height_m": 3.048,
        },
        {
            "id": "sec_right",
            "name": "Floor 2 Right",
            "polygon": [
                {"x_m": 1.0, "y_m": -4.0},
                {"x_m": 6.0, "y_m": -4.0},
                {"x_m": 6.0, "y_m": 4.0},
                {"x_m": 1.0, "y_m": 4.0},
            ],
            "elevation_m": 2.1336,
            "ceiling_height_m": 2.1336,
        },
    ]
    fl2["walls"].append(
        {
            "id": "wall_loft_edge",
            "start": {"x_m": -1.0, "y_m": -4.0},
            "end": {"x_m": -1.0, "y_m": 4.0},
            "wall_type": "loft_open",
            "blocks_ir": False,
        }
    )
    fl2["doors"].extend(
        [
            {
                "id": "door_double_1",
                "wall_id": "wall_loft_edge",
                "offset_ratio": 0.25,
                "width_m": 1.8288,
                "door_type": "double_door",
                "swing_side": -1,
                "hinge_side": "end",
                "is_exterior": False,
                "is_locked": False,
                "label": "Double Entry",
            },
            {
                "id": "door_garage_ext",
                "wall_id": "wall_loft_edge",
                "offset_ratio": 0.55,
                "width_m": 4.8768,
                "door_type": "garage_door",
                "is_exterior": True,
                "is_locked": False,
                "label": "Main Garage",
            },
            {
                "id": "door_sliding_locked",
                "wall_id": "wall_loft_edge",
                "offset_ratio": 0.85,
                "width_m": 1.8288,
                "door_type": "sliding_door",
                "is_exterior": True,
                "is_locked": True,
                "label": "Locked Patio Slider",
            },
        ]
    )
    fl2["rooms"][0]["ceiling_height_m"] = 4.2672  # 14 ft vaulted room override
    fl2["stairs"].extend(
        [
            {
                "id": "stair_spiral_1",
                "position": {"x_m": 3.0, "y_m": 2.5},
                "width_m": 1.6,
                "length_m": 1.6,
                "stair_type": "spiral",
                "curve_angle_deg": 270,
                "target_floor_id": "1F",
                "label": "Spiral to 1F",
            },
            {
                "id": "stair_curved_1",
                "position": {"x_m": -2.5, "y_m": 0.0},
                "width_m": 1.2,
                "length_m": 3.2,
                "stair_type": "curved",
                "curve_angle_deg": 90,
                "target_floor_id": "1F",
                "label": "Curved to 1F",
            },
        ]
    )

    saved = client.put("/api/maps/sample_indoor_arena", json=doc)
    assert saved.status_code == 200
    exp = client.get("/api/maps/sample_indoor_arena/export-master").json()
    assert exp["master_summary"]["supports_pathfinding_nav"] is True
    nav_nodes = exp["master_summary"]["nav_graph"]["nodes"]
    assert len(nav_nodes) > 0
    # Garage door marked is_exterior=True becomes exterior_entry; locked sliding door is excluded
    node_ids = {n["id"] for n in nav_nodes}
    assert any("door_garage_ext" in nid and n["node_type"] == "exterior_entry" for n in nav_nodes for nid in [n["id"]])
    assert not any("door_sliding_locked" in nid for nid in node_ids)
    fl2_summary = next(f for f in exp["master_summary"]["floors"] if f["floor_id"] == "2F")
    assert fl2_summary["section_count"] == 2
