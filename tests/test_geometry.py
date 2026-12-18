"""Unit tests for GPS <-> local projection, OOB evaluation, audio profiles, and LiDAR processing."""

from __future__ import annotations

import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from mapbuilder.geometry import (  # noqa: E402
    build_navigation_graph,
    compute_building_frame,
    evaluate_location,
    gps_to_local,
    local_to_gps,
    process_lidar_import,
)
from mapbuilder.sample_maps import (  # noqa: E402
    build_sample_indoor_map,
    build_sample_neighborhood_map,
)
from mapbuilder.schema import (  # noqa: E402
    LatLng,
    LidarScannedWall,
    LidarWireframeImport,
    LocationQuery,
    Point2D,
)


def test_gps_local_roundtrip_with_rotation():
    origin = LatLng(lat=30.3075, lng=-97.7520)
    pt = LatLng(lat=30.30762, lng=-97.75185)
    local = gps_to_local(pt, origin, rotation_deg=33.5)
    back = local_to_gps(local, origin, rotation_deg=33.5)
    assert math.isclose(back.lat, pt.lat, abs_tol=1e-6)
    assert math.isclose(back.lng, pt.lng, abs_tol=1e-6)


def test_compute_building_frame_aligns_longest_edge():
    # Slightly tilted rectangular footprint
    origin = LatLng(lat=30.3075, lng=-97.7520)
    angle = 25.0
    corners_local = [
        Point2D(x_m=-6.0, y_m=-3.0),
        Point2D(x_m=6.0, y_m=-3.0),
        Point2D(x_m=6.0, y_m=3.0),
        Point2D(x_m=-6.0, y_m=3.0),
    ]
    footprint_gps = [local_to_gps(p, origin, rotation_deg=angle) for p in corners_local]
    _, computed_rot, aligned_local = compute_building_frame(footprint_gps)
    assert abs(computed_rot - angle) < 0.2
    # Longest edge should now be essentially horizontal (y values match on top/bottom)
    assert abs(aligned_local[0].y_m - aligned_local[1].y_m) < 0.05


def test_neighborhood_outdoor_vs_neighbor_house_vs_host_rooms():
    doc = build_sample_neighborhood_map()

    # 1. Yard between houses -> IN BOUNDS + OUTDOOR audio
    yard_res = evaluate_location(
        doc,
        LocationQuery(preset_id="preset_full_block", lat=30.30755, lng=-97.75197),
    )
    assert yard_res.in_bounds is True
    assert yard_res.environment == "outdoor"
    assert yard_res.audio_profile == "outdoor_open"
    assert yard_res.recommended_ir_power_mode == "outdoor"

    # 2. Inside Neighbor's House (no interior plan, exterior_only) -> OUT OF BOUNDS
    neighbor_res = evaluate_location(
        doc,
        LocationQuery(preset_id="preset_full_block", lat=30.30756, lng=-97.75177),
    )
    assert neighbor_res.in_bounds is False
    assert neighbor_res.building_id == "bldg_neighbor_house"
    assert any("exterior" in r.lower() or "yard" in r.lower() for r in neighbor_res.oob_reasons)

    # 3. Inside Host House 1F -> IN BOUNDS + INDOOR audio + room resolved
    host_1f = evaluate_location(
        doc,
        LocationQuery(
            preset_id="preset_full_block",
            building_id="bldg_host_house",
            floor_id="1F",
            x_m=-2.0,
            y_m=-2.0,
        ),
    )
    assert host_1f.in_bounds is True
    assert host_1f.environment == "indoor"
    assert host_1f.zone_id == "host_living_room"
    assert host_1f.recommended_ir_power_mode == "indoor"

    # 4. Inside Host House 2F Master Bedroom -> OUT OF BOUNDS (blocked room)
    master_bed = evaluate_location(
        doc,
        LocationQuery(
            preset_id="preset_full_block",
            building_id="bldg_host_house",
            floor_id="2F",
            x_m=-2.0,
            y_m=0.0,
        ),
    )
    assert master_bed.in_bounds is False
    assert master_bed.zone_id == "host_master_bedroom"

    # 5. Inside Host House 2F Game Loft -> allowed in Full Block, blocked in Host Yard + 1F preset
    loft_full = evaluate_location(
        doc,
        LocationQuery(
            preset_id="preset_full_block",
            building_id="bldg_host_house",
            floor_id="2F",
            x_m=3.0,
            y_m=0.0,
        ),
    )
    assert loft_full.in_bounds is True
    assert loft_full.zone_id == "host_game_loft"

    loft_small = evaluate_location(
        doc,
        LocationQuery(
            preset_id="preset_host_only",
            building_id="bldg_host_house",
            floor_id="2F",
            x_m=3.0,
            y_m=0.0,
        ),
    )
    assert loft_small.in_bounds is False
    assert any("2nd Floor" in r for r in loft_small.oob_reasons)

    # 6. Inside preset dynamic OOB (Neighbor's Vegetable Garden) -> OUT OF BOUNDS with custom alert
    garden_res = evaluate_location(
        doc,
        LocationQuery(preset_id="preset_full_block", lat=30.30773, lng=-97.75176),
    )
    assert garden_res.in_bounds is False
    assert "vegetable garden" in (garden_res.alert_message or "").lower()


def test_indoor_only_multilevel_preset_blocking():
    doc = build_sample_indoor_map()
    res_2f_full = evaluate_location(
        doc,
        LocationQuery(preset_id="preset_arena_full", floor_id="2F", x_m=0.0, y_m=0.0),
    )
    assert res_2f_full.in_bounds is True
    assert res_2f_full.environment == "indoor"
    assert res_2f_full.zone_id == "mezzanine"

    res_2f_1f_only = evaluate_location(
        doc,
        LocationQuery(preset_id="preset_arena_1f", floor_id="2F", x_m=0.0, y_m=0.0),
    )
    assert res_2f_1f_only.in_bounds is False


def test_lidar_import_squares_and_snaps_corners():
    payload = LidarWireframeImport(
        unit="m",
        snap_endpoints_m=0.20,
        snap_orthogonal_deg=6.0,
        walls=[
            LidarScannedWall(
                start=Point2D(x_m=0.0, y_m=0.0),
                end=Point2D(x_m=4.0, y_m=0.12),  # ~1.7 deg off horizontal
                wall_type="exterior",
                confidence=0.92,
            ),
            LidarScannedWall(
                start=Point2D(x_m=4.05, y_m=0.08),  # 5-8 cm gap from wall 1 end
                end=Point2D(x_m=4.02, y_m=3.0),
                wall_type="exterior",
                confidence=0.90,
            ),
        ],
    )
    walls = process_lidar_import(payload)
    assert len(walls) == 2
    assert all(w.source == "lidar_scan" for w in walls)
    # Corners should have snapped to identical coordinates
    assert walls[0].end.x_m == walls[1].start.x_m
    assert walls[0].end.y_m == walls[1].start.y_m
    # Wall 1 should be horizontal after orthogonal snap + corner join
    assert abs(walls[0].start.y_m - walls[0].end.y_m) < 0.05


def test_navigation_graph_links_rooms_doors_and_multi_floor_stairs():
    doc = build_sample_neighborhood_map()
    nav = build_navigation_graph(doc)
    node_types = {n["node_type"] for n in nav["nodes"]}
    edge_types = {e["edge_type"] for e in nav["edges"]}
    assert "room_center" in node_types
    assert "exterior_entry" in node_types
    assert "stair" in node_types
    assert "door" in edge_types
    assert "stair" in edge_types
