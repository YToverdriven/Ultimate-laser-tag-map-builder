"""Spatial math, GPS <-> local floor projection, OOB/audio evaluation, and LiDAR wall processing."""

from __future__ import annotations

import math
from typing import Sequence

from .schema import (
    AudioProfile,
    Building,
    EnvironmentType,
    FloorPlan,
    GeoBounds,
    GeoZone,
    LatLng,
    LidarWireframeImport,
    LocationEvaluationResult,
    LocationQuery,
    MapDocument,
    MapPreset,
    METERS_PER_FOOT,
    Point2D,
    WallSegment,
    new_id,
)

METERS_PER_DEG_LAT = 111_320.0


def _meters_per_deg_lng(lat: float) -> float:
    return max(1e-6, METERS_PER_DEG_LAT * math.cos(math.radians(lat)))


def gps_to_local(point: LatLng, origin: LatLng, rotation_deg: float = 0.0) -> Point2D:
    """Project WGS84 (lat, lng) into building-local meters (+x right, +y up).

    rotation_deg is the counter-clockwise angle from East to local +X.
    """
    east_m = (point.lng - origin.lng) * _meters_per_deg_lng(origin.lat)
    north_m = (point.lat - origin.lat) * METERS_PER_DEG_LAT
    rad = math.radians(rotation_deg)
    cos_a = math.cos(rad)
    sin_a = math.sin(rad)
    x_m = east_m * cos_a + north_m * sin_a
    y_m = -east_m * sin_a + north_m * cos_a
    return Point2D(x_m=round(x_m, 4), y_m=round(y_m, 4))


def local_to_gps(point: Point2D, origin: LatLng, rotation_deg: float = 0.0) -> LatLng:
    """Convert building-local meters back to WGS84 (lat, lng)."""
    rad = math.radians(rotation_deg)
    cos_a = math.cos(rad)
    sin_a = math.sin(rad)
    east_m = point.x_m * cos_a - point.y_m * sin_a
    north_m = point.x_m * sin_a + point.y_m * cos_a
    lat = origin.lat + (north_m / METERS_PER_DEG_LAT)
    lng = origin.lng + (east_m / _meters_per_deg_lng(origin.lat))
    return LatLng(lat=round(lat, 8), lng=round(lng, 8))


def compute_building_frame(
    footprint_gps: Sequence[LatLng],
    rotation_override_deg: float | None = None,
) -> tuple[LatLng, float, list[Point2D]]:
    """Derive a clean building-aligned coordinate frame from a traced GPS footprint.

    Origin is placed at the footprint centroid; rotation_deg aligns the longest
    footprint edge horizontally along +X so interior orthogonal drawing is effortless.
    """
    if not footprint_gps:
        return LatLng(lat=0.0, lng=0.0), 0.0, []

    avg_lat = sum(p.lat for p in footprint_gps) / len(footprint_gps)
    avg_lng = sum(p.lng for p in footprint_gps) / len(footprint_gps)
    origin = LatLng(lat=round(avg_lat, 8), lng=round(avg_lng, 8))

    if rotation_override_deg is not None:
        rotation_deg = rotation_override_deg
    else:
        unrotated = [gps_to_local(p, origin, 0.0) for p in footprint_gps]
        best_len = -1.0
        best_angle = 0.0
        n = len(unrotated)
        for i in range(n):
            a = unrotated[i]
            b = unrotated[(i + 1) % n]
            dx = b.x_m - a.x_m
            dy = b.y_m - a.y_m
            seg_len = math.hypot(dx, dy)
            if seg_len > best_len:
                best_len = seg_len
                best_angle = math.degrees(math.atan2(dy, dx))
        # Normalize angle to [-90, 90) so North stays generally upward
        while best_angle >= 90.0:
            best_angle -= 180.0
        while best_angle < -90.0:
            best_angle += 180.0
        rotation_deg = round(best_angle, 2)

    local_pts = [gps_to_local(p, origin, rotation_deg) for p in footprint_gps]
    return origin, rotation_deg, local_pts


