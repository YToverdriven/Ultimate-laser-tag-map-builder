"""Built-in starter maps demonstrating hybrid neighborhood and indoor-only workflows."""

from __future__ import annotations

from .geometry import compute_building_frame, generate_footprint_walls
from .schema import (
    Building,
    DoorOpening,
    FloorPlan,
    GeoReference,
    GeoZone,
    LatLng,
    MapDocument,
    MapPreset,
    Point2D,
    RoomZone,
    StairConnector,
    WallSegment,
)


def build_sample_neighborhood_map() -> MapDocument:
    """Create a realistic suburban hybrid map with:
    - Playable outdoor neighborhood boundary
    - Main Host House (2 floors, editable walls, doors, stairs, rooms)
    - Neighbor's House (lassoed footprint, NO interior plan, yard allowed / interior OOB)
    - Outdoor pavilion/deck zone & dynamic OOB garden/street zones
    - Two presets (Small Group vs Full Block)
    """
    center = LatLng(lat=30.30750, lng=-97.75200)

    # Playable yard & neighborhood outer polygon
    outer_area = GeoZone(
        id="gzone_play_main",
        zone_id="neighborhood_yard",
        name="Neighborhood Playable Area",
        zone_kind="playable_area",
        environment="outdoor",
        audio_profile="outdoor_open",
        color="#22c55e",
        polygon_gps=[
            LatLng(lat=30.30782, lng=-97.75248),
            LatLng(lat=30.30782, lng=-97.75152),
            LatLng(lat=30.30718, lng=-97.75152),
            LatLng(lat=30.30718, lng=-97.75248),
        ],
    )

    # Global OOB zone: Busy street strip along south edge
    street_oob = GeoZone(
        id="gzone_street_oob",
        zone_id="south_street_oob",
        name="Street (No Crossing)",
        zone_kind="out_of_bounds",
        environment="outdoor",
        audio_profile="outdoor_open",
        color="#ef4444",
        alert_message="Out of bounds! Stay off the street.",
        polygon_gps=[
            LatLng(lat=30.30725, lng=-97.75248),
            LatLng(lat=30.30725, lng=-97.75152),
            LatLng(lat=30.30718, lng=-97.75152),
            LatLng(lat=30.30718, lng=-97.75248),
        ],
    )

    # Host house (with 2-level interior)
    host_footprint = [
        LatLng(lat=30.30764, lng=-97.75226),
        LatLng(lat=30.30764, lng=-97.75206),
        LatLng(lat=30.30749, lng=-97.75206),
        LatLng(lat=30.30749, lng=-97.75226),
    ]
    host_origin, host_rot, host_local = compute_building_frame(host_footprint)
    ext_walls_1f = generate_footprint_walls(host_local)

    # Derive bounding box of host_local for clean interior partition walls
    xs = [p.x_m for p in host_local]
    ys = [p.y_m for p in host_local]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    mid_x = round((min_x + max_x) / 2.0, 2)
    mid_y = round((min_y + max_y) / 2.0, 2)

    div_wall_v = WallSegment(
        id="wall_host_1f_div_v",
        start=Point2D(x_m=mid_x, y_m=min_y),
        end=Point2D(x_m=mid_x, y_m=max_y),
        thickness_m=0.15,
        wall_type="interior",
        source="manual",
    )
    div_wall_h = WallSegment(
        id="wall_host_1f_div_h",
        start=Point2D(x_m=min_x, y_m=mid_y),
        end=Point2D(x_m=mid_x, y_m=mid_y),
        thickness_m=0.15,
        wall_type="interior",
        source="manual",
    )

    front_ext_wall_id = ext_walls_1f[2].id if len(ext_walls_1f) > 2 else ext_walls_1f[0].id
    back_ext_wall_id = ext_walls_1f[0].id

    floor_1f = FloorPlan(
        id="1F",
        name="1st Floor",
        level_index=0,
        elevation_m=0.0,
        walls=[*ext_walls_1f, div_wall_v, div_wall_h],
        doors=[
            DoorOpening(
                id="door_front",
                wall_id=front_ext_wall_id,
                offset_ratio=0.5,
                width_m=1.0,
                door_type="exterior_entry",
                label="Front Door",
            ),
            DoorOpening(
                id="door_back",
                wall_id=back_ext_wall_id,
                offset_ratio=0.65,
                width_m=1.0,
                door_type="exterior_entry",
                label="Back Patio Door",
            ),
            DoorOpening(
                id="door_hall",
                wall_id=div_wall_v.id,
                offset_ratio=0.35,
                width_m=0.9144,
                door_type="interior",
                label="Living-Kitchen Door",
            ),
        ],
        stairs=[
            StairConnector(
                id="stair_main_1f",
                position=Point2D(x_m=round(mid_x + 1.8, 2), y_m=round(mid_y, 2)),
                width_m=1.1,
                length_m=2.8,
                rotation_deg=0.0,
                stair_type="stairs",
                target_floor_id="2F",
                label="Main Stairs Up",
            )
        ],
        rooms=[
            RoomZone(
                id="room_living",
                zone_id="host_living_room",
                name="Living Room",
                polygon=[
                    Point2D(x_m=min_x, y_m=min_y),
                    Point2D(x_m=mid_x, y_m=min_y),
                    Point2D(x_m=mid_x, y_m=mid_y),
                    Point2D(x_m=min_x, y_m=mid_y),
                ],
                environment="indoor",
                audio_profile="indoor_room",
                allowed_by_default=True,
                color="#38bdf8",
            ),
            RoomZone(
                id="room_kitchen",
                zone_id="host_kitchen",
                name="Kitchen",
                polygon=[
                    Point2D(x_m=min_x, y_m=mid_y),
                    Point2D(x_m=mid_x, y_m=mid_y),
                    Point2D(x_m=mid_x, y_m=max_y),
                    Point2D(x_m=min_x, y_m=max_y),
                ],
                environment="indoor",
                audio_profile="indoor_room",
                allowed_by_default=True,
                color="#a78bfa",
            ),
            RoomZone(
                id="room_garage",
                zone_id="host_garage",
                name="Garage / Den",
                polygon=[
                    Point2D(x_m=mid_x, y_m=min_y),
                    Point2D(x_m=max_x, y_m=min_y),
                    Point2D(x_m=max_x, y_m=max_y),
                    Point2D(x_m=mid_x, y_m=max_y),
                ],
                environment="indoor",
                audio_profile="indoor_large",
                allowed_by_default=True,
                color="#f59e0b",
            ),
        ],
    )

    ext_walls_2f = generate_footprint_walls(host_local)
    div_wall_2f = WallSegment(
        id="wall_host_2f_div",
        start=Point2D(x_m=mid_x, y_m=min_y),
        end=Point2D(x_m=mid_x, y_m=max_y),
        thickness_m=0.15,
        wall_type="interior",
        source="manual",
    )
    floor_2f = FloorPlan(
        id="2F",
        name="2nd Floor",
        level_index=1,
        elevation_m=3.0,
        walls=[*ext_walls_2f, div_wall_2f],
        doors=[
            DoorOpening(
                id="door_2f_hall",
                wall_id=div_wall_2f.id,
                offset_ratio=0.5,
                width_m=0.9144,
                door_type="interior",
                label="Upstairs Hall Door",
            )
        ],
        stairs=[
            StairConnector(
                id="stair_main_2f",
                position=Point2D(x_m=round(mid_x + 1.8, 2), y_m=round(mid_y, 2)),
                width_m=1.1,
                length_m=2.8,
                rotation_deg=0.0,
                stair_type="stairs",
                target_floor_id="1F",
                label="Main Stairs Down",
            )
        ],
        rooms=[
            RoomZone(
                id="room_master_bed",
                zone_id="host_master_bedroom",
                name="Master Bedroom (Keep Off-Limits)",
                polygon=[
                    Point2D(x_m=min_x, y_m=min_y),
                    Point2D(x_m=mid_x, y_m=min_y),
                    Point2D(x_m=mid_x, y_m=max_y),
                    Point2D(x_m=min_x, y_m=max_y),
                ],
                environment="indoor",
                audio_profile="indoor_room",
                allowed_by_default=False,
                color="#fb7185",
            ),
            RoomZone(
                id="room_game_loft",
                zone_id="host_game_loft",
                name="Upstairs Game Loft",
                polygon=[
                    Point2D(x_m=mid_x, y_m=min_y),
                    Point2D(x_m=max_x, y_m=min_y),
                    Point2D(x_m=max_x, y_m=max_y),
                    Point2D(x_m=mid_x, y_m=max_y),
                ],
                environment="indoor",
                audio_profile="indoor_room",
                allowed_by_default=True,
                color="#34d399",
            ),
        ],
    )

    host_house = Building(
        id="bldg_host_house",
        name="Host House (Interior Mapped)",
        footprint_gps=host_footprint,
        footprint_local=host_local,
        origin_gps=host_origin,
        rotation_deg=host_rot,
        has_interior=True,
        default_policy="allowed",
        color="#38bdf8",
        notes="2-floor interior mapped. Master bedroom restricted by default.",
        floors=[floor_1f, floor_2f],
    )

    # Neighbor's house (NO interior floor plan; yard is playable, inside is OOB)
    neighbor_footprint = [
        LatLng(lat=30.30764, lng=-97.75188),
        LatLng(lat=30.30764, lng=-97.75166),
        LatLng(lat=30.30748, lng=-97.75166),
        LatLng(lat=30.30748, lng=-97.75188),
    ]
    nb_origin, nb_rot, nb_local = compute_building_frame(neighbor_footprint)
    neighbor_house = Building(
        id="bldg_neighbor_house",
        name="Neighbor's House (Yard Only)",
        footprint_gps=neighbor_footprint,
        footprint_local=nb_local,
        origin_gps=nb_origin,
        rotation_deg=nb_rot,
        has_interior=False,
        default_policy="exterior_only",
        color="#f59e0b",
        notes="Neighbor lets us play around their yard, but inside the house is off-limits.",
        floors=[],
    )

    # Preset 1: Full Block (yards + Host House 1F/2F except Master Bedroom)
    preset_full = MapPreset(
        id="preset_full_block",
        name="Full Block (8–16 Players)",
        description="Both yards + Host House (Master Bedroom closed). Neighbor house interior OOB.",
        min_players=8,
        max_players=16,
        building_policies={
            "bldg_host_house": "allowed",
            "bldg_neighbor_house": "exterior_only",
        },
        blocked_floor_keys=[],
        blocked_room_keys=["bldg_host_house:2F:room_master_bed"],
        dynamic_oob_zones=[
            GeoZone(
                id="gzone_garden_oob",
                zone_id="neighbor_garden",
                name="Neighbor's Vegetable Garden",
                zone_kind="out_of_bounds",
                environment="outdoor",
                audio_profile="outdoor_open",
                color="#f97316",
                alert_message="Out of bounds! Keep out of the vegetable garden.",
                polygon_gps=[
                    LatLng(lat=30.30778, lng=-97.75184),
                    LatLng(lat=30.30778, lng=-97.75168),
                    LatLng(lat=30.30768, lng=-97.75168),
                    LatLng(lat=30.30768, lng=-97.75184),
                ],
            )
        ],
        oob_warning_buffer_m=2.0,
    )

    # Preset 2: Small Match (Host House 1F + Host Yard only)
    preset_small = MapPreset(
        id="preset_host_only",
        name="Host Yard + 1F Only (2–8 Players)",
        description="Tighter play boundary around Host House; 2nd Floor closed.",
        min_players=2,
        max_players=8,
        boundary_polygon_gps=[
            LatLng(lat=30.30778, lng=-97.75242),
            LatLng(lat=30.30778, lng=-97.75194),
            LatLng(lat=30.30730, lng=-97.75194),
            LatLng(lat=30.30730, lng=-97.75242),
        ],
        building_policies={
            "bldg_host_house": "allowed",
            "bldg_neighbor_house": "out_of_bounds",
        },
        blocked_floor_keys=["bldg_host_house:2F"],
        blocked_room_keys=[],
        dynamic_oob_zones=[],
        oob_warning_buffer_m=1.8,
    )

    return MapDocument(
        id="sample_neighborhood_hybrid",
        name="Sample Neighborhood (Hybrid GPS + Indoor)",
        description="Example outdoor neighborhood with a 2-story mapped house, an exterior-only neighbor house, and presets.",
        map_kind="hybrid",
        display_unit="ft",
        default_environment="outdoor",
        geo=GeoReference(center=center, default_zoom=19),
        zones=[outer_area, street_oob],
        buildings=[host_house, neighbor_house],
        presets=[preset_full, preset_small],
        active_preset_id=preset_full.id,
        metadata={"has_been_saved": True},
    )


