# Ultimate Laser Tag Map Schema (`v1.0.0`)

Portable `.ltmap.json` format designed for seamless import into `Ultimate-laser-tag-software` (Master) and future ingestion from smartphone LiDAR scanning apps.

## 1. Coordinate Systems

- **Geographic Coordinates (`LatLng`)**: WGS84 decimal degrees (`lat`, `lng`).
- **Building-Local Coordinates (`Point2D`)**: Canonical right-handed metric coordinates (`x_m`, `y_m`) in meters, where `+x_m` is right and `+y_m` is up on the floor plan canvas.
- **Geo-Referenced Building Frame**:
  - Every building traced on a hybrid satellite map stores `origin_gps` (footprint centroid) and `rotation_deg` (counter-clockwise angle from East to the building's local `+X` axis, auto-aligned to its longest wall).
  - Any interior coordinate `(x_m, y_m)` maps deterministically to WGS84 `(lat, lng)` and back using `src/mapbuilder/geometry.py`.
- **Display Units**: Stored in meters for exact GPS/LiDAR interoperability; UI defaults to **feet & inches** (`ft`) with an instant toggle to **meters** (`m`).

## 2. Master Export Bundle (`GET /api/maps/{map_id}/export-master`)

```json
{
  "export_format": "ultimate_laser_tag_map_v1",
  "schema_version": "1.0.0",
  "exported_at": "2026-12-16T23:45:00Z",
  "master_summary": {
    "map_id": "sample_neighborhood_hybrid",
    "map_name": "Sample Neighborhood (Hybrid GPS + Indoor)",
    "map_kind": "hybrid",
    "is_outdoor": true,
    "has_indoor_areas": true,
    "gps_bounds": { "north": 30.30782, "south": 30.30718, "east": -97.75152, "west": -97.75248 },
    "supports_indoor_outdoor_audio": true,
    "supports_dynamic_oob": true,
    "presets": [],
    "floors": [],
    "zones": []
  },
  "map": { "...full MapDocument..." }
}
```

## 3. Location Evaluation Contract (`POST /api/maps/{map_id}/evaluate-location`)

Evaluates either GPS `(lat, lng)` or indoor `(building_id, floor_id, x_m, y_m)` against the active preset:

- **`in_bounds`** (`bool`) & **`near_oob_warning`** (`bool`): Drives live player out-of-bounds alerts when players exit the preset boundary, enter a dynamic OOB polygon, step inside an `exterior_only` neighbor's house, or enter a blocked floor/room.
- **`environment`** (`"outdoor" | "indoor"`) & **`audio_profile`** (`"outdoor_open" | "outdoor_courtyard" | "indoor_room" | "indoor_hallway" | "indoor_large" | "basement"`): Drives directional gunshot audio (outdoor vs. indoor sound) and `recommended_ir_power_mode`.
- **`building_id`**, **`floor_id`**, **`zone_id`**: Aligns directly with Master's Unified Location Output Contract (`location-tracking.md`).

## 4. Future Smartphone LiDAR Wireframe Import

Endpoint: `POST /api/maps/{map_id}/buildings/{building_id}/floors/{floor_id}/import-lidar`

```json
{
  "scanner_app": "ios_roomplan_companion",
  "unit": "m",
  "offset_x_m": 0.0,
  "offset_y_m": 0.0,
  "rotation_deg": 0.0,
  "scale": 1.0,
  "snap_endpoints_m": 0.18,
  "snap_orthogonal_deg": 6.0,
  "replace_existing_lidar_walls": true,
  "walls": [
    {
      "start": { "x_m": -4.2, "y_m": -3.0 },
      "end": { "x_m": 4.2, "y_m": -3.0 },
      "thickness_m": 0.15,
      "wall_type": "exterior",
      "confidence": 0.94
    }
  ]
}
```

Imported walls are saved as standard `WallSegment` objects with `source: "lidar_scan"`, making them 100% identical to hand-drawn walls and immediately adjustable in the Floor Plan Editor.