def generate_footprint_walls(footprint_local: Sequence[Point2D]) -> list[WallSegment]:
    """Generate editable exterior WallSegments along a building footprint polygon."""
    if len(footprint_local) < 3:
        return []
    walls: list[WallSegment] = []
    n = len(footprint_local)
    for i in range(n):
        a = footprint_local[i]
        b = footprint_local[(i + 1) % n]
        if math.hypot(b.x_m - a.x_m, b.y_m - a.y_m) < 0.05:
            continue
        walls.append(
            WallSegment(
                id=new_id("wall"),
                start=Point2D(x_m=a.x_m, y_m=a.y_m),
                end=Point2D(x_m=b.x_m, y_m=b.y_m),
                thickness_m=0.20,
                wall_type="exterior",
                source="footprint",
            )
        )
    return walls


def point_in_polygon_2d(x: float, y: float, polygon: Sequence[Point2D]) -> bool:
    """Ray-casting point-in-polygon check in 2D metric space."""
    n = len(polygon)
    if n < 3:
        return False
    inside = False
    j = n - 1
    for i in range(n):
        xi, yi = polygon[i].x_m, polygon[i].y_m
        xj, yj = polygon[j].x_m, polygon[j].y_m
        intersects = ((yi > y) != (yj > y)) and (
            x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi
        )
        if intersects:
            inside = not inside
        j = i
    return inside


def _point_to_segment_distance(
    px: float, py: float, ax: float, ay: float, bx: float, by: float
) -> float:
    dx = bx - ax
    dy = by - ay
    len_sq = dx * dx + dy * dy
    if len_sq < 1e-12:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / len_sq))
    proj_x = ax + t * dx
    proj_y = ay + t * dy
    return math.hypot(px - proj_x, py - proj_y)


def distance_to_polygon_edges_m(x: float, y: float, polygon: Sequence[Point2D]) -> float:
    """Return shortest distance in meters from (x, y) to any edge of polygon."""
    n = len(polygon)
    if n < 2:
        return float("inf")
    best = float("inf")
    for i in range(n):
        a = polygon[i]
        b = polygon[(i + 1) % n]
        d = _point_to_segment_distance(x, y, a.x_m, a.y_m, b.x_m, b.y_m)
        if d < best:
            best = d
    return best


def _gps_polygon_to_local(
    polygon_gps: Sequence[LatLng], origin: LatLng
) -> list[Point2D]:
    return [gps_to_local(p, origin, 0.0) for p in polygon_gps]


def point_in_polygon_gps(lat: float, lng: float, polygon_gps: Sequence[LatLng]) -> bool:
    """Accurate point-in-polygon check for WGS84 polygons using local tangent meters."""
    if len(polygon_gps) < 3:
        return False
    origin = LatLng(lat=lat, lng=lng)
    poly_local = _gps_polygon_to_local(polygon_gps, origin)
    return point_in_polygon_2d(0.0, 0.0, poly_local)


def distance_to_polygon_gps_m(
    lat: float, lng: float, polygon_gps: Sequence[LatLng]
) -> float:
    """Shortest distance in meters from a GPS point to a GPS polygon boundary."""
    if len(polygon_gps) < 2:
        return float("inf")
    origin = LatLng(lat=lat, lng=lng)
    poly_local = _gps_polygon_to_local(polygon_gps, origin)
    return distance_to_polygon_edges_m(0.0, 0.0, poly_local)


def compute_map_gps_bounds(doc: MapDocument) -> GeoBounds | None:
    """Compute bounding box across all GPS geometry in a MapDocument."""
    pts: list[LatLng] = []
    for z in doc.zones:
        pts.extend(z.polygon_gps)
    for b in doc.buildings:
        pts.extend(b.footprint_gps)
    for p in doc.presets:
        pts.extend(p.boundary_polygon_gps)
        for z in p.dynamic_oob_zones:
            pts.extend(z.polygon_gps)
    if not pts:
        if doc.geo and doc.geo.bounds:
            return doc.geo.bounds
        return None
    return GeoBounds(
        north=max(p.lat for p in pts),
        south=min(p.lat for p in pts),
        east=max(p.lng for p in pts),
        west=min(p.lng for p in pts),
    )