def build_sample_indoor_map() -> MapDocument:
    """Create a 2-level measurement-based entirely indoor arena example."""
    # 40 ft x 30 ft (~12.2 m x 9.14 m) ground floor
    w, h = 12.192, 9.144
    footprint = [
        Point2D(x_m=-w / 2, y_m=-h / 2),
        Point2D(x_m=w / 2, y_m=-h / 2),
        Point2D(x_m=w / 2, y_m=h / 2),
        Point2D(x_m=-w / 2, y_m=h / 2),
    ]
    ext_1f = generate_footprint_walls(footprint)
    center_wall = WallSegment(
        id="wall_arena_mid",
        start=Point2D(x_m=0.0, y_m=-h / 2),
        end=Point2D(x_m=0.0, y_m=h / 2),
        thickness_m=0.18,
        wall_type="interior",
        source="manual",
    )
    floor_1f = FloorPlan(
        id="1F",
        name="Main Arena (1F)",
        level_index=0,
        elevation_m=0.0,
        walls=[*ext_1f, center_wall],
        doors=[
            DoorOpening(
                id="door_arena_center",
                wall_id=center_wall.id,
                offset_ratio=0.5,
                width_m=1.5,
                door_type="archway",
                label="Center Breach",
            )
        ],
        stairs=[
            StairConnector(
                id="stair_arena_1f",
                position=Point2D(x_m=-4.5, y_m=3.0),
                width_m=1.2,
                length_m=3.0,
                rotation_deg=0.0,
                stair_type="stairs",
                target_floor_id="2F",
                label="Catwalk Stairs",
            )
        ],
        rooms=[
            RoomZone(
                id="room_west_bay",
                zone_id="west_bay",
                name="West Bay",
                polygon=[
                    Point2D(x_m=-w / 2, y_m=-h / 2),
                    Point2D(x_m=0.0, y_m=-h / 2),
                    Point2D(x_m=0.0, y_m=h / 2),
                    Point2D(x_m=-w / 2, y_m=h / 2),
                ],
                environment="indoor",
                audio_profile="indoor_large",
                color="#38bdf8",
            ),
            RoomZone(
                id="room_east_bay",
                zone_id="east_bay",
                name="East Bay",
                polygon=[
                    Point2D(x_m=0.0, y_m=-h / 2),
                    Point2D(x_m=w / 2, y_m=-h / 2),
                    Point2D(x_m=w / 2, y_m=h / 2),
                    Point2D(x_m=0.0, y_m=h / 2),
                ],
                environment="indoor",
                audio_profile="indoor_large",
                color="#a78bfa",
            ),
        ],
    )

    ext_2f = generate_footprint_walls(footprint)
    floor_2f = FloorPlan(
        id="2F",
        name="Upper Mezzanine (2F)",
        level_index=1,
        elevation_m=3.2,
        walls=ext_2f,
        stairs=[
            StairConnector(
                id="stair_arena_2f",
                position=Point2D(x_m=-4.5, y_m=3.0),
                width_m=1.2,
                length_m=3.0,
                rotation_deg=0.0,
                stair_type="stairs",
                target_floor_id="1F",
                label="Down to Main Arena",
            )
        ],
        rooms=[
            RoomZone(
                id="room_mezzanine",
                zone_id="mezzanine",
                name="Mezzanine Catwalk",
                polygon=footprint,
                environment="indoor",
                audio_profile="indoor_large",
                color="#34d399",
            )
        ],
    )

    arena_bldg = Building(
        id="bldg_indoor_main",
        name="Indoor Warehouse Arena",
        footprint_local=footprint,
        has_interior=True,
        default_policy="allowed",
        color="#38bdf8",
        floors=[floor_1f, floor_2f],
    )

    preset_all = MapPreset(
        id="preset_arena_full",
        name="Full 2-Level Arena (6–20 Players)",
        min_players=6,
        max_players=20,
        building_policies={"bldg_indoor_main": "allowed"},
    )
    preset_1f = MapPreset(
        id="preset_arena_1f",
        name="1st Floor Only (2–8 Players)",
        min_players=2,
        max_players=8,
        building_policies={"bldg_indoor_main": "allowed"},
        blocked_floor_keys=["bldg_indoor_main:2F"],
    )

    return MapDocument(
        id="sample_indoor_arena",
        name="Sample Indoor Arena (Multi-Level)",
        description="Measurement-based 40' x 30' 2-level indoor map with no GPS required.",
        map_kind="indoor_only",
        display_unit="ft",
        default_environment="indoor",
        geo=None,
        zones=[],
        buildings=[arena_bldg],
        presets=[preset_all, preset_1f],
        active_preset_id=preset_all.id,
        metadata={"has_been_saved": True},
    )
