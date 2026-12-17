# Ultimate Laser Tag — Map Builder

Standalone web app for creating **Hybrid Outdoor/Indoor (GPS + Satellite)** maps and **Entirely Indoor (Measurement-Based Multi-Level)** floor plans that export directly to a versioned `.ltmap.json` bundle for the **Ultimate Laser Tag Master** system.

## Quick Start (Windows)

Double-click **`Launch-MapBuilder.bat`** (auto-creates `.venv` on first run and opens `http://127.0.0.1:8780` in your browser).

Or run manually from a terminal:

```powershell
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\python run_server.py
```

To expose on your LAN (e.g. for future smartphone LiDAR scan uploads):

```powershell
.\.venv\Scripts\python run_server.py --host 0.0.0.0 --port 8780
```

## Core Features

1. **Free Satellite Imagery (Zero API Keys) + Optional Google/Azure/Mapbox + Offline Fallback**
   - Defaults to **Esri World Imagery (Clarity)** (sharpest free archive aerials), plus **Esri Latest**, **USGS Aerial (US)**, optional labels/OSM street layer, and free **OpenStreetMap Nominatim** address search (or direct `lat, lng` paste).
   - Optional **Keys** button lets you plug in a personal **Google Maps** (Map Tiles API), **Azure Maps** (Microsoft/Bing aerial successor), or **Mapbox** key stored locally in your browser.
   - Includes an **Offline Satellite / Aerial Image Overlay** modal to calibrate a local screenshot or drone image with GPS corners.
2. **Lasso Point Tool for Buildings & Areas**
   - Trace building footprints directly over satellite imagery.
   - Buildings **do not require interior plans** (e.g., a neighbor's house where players can play outside in the yard, with the house interior marked off-limits).
   - Explicitly designate **Outdoor** vs **Indoor** areas and audio profiles so the Master system can trigger indoor vs. outdoor gunshot audio and IR power modes.
3. **Focused Multi-Level Building Floor Plan Editor**
   - Double-click any traced building to open its floor plan editor, **auto-aligned to the building's primary wall angle** while preserving exact GPS coordinates.
   - Also supports **Entirely Indoor Maps** created purely from measurements (`ft/in` default with `m` toggle).
   - Multi-level support (`B1`, `1F`, `2F`, `ROOF`, etc.) with **onion-skin ghost overlay** of adjacent floors.
   - **Every wall is editable later**: drag endpoints, drag whole walls, split walls, type exact lengths (`12' 6"` or `3.8 m`), snap doors/entryways (`Interior`, `Exterior Entryway`, `Archway`, `Locked`), place **stairs/ramps** linking levels, and define named **Rooms**.
4. **Saved Presets & Dynamic Out-of-Bounds (OOB)**
   - Create multiple presets on a saved map (e.g., `"2–8 Players: Host Yard + 1F"` vs `"8–16 Players: Full Block"`).
   - Per-preset custom outer play boundary, per-building policy (`Allowed`, `Yard Only`, `OOB`), per-floor & per-room allow/block toggles, and **dynamic OOB zones**.
   - Built-in **Live Location Tester** lets you click anywhere on the satellite map or floor plan to verify real-time OOB alert messages, boundary warning distance, indoor/outdoor audio profile, and Master `zone_id` resolution.
5. **Smartphone LiDAR Wireframe Import Ready**
   - Built-in `/api/maps/{map_id}/buildings/{building_id}/floors/{floor_id}/import-lidar` endpoint and **LiDAR** modal (with a demo noisy scan loader).
   - Converts scanned wall segments (with auto-squaring and corner snapping) into standard editable `WallSegment` objects (`source: "lidar_scan"`) so users can correct scan drift identically to hand-drawn walls.

## Running Tests

```powershell
.\.venv\Scripts\pytest -v
```

See [MAP_SCHEMA.md](MAP_SCHEMA.md) for the versioned JSON schema, Master import contract, and LiDAR scanner API specification.