def _find_preset(doc: MapDocument, preset_id: str | None) -> MapPreset | None:
    target_id = preset_id or doc.active_preset_id
    if not target_id:
        return None
    for p in doc.presets:
        if p.id == target_id:
            return p
    return None


def _default_audio_for_env(env: EnvironmentType) -> AudioProfile:
    return "outdoor_open" if env == "outdoor" else "indoor_room"


def _select_floor(bldg: Building, floor_id: str | None) -> FloorPlan | None:
    if not bldg.floors:
        return None
    if floor_id:
        for fl in bldg.floors:
            if fl.id == floor_id:
                return fl
    # Prefer level_index == 0 (1F / ground floor)
    for fl in bldg.floors:
        if fl.level_index == 0:
            return fl
    return bldg.floors[0]


def _check_zone_hit(
    zone: GeoZone,
    lat: float | None,
    lng: float | None,
    local_x: float | None,
    local_y: float | None,
    building_id: str | None,
    floor_id: str | None,
) -> tuple[bool, float]:
    """Return (is_inside, distance_to_edge_m) for a GeoZone."""
    if zone.building_id and building_id and zone.building_id != building_id:
        return False, float("inf")
    if zone.floor_id and floor_id and zone.floor_id != floor_id:
        return False, float("inf")
    if zone.polygon_gps and lat is not None and lng is not None:
        inside = point_in_polygon_gps(lat, lng, zone.polygon_gps)
        dist = distance_to_polygon_gps_m(lat, lng, zone.polygon_gps)
        return inside, dist
    if zone.polygon_local and local_x is not None and local_y is not None:
        inside = point_in_polygon_2d(local_x, local_y, zone.polygon_local)
        dist = distance_to_polygon_edges_m(local_x, local_y, zone.polygon_local)
        return inside, dist
    return False, float("inf")


