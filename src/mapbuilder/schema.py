"""Versioned Pydantic v2 schema for Ultimate Laser Tag Map Builder.

Canonical spatial units:
- Geographic coordinates use WGS84 decimal degrees (lat, lng).
- Building/floor local geometry uses meters (x_m, y_m) in a right-handed frame
  (+x_m right, +y_m up; rotated CCW by building.rotation_deg from East).
- UI converts seamlessly to feet/inches (default) or meters.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal
from uuid import uuid4

from pydantic import BaseModel, Field, field_validator

SCHEMA_VERSION = "1.0.0"
METERS_PER_FOOT = 0.3048
FEET_PER_METER = 1.0 / METERS_PER_FOOT

MapKind = Literal["hybrid", "indoor_only"]
DisplayUnit = Literal["ft", "m"]
EnvironmentType = Literal["outdoor", "indoor"]
AudioProfile = Literal[
    "outdoor_open",
    "outdoor_courtyard",
    "indoor_room",
    "indoor_hallway",
    "indoor_large",
    "basement",
]
WallType = Literal[
    "exterior",
    "interior",
    "half_wall",
    "glass",
    "fence",
    "loft_open",
    "loft_railing",
]
WallSource = Literal["manual", "footprint", "lidar_scan"]
DoorType = Literal[
    "interior",
    "double_door",
    "sliding_door",
    "garage_door",
    "exterior_entry",
    "archway",
    "locked",
]
StairType = Literal["stairs", "spiral", "curved", "ramp", "ladder", "elevator"]
NavNodeType = Literal["waypoint", "door", "exterior_entry", "stair", "room_center"]
NavEdgeType = Literal["walk", "door", "stair", "exterior_transition"]
BuildingPresetPolicy = Literal["allowed", "exterior_only", "out_of_bounds"]
GeoZoneKind = Literal["playable_area", "outdoor_zone", "indoor_zone", "out_of_bounds"]


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex[:8]}"


class LatLng(BaseModel):
    lat: float = Field(..., ge=-90.0, le=90.0)
    lng: float = Field(..., ge=-180.0, le=180.0)


class Point2D(BaseModel):
    x_m: float
    y_m: float


class GeoBounds(BaseModel):
    north: float = Field(..., ge=-90.0, le=90.0)
    south: float = Field(..., ge=-90.0, le=90.0)
    east: float = Field(..., ge=-180.0, le=180.0)
    west: float = Field(..., ge=-180.0, le=180.0)


class OfflineImageOverlay(BaseModel):
    """Offline fallback: user-uploaded satellite screenshot or aerial image."""

    data_url: str = Field(..., min_length=1)
    filename: str = ""
    calibration_mode: Literal["gps_corners", "scale_only"] = "gps_corners"
    bounds: GeoBounds | None = None
    opacity: float = Field(default=0.85, ge=0.0, le=1.0)
    meters_per_pixel: float | None = Field(default=None, gt=0.0)
    image_width_px: int | None = Field(default=None, gt=0)
    image_height_px: int | None = Field(default=None, gt=0)


class GeoReference(BaseModel):
    center: LatLng = Field(default_factory=lambda: LatLng(lat=30.2672, lng=-97.7431))
    default_zoom: int = Field(default=19, ge=1, le=22)
    bounds: GeoBounds | None = None
    offline_overlay: OfflineImageOverlay | None = None


class WallSegment(BaseModel):
    """Editable wall segment shared identically by hand-drawn and LiDAR-scanned walls."""

    id: str = Field(default_factory=lambda: new_id("wall"))
    start: Point2D
    end: Point2D
    thickness_m: float = Field(default=0.15, ge=0.02, le=2.0)
    wall_type: WallType = "interior"
    source: WallSource = "manual"
    label: str = ""
    blocks_movement: bool = True
    blocks_ir: bool = True
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)


class DoorOpening(BaseModel):
    """Door or entryway snapped along a wall segment by normalized ratio."""

    id: str = Field(default_factory=lambda: new_id("door"))
    wall_id: str
    offset_ratio: float = Field(default=0.5, ge=0.02, le=0.98)
    width_m: float = Field(default=0.9144, ge=0.3, le=12.0)  # 36 inches default
    door_type: DoorType = "interior"
    swing_side: Literal[1, -1] = 1
    hinge_side: Literal["start", "end"] = "start"
    is_exterior: bool = False
    is_locked: bool = False
    label: str = ""
    is_open: bool = True


class StairConnector(BaseModel):
    """Vertical connector linking two floor levels (straight, spiral, curved, ramp, etc.)."""

    id: str = Field(default_factory=lambda: new_id("stair"))
    position: Point2D
    width_m: float = Field(default=1.1, ge=0.4, le=12.0)
    length_m: float = Field(default=2.6, ge=0.5, le=25.0)
    rotation_deg: float = 0.0
    stair_type: StairType = "stairs"
    curve_angle_deg: float = Field(default=90.0, ge=-360.0, le=360.0)
    start_elevation_m: float | None = None
    end_elevation_m: float | None = None
    rise_height_m: float | None = Field(default=None, ge=0.0, le=30.0)
    target_floor_id: str = ""
    label: str = "Stairs"


class FloorSection(BaseModel):
    """Sub-footprint deck/mezzanine area on a floor layer with independent elevation & ceiling height."""

    id: str = Field(default_factory=lambda: new_id("sec"))
    name: str = Field(default="Floor Section", min_length=1, max_length=120)
    polygon: list[Point2D] = Field(default_factory=list)
    elevation_m: float = 0.0
    ceiling_height_m: float = Field(default=2.7432, ge=1.0, le=25.0)
    color: str = ""
    notes: str = ""


class NavNode(BaseModel):
    """Navigation waypoint node for Master pathfinding and route calculation."""

    id: str = Field(default_factory=lambda: new_id("nav"))
    position: Point2D
    floor_id: str = "1F"
    building_id: str = ""
    room_id: str | None = None
    node_type: NavNodeType = "waypoint"
    elevation_m: float = 0.0
    label: str = ""


class NavEdge(BaseModel):
    """Traversable navigation edge connecting two NavNodes."""

    from_node_id: str
    to_node_id: str
    distance_m: float = Field(..., ge=0.0)
    edge_type: NavEdgeType = "walk"
    bidirectional: bool = True


class RoomZone(BaseModel):
    """Named room or interior/exterior sub-zone inside a floor plan."""

    id: str = Field(default_factory=lambda: new_id("room"))
    zone_id: str = Field(default_factory=lambda: new_id("zone"))
    name: str = Field(default="Room", min_length=1, max_length=120)
    polygon: list[Point2D] = Field(default_factory=list)
    environment: EnvironmentType = "indoor"
    audio_profile: AudioProfile = "indoor_room"
    ceiling_height_m: float | None = Field(default=None, ge=1.0, le=30.0)
    allowed_by_default: bool = True
    color: str = "#38bdf8"
    notes: str = ""


class FloorPlan(BaseModel):
    """One level of a building (or an entirely indoor map)."""

    id: str = Field(default="1F", min_length=1, max_length=32)
    name: str = Field(default="1st Floor", min_length=1, max_length=80)
    level_index: int = 0
    elevation_m: float = 0.0
    ceiling_height_m: float = Field(default=2.7432, ge=1.0, le=25.0)  # 9 ft default
    default_environment: EnvironmentType = "indoor"
    layer_color: str = ""
    sections: list[FloorSection] = Field(default_factory=list)
    walls: list[WallSegment] = Field(default_factory=list)
    doors: list[DoorOpening] = Field(default_factory=list)
    stairs: list[StairConnector] = Field(default_factory=list)
    rooms: list[RoomZone] = Field(default_factory=list)
    nav_nodes: list[NavNode] = Field(default_factory=list)


class Building(BaseModel):
    """Lassoed building on a hybrid map, or primary structure of an indoor-only map."""

    id: str = Field(default_factory=lambda: new_id("bldg"))
    name: str = Field(default="Building", min_length=1, max_length=120)
    footprint_gps: list[LatLng] = Field(default_factory=list)
    footprint_local: list[Point2D] = Field(default_factory=list)
    origin_gps: LatLng | None = None
    rotation_deg: float = 0.0
    has_interior: bool = False
    default_policy: BuildingPresetPolicy = "exterior_only"
    color: str = "#f59e0b"
    notes: str = ""
    floors: list[FloorPlan] = Field(default_factory=list)


class GeoZone(BaseModel):
    """Polygon area for playable outdoor space, audio designation, or dynamic OOB."""

    id: str = Field(default_factory=lambda: new_id("gzone"))
    zone_id: str = Field(default_factory=lambda: new_id("area"))
    name: str = Field(default="Zone", min_length=1, max_length=120)
    zone_kind: GeoZoneKind = "outdoor_zone"
    environment: EnvironmentType = "outdoor"
    audio_profile: AudioProfile = "outdoor_open"
    polygon_gps: list[LatLng] = Field(default_factory=list)
    polygon_local: list[Point2D] = Field(default_factory=list)
    building_id: str | None = None
    floor_id: str | None = None
    color: str = "#22c55e"
    alert_message: str = "Out of bounds! Return to the playable area."
    notes: str = ""


class MapPreset(BaseModel):
    """Playable variation/preset defining boundaries, building access, rooms, and OOB."""

    id: str = Field(default_factory=lambda: new_id("preset"))
    name: str = Field(default="Default Preset", min_length=1, max_length=120)
    description: str = ""
    min_players: int | None = Field(default=None, ge=1, le=500)
    max_players: int | None = Field(default=None, ge=1, le=500)
    boundary_polygon_gps: list[LatLng] = Field(default_factory=list)
    boundary_polygon_local: list[Point2D] = Field(default_factory=list)
    building_policies: dict[str, BuildingPresetPolicy] = Field(default_factory=dict)
    blocked_floor_keys: list[str] = Field(default_factory=list)  # "building_id:floor_id"
    blocked_room_keys: list[str] = Field(default_factory=list)  # "building_id:floor_id:room_id"
    allowed_room_keys: list[str] = Field(default_factory=list)  # explicit allow overrides
    dynamic_oob_zones: list[GeoZone] = Field(default_factory=list)
    oob_warning_buffer_m: float = Field(default=2.0, ge=0.0, le=50.0)


class MapDocument(BaseModel):
    """Top-level portable laser tag map document (.ltmap.json)."""

    schema_version: str = SCHEMA_VERSION
    id: str = Field(default_factory=lambda: new_id("map"))
    name: str = Field(default="Untitled Map", min_length=1, max_length=140)
    description: str = ""
    map_kind: MapKind = "hybrid"
    display_unit: DisplayUnit = "ft"
    default_environment: EnvironmentType = "outdoor"
    created_at: str = Field(default_factory=utc_now_iso)
    updated_at: str = Field(default_factory=utc_now_iso)
    geo: GeoReference | None = Field(default_factory=GeoReference)
    zones: list[GeoZone] = Field(default_factory=list)
    buildings: list[Building] = Field(default_factory=list)
    presets: list[MapPreset] = Field(default_factory=list)
    active_preset_id: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("schema_version")
    @classmethod
    def check_schema_version(cls, value: str) -> str:
        if not value.strip():
            return SCHEMA_VERSION
        return value.strip()


class MapSummary(BaseModel):
    id: str
    name: str
    description: str
    map_kind: MapKind
    display_unit: DisplayUnit
    building_count: int
    preset_count: int
    updated_at: str


class CreateMapRequest(BaseModel):
    name: str = Field(default="New Map", min_length=1, max_length=140)
    description: str = ""
    map_kind: MapKind = "hybrid"
    display_unit: DisplayUnit = "ft"
    center: LatLng | None = None


class LidarScannedWall(BaseModel):
    """Raw scanned wall segment from a future smartphone LiDAR/ARCore wireframe app."""

    start: Point2D
    end: Point2D
    thickness_m: float = Field(default=0.15, ge=0.02, le=2.0)
    wall_type: WallType = "interior"
    confidence: float = Field(default=0.85, ge=0.0, le=1.0)
    label: str = ""


class LidarWireframeImport(BaseModel):
    """Payload accepted from future smartphone LiDAR scanner apps to create editable walls."""

    scanner_app: str = "smartphone_lidar_v1"
    unit: DisplayUnit = "m"
    offset_x_m: float = 0.0
    offset_y_m: float = 0.0
    rotation_deg: float = 0.0
    scale: float = Field(default=1.0, gt=0.05, le=100.0)
    snap_endpoints_m: float = Field(default=0.18, ge=0.0, le=1.5)
    snap_orthogonal_deg: float = Field(default=6.0, ge=0.0, le=20.0)
    replace_existing_lidar_walls: bool = True
    walls: list[LidarScannedWall] = Field(default_factory=list)


class LidarImportResponse(BaseModel):
    imported_count: int
    walls: list[WallSegment]
    map_document: MapDocument


class LocationQuery(BaseModel):
    """Test or live location query for OOB alert & indoor/outdoor audio evaluation."""

    preset_id: str | None = None
    lat: float | None = Field(default=None, ge=-90.0, le=90.0)
    lng: float | None = Field(default=None, ge=-180.0, le=180.0)
    building_id: str | None = None
    floor_id: str | None = None
    x_m: float | None = None
    y_m: float | None = None


class LocationEvaluationResult(BaseModel):
    in_bounds: bool
    near_oob_warning: bool = False
    oob_reasons: list[str] = Field(default_factory=list)
    alert_message: str | None = None
    environment: EnvironmentType
    audio_profile: AudioProfile
    recommended_ir_power_mode: EnvironmentType
    building_id: str | None = None
    building_name: str | None = None
    floor_id: str | None = None
    zone_id: str | None = None
    zone_name: str | None = None
    local_x_m: float | None = None
    local_y_m: float | None = None
    distance_to_boundary_m: float | None = None
    preset_id: str | None = None
    preset_name: str | None = None


class MasterExportBundle(BaseModel):
    """Versioned export payload tailored for Ultimate-laser-tag-software Master import."""

    export_format: Literal["ultimate_laser_tag_map_v1"] = "ultimate_laser_tag_map_v1"
    schema_version: str = SCHEMA_VERSION
    exported_at: str = Field(default_factory=utc_now_iso)
    master_summary: dict[str, Any]
    map: MapDocument