def evaluate_location(doc: MapDocument, query: LocationQuery) -> LocationEvaluationResult:
    """Evaluate a live or simulated player position against map geometry & preset rules.

    Determines:
    - Out-of-bounds status, near-boundary warning, and alert text
    - Indoor vs outdoor environment & gunshot audio profile
    - Building, floor, and room zone_id matching Master's location contract
    """
    preset = _find_preset(doc, query.preset_id)
    warning_buffer = preset.oob_warning_buffer_m if preset else 2.0

    lat = query.lat
    lng = query.lng
    local_x = query.x_m
    local_y = query.y_m

    matched_building: Building | None = None
    matched_floor: FloorPlan | None = None

    # 1. Resolve building from explicit building_id or GPS hit-test
    if query.building_id:
        for b in doc.buildings:
            if b.id == query.building_id:
                matched_building = b
                break
        if matched_building and matched_building.origin_gps:
            if local_x is not None and local_y is not None and (lat is None or lng is None):
                gps_pt = local_to_gps(
                    Point2D(x_m=local_x, y_m=local_y),
                    matched_building.origin_gps,
                    matched_building.rotation_deg,
                )
                lat, lng = gps_pt.lat, gps_pt.lng
            elif lat is not None and lng is not None and (local_x is None or local_y is None):
                loc_pt = gps_to_local(
                    LatLng(lat=lat, lng=lng),
                    matched_building.origin_gps,
                    matched_building.rotation_deg,
                )
                local_x, local_y = loc_pt.x_m, loc_pt.y_m
    elif doc.map_kind == "indoor_only" and doc.buildings:
        matched_building = doc.buildings[0]
    elif lat is not None and lng is not None:
        for b in doc.buildings:
            if b.footprint_gps and point_in_polygon_gps(lat, lng, b.footprint_gps):
                matched_building = b
                if b.origin_gps:
                    loc_pt = gps_to_local(
                        LatLng(lat=lat, lng=lng), b.origin_gps, b.rotation_deg
                    )
                    local_x, local_y = loc_pt.x_m, loc_pt.y_m
                break

    if matched_building:
        matched_floor = _select_floor(matched_building, query.floor_id)

    in_bounds = True
    oob_reasons: list[str] = []
    alert_message: str | None = None
    min_safe_edge_dist = float("inf")

    # 2. Check outer playable boundary (preset boundary overrides base playable_area)
    if preset and preset.boundary_polygon_gps and lat is not None and lng is not None:
        inside_boundary = point_in_polygon_gps(lat, lng, preset.boundary_polygon_gps)
        edge_dist = distance_to_polygon_gps_m(lat, lng, preset.boundary_polygon_gps)
        min_safe_edge_dist = min(min_safe_edge_dist, edge_dist)
        if not inside_boundary:
            in_bounds = False
            oob_reasons.append(f"Outside '{preset.name}' play boundary")
            alert_message = f"Out of bounds! Return inside the {preset.name} boundary."
    elif (
        preset
        and preset.boundary_polygon_local
        and local_x is not None
        and local_y is not None
    ):
        inside_boundary = point_in_polygon_2d(
            local_x, local_y, preset.boundary_polygon_local
        )
        edge_dist = distance_to_polygon_edges_m(
            local_x, local_y, preset.boundary_polygon_local
        )
        min_safe_edge_dist = min(min_safe_edge_dist, edge_dist)
        if not inside_boundary:
            in_bounds = False
            oob_reasons.append(f"Outside '{preset.name}' play boundary")
            alert_message = f"Out of bounds! Return inside the {preset.name} boundary."
    else:
        playable_areas = [z for z in doc.zones if z.zone_kind == "playable_area"]
        if playable_areas and (
            (lat is not None and lng is not None)
            or (local_x is not None and local_y is not None)
        ):
            inside_any = False
            best_dist = float("inf")
            for pa in playable_areas:
                hit, dist = _check_zone_hit(
                    pa,
                    lat,
                    lng,
                    local_x,
                    local_y,
                    matched_building.id if matched_building else None,
                    matched_floor.id if matched_floor else query.floor_id,
                )
                best_dist = min(best_dist, dist)
                if hit:
                    inside_any = True
            min_safe_edge_dist = min(min_safe_edge_dist, best_dist)
            # Being inside an explicitly allowed building also counts as in-play
            if not inside_any and not matched_building:
                in_bounds = False
                oob_reasons.append("Outside playable area")
                alert_message = "Out of bounds! Return to the designated playable area."

    # 3. Check global OOB zones + preset dynamic OOB zones
    all_oob_zones = [z for z in doc.zones if z.zone_kind == "out_of_bounds"]
    if preset:
        all_oob_zones.extend(preset.dynamic_oob_zones)

    for oz in all_oob_zones:
        hit, dist = _check_zone_hit(
            oz,
            lat,
            lng,
            local_x,
            local_y,
            matched_building.id if matched_building else None,
            matched_floor.id if matched_floor else query.floor_id,
        )
        min_safe_edge_dist = min(min_safe_edge_dist, dist)
        if hit:
            in_bounds = False
            oob_reasons.append(f"Inside out-of-bounds zone '{oz.name}'")
            alert_message = oz.alert_message or f"Out of bounds: {oz.name}"

    # 4. Resolve environment, audio profile, building/floor/room access
    environment: EnvironmentType = doc.default_environment
    audio_profile: AudioProfile = _default_audio_for_env(environment)
    zone_id: str | None = None
    zone_name: str | None = None

    if matched_building:
        policy = (
            preset.building_policies.get(
                matched_building.id, matched_building.default_policy
            )
            if preset
            else matched_building.default_policy
        )
        environment = "indoor"
        audio_profile = "indoor_room"

        if policy == "out_of_bounds":
            in_bounds = False
            oob_reasons.append(f"Building '{matched_building.name}' is out of bounds")
            alert_message = (
                alert_message or f"Out of bounds: {matched_building.name} is off-limits."
            )
        elif policy == "exterior_only":
            in_bounds = False
            oob_reasons.append(
                f"Interior of '{matched_building.name}' is not allowed (yard/exterior only)"
            )
            alert_message = (
                alert_message
                or f"Stay outside {matched_building.name}! Interior is off-limits."
            )

        if matched_floor:
            environment = matched_floor.default_environment
            audio_profile = _default_audio_for_env(environment)

            floor_key = f"{matched_building.id}:{matched_floor.id}"
            if preset and floor_key in preset.blocked_floor_keys:
                in_bounds = False
                oob_reasons.append(
                    f"Floor '{matched_floor.name}' in '{matched_building.name}' is out of bounds"
                )
                alert_message = (
                    alert_message
                    or f"Out of bounds: {matched_floor.name} is closed for this preset."
                )

            if local_x is not None and local_y is not None:
                for room in matched_floor.rooms:
                    if room.polygon and point_in_polygon_2d(
                        local_x, local_y, room.polygon
                    ):
                        zone_id = room.zone_id
                        zone_name = room.name
                        environment = room.environment
                        audio_profile = room.audio_profile
                        room_key = f"{matched_building.id}:{matched_floor.id}:{room.id}"
                        room_blocked = False
                        if preset:
                            if room_key in preset.blocked_room_keys:
                                room_blocked = True
                            elif (
                                not room.allowed_by_default
                                and room_key not in preset.allowed_room_keys
                            ):
                                room_blocked = True
                        elif not room.allowed_by_default:
                            room_blocked = True

                        if room_blocked:
                            in_bounds = False
                            oob_reasons.append(
                                f"Room '{room.name}' ({matched_floor.id}) is out of bounds"
                            )
                            alert_message = (
                                alert_message
                                or f"Out of bounds: {room.name} is restricted."
                            )
                        break
    else:
        # Outdoor / non-building area: check explicit outdoor_zone / indoor_zone overlays
        env_zones = [
            z
            for z in doc.zones
            if z.zone_kind in ("outdoor_zone", "indoor_zone", "playable_area")
        ]
        # Prefer specific indoor_zone / outdoor_zone over general playable_area
        env_zones.sort(
            key=lambda z: 0
            if z.zone_kind in ("indoor_zone", "outdoor_zone")
            else 1
        )
        for ez in env_zones:
            hit, _ = _check_zone_hit(ez, lat, lng, local_x, local_y, None, None)
            if hit:
                environment = ez.environment
                audio_profile = ez.audio_profile
                zone_id = ez.zone_id
                zone_name = ez.name
                break

    near_oob = (
        in_bounds
        and warning_buffer > 0.0
        and math.isfinite(min_safe_edge_dist)
        and min_safe_edge_dist <= warning_buffer
    )

    return LocationEvaluationResult(
        in_bounds=in_bounds,
        near_oob_warning=near_oob,
        oob_reasons=oob_reasons,
        alert_message=alert_message,
        environment=environment,
        audio_profile=audio_profile,
        recommended_ir_power_mode=environment,
        building_id=matched_building.id if matched_building else None,
        building_name=matched_building.name if matched_building else None,
        floor_id=matched_floor.id if matched_floor else query.floor_id,
        zone_id=zone_id,
        zone_name=zone_name,
        local_x_m=round(local_x, 3) if local_x is not None else None,
        local_y_m=round(local_y, 3) if local_y is not None else None,
        distance_to_boundary_m=(
            round(min_safe_edge_dist, 2) if math.isfinite(min_safe_edge_dist) else None
        ),
        preset_id=preset.id if preset else None,
        preset_name=preset.name if preset else None,
    )


def process_lidar_import(payload: LidarWireframeImport) -> list[WallSegment]:
    """Transform and clean raw smartphone LiDAR scanned walls into editable WallSegments.

    Outputs standard WallSegment objects (source='lidar_scan') so users can drag
    endpoints, split, or delete walls identically to hand-drawn walls.
    """
    unit_scale = METERS_PER_FOOT if payload.unit == "ft" else 1.0
    total_scale = unit_scale * payload.scale
    rad = math.radians(payload.rotation_deg)
    cos_a = math.cos(rad)
    sin_a = math.sin(rad)

    def transform_pt(pt: Point2D) -> list[float]:
        sx = pt.x_m * total_scale
        sy = pt.y_m * total_scale
        rx = sx * cos_a - sy * sin_a + payload.offset_x_m
        ry = sx * sin_a + sy * cos_a + payload.offset_y_m
        return [rx, ry]

    segments: list[tuple[list[float], list[float], object]] = []
    for w in payload.walls:
        a = transform_pt(w.start)
        b = transform_pt(w.end)
        dx = b[0] - a[0]
        dy = b[1] - a[1]
        length = math.hypot(dx, dy)
        if length < 0.1:
            continue

        # Optional orthogonal alignment snap to clean slight LiDAR compass drift
        if payload.snap_orthogonal_deg > 0.0:
            angle = math.degrees(math.atan2(dy, dx))
            nearest_90 = round(angle / 90.0) * 90.0
            if abs(angle - nearest_90) <= payload.snap_orthogonal_deg:
                mx = 0.5 * (a[0] + b[0])
                my = 0.5 * (a[1] + b[1])
                snap_rad = math.radians(nearest_90)
                half = 0.5 * length
                a = [mx - half * math.cos(snap_rad), my - half * math.sin(snap_rad)]
                b = [mx + half * math.cos(snap_rad), my + half * math.sin(snap_rad)]

        segments.append((a, b, w))

    # Optional endpoint clustering so slightly detached scanned corners join cleanly
    if payload.snap_endpoints_m > 0.0 and segments:
        endpoints: list[list[float]] = []
        for a, b, _ in segments:
            endpoints.append(a)
            endpoints.append(b)

        visited = [False] * len(endpoints)
        tol = payload.snap_endpoints_m
        for i in range(len(endpoints)):
            if visited[i]:
                continue
            cluster = [i]
            visited[i] = True
            queue = [i]
            while queue:
                curr = queue.pop()
                cx, cy = endpoints[curr]
                for j in range(len(endpoints)):
                    if not visited[j]:
                        if math.hypot(endpoints[j][0] - cx, endpoints[j][1] - cy) <= tol:
                            visited[j] = True
                            cluster.append(j)
                            queue.append(j)
            if len(cluster) > 1:
                avg_x = sum(endpoints[idx][0] for idx in cluster) / len(cluster)
                avg_y = sum(endpoints[idx][1] for idx in cluster) / len(cluster)
                for idx in cluster:
                    endpoints[idx][0] = avg_x
                    endpoints[idx][1] = avg_y

    result: list[WallSegment] = []
    for a, b, src in segments:
        if math.hypot(b[0] - a[0], b[1] - a[1]) < 0.1:
            continue
        result.append(
            WallSegment(
                id=new_id("wall"),
                start=Point2D(x_m=round(a[0], 4), y_m=round(a[1], 4)),
                end=Point2D(x_m=round(b[0], 4), y_m=round(b[1], 4)),
                thickness_m=src.thickness_m,
                wall_type=src.wall_type,
                source="lidar_scan",
                label=src.label,
                confidence=src.confidence,
            )
        )
    return result


def build_navigation_graph(doc: MapDocument) -> dict[str, list[dict]]:
    """Build a Master-ready pathfinding graph (nodes + edges) across rooms, doors, stairs, and levels.

    Automatically creates nodes for room centers, doorways (including indoor<->outdoor exterior
    entryways), staircase endpoints, and user-placed NavNodes, then connects traversable paths.
    """
    nodes: list[dict] = []
    edges: list[dict] = []

    for bldg in doc.buildings:
        floor_by_id = {fl.id: fl for fl in bldg.floors}
        stair_nodes_by_floor: dict[str, list[dict]] = {}

        for fl in bldg.floors:
            floor_nodes: list[dict] = []
            wall_by_id = {w.id: w for w in fl.walls}

            def _elevation_at(pt: Point2D) -> float:
                for sec in fl.sections:
                    if sec.polygon and point_in_polygon_2d(pt.x_m, pt.y_m, sec.polygon):
                        return sec.elevation_m
                return fl.elevation_m

            # Room center nodes
            for rm in fl.rooms:
                if not rm.polygon:
                    continue
                cx = sum(p.x_m for p in rm.polygon) / len(rm.polygon)
                cy = sum(p.y_m for p in rm.polygon) / len(rm.polygon)
                pt = Point2D(x_m=round(cx, 3), y_m=round(cy, 3))
                node = {
                    "id": f"nav_room_{bldg.id}_{fl.id}_{rm.id}",
                    "building_id": bldg.id,
                    "floor_id": fl.id,
                    "room_id": rm.id,
                    "node_type": "room_center",
                    "x_m": pt.x_m,
                    "y_m": pt.y_m,
                    "elevation_m": _elevation_at(pt),
                    "label": rm.name,
                }
                nodes.append(node)
                floor_nodes.append(node)

            # Door / entryway nodes
            for door in fl.doors:
                if door.is_locked or door.door_type == "locked" or not door.is_open:
                    continue
                wall = wall_by_id.get(door.wall_id)
                if not wall:
                    continue
                px = wall.start.x_m + (wall.end.x_m - wall.start.x_m) * door.offset_ratio
                py = wall.start.y_m + (wall.end.y_m - wall.start.y_m) * door.offset_ratio
                pt = Point2D(x_m=round(px, 3), y_m=round(py, 3))
                is_ext = door.is_exterior or door.door_type == "exterior_entry"
                node = {
                    "id": f"nav_door_{bldg.id}_{fl.id}_{door.id}",
                    "building_id": bldg.id,
                    "floor_id": fl.id,
                    "room_id": None,
                    "node_type": "exterior_entry" if is_ext else "door",
                    "door_type": door.door_type,
                    "x_m": pt.x_m,
                    "y_m": pt.y_m,
                    "elevation_m": _elevation_at(pt),
                    "label": door.label or door.door_type,
                }
                nodes.append(node)
                floor_nodes.append(node)

            # Staircase nodes (anchored at actual start landing with floor/section elevation)
            for st in fl.stairs:
                rad = math.radians(st.rotation_deg or 0.0)
                half_l = 0.0 if st.stair_type == "spiral" else st.length_m / 2.0
                start_pt = Point2D(
                    x_m=round(st.position.x_m - math.cos(rad) * half_l, 3),
                    y_m=round(st.position.y_m - math.sin(rad) * half_l, 3),
                )
                end_pt = Point2D(
                    x_m=round(st.position.x_m + math.cos(rad) * half_l, 3),
                    y_m=round(st.position.y_m + math.sin(rad) * half_l, 3),
                )
                start_elev = (
                    st.start_elevation_m
                    if st.start_elevation_m is not None
                    else _elevation_at(start_pt)
                )
                node = {
                    "id": f"nav_stair_{bldg.id}_{fl.id}_{st.id}",
                    "building_id": bldg.id,
                    "floor_id": fl.id,
                    "room_id": None,
                    "node_type": "stair",
                    "stair_type": st.stair_type,
                    "target_floor_id": st.target_floor_id,
                    "x_m": start_pt.x_m,
                    "y_m": start_pt.y_m,
                    "end_x_m": end_pt.x_m,
                    "end_y_m": end_pt.y_m,
                    "elevation_m": round(start_elev, 3),
                    "end_elevation_m": st.end_elevation_m,
                    "label": st.label,
                }
                nodes.append(node)
                floor_nodes.append(node)
                stair_nodes_by_floor.setdefault(fl.id, []).append(node)

            # Custom user waypoints
            for custom in fl.nav_nodes:
                node = {
                    "id": custom.id,
                    "building_id": bldg.id,
                    "floor_id": fl.id,
                    "room_id": custom.room_id,
                    "node_type": custom.node_type,
                    "x_m": round(custom.position.x_m, 3),
                    "y_m": round(custom.position.y_m, 3),
                    "elevation_m": custom.elevation_m,
                    "label": custom.label,
                }
                nodes.append(node)
                floor_nodes.append(node)

            # Connect doors/stairs to nearby room centers on the same floor
            room_nodes = [n for n in floor_nodes if n["node_type"] == "room_center"]
            transit_nodes = [n for n in floor_nodes if n["node_type"] in ("door", "exterior_entry", "stair", "waypoint")]
            for tn in transit_nodes:
                # Connect to closest up to 2 room centers (e.g. a door links two adjacent rooms)
                ranked = sorted(
                    room_nodes,
                    key=lambda rn: math.hypot(rn["x_m"] - tn["x_m"], rn["y_m"] - tn["y_m"]),
                )
                for rn in ranked[:2]:
                    dist = round(math.hypot(rn["x_m"] - tn["x_m"], rn["y_m"] - tn["y_m"]), 3)
                    edges.append(
                        {
                            "from_node_id": tn["id"],
                            "to_node_id": rn["id"],
                            "distance_m": dist,
                            "edge_type": "door" if tn["node_type"] in ("door", "exterior_entry") else "walk",
                            "bidirectional": True,
                        }
                    )

        # Inter-floor stair edges (supports single stair object linking two floors OR paired stairs)
        created_stair_pairs: set[tuple[str, str]] = set()
        for fl_id, st_nodes in stair_nodes_by_floor.items():
            for sn in st_nodes:
                target_fl_id = sn.get("target_floor_id")
                if not target_fl_id or target_fl_id not in floor_by_id:
                    continue
                target_stairs = stair_nodes_by_floor.get(target_fl_id, [])
                if target_stairs:
                    closest = min(
                        target_stairs,
                        key=lambda tn: math.hypot(tn["x_m"] - sn["x_m"], tn["y_m"] - sn["y_m"]),
                    )
                    pair_key = tuple(sorted((sn["id"], closest["id"])))
                    if pair_key not in created_stair_pairs:
                        created_stair_pairs.add(pair_key)
                        dz = abs(closest["elevation_m"] - sn["elevation_m"])
                        dxy = math.hypot(closest["x_m"] - sn["x_m"], closest["y_m"] - sn["y_m"])
                        edges.append(
                            {
                                "from_node_id": sn["id"],
                                "to_node_id": closest["id"],
                                "distance_m": round(math.hypot(dxy, dz), 3),
                                "edge_type": "stair",
                                "bidirectional": True,
                            }
                        )
                else:
                    # Auto-create virtual landing node on target floor at exact end landing & elevation
                    target_fl = floor_by_id[target_fl_id]
                    end_x = sn.get("end_x_m", sn["x_m"])
                    end_y = sn.get("end_y_m", sn["y_m"])
                    target_elev = sn.get("end_elevation_m")
                    if target_elev is None:
                        target_elev = target_fl.elevation_m
                        for sec in target_fl.sections:
                            if sec.polygon and point_in_polygon_2d(end_x, end_y, sec.polygon):
                                target_elev = sec.elevation_m
                                break
                    landing_id = f"nav_stair_landing_{bldg.id}_{target_fl_id}_{sn['id']}"
                    landing_node = {
                        "id": landing_id,
                        "building_id": bldg.id,
                        "floor_id": target_fl_id,
                        "room_id": None,
                        "node_type": "stair",
                        "stair_type": sn.get("stair_type", "stairs"),
                        "target_floor_id": fl_id,
                        "x_m": end_x,
                        "y_m": end_y,
                        "elevation_m": round(target_elev, 3),
                        "label": f"Landing {target_fl_id} (from {fl_id})",
                    }
                    nodes.append(landing_node)
                    dxy = math.hypot(end_x - sn["x_m"], end_y - sn["y_m"])
                    dz = abs(target_elev - sn["elevation_m"])
                    edges.append(
                        {
                            "from_node_id": sn["id"],
                            "to_node_id": landing_id,
                            "distance_m": round(max(0.5, math.hypot(dxy, dz)), 3),
                            "edge_type": "stair",
                            "bidirectional": True,
                        }
                    )

    return {"nodes": nodes, "edges": edges}
