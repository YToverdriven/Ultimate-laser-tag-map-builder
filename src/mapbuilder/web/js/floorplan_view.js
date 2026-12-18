/* Focused Multi-Level 2D Floor Plan Editor (HTML5 Canvas)
 * Supports:
 * - Semi-transparent geo-referenced Satellite Underlay + live Boundary Corner Editing
 * - Floor Layer Sections with independent elevations & ceiling heights
 * - Strict Layer Isolation + "All Layers" color-coded overlay mode
 * - Open Loft / Loft Railing walls
 * - Resizable Straight, Spiral, and Curved Staircases
 * - Per-floor wall/boundary sync callbacks
 */

import {
  distance2D,
  localToGps,
  pointInPolygon2D,
  polygonArea2D,
  polygonCentroid2D,
  projectPointOnSegment,
} from './geo.js';
import {
  formatArea,
  formatLength,
  formatShortLength,
  parseLengthToMeters,
  slugifyZoneId,
  uid,
} from './units.js';

export const LAYER_PALETTE = [
  '#facc15', // Floor 1 (Yellow)
  '#ef4444', // Floor 2 (Red)
  '#3b82f6', // Floor 3 (Blue)
  '#22c55e', // Floor 4 (Green)
  '#a78bfa', // Floor 5 (Purple)
  '#f97316', // Floor 6 (Orange)
];

export function getFloorLayerColor(floor, sortedIndex = 0) {
  if (floor?.layer_color) return floor.layer_color;
  if (floor?.level_index < 0) return '#94a3b8';
  const idx = Math.max(0, sortedIndex) % LAYER_PALETTE.length;
  return LAYER_PALETTE[idx];
}

export class FloorPlanView {
  constructor(canvasEl, callbacks) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.cb = callbacks;

    this.doc = null;
    this.building = null;
    this.floor = null;
    this.selected = null;
    this.tool = 'select';
    this.displayUnit = 'ft';
    this.gridSnapM = 0.3048; // 1 ft default
    this.viewAllLayers = false;
    this.peekBelow = false;
    this.autoWallsOnSection = true;
    this.placeDoorStyle = 'interior';
    this.placeDoorLocked = false;

    // Satellite Underlay state
    this.showSatUnderlay = false;
    this.satOpacity = 0.35;
    this.tileCache = new Map();
    this.offlineImgEl = null;
    this.offlineImgUrl = null;

    // Camera transform: world (meters, +Y up) <-> screen (px, +Y down)
    this.panX = 400;
    this.panY = 300;
    this.zoom = 38; // px per meter

    // Interaction state
    this.isPanning = false;
    this.spaceDown = false;
    this.panStart = null;
    this.hoverWorld = null;
    this.snappedPoint = null;
    this.snapType = null;

    this.dragState = null;
    this.wallStart = null;
    this.stairStart = null;
    this.draftPoly = [];
    this.measurePts = [];
    this.hoverDoorPreview = null;
    this.testPin = null;

    this._bindEvents();
  }

  _bindEvents() {
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !this._isTyping(e)) this.spaceDown = true;
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.spaceDown = false;
    });

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    this.canvas.addEventListener('mousedown', (e) => this._onMouseDown(e));
    window.addEventListener('mousemove', (e) => this._onMouseMove(e));
    window.addEventListener('mouseup', (e) => this._onMouseUp(e));
    this.canvas.addEventListener('dblclick', (e) => this._onDblClick(e));
  }

  _isTyping(e) {
    const tag = e.target?.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  resize() {
    if (this.canvas.classList.contains('hidden')) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  }

  setContext(doc, building, floor, selected, displayUnit) {
    this.doc = doc;
    this.building = building;
    this.floor = floor;
    this.selected = selected;
    this.displayUnit = displayUnit;
    this.render();
  }

  setTool(tool) {
    this.tool = tool;
    this.cancelDraft();
    this.canvas.style.cursor =
      tool === 'select' || tool === 'edit_bounds' ? 'default' : 'crosshair';
    this._updateFloatingBar();
    this.render();
  }

  setGridSnap(meters) {
    this.gridSnapM = Number(meters) || 0;
    this.render();
  }

  setViewAllLayers(enabled) {
    this.viewAllLayers = Boolean(enabled);
    this.render();
  }

  setPeekBelow(enabled) {
    this.peekBelow = Boolean(enabled);
    this.render();
  }

  _getFloorDirectlyBelow() {
    if (!this.building?.floors?.length || !this.floor) return null;
    const sorted = [...this.building.floors].sort((a, b) => a.level_index - b.level_index);
    const idx = sorted.findIndex((f) => f.id === this.floor.id);
    return idx > 0 ? sorted[idx - 1] : null;
  }

  _isExteriorWallPoint(wall, pt) {
    if (!wall) return false;
    if (wall.wall_type === 'exterior' || wall.source === 'footprint') return true;
    const fp = this.building?.footprint_local || [];
    if (fp.length < 3) return false;
    // Check if point lies along the outer building perimeter
    for (let i = 0; i < fp.length; i++) {
      const a = fp[i];
      const b = fp[(i + 1) % fp.length];
      const proj = projectPointOnSegment(pt.x_m, pt.y_m, a.x_m, a.y_m, b.x_m, b.y_m);
      if (proj.dist <= 0.45) return true;
    }
    // Or check normal sides: one side inside footprint, one side outside footprint
    const dx = wall.end.x_m - wall.start.x_m;
    const dy = wall.end.y_m - wall.start.y_m;
    const len = Math.hypot(dx, dy);
    if (len < 0.05) return false;
    const nx = -dy / len;
    const ny = dx / len;
    const sideA = pointInPolygon2D(pt.x_m + nx * 0.4, pt.y_m + ny * 0.4, fp);
    const sideB = pointInPolygon2D(pt.x_m - nx * 0.4, pt.y_m - ny * 0.4, fp);
    return sideA !== sideB;
  }

  setSatelliteUnderlay(enabled, opacity = null) {
    this.showSatUnderlay = Boolean(enabled);
    if (opacity !== null && Number.isFinite(opacity)) {
      this.satOpacity = Math.max(0.05, Math.min(1, opacity));
    }
    this.render();
  }

  showTestPin(x_m, y_m, evalResult) {
    this.testPin = { x_m, y_m, evalResult };
    this.render();
  }

  cancelDraft() {
    this.wallStart = null;
    this.stairStart = null;
    this.draftPoly = [];
    this.measurePts = [];
    this.hoverDoorPreview = null;
    this._updateFloatingBar();
    this.render();
  }

  undoLastDraftPoint() {
    if (this.draftPoly.length > 0) {
      this.draftPoly.pop();
      this._updateFloatingBar();
      this.render();
    } else if (this.wallStart) {
      this.wallStart = null;
      this._updateFloatingBar();
      this.render();
    } else if (this.stairStart) {
      this.stairStart = null;
      this._updateFloatingBar();
      this.render();
    }
  }

  finishDraft() {
    if (!this.floor) return;
    if (this.draftPoly.length < 3) return;
    const pts = this.draftPoly.map((p) => ({
      x_m: Number(p.x_m.toFixed(4)),
      y_m: Number(p.y_m.toFixed(4)),
    }));
    const tool = this.tool;
    this.draftPoly = [];

    if (tool === 'draw_section') {
      this.floor.sections = this.floor.sections || [];
      const idx = this.floor.sections.length + 1;
      const sec = {
        id: uid('sec'),
        name: `${this.floor.name} Section ${idx}`,
        polygon: pts,
        elevation_m: Number(this.floor.elevation_m || 0),
        ceiling_height_m: Number(this.floor.ceiling_height_m || 2.7432),
        color: '',
        notes: '',
      };
      this.floor.sections.push(sec);
      if (this.autoWallsOnSection) {
        let addedWalls = 0;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          if (distance2D(a, b) < 0.1) continue;
          const dup = (this.floor.walls || []).some(
            (w) =>
              (distance2D(w.start, a) < 0.12 && distance2D(w.end, b) < 0.12) ||
              (distance2D(w.start, b) < 0.12 && distance2D(w.end, a) < 0.12)
          );
          if (!dup) {
            this.floor.walls.push({
              id: uid('wall'),
              start: { x_m: a.x_m, y_m: a.y_m },
              end: { x_m: b.x_m, y_m: b.y_m },
              thickness_m: 0.15,
              wall_type: 'interior',
              source: 'manual',
              label: '',
              blocks_movement: true,
              blocks_ir: true,
              confidence: null,
            });
            addedWalls++;
          }
        }
        this.cb.onToast(
          `Added ${sec.name} + ${addedWalls} editable wall(s). Click any wall to make an Open Loft.`
        );
      } else {
        this.cb.onToast(`Added ${sec.name} (set height in Inspector).`);
      }
      this.cb.onSelect({ type: 'section', id: sec.id });
      this.cb.onDocMutated(true);
    } else if (tool === 'draw_room') {
      const idx = this.floor.rooms.length + 1;
      const room = {
        id: uid('room'),
        zone_id: slugifyZoneId(`${this.floor.id}_room_${idx}`),
        name: `Room ${idx}`,
        polygon: pts,
        environment: this.floor.default_environment || 'indoor',
        audio_profile: this.floor.default_environment === 'outdoor' ? 'outdoor_open' : 'indoor_room',
        allowed_by_default: true,
        color: '#38bdf8',
        notes: '',
      };
      this.floor.rooms.push(room);
      this.cb.onSelect({ type: 'room', id: room.id });
      this.cb.onDocMutated(true);
      this.cb.onToast(`Created ${room.name}.`);
    } else if (tool === 'draw_oob') {
      const preset = this._getActivePreset();
      const zone = {
        id: uid('gzone'),
        zone_id: slugifyZoneId(`${this.floor.id}_oob_${Date.now().toString().slice(-4)}`),
        name: `${this.floor.id} Out-of-Bounds`,
        zone_kind: 'out_of_bounds',
        environment: 'indoor',
        audio_profile: 'indoor_room',
        polygon_gps: [],
        polygon_local: pts,
        building_id: this.building.id,
        floor_id: this.floor.id,
        color: '#ef4444',
        alert_message: `Out of bounds on ${this.floor.name}!`,
        notes: '',
      };
      if (preset) {
        preset.dynamic_oob_zones.push(zone);
        this.cb.onSelect({ type: 'preset_oob', id: zone.id });
      } else {
        this.doc.zones.push(zone);
        this.cb.onSelect({ type: 'zone', id: zone.id });
      }
      this.cb.onDocMutated(true);
      this.cb.onToast(`Added floor OOB zone on ${this.floor.name}.`);
    }

    this._updateFloatingBar();
    this.render();
  }

  fitToContent() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const w = rect.width || 800;
    const h = rect.height || 600;
    const pts = [];

    if (this.building?.footprint_local) {
      pts.push(...this.building.footprint_local);
    }
    const floorsToMeasure = this.viewAllLayers
      ? this.building?.floors || []
      : this.floor
      ? [this.floor]
      : [];
    for (const fl of floorsToMeasure) {
      (fl.sections || []).forEach((s) => pts.push(...(s.polygon || [])));
      (fl.walls || []).forEach((wl) => pts.push(wl.start, wl.end));
      (fl.rooms || []).forEach((rm) => pts.push(...(rm.polygon || [])));
      (fl.stairs || []).forEach((st) => pts.push(st.position));
    }

    if (pts.length < 2) {
      this.zoom = 38;
      this.panX = w / 2;
      this.panY = h / 2;
      this.render();
      return;
    }

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x_m);
      maxX = Math.max(maxX, p.x_m);
      minY = Math.min(minY, p.y_m);
      maxY = Math.max(maxY, p.y_m);
    }
    const spanX = Math.max(4, maxX - minX);
    const spanY = Math.max(4, maxY - minY);
    const pad = 110;
    this.zoom = Math.max(10, Math.min(120, Math.min((w - pad) / spanX, (h - pad) / spanY)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    this.panX = w / 2 - cx * this.zoom;
    this.panY = h / 2 + cy * this.zoom;
    this.render();
  }

  worldToScreen(pt) {
    return {
      x: this.panX + pt.x_m * this.zoom,
      y: this.panY - pt.y_m * this.zoom,
    };
  }

  screenToWorld(sx, sy) {
    return {
      x_m: (sx - this.panX) / this.zoom,
      y_m: (this.panY - sy) / this.zoom,
    };
  }

  _getCanvasPos(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  _snapWorld(rawWorld, anchorPt = null, shiftKey = false, ignoreWallId = null) {
    let pt = { x_m: rawWorld.x_m, y_m: rawWorld.y_m };
    let snapType = null;

    const snapTolWorld = 12 / this.zoom;
    const candidates = [];
    if (this.building?.footprint_local) {
      candidates.push(...this.building.footprint_local);
    }
    if (this.floor) {
      for (const w of this.floor.walls || []) {
        if (w.id === ignoreWallId) continue;
        candidates.push(w.start, w.end);
      }
      for (const s of this.floor.sections || []) {
        candidates.push(...(s.polygon || []));
      }
    }
    if (this.peekBelow && !this.viewAllLayers) {
      const below = this._getFloorDirectlyBelow();
      if (below) {
        for (const w of below.walls || []) candidates.push(w.start, w.end);
        for (const s of below.sections || []) candidates.push(...(s.polygon || []));
        for (const st of below.stairs || []) candidates.push(st.position);
      }
    }
    let bestDist = snapTolWorld;
    let bestCand = null;
    for (const c of candidates) {
      const d = distance2D(pt, c);
      if (d < bestDist) {
        bestDist = d;
        bestCand = c;
      }
    }
    if (bestCand) {
      pt = { x_m: bestCand.x_m, y_m: bestCand.y_m };
      snapType = 'endpoint';
    } else if (this.gridSnapM > 0) {
      pt = {
        x_m: Math.round(pt.x_m / this.gridSnapM) * this.gridSnapM,
        y_m: Math.round(pt.y_m / this.gridSnapM) * this.gridSnapM,
      };
      snapType = 'grid';
    }

    if (shiftKey && anchorPt) {
      const dx = pt.x_m - anchorPt.x_m;
      const dy = pt.y_m - anchorPt.y_m;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.01) {
        const ang = Math.atan2(dy, dx);
        const snappedAng = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4);
        pt = {
          x_m: anchorPt.x_m + dist * Math.cos(snappedAng),
          y_m: anchorPt.y_m + dist * Math.sin(snappedAng),
        };
      }
    }

    return {
      point: {
        x_m: Number(pt.x_m.toFixed(4)),
        y_m: Number(pt.y_m.toFixed(4)),
      },
      snapType,
    };
  }

  _onWheel(e) {
    e.preventDefault();
    const pos = this._getCanvasPos(e);
    const before = this.screenToWorld(pos.x, pos.y);
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    this.zoom = Math.max(8, Math.min(180, this.zoom * factor));
    this.panX = pos.x - before.x_m * this.zoom;
    this.panY = pos.y + before.y_m * this.zoom;
    this.render();
  }

  _getStairHandles(st) {
    const rad = ((st.rotation_deg || 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const halfL = st.stair_type === 'spiral' ? Math.max(st.width_m, st.length_m) / 2 : st.length_m / 2;
    const halfW = st.stair_type === 'spiral' ? halfL : st.width_m / 2;

    const lenPt = {
      x_m: st.position.x_m + cos * halfL,
      y_m: st.position.y_m + sin * halfL,
    };
    const widPt = {
      x_m: st.position.x_m - sin * halfW,
      y_m: st.position.y_m + cos * halfW,
    };
    const rotPt = {
      x_m: st.position.x_m - cos * (halfL + 18 / this.zoom),
      y_m: st.position.y_m - sin * (halfL + 18 / this.zoom),
    };
    return {
      lenScr: this.worldToScreen(lenPt),
      widScr: this.worldToScreen(widPt),
      rotScr: this.worldToScreen(rotPt),
    };
  }

  _onMouseDown(e) {
    if (!this.floor) return;
    const pos = this._getCanvasPos(e);

    if (e.button === 1 || (e.button === 0 && this.spaceDown)) {
      this.isPanning = true;
      this.panStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    if (e.button === 2) {
      if (this.wallStart || this.stairStart || this.draftPoly.length > 0 || this.measurePts.length > 0) {
        this.cancelDraft();
      } else {
        this.isPanning = true;
        this.panStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
        this.canvas.style.cursor = 'grabbing';
      }
      return;
    }

    const rawWorld = this.screenToWorld(pos.x, pos.y);

    if (this.tool === 'edit_bounds') {
      const fp = this.building?.footprint_local || [];
      for (let i = 0; i < fp.length; i++) {
        const sp = this.worldToScreen(fp[i]);
        if (Math.hypot(sp.x - pos.x, sp.y - pos.y) < 12) {
          this.dragState = {
            kind: 'footprint_vertex',
            index: i,
            oldFootprintLocal: fp.map((p) => ({ ...p })),
            moved: false,
          };
          return;
        }
      }
      // Midpoint click inserts a new boundary corner
      for (let i = 0; i < fp.length; i++) {
        const a = fp[i];
        const b = fp[(i + 1) % fp.length];
        const mid = { x_m: (a.x_m + b.x_m) / 2, y_m: (a.y_m + b.y_m) / 2 };
        const mp = this.worldToScreen(mid);
        if (Math.hypot(mp.x - pos.x, mp.y - pos.y) < 10) {
          const oldFootprintLocal = fp.map((p) => ({ ...p }));
          fp.splice(i + 1, 0, {
            x_m: Number(mid.x_m.toFixed(4)),
            y_m: Number(mid.y_m.toFixed(4)),
          });
          this._syncFootprintGps();
          this.dragState = {
            kind: 'footprint_vertex',
            index: i + 1,
            oldFootprintLocal,
            moved: true,
          };
          this.render();
          return;
        }
      }
      return;
    }

    if (this.tool === 'test_location') {
      this.cb.onTestLocation({
        building_id: this.building.id,
        floor_id: this.floor.id,
        x_m: Number(rawWorld.x_m.toFixed(3)),
        y_m: Number(rawWorld.y_m.toFixed(3)),
      });
      return;
    }

    if (this.tool === 'place_stair') {
      this.cb.onOverlayBar({
        html: this.stairStart
          ? `
            <span><strong>Place Stairs:</strong> Click end point (top of stairs). Hold Shift for 45°/90° snap.</span>
            <button id="btnCancelStair" class="btn btn-sm">Cancel</button>
          `
          : `<span><strong>Place Stairs:</strong> Click start point (bottom of stairs), then end point (top). Stairs automatically show on both connected levels.</span>`,
        bind: (el) => {
          el.querySelector('#btnCancelStair')?.addEventListener('click', () => this.cancelDraft());
        },
      });
      return;
    }

    if (this.tool === 'measure') {
      const snapped = this._snapWorld(rawWorld, this.measurePts[0], e.shiftKey).point;
      if (this.measurePts.length >= 2) this.measurePts = [];
      this.measurePts.push(snapped);
      this._updateFloatingBar();
      this.render();
      return;
    }

    if (this.tool === 'draw_wall') {
      const { point } = this._snapWorld(rawWorld, this.wallStart, e.shiftKey);
      if (!this.wallStart) {
        this.wallStart = point;
      } else if (distance2D(this.wallStart, point) >= 0.08) {
        this._commitWall(this.wallStart, point);
        this.wallStart = point;
      }
      this._updateFloatingBar();
      this.render();
      return;
    }

    if (this.tool === 'draw_room' || this.tool === 'draw_oob' || this.tool === 'draw_section') {
      const anchor = this.draftPoly[this.draftPoly.length - 1] || null;
      const { point } = this._snapWorld(rawWorld, anchor, e.shiftKey);
      if (this.draftPoly.length >= 3) {
        const firstScr = this.worldToScreen(this.draftPoly[0]);
        if (Math.hypot(firstScr.x - pos.x, firstScr.y - pos.y) < 14) {
          this.finishDraft();
          return;
        }
      }
      this.draftPoly.push(point);
      this._updateFloatingBar();
      this.render();
      return;
    }

    if (this.tool === 'place_door') {
      const hit = this._findWallNear(rawWorld, 16 / this.zoom);
      if (!hit) {
        this.cb.onToast('Click directly on a wall to place a door.', true);
        return;
      }
      const isExt = this._isExteriorWallPoint(hit.wall, { x_m: hit.x_m, y_m: hit.y_m });
      const style = this.placeDoorStyle || 'interior';
      const defaultWidths = {
        interior: 0.9144,      // 3 ft
        double_door: 1.8288,   // 6 ft
        sliding_door: 1.8288,  // 6 ft
        garage_door: 4.8768,   // 16 ft (2-car)
        archway: 1.2192,       // 4 ft
      };
      const defaultLabels = {
        interior: isExt ? 'Exterior Door' : 'Interior Door',
        double_door: isExt ? 'Exterior Double Door' : 'Double Door',
        sliding_door: isExt ? 'Exterior Sliding Door' : 'Sliding Glass Door',
        garage_door: 'Garage Door',
        archway: 'Open Archway',
      };
      const door = {
        id: uid('door'),
        wall_id: hit.wall.id,
        offset_ratio: Number(Math.max(0.05, Math.min(0.95, hit.t)).toFixed(4)),
        width_m: defaultWidths[style] || 0.9144,
        door_type: style,
        swing_side: 1,
        hinge_side: 'start',
        is_exterior: isExt,
        is_locked: Boolean(this.placeDoorLocked),
        label: defaultLabels[style] || 'Door',
        is_open: !this.placeDoorLocked,
      };
      this.floor.doors.push(door);
      this.cb.onSelect({ type: 'door', id: door.id });
      this.cb.onDocMutated(true);
      this.render();
      return;
    }

    if (this.tool === 'place_stair') {
      const { point } = this._snapWorld(rawWorld, this.stairStart, e.shiftKey);
      if (!this.stairStart) {
        this.stairStart = point;
        this._updateFloatingBar();
        this.render();
        return;
      }
      const dx = point.x_m - this.stairStart.x_m;
      const dy = point.y_m - this.stairStart.y_m;
      const len = Math.hypot(dx, dy);
      if (len < 0.35) {
        this.cb.onToast('Click an end point further from the start point to set staircase length.', true);
        return;
      }
      const rotDeg = Number(((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(1));
      const mid = {
        x_m: Number(((this.stairStart.x_m + point.x_m) / 2).toFixed(4)),
        y_m: Number(((this.stairStart.y_m + point.y_m) / 2).toFixed(4)),
      };
      const sortedFloors = [...(this.building.floors || [])].sort(
        (a, b) => a.level_index - b.level_index
      );
      const curIdx = sortedFloors.findIndex((f) => f.id === this.floor.id);
      const nextFloor =
        sortedFloors[curIdx + 1] || sortedFloors[curIdx - 1] || null;
      const stair = {
        id: uid('stair'),
        position: mid,
        width_m: 1.2,
        length_m: Number(Math.min(25, len).toFixed(3)),
        rotation_deg: rotDeg,
        stair_type: 'stairs',
        curve_angle_deg: 90,
        start_elevation_m: null,
        end_elevation_m: null,
        rise_height_m: null,
        target_floor_id: nextFloor ? nextFloor.id : '',
        label: nextFloor ? `${this.floor.id} ↔ ${nextFloor.id}` : 'Stairs',
      };
      this._syncStairElevations(stair, this.floor);
      this.floor.stairs.push(stair);
      this.stairStart = null;
      this.cb.onSelect({ type: 'stair', id: stair.id, ownerFloorId: this.floor.id });
      this.cb.onDocMutated(true);
      this._updateFloatingBar();
      this.render();
      return;
    }

    if (this.tool === 'select') {
      this._handleSelectMouseDown(pos, rawWorld);
    }
  }

  _handleSelectMouseDown(pos, rawWorld) {
    // 1. Handles on selected wall
    if (this.selected?.type === 'wall') {
      const wall = (this.floor.walls || []).find((w) => w.id === this.selected.id);
      if (wall) {
        const sPt = this.worldToScreen(wall.start);
        const ePt = this.worldToScreen(wall.end);
        if (Math.hypot(sPt.x - pos.x, sPt.y - pos.y) < 11) {
          this.dragState = {
            kind: 'wall_start',
            wall,
            origStart: { ...wall.start },
            origEnd: { ...wall.end },
            moved: false,
          };
          return;
        }
        if (Math.hypot(ePt.x - pos.x, ePt.y - pos.y) < 11) {
          this.dragState = {
            kind: 'wall_end',
            wall,
            origStart: { ...wall.start },
            origEnd: { ...wall.end },
            moved: false,
          };
          return;
        }
      }
    }

    // 2. Handles on selected stair (resize length, resize width, rotate) — works on both connected floors
    if (this.selected?.type === 'stair') {
      const found = this._findStairById(this.selected.id, this.selected.ownerFloorId);
      const st = found?.stair;
      if (st) {
        const h = this._getStairHandles(st);
        if (Math.hypot(h.lenScr.x - pos.x, h.lenScr.y - pos.y) < 10) {
          this.dragState = { kind: 'stair_len', stair: st, moved: false };
          return;
        }
        if (Math.hypot(h.widScr.x - pos.x, h.widScr.y - pos.y) < 10) {
          this.dragState = { kind: 'stair_wid', stair: st, moved: false };
          return;
        }
        if (Math.hypot(h.rotScr.x - pos.x, h.rotScr.y - pos.y) < 10) {
          this.dragState = { kind: 'stair_rot', stair: st, moved: false };
          return;
        }
      }
    }

    // 3. Handles on selected room or floor section vertices
    if (this.selected?.type === 'room') {
      const room = (this.floor.rooms || []).find((r) => r.id === this.selected.id);
      if (room) {
        for (let i = 0; i < room.polygon.length; i++) {
          const vp = this.worldToScreen(room.polygon[i]);
          if (Math.hypot(vp.x - pos.x, vp.y - pos.y) < 10) {
            this.dragState = { kind: 'poly_vertex', poly: room.polygon, index: i, moved: false };
            return;
          }
        }
      }
    }

    if (this.selected?.type === 'section') {
      const sec = (this.floor.sections || []).find((s) => s.id === this.selected.id);
      if (sec) {
        for (let i = 0; i < sec.polygon.length; i++) {
          const vp = this.worldToScreen(sec.polygon[i]);
          if (Math.hypot(vp.x - pos.x, vp.y - pos.y) < 10) {
            this.dragState = { kind: 'poly_vertex', poly: sec.polygon, index: i, moved: false };
            return;
          }
        }
      }
    }

    // 4. Hit-test doors
    for (const door of this.floor.doors || []) {
      const wall = (this.floor.walls || []).find((w) => w.id === door.wall_id);
      if (!wall) continue;
      const dp = {
        x_m: wall.start.x_m + (wall.end.x_m - wall.start.x_m) * door.offset_ratio,
        y_m: wall.start.y_m + (wall.end.y_m - wall.start.y_m) * door.offset_ratio,
      };
      const sp = this.worldToScreen(dp);
      if (Math.hypot(sp.x - pos.x, sp.y - pos.y) < 13) {
        this.cb.onSelect({ type: 'door', id: door.id });
        this.dragState = { kind: 'door', door, wall, moved: false };
        return;
      }
    }

    // 5. Hit-test stairs (owned on this floor OR incoming from another connected floor)
    for (const entry of this._getVisibleStairsForFloor(this.floor)) {
      const st = entry.stair;
      const sp = this.worldToScreen(st.position);
      const hitRad = Math.max(18, (Math.max(st.length_m, st.width_m) * this.zoom) / 2);
      if (Math.hypot(sp.x - pos.x, sp.y - pos.y) < hitRad) {
        this.cb.onSelect({ type: 'stair', id: st.id, ownerFloorId: entry.ownerFloor.id });
        this.dragState = {
          kind: 'stair',
          stair: st,
          offsetX: rawWorld.x_m - st.position.x_m,
          offsetY: rawWorld.y_m - st.position.y_m,
          moved: false,
        };
        return;
      }
    }

    // 6. Hit-test walls
    const wallHit = this._findWallNear(rawWorld, 11 / this.zoom);
    if (wallHit) {
      this.cb.onSelect({ type: 'wall', id: wallHit.wall.id });
      this.dragState = {
        kind: 'wall_body',
        wall: wallHit.wall,
        originWorld: rawWorld,
        origStart: { ...wallHit.wall.start },
        origEnd: { ...wallHit.wall.end },
        moved: false,
      };
      return;
    }

    // 7. Hit-test floor OOB zones
    for (const oz of this._getFloorOobZones(this.floor)) {
      if (pointInPolygon2D(rawWorld.x_m, rawWorld.y_m, oz.polygon_local)) {
        this.cb.onSelect({ type: oz._selType, id: oz.id });
        return;
      }
    }

    // 8. Hit-test rooms
    for (const room of this.floor.rooms || []) {
      if (pointInPolygon2D(rawWorld.x_m, rawWorld.y_m, room.polygon)) {
        this.cb.onSelect({ type: 'room', id: room.id });
        return;
      }
    }

    // 9. Hit-test floor sections
    for (const sec of this.floor.sections || []) {
      if (pointInPolygon2D(rawWorld.x_m, rawWorld.y_m, sec.polygon)) {
        this.cb.onSelect({ type: 'section', id: sec.id });
        return;
      }
    }

    this.cb.onSelect(null);
  }

  _syncFootprintGps() {
    if (!this.building?.origin_gps || !this.building?.footprint_local) return;
    this.building.footprint_gps = this.building.footprint_local.map((pt) =>
      localToGps(pt, this.building.origin_gps, this.building.rotation_deg || 0)
    );
  }

  _onMouseMove(e) {
    if (this.canvas.classList.contains('hidden')) return;

    if (this.isPanning && this.panStart) {
      this.panX = this.panStart.panX + (e.clientX - this.panStart.x);
      this.panY = this.panStart.panY + (e.clientY - this.panStart.y);
      this.render();
      return;
    }

    const rect = this.canvas.getBoundingClientRect();
    if (
      !this.dragState &&
      (e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom)
    ) {
      return;
    }

    const pos = this._getCanvasPos(e);
    const rawWorld = this.screenToWorld(pos.x, pos.y);
    this.hoverWorld = rawWorld;

    this.cb.onCoordsHover(
      `X: ${formatLength(rawWorld.x_m, this.displayUnit)}, Y: ${formatLength(
        rawWorld.y_m,
        this.displayUnit
      )}`
    );

    if (this.dragState) {
      this._handleDragMove(rawWorld, e.shiftKey);
      this.render();
      return;
    }

    if (this.tool === 'draw_wall' || this.tool === 'place_stair') {
      const anchor = this.tool === 'place_stair' ? this.stairStart : this.wallStart;
      const snap = this._snapWorld(rawWorld, anchor, e.shiftKey);
      this.snappedPoint = snap.point;
      this.snapType = snap.snapType;
      this.render();
    } else if (
      this.tool === 'draw_room' ||
      this.tool === 'draw_oob' ||
      this.tool === 'draw_section' ||
      this.tool === 'measure'
    ) {
      const anchor =
        this.tool === 'measure'
          ? this.measurePts[0]
          : this.draftPoly[this.draftPoly.length - 1] || null;
      const snap = this._snapWorld(rawWorld, anchor, e.shiftKey);
      this.snappedPoint = snap.point;
      this.snapType = snap.snapType;
      this.render();
    } else if (this.tool === 'place_door') {
      this.hoverDoorPreview = this._findWallNear(rawWorld, 18 / this.zoom);
      this.render();
    } else {
      this.snappedPoint = null;
      this.snapType = null;
    }
  }

  _handleDragMove(rawWorld, shiftKey) {
    const d = this.dragState;
    if (d.kind === 'footprint_vertex') {
      const fp = this.building.footprint_local;
      const prev = fp[(d.index - 1 + fp.length) % fp.length];
      const { point } = this._snapWorld(rawWorld, prev, shiftKey);
      fp[d.index] = point;
      this._syncFootprintGps();
      d.moved = true;
    } else if (d.kind === 'wall_start') {
      const { point } = this._snapWorld(rawWorld, d.wall.end, shiftKey, d.wall.id);
      d.wall.start = point;
      d.moved = true;
    } else if (d.kind === 'wall_end') {
      const { point } = this._snapWorld(rawWorld, d.wall.start, shiftKey, d.wall.id);
      d.wall.end = point;
      d.moved = true;
    } else if (d.kind === 'wall_body') {
      let dx = rawWorld.x_m - d.originWorld.x_m;
      let dy = rawWorld.y_m - d.originWorld.y_m;
      if (this.gridSnapM > 0) {
        dx = Math.round(dx / this.gridSnapM) * this.gridSnapM;
        dy = Math.round(dy / this.gridSnapM) * this.gridSnapM;
      }
      d.wall.start = {
        x_m: Number((d.origStart.x_m + dx).toFixed(4)),
        y_m: Number((d.origStart.y_m + dy).toFixed(4)),
      };
      d.wall.end = {
        x_m: Number((d.origEnd.x_m + dx).toFixed(4)),
        y_m: Number((d.origEnd.y_m + dy).toFixed(4)),
      };
      d.moved = true;
    } else if (d.kind === 'door') {
      const proj = projectPointOnSegment(
        rawWorld.x_m,
        rawWorld.y_m,
        d.wall.start.x_m,
        d.wall.start.y_m,
        d.wall.end.x_m,
        d.wall.end.y_m
      );
      d.door.offset_ratio = Number(Math.max(0.04, Math.min(0.96, proj.t)).toFixed(4));
      d.moved = true;
    } else if (d.kind === 'stair') {
      const { point } = this._snapWorld({
        x_m: rawWorld.x_m - d.offsetX,
        y_m: rawWorld.y_m - d.offsetY,
      });
      d.stair.position = point;
      d.moved = true;
    } else if (d.kind === 'stair_len') {
      const dist = Math.max(0.5, Math.min(25, distance2D(d.stair.position, rawWorld) * 2));
      const snapped = this.gridSnapM > 0 ? Math.max(0.5, Math.round(dist / this.gridSnapM) * this.gridSnapM) : dist;
      d.stair.length_m = Number(snapped.toFixed(3));
      if (d.stair.stair_type === 'spiral') d.stair.width_m = d.stair.length_m;
      d.moved = true;
    } else if (d.kind === 'stair_wid') {
      const dist = Math.max(0.4, Math.min(12, distance2D(d.stair.position, rawWorld) * 2));
      const snapped = this.gridSnapM > 0 ? Math.max(0.4, Math.round(dist / this.gridSnapM) * this.gridSnapM) : dist;
      d.stair.width_m = Number(snapped.toFixed(3));
      if (d.stair.stair_type === 'spiral') d.stair.length_m = d.stair.width_m;
      d.moved = true;
    } else if (d.kind === 'stair_rot') {
      const ang = (Math.atan2(
        d.stair.position.y_m - rawWorld.y_m,
        d.stair.position.x_m - rawWorld.x_m
      ) * 180) / Math.PI;
      d.stair.rotation_deg = shiftKey ? Math.round(ang / 15) * 15 : Number(ang.toFixed(1));
      d.moved = true;
    } else if (d.kind === 'poly_vertex') {
      const { point } = this._snapWorld(rawWorld, null, shiftKey);
      d.poly[d.index] = point;
      d.moved = true;
    }
  }

  _onMouseUp() {
    if (this.isPanning) {
      this.isPanning = false;
      this.panStart = null;
      this.canvas.style.cursor =
        this.tool === 'select' || this.tool === 'edit_bounds' ? 'default' : 'crosshair';
    }
    if (this.dragState) {
      const finished = this.dragState;
      this.dragState = null;
      if (finished.moved) {
        if (
          finished.kind === 'stair' ||
          finished.kind === 'stair_len' ||
          finished.kind === 'stair_wid' ||
          finished.kind === 'stair_rot'
        ) {
          const found = this._findStairById(finished.stair.id);
          if (found) this._syncStairElevations(found.stair, found.ownerFloor);
        }
        this.cb.onDocMutated(true);
        if (
          finished.kind === 'wall_start' ||
          finished.kind === 'wall_end' ||
          finished.kind === 'wall_body'
        ) {
          this.cb.onWallAdjusted?.(this.building, this.floor, {
            wall: finished.wall,
            oldStart: finished.origStart,
            oldEnd: finished.origEnd,
            newStart: { ...finished.wall.start },
            newEnd: { ...finished.wall.end },
          });
        } else if (finished.kind === 'footprint_vertex') {
          this.cb.onFootprintAdjusted?.(this.building, finished.oldFootprintLocal);
        }
      }
    }
  }

  _onDblClick() {
    if (
      (this.tool === 'draw_room' || this.tool === 'draw_oob' || this.tool === 'draw_section') &&
      this.draftPoly.length >= 3
    ) {
      this.finishDraft();
    } else if (this.tool === 'draw_wall' && this.wallStart) {
      this.wallStart = null;
      this._updateFloatingBar();
      this.render();
    }
  }

  _commitWall(start, end) {
    const wall = {
      id: uid('wall'),
      start: { x_m: Number(start.x_m.toFixed(4)), y_m: Number(start.y_m.toFixed(4)) },
      end: { x_m: Number(end.x_m.toFixed(4)), y_m: Number(end.y_m.toFixed(4)) },
      thickness_m: 0.15,
      wall_type: 'interior',
      source: 'manual',
      label: '',
      blocks_movement: true,
      blocks_ir: true,
      confidence: null,
    };
    this.floor.walls.push(wall);
    this.cb.onSelect({ type: 'wall', id: wall.id });
    this.cb.onDocMutated(true);
  }

  _commitExactWallLength(lenMeters) {
    if (!this.wallStart || !Number.isFinite(lenMeters) || lenMeters <= 0.05) return;
    const target =
      this.snappedPoint ||
      this.hoverWorld || { x_m: this.wallStart.x_m + 1, y_m: this.wallStart.y_m };
    let dx = target.x_m - this.wallStart.x_m;
    let dy = target.y_m - this.wallStart.y_m;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-4) {
      dx = 1;
      dy = 0;
    } else {
      dx /= dist;
      dy /= dist;
    }
    const end = {
      x_m: Number((this.wallStart.x_m + dx * lenMeters).toFixed(4)),
      y_m: Number((this.wallStart.y_m + dy * lenMeters).toFixed(4)),
    };
    this._commitWall(this.wallStart, end);
    this.wallStart = end;
    this._updateFloatingBar();
    this.render();
  }

  _findWallNear(worldPt, tolM) {
    let best = null;
    for (const wall of this.floor?.walls || []) {
      const proj = projectPointOnSegment(
        worldPt.x_m,
        worldPt.y_m,
        wall.start.x_m,
        wall.start.y_m,
        wall.end.x_m,
        wall.end.y_m
      );
      if (proj.dist <= tolM && (!best || proj.dist < best.dist)) {
        best = { wall, ...proj };
      }
    }
    return best;
  }

  _getActivePreset() {
    if (!this.doc?.active_preset_id || !this.doc?.presets?.length) return null;
    return this.doc.presets.find((p) => p.id === this.doc.active_preset_id) || null;
  }

  _getFloorOobZones(targetFloor) {
    const out = [];
    for (const z of this.doc?.zones || []) {
      if (
        z.zone_kind === 'out_of_bounds' &&
        z.polygon_local?.length >= 3 &&
        (!z.building_id || z.building_id === this.building?.id) &&
        (!z.floor_id || z.floor_id === targetFloor?.id)
      ) {
        out.push({ ...z, _selType: 'zone' });
      }
    }
    const preset = this._getActivePreset();
    for (const z of preset?.dynamic_oob_zones || []) {
      if (
        z.polygon_local?.length >= 3 &&
        (!z.building_id || z.building_id === this.building?.id) &&
        (!z.floor_id || z.floor_id === targetFloor?.id)
      ) {
        out.push({ ...z, _selType: 'preset_oob' });
      }
    }
    return out;
  }

  _updateFloatingBar() {
    if (this.tool === 'edit_bounds') {
      this.cb.onOverlayBar({
        html: `
          <span><strong>Edit Building Boundary:</strong> Drag orange corners to adjust, or drag small midpoint dots to add a corner. Turn on <em>Sat Underlay</em> to align over imagery.</span>
          <button id="btnDoneBounds" class="btn btn-primary btn-sm">Done Editing</button>
        `,
        bind: (el) => {
          el.querySelector('#btnDoneBounds')?.addEventListener('click', () => {
            this.cb.onToolReset?.();
          });
        },
      });
      return;
    }

    if (this.tool === 'draw_wall') {
      this.cb.onOverlayBar({
        html: this.wallStart
          ? `
            <span><strong>Draw Wall</strong> (Shift = 45°/90°, Right-click = stop)</span>
            <input id="exactWallLen" type="text" placeholder="Exact len e.g. 12' 6&quot;" style="width:130px" />
            <button id="btnApplyExactLen" class="btn btn-primary btn-sm">Place Wall</button>
            <button id="btnStopWall" class="btn btn-sm">Stop Chain</button>
          `
          : `<span><strong>Draw Wall:</strong> Click to place start point. Hold Shift for 45°/90° snap.</span>`,
        bind: (el) => {
          const inp = el.querySelector('#exactWallLen');
          const apply = () => {
            const m = parseLengthToMeters(inp.value, this.displayUnit);
            if (m && m > 0.05) {
              this._commitExactWallLength(m);
            } else {
              this.cb.onToast('Enter a valid length like 12\' 6" or 3.5 m', true);
            }
          };
          el.querySelector('#btnApplyExactLen')?.addEventListener('click', apply);
          inp?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              apply();
            }
          });
          el.querySelector('#btnStopWall')?.addEventListener('click', () => this.cancelDraft());
        },
      });
      return;
    }

    if (this.tool === 'place_door') {
      const opts = [
        ['interior', 'Single'],
        ['double_door', 'Double'],
        ['sliding_door', 'Sliding'],
        ['garage_door', 'Garage'],
        ['archway', 'Archway'],
      ];
      const btns = opts
        .map(
          ([id, lbl]) =>
            `<button type="button" class="btn btn-sm ${
              this.placeDoorStyle === id ? 'active' : ''
            }" data-door-style="${id}">${lbl}</button>`
        )
        .join('');
      this.cb.onOverlayBar({
        html: `
          <span><strong>Add Door</strong> (auto-detects exterior walls):</span>
          ${btns}
          <label class="inline-label" style="color:#fca5a5;">
            <input id="chkPlaceLocked" type="checkbox" ${this.placeDoorLocked ? 'checked' : ''} /> Locked
          </label>
        `,
        bind: (el) => {
          el.querySelectorAll('[data-door-style]').forEach((b) => {
            b.addEventListener('click', () => {
              this.placeDoorStyle = b.dataset.doorStyle;
              this._updateFloatingBar();
              this.render();
            });
          });
          el.querySelector('#chkPlaceLocked')?.addEventListener('change', (e) => {
            this.placeDoorLocked = e.target.checked;
            this.render();
          });
        },
      });
      return;
    }

    if (this.tool === 'draw_room' || this.tool === 'draw_oob' || this.tool === 'draw_section') {
      const label =
        this.tool === 'draw_section'
          ? `Draw Floor Area (${this.floor?.id || ''})`
          : this.tool === 'draw_room'
          ? 'Draw Room Polygon'
          : 'Draw Floor OOB Zone';
      const cnt = this.draftPoly.length;
      const areaTxt =
        cnt >= 3 ? ` • ${formatArea(polygonArea2D(this.draftPoly), this.displayUnit)}` : '';
      const autoWallToggle =
        this.tool === 'draw_section'
          ? `<label class="inline-label"><input id="chkAutoWalls" type="checkbox" ${
              this.autoWallsOnSection ? 'checked' : ''
            } /> Auto-Walls</label>`
          : '';
      this.cb.onOverlayBar({
        html: `
          <span><strong>${label}</strong> (${cnt} pts${areaTxt})</span>
          ${autoWallToggle}
          <button id="btnFpUndoPt" class="btn btn-sm" ${cnt === 0 ? 'disabled' : ''}>Undo Point</button>
          <button id="btnFpFinish" class="btn btn-primary btn-sm" ${cnt < 3 ? 'disabled' : ''}>Finish Shape</button>
          <button id="btnFpCancel" class="btn btn-sm">Cancel</button>
        `,
        bind: (el) => {
          el.querySelector('#chkAutoWalls')?.addEventListener('change', (e) => {
            this.autoWallsOnSection = e.target.checked;
          });
          el.querySelector('#btnFpUndoPt')?.addEventListener('click', () => this.undoLastDraftPoint());
          el.querySelector('#btnFpFinish')?.addEventListener('click', () => this.finishDraft());
          el.querySelector('#btnFpCancel')?.addEventListener('click', () => this.cancelDraft());
        },
      });
      return;
    }

    if (this.tool === 'place_stair') {
      this.cb.onOverlayBar({
        html: this.stairStart
          ? `
            <span><strong>Place Stairs:</strong> Click end point (top of stairs). Hold Shift for 45°/90° snap.</span>
            <button id="btnCancelStair" class="btn btn-sm">Cancel</button>
          `
          : `<span><strong>Place Stairs:</strong> Click start point (bottom of stairs), then end point (top). Stairs automatically show on both connected levels.</span>`,
        bind: (el) => {
          el.querySelector('#btnCancelStair')?.addEventListener('click', () => this.cancelDraft());
        },
      });
      return;
    }

    if (this.tool === 'measure') {
      let msg = '<strong>Measure Ruler:</strong> Click two points to measure.';
      if (this.measurePts.length === 2) {
        const d = distance2D(this.measurePts[0], this.measurePts[1]);
        msg = `<strong>Measured:</strong> ${formatLength(d, 'ft')} (${formatLength(d, 'm')})`;
      }
      this.cb.onOverlayBar({ html: `<span>${msg}</span>`, bind: () => {} });
      return;
    }

    this.cb.onOverlayBar(null);
  }

  /* ---------------- SATELLITE UNDERLAY RENDERING ---------------- */
  _drawSatelliteUnderlay(ctx, w, h) {
    if (!this.showSatUnderlay || !this.building?.origin_gps) return;
    const origin = this.building.origin_gps;
    const rotRad = ((this.building.rotation_deg || 0) * Math.PI) / 180;
    const originScr = this.worldToScreen({ x_m: 0, y_m: 0 });

    const tileCfg = this.cb.getSatelliteTileConfig?.() || {};
    const urlTemplate = tileCfg.urlTemplate;
    if (!urlTemplate) return;

    const latRad = (origin.lat * Math.PI) / 180;
    const cosLat = Math.max(0.01, Math.cos(latRad));
    const maxNativeZoom = tileCfg.maxNativeZoom || 19;

    // Pick Web Mercator zoom matching current canvas px/meter
    const idealZ = Math.round(Math.log2((156543.03392 * cosLat * this.zoom)));
    const z = Math.max(14, Math.min(maxNativeZoom, idealZ));
    const n = Math.pow(2, z);
    const mPerMercPx = (156543.03392 * cosLat) / n;
    const tileScale = mPerMercPx * this.zoom; // canvas px per Mercator tile px

    const originMercX = ((origin.lng + 180) / 360) * 256 * n;
    const originMercY =
      ((1 - Math.log(Math.tan(latRad) + 1 / cosLat) / Math.PI) / 2) * 256 * n;

    // Determine radius of tiles needed to cover viewport
    const diagPx = Math.hypot(w, h);
    const mercRadius = diagPx / Math.max(0.05, tileScale);
    const minTx = Math.floor((originMercX - mercRadius) / 256);
    const maxTx = Math.floor((originMercX + mercRadius) / 256);
    const minTy = Math.floor((originMercY - mercRadius) / 256);
    const maxTy = Math.floor((originMercY + mercRadius) / 256);

    // Safety cap on tile count
    if ((maxTx - minTx + 1) * (maxTy - minTy + 1) > 49) return;

    ctx.save();
    ctx.globalAlpha = this.satOpacity;
    ctx.translate(originScr.x, originScr.y);
    ctx.rotate(rotRad);

    for (let tx = minTx; tx <= maxTx; tx++) {
      for (let ty = minTy; ty <= maxTy; ty++) {
        if (tx < 0 || ty < 0 || tx >= n || ty >= n) continue;
        const url = urlTemplate
          .replace('{z}', String(z))
          .replace('{x}', String(tx))
          .replace('{y}', String(ty));
        let entry = this.tileCache.get(url);
        if (!entry) {
          const img = new Image();
          entry = { img, loaded: false };
          this.tileCache.set(url, entry);
          img.onload = () => {
            entry.loaded = true;
            this.render();
          };
          img.src = url;
        }
        if (entry.loaded) {
          const drawX = (tx * 256 - originMercX) * tileScale;
          const drawY = (ty * 256 - originMercY) * tileScale;
          const drawSize = 256 * tileScale + 0.6;
          ctx.drawImage(entry.img, drawX, drawY, drawSize, drawSize);
        }
      }
    }

    ctx.restore();
  }

  render() {
    if (this.canvas.classList.contains('hidden')) return;
    const ctx = this.ctx;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const w = rect.width || 800;
    const h = rect.height || 600;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0c1118';
    ctx.fillRect(0, 0, w, h);

    // 0. Semi-transparent Satellite Imagery Underlay
    this._drawSatelliteUnderlay(ctx, w, h);

    this._drawGrid(ctx, w, h);

    if (!this.building || !this.floor) {
      ctx.fillStyle = '#93a4bc';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Select a building with an interior floor plan to edit.', w / 2, h / 2);
      return;
    }

    // 1. Satellite Footprint Reference Outline (and draggable handles when Edit Bounds tool is active)
    if (this.building.footprint_local?.length >= 3) {
      const editingBounds = this.tool === 'edit_bounds';
      this._drawPoly(ctx, this.building.footprint_local, {
        stroke: editingBounds ? '#fbbf24' : 'rgba(245, 158, 11, 0.72)',
        fill: editingBounds ? 'rgba(245, 158, 11, 0.10)' : 'rgba(245, 158, 11, 0.04)',
        lineWidth: editingBounds ? 2.5 : 1.8,
        dash: [8, 5],
      });
      if (editingBounds) {
        const fp = this.building.footprint_local;
        for (let i = 0; i < fp.length; i++) {
          const sp = this.worldToScreen(fp[i]);
          this._drawHandle(ctx, sp.x, sp.y, '#f59e0b');
          const next = fp[(i + 1) % fp.length];
          const mid = this.worldToScreen({
            x_m: (fp[i].x_m + next.x_m) / 2,
            y_m: (fp[i].y_m + next.y_m) / 2,
          });
          ctx.save();
          ctx.fillStyle = 'rgba(245, 158, 11, 0.7)';
          ctx.beginPath();
          ctx.arc(mid.x, mid.y, 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    // 1b. Optional "Peek Below" dim non-interactive reference of ONLY the single floor directly beneath
    if (this.peekBelow && !this.viewAllLayers) {
      const below = this._getFloorDirectlyBelow();
      if (below) {
        ctx.save();
        ctx.globalAlpha = 0.24;
        for (const sec of below.sections || []) {
          this._drawPoly(ctx, sec.polygon, {
            stroke: '#94a3b8',
            fill: 'rgba(148, 163, 184, 0.08)',
            lineWidth: 1.5,
            dash: [4, 4],
          });
        }
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        for (const bw of below.walls || []) {
          const a = this.worldToScreen(bw.start);
          const b = this.worldToScreen(bw.end);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 2. Determine which floor(s) to render:
    // Strict isolation when a single layer is active; all color-coded layers ONLY when viewAllLayers === true!
    const sortedFloors = [...(this.building.floors || [])].sort(
      (a, b) => a.level_index - b.level_index
    );
    const floorsToRender = this.viewAllLayers
      ? sortedFloors
      : [this.floor];

    const preset = this._getActivePreset();

    for (const fl of floorsToRender) {
      const layerIdx = sortedFloors.findIndex((x) => x.id === fl.id);
      const layerColor = getFloorLayerColor(fl, layerIdx);
      const isPrimary = !this.viewAllLayers || fl.id === this.floor.id;
      const floorKey = `${this.building.id}:${fl.id}`;
      const floorBlocked = preset?.blocked_floor_keys?.includes(floorKey);

      ctx.save();
      if (this.viewAllLayers && !isPrimary) {
        ctx.globalAlpha = 0.85;
      }

      // 2a. Floor Layer Sections (decks / split-height mezzanine areas)
      for (const sec of fl.sections || []) {
        if (!sec.polygon || sec.polygon.length < 3) continue;
        const isSelected = isPrimary && this.selected?.type === 'section' && this.selected.id === sec.id;
        const col = sec.color || layerColor;
        this._drawPoly(ctx, sec.polygon, {
          stroke: isSelected ? '#ffffff' : col,
          fill: this._hexToRgba(col, this.viewAllLayers ? 0.14 : 0.11),
          lineWidth: isSelected ? 3 : 2.4,
          dash: null,
        });
        const c = this.worldToScreen(polygonCentroid2D(sec.polygon));
        ctx.save();
        ctx.font = '700 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = col;
        ctx.fillText(sec.name, c.x, c.y - 4);
        ctx.font = '600 11px sans-serif';
        ctx.fillStyle = '#e2e8f0';
        const htLabel = `Ceil ~${formatLength(sec.ceiling_height_m, this.displayUnit)}`;
        const elevLabel =
          sec.elevation_m !== 0
            ? ` • Elev ${formatLength(sec.elevation_m, this.displayUnit)}`
            : '';
        ctx.fillText(`${htLabel}${elevLabel}`, c.x, c.y + 11);
        ctx.restore();

        if (isSelected && this.tool === 'select') {
          for (const vp of sec.polygon) {
            const sp = this.worldToScreen(vp);
            this._drawHandle(ctx, sp.x, sp.y, col);
          }
        }
      }

      // 2b. Rooms
      for (const room of fl.rooms || []) {
        if (!room.polygon || room.polygon.length < 3) continue;
        const isSelected = isPrimary && this.selected?.type === 'room' && this.selected.id === room.id;
        const roomKey = `${floorKey}:${room.id}`;
        const isBlocked =
          floorBlocked ||
          preset?.blocked_room_keys?.includes(roomKey) ||
          (!room.allowed_by_default && !preset?.allowed_room_keys?.includes(roomKey));

        const baseColor = isBlocked
          ? '#ef4444'
          : this.viewAllLayers
          ? layerColor
          : room.environment === 'outdoor'
          ? '#22c55e'
          : room.color || '#38bdf8';

        this._drawPoly(ctx, room.polygon, {
          stroke: isSelected ? '#ffffff' : baseColor,
          fill: this._hexToRgba(baseColor, isBlocked ? 0.22 : 0.14),
          lineWidth: isSelected ? 2.5 : 1.5,
          dash: isBlocked ? [6, 4] : null,
        });

        const center = this.worldToScreen(polygonCentroid2D(room.polygon));
        ctx.save();
        ctx.font = '600 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = isBlocked ? '#fca5a5' : '#e6edf7';
        ctx.fillText(
          this.viewAllLayers ? `[${fl.id}] ${room.name}` : room.name,
          center.x,
          center.y - 3
        );
        ctx.font = '10px sans-serif';
        ctx.fillStyle = '#93a4bc';
        const ceilNote = room.ceiling_height_m
          ? ` • Ceil ${formatLength(room.ceiling_height_m, this.displayUnit)}`
          : '';
        const tag = isBlocked
          ? 'OUT OF BOUNDS'
          : `${room.environment.toUpperCase()} • ${formatArea(
              polygonArea2D(room.polygon),
              this.displayUnit
            )}${ceilNote}`;
        ctx.fillText(tag, center.x, center.y + 11);
        ctx.restore();

        if (isSelected && this.tool === 'select') {
          for (const vp of room.polygon) {
            const sp = this.worldToScreen(vp);
            this._drawHandle(ctx, sp.x, sp.y, '#38bdf8');
          }
        }
      }

      // 2c. Floor Dynamic OOB Zones
      for (const oz of this._getFloorOobZones(fl)) {
        const isSelected =
          isPrimary &&
          (this.selected?.type === 'zone' || this.selected?.type === 'preset_oob') &&
          this.selected.id === oz.id;
        this._drawPoly(ctx, oz.polygon_local, {
          stroke: isSelected ? '#ffffff' : '#ef4444',
          fill: 'rgba(239, 68, 68, 0.28)',
          lineWidth: isSelected ? 2.5 : 2,
          dash: [5, 4],
        });
        const center = this.worldToScreen(polygonCentroid2D(oz.polygon_local));
        ctx.save();
        ctx.font = '700 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#fecaca';
        ctx.fillText(`OOB: ${oz.name}`, center.x, center.y);
        ctx.restore();
      }

      // 2d. Walls
      for (const wall of fl.walls || []) {
        const isSelected = isPrimary && this.selected?.type === 'wall' && this.selected.id === wall.id;
        this._drawWall(ctx, wall, isSelected, this.viewAllLayers ? layerColor : null);
      }

      // 2e. Doors
      for (const door of fl.doors || []) {
        const wall = (fl.walls || []).find((w) => w.id === door.wall_id);
        if (!wall) continue;
        const isSelected = isPrimary && this.selected?.type === 'door' && this.selected.id === door.id;
        this._drawDoor(ctx, door, wall, isSelected);
      }

      // 2f. Stairs (owned on this floor + incoming stairs targeting this floor when viewing single layer)
      const stairEntries = this.viewAllLayers
        ? (fl.stairs || []).map((st) => ({ stair: st, ownerFloor: fl, isIncoming: false }))
        : this._getVisibleStairsForFloor(fl);
      for (const entry of stairEntries) {
        const st = entry.stair;
        const isSelected =
          isPrimary &&
          this.selected?.type === 'stair' &&
          this.selected.id === st.id;
        this._drawStair(ctx, st, isSelected, entry.ownerFloor.id, entry.isIncoming);
      }

      ctx.restore();
    }

    // 3. Active Drawing Previews
    if (this.tool === 'place_stair' && this.stairStart && this.snappedPoint) {
      const dx = this.snappedPoint.x_m - this.stairStart.x_m;
      const dy = this.snappedPoint.y_m - this.stairStart.y_m;
      const len = Math.hypot(dx, dy);
      if (len >= 0.2) {
        const previewStair = {
          position: {
            x_m: (this.stairStart.x_m + this.snappedPoint.x_m) / 2,
            y_m: (this.stairStart.y_m + this.snappedPoint.y_m) / 2,
          },
          width_m: 1.2,
          length_m: len,
          rotation_deg: (Math.atan2(dy, dx) * 180) / Math.PI,
          stair_type: 'stairs',
          target_floor_id: '',
          label: formatLength(len, this.displayUnit),
        };
        ctx.save();
        ctx.globalAlpha = 0.78;
        this._drawStair(ctx, previewStair, false, this.floor.id, false);
        ctx.restore();
      }
      const sScr = this.worldToScreen(this.stairStart);
      this._drawHandle(ctx, sScr.x, sScr.y, '#10b981');
    }
    if (this.tool === 'draw_wall' && this.wallStart && this.snappedPoint) {
      const a = this.worldToScreen(this.wallStart);
      const b = this.worldToScreen(this.snappedPoint);
      ctx.save();
      ctx.strokeStyle = '#60a5fa';
      ctx.lineWidth = 4;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.restore();
      const len = distance2D(this.wallStart, this.snappedPoint);
      this._drawDimensionPill(
        ctx,
        (a.x + b.x) / 2,
        (a.y + b.y) / 2 - 12,
        formatLength(len, this.displayUnit),
        '#2563eb'
      );
    }

    if (
      (this.tool === 'draw_room' || this.tool === 'draw_oob' || this.tool === 'draw_section') &&
      this.draftPoly.length > 0
    ) {
      const preview = this.snappedPoint ? [...this.draftPoly, this.snappedPoint] : this.draftPoly;
      const curIdx = sortedFloors.findIndex((x) => x.id === this.floor.id);
      const col =
        this.tool === 'draw_oob'
          ? '#ef4444'
          : this.tool === 'draw_section'
          ? getFloorLayerColor(this.floor, curIdx)
          : '#38bdf8';
      this._drawPoly(ctx, preview, {
        stroke: col,
        fill: this._hexToRgba(col, 0.18),
        lineWidth: 2.2,
        dash: [5, 4],
      });
      this.draftPoly.forEach((p, idx) => {
        const sp = this.worldToScreen(p);
        this._drawHandle(ctx, sp.x, sp.y, idx === 0 ? '#10b981' : col);
      });
    }

    if (this.tool === 'place_door' && this.hoverDoorPreview) {
      const isExt = this._isExteriorWallPoint(this.hoverDoorPreview.wall, {
        x_m: this.hoverDoorPreview.x_m,
        y_m: this.hoverDoorPreview.y_m,
      });
      const previewWidths = {
        interior: 0.9144,
        double_door: 1.8288,
        sliding_door: 1.8288,
        garage_door: 4.8768,
        archway: 1.2192,
      };
      this._drawDoor(
        ctx,
        {
          offset_ratio: this.hoverDoorPreview.t,
          width_m: previewWidths[this.placeDoorStyle] || 0.9144,
          door_type: this.placeDoorStyle || 'interior',
          swing_side: 1,
          hinge_side: 'start',
          is_exterior: isExt,
          is_locked: Boolean(this.placeDoorLocked),
        },
        this.hoverDoorPreview.wall,
        true
      );
    }

    if (this.tool === 'measure' && this.measurePts.length > 0) {
      const p1 = this.measurePts[0];
      const p2 = this.measurePts[1] || this.snappedPoint || this.hoverWorld;
      if (p2) {
        const a = this.worldToScreen(p1);
        const b = this.worldToScreen(p2);
        ctx.save();
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.restore();
        const d = distance2D(p1, p2);
        this._drawDimensionPill(
          ctx,
          (a.x + b.x) / 2,
          (a.y + b.y) / 2 - 12,
          `${formatLength(d, 'ft')} / ${formatLength(d, 'm')}`,
          '#b45309'
        );
      }
    }

    // 4. Snap indicator
    if (this.snappedPoint && this.tool !== 'select' && this.tool !== 'edit_bounds') {
      const sp = this.worldToScreen(this.snappedPoint);
      ctx.save();
      ctx.strokeStyle = this.snapType === 'endpoint' ? '#10b981' : '#60a5fa';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, this.snapType === 'endpoint' ? 7 : 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 5. Test Player Pin
    if (this.testPin) {
      const sp = this.worldToScreen(this.testPin);
      const r = this.testPin.evalResult;
      const col = !r.in_bounds ? '#ef4444' : r.near_oob_warning ? '#f59e0b' : '#10b981';
      ctx.save();
      ctx.fillStyle = col;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      this._drawDimensionPill(
        ctx,
        sp.x,
        sp.y - 20,
        `${r.in_bounds ? 'IN BOUNDS' : 'OUT OF BOUNDS'} • ${r.environment.toUpperCase()}`,
        col
      );
    }

    // 6. Compass Rose
    this._drawCompass(ctx, w - 42, 42, this.building.rotation_deg || 0);
  }

  _drawGrid(ctx, w, h) {
    const stepM = this.displayUnit === 'ft' ? 0.3048 * 2 : 1.0;
    const majorEvery = 5;
    const minWorld = this.screenToWorld(0, h);
    const maxWorld = this.screenToWorld(w, 0);

    const startX = Math.floor(minWorld.x_m / stepM) * stepM;
    const startY = Math.floor(minWorld.y_m / stepM) * stepM;

    ctx.save();
    for (let x = startX, i = Math.round(startX / stepM); x <= maxWorld.x_m; x += stepM, i++) {
      const sx = this.panX + x * this.zoom;
      const isMajor = i % majorEvery === 0;
      ctx.strokeStyle =
        i === 0
          ? 'rgba(59,130,246,0.35)'
          : isMajor
          ? 'rgba(148,163,184,0.16)'
          : 'rgba(148,163,184,0.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
      ctx.stroke();
      if (isMajor && this.zoom >= 14 && sx > 38) {
        ctx.fillStyle = 'rgba(148,163,184,0.55)';
        ctx.font = '10px sans-serif';
        ctx.fillText(formatShortLength(x, this.displayUnit), sx + 3, h - 6);
      }
    }

    for (let y = startY, j = Math.round(startY / stepM); y <= maxWorld.y_m; y += stepM, j++) {
      const sy = this.panY - y * this.zoom;
      const isMajor = j % majorEvery === 0;
      ctx.strokeStyle =
        j === 0
          ? 'rgba(59,130,246,0.35)'
          : isMajor
          ? 'rgba(148,163,184,0.16)'
          : 'rgba(148,163,184,0.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
      ctx.stroke();
      if (isMajor && this.zoom >= 14) {
        ctx.fillStyle = 'rgba(148,163,184,0.5)';
        ctx.font = '10px sans-serif';
        ctx.fillText(formatShortLength(y, this.displayUnit), 6, sy - 3);
      }
    }
    ctx.restore();
  }

  _drawPoly(ctx, pts, style) {
    if (!pts || pts.length < 2) return;
    ctx.save();
    ctx.beginPath();
    pts.forEach((p, i) => {
      const sp = this.worldToScreen(p);
      if (i === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
    if (pts.length >= 3) ctx.closePath();
    if (style.fill) {
      ctx.fillStyle = style.fill;
      ctx.fill();
    }
    if (style.stroke) {
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = style.lineWidth || 2;
      if (style.dash) ctx.setLineDash(style.dash);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawWall(ctx, wall, isSelected, layerTint = null) {
    const a = this.worldToScreen(wall.start);
    const b = this.worldToScreen(wall.end);
    const pxThickness = Math.max(3.5, Math.min(14, (wall.thickness_m || 0.15) * this.zoom));

    let color = layerTint || '#e2e8f0';
    if (!layerTint) {
      if (wall.source === 'lidar_scan') color = '#c084fc';
      else if (wall.wall_type === 'loft_open') color = '#22d3ee';
      else if (wall.wall_type === 'loft_railing') color = '#fb923c';
      else if (wall.wall_type === 'exterior') color = '#f8fafc';
      else if (wall.wall_type === 'glass') color = '#38bdf8';
      else if (wall.wall_type === 'half_wall') color = '#fbbf24';
      else if (wall.wall_type === 'fence') color = '#84cc16';
    }

    ctx.save();
    ctx.strokeStyle = isSelected ? '#3b82f6' : color;
    ctx.lineWidth = isSelected ? pxThickness + 2 : pxThickness;
    ctx.lineCap = 'round';
    if (
      wall.wall_type === 'half_wall' ||
      wall.wall_type === 'fence' ||
      wall.wall_type === 'loft_open'
    ) {
      ctx.setLineDash(wall.wall_type === 'loft_open' ? [6, 6] : [8, 4]);
    } else if (wall.wall_type === 'loft_railing') {
      ctx.setLineDash([3, 5]);
    }
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();

    const screenLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (isSelected || screenLen > 52) {
      const lenM = distance2D(wall.start, wall.end);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const loftTag =
        wall.wall_type === 'loft_open'
          ? ' [OPEN LOFT]'
          : wall.wall_type === 'loft_railing'
          ? ' [LOFT RAIL]'
          : '';
      if (isSelected) {
        this._drawDimensionPill(
          ctx,
          mx,
          my - 14,
          `${formatLength(lenM, this.displayUnit)}${loftTag}${
            wall.source === 'lidar_scan' ? ' (LiDAR)' : ''
          }`,
          '#1d4ed8'
        );
      } else {
        const txt = `${formatLength(lenM, this.displayUnit)}${loftTag}`;
        ctx.save();
        ctx.font = '600 10px sans-serif';
        const tw = ctx.measureText(txt).width;
        ctx.fillStyle = 'rgba(12, 17, 24, 0.82)';
        ctx.fillRect(mx - tw / 2 - 4, my - 16, tw + 8, 14);
        ctx.textAlign = 'center';
        ctx.fillStyle = wall.wall_type?.startsWith('loft_') ? '#67e8f9' : '#cbd5e1';
        ctx.fillText(txt, mx, my - 6);
        ctx.restore();
      }
    }

    if (isSelected && this.tool === 'select') {
      this._drawHandle(ctx, a.x, a.y, '#60a5fa');
      this._drawHandle(ctx, b.x, b.y, '#60a5fa');
    }
  }

  _drawDoor(ctx, door, wall, isSelected) {
    const dx = wall.end.x_m - wall.start.x_m;
    const dy = wall.end.y_m - wall.start.y_m;
    const wallLen = Math.hypot(dx, dy);
    if (wallLen < 0.05) return;
    const ux = dx / wallLen;
    const uy = dy / wallLen;

    const cx = wall.start.x_m + dx * door.offset_ratio;
    const cy = wall.start.y_m + dy * door.offset_ratio;
    const half = Math.min(door.width_m / 2, wallLen * 0.48);

    const p1 = this.worldToScreen({ x_m: cx - ux * half, y_m: cy - uy * half });
    const p2 = this.worldToScreen({ x_m: cx + ux * half, y_m: cy + uy * half });
    const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };

    const isLocked = Boolean(door.is_locked) || door.door_type === 'locked';
    const isExterior = Boolean(door.is_exterior) || door.door_type === 'exterior_entry';
    const swingSide = door.swing_side === -1 ? -1 : 1;
    const hingeEnd = door.hinge_side === 'end';

    let color = '#f59e0b';
    if (isLocked) color = '#ef4444';
    else if (isExterior) color = '#10b981';
    else if (door.door_type === 'archway') color = '#a78bfa';
    else if (door.door_type === 'double_door') color = '#38bdf8';
    else if (door.door_type === 'sliding_door') color = '#22d3ee';
    else if (door.door_type === 'garage_door') color = '#fb923c';

    const spanPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const baseAngle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
    const perpX = -Math.sin(baseAngle) * swingSide;
    const perpY = Math.cos(baseAngle) * swingSide;

    ctx.save();
    // Clear wall opening
    ctx.strokeStyle = '#0c1118';
    ctx.lineWidth = Math.max(6, (wall.thickness_m || 0.15) * this.zoom + 3);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    ctx.strokeStyle = isSelected && !isLocked ? '#ffffff' : color;
    ctx.lineWidth = isSelected ? 3 : 2.2;

    if (door.door_type === 'archway') {
      // Open archway: dashed threshold + jamb end ticks
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.restore();
      const tick = 5;
      ctx.beginPath();
      ctx.moveTo(p1.x - perpX * tick, p1.y - perpY * tick);
      ctx.lineTo(p1.x + perpX * tick, p1.y + perpY * tick);
      ctx.moveTo(p2.x - perpX * tick, p2.y - perpY * tick);
      ctx.lineTo(p2.x + perpX * tick, p2.y + perpY * tick);
      ctx.stroke();
    } else if (door.door_type === 'sliding_door') {
      // Sliding glass door: two overlapping offset glass panels
      const off = 3.2;
      const uxScr = Math.cos(baseAngle);
      const uyScr = Math.sin(baseAngle);
      const overlap = spanPx * 0.56;
      ctx.beginPath();
      // Panel 1
      ctx.moveTo(p1.x + perpX * off, p1.y + perpY * off);
      ctx.lineTo(p1.x + uxScr * overlap + perpX * off, p1.y + uyScr * overlap + perpY * off);
      // Panel 2
      ctx.moveTo(p2.x - perpX * off, p2.y - perpY * off);
      ctx.lineTo(p2.x - uxScr * overlap - perpX * off, p2.y - uyScr * overlap - perpY * off);
      ctx.stroke();
    } else if (door.door_type === 'garage_door') {
      // Garage door: heavy double threshold + dashed overhead roll-up track box
      const off = 3;
      ctx.beginPath();
      ctx.moveTo(p1.x - perpX * off, p1.y - perpY * off);
      ctx.lineTo(p2.x - perpX * off, p2.y - perpY * off);
      ctx.moveTo(p1.x + perpX * off, p1.y + perpY * off);
      ctx.lineTo(p2.x + perpX * off, p2.y + perpY * off);
      ctx.stroke();

      const trackDepth = Math.min(spanPx * 0.42, 2.2 * this.zoom);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p1.x + perpX * trackDepth, p1.y + perpY * trackDepth);
      ctx.lineTo(p2.x + perpX * trackDepth, p2.y + perpY * trackDepth);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.restore();
    } else if (door.door_type === 'double_door') {
      // Double door: two opposing half-width leaves & swing arcs toward swingSide
      const leafR = spanPx / 2;
      const leaf1End = { x: p1.x + perpX * leafR, y: p1.y + perpY * leafR };
      const leaf2End = { x: p2.x + perpX * leafR, y: p2.y + perpY * leafR };
      // Leaves
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(leaf1End.x, leaf1End.y);
      ctx.moveTo(p2.x, p2.y);
      ctx.lineTo(leaf2End.x, leaf2End.y);
      ctx.stroke();
      // Swing arcs
      ctx.save();
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      if (swingSide === 1) {
        ctx.arc(p1.x, p1.y, leafR, baseAngle, baseAngle + Math.PI / 2, false);
      } else {
        ctx.arc(p1.x, p1.y, leafR, baseAngle, baseAngle - Math.PI / 2, true);
      }
      ctx.stroke();
      ctx.beginPath();
      if (swingSide === 1) {
        ctx.arc(p2.x, p2.y, leafR, baseAngle + Math.PI / 2, baseAngle + Math.PI, false);
      } else {
        ctx.arc(p2.x, p2.y, leafR, baseAngle - Math.PI / 2, baseAngle - Math.PI, true);
      }
      ctx.stroke();
      ctx.restore();
    } else {
      // Single door (interior / exterior_entry / locked single)
      const hinge = hingeEnd ? p2 : p1;
      const leafEnd = { x: hinge.x + perpX * spanPx, y: hinge.y + perpY * spanPx };
      // Leaf line
      ctx.beginPath();
      ctx.moveTo(hinge.x, hinge.y);
      ctx.lineTo(leafEnd.x, leafEnd.y);
      ctx.stroke();
      // Swing arc
      const startAng = hingeEnd ? baseAngle + Math.PI : baseAngle;
      const endAng = Math.atan2(leafEnd.y - hinge.y, leafEnd.x - hinge.x);
      // Choose shortest quarter-circle direction from startAng to endAng
      let delta = endAng - startAng;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      ctx.save();
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(hinge.x, hinge.y, spanPx, startAng, startAng + delta, delta < 0);
      ctx.stroke();
      ctx.restore();
    }

    // Exterior badge accent on selected door
    if (isExterior && !isLocked && isSelected) {
      this._drawDimensionPill(ctx, mid.x, mid.y - 16, 'EXTERIOR', '#059669');
    }

    // Red Padlock symbol on locked/blocked doors
    if (isLocked) {
      ctx.save();
      ctx.translate(mid.x, mid.y);
      // Dark circular backing
      ctx.fillStyle = '#0c1118';
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Shackle
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(0, -2, 3, Math.PI, 0, false);
      ctx.stroke();
      // Lock body
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(-4.5, -1.5, 9, 6.5);
      // Keyhole dot
      ctx.fillStyle = '#0c1118';
      ctx.beginPath();
      ctx.arc(0, 1.8, 1.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }

  _getVisibleStairsForFloor(targetFloor) {
    if (!targetFloor || !this.building) return [];
    const list = (targetFloor.stairs || []).map((st) => ({
      stair: st,
      ownerFloor: targetFloor,
      isIncoming: false,
    }));
    for (const fl of this.building.floors || []) {
      if (fl.id === targetFloor.id) continue;
      for (const st of fl.stairs || []) {
        if (st.target_floor_id === targetFloor.id) {
          list.push({ stair: st, ownerFloor: fl, isIncoming: true });
        }
      }
    }
    return list;
  }

  _findStairById(stairId, ownerFloorId = null) {
    if (!this.building) return null;
    if (ownerFloorId) {
      const fl = (this.building.floors || []).find((f) => f.id === ownerFloorId);
      const st = fl?.stairs?.find((s) => s.id === stairId);
      if (st) return { stair: st, ownerFloor: fl };
    }
    for (const fl of this.building.floors || []) {
      const st = (fl.stairs || []).find((s) => s.id === stairId);
      if (st) return { stair: st, ownerFloor: fl };
    }
    return null;
  }

  _getElevationAt(floor, pt) {
    if (!floor) return 0;
    for (const sec of floor.sections || []) {
      if (sec.polygon?.length >= 3 && pointInPolygon2D(pt.x_m, pt.y_m, sec.polygon)) {
        return Number(sec.elevation_m || 0);
      }
    }
    return Number(floor.elevation_m || 0);
  }

  _syncStairElevations(st, ownerFloor) {
    if (!st || !ownerFloor || !this.building) return;
    const rad = ((st.rotation_deg || 0) * Math.PI) / 180;
    const halfL = st.stair_type === 'spiral' ? 0 : (st.length_m || 0) / 2;
    const startPt = {
      x_m: st.position.x_m - Math.cos(rad) * halfL,
      y_m: st.position.y_m - Math.sin(rad) * halfL,
    };
    const endPt = {
      x_m: st.position.x_m + Math.cos(rad) * halfL,
      y_m: st.position.y_m + Math.sin(rad) * halfL,
    };
    const startElev = this._getElevationAt(ownerFloor, startPt);
    st.start_elevation_m = Number(startElev.toFixed(3));
    const targetFloor = (this.building.floors || []).find((f) => f.id === st.target_floor_id);
    if (targetFloor) {
      const endElev = this._getElevationAt(targetFloor, endPt);
      st.end_elevation_m = Number(endElev.toFixed(3));
      st.rise_height_m = Number(Math.abs(endElev - startElev).toFixed(3));
    } else {
      st.end_elevation_m = null;
      st.rise_height_m = null;
    }
  }

  _drawArrowHead(ctx, tipX, tipY, dirAngleRad, size = 5.5) {
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(
      tipX - Math.cos(dirAngleRad - Math.PI / 6) * size,
      tipY - Math.sin(dirAngleRad - Math.PI / 6) * size
    );
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(
      tipX - Math.cos(dirAngleRad + Math.PI / 6) * size,
      tipY - Math.sin(dirAngleRad + Math.PI / 6) * size
    );
    ctx.stroke();
  }

  _drawStair(ctx, st, isSelected, ownerFloorId = '', isIncoming = false) {
    const sp = this.worldToScreen(st.position);
    const wPx = st.width_m * this.zoom;
    const lPx = st.length_m * this.zoom;

    ctx.save();
    ctx.translate(sp.x, sp.y);
    ctx.rotate((-(st.rotation_deg || 0) * Math.PI) / 180);

    ctx.fillStyle = isIncoming ? 'rgba(56, 189, 248, 0.22)' : 'rgba(139, 92, 246, 0.28)';
    ctx.strokeStyle = isSelected ? '#ffffff' : isIncoming ? '#38bdf8' : '#a78bfa';
    ctx.lineWidth = isSelected ? 2.5 : 1.8;
    if (isIncoming) ctx.setLineDash([5, 3]);

    if (st.stair_type === 'spiral') {
      const r = Math.max(wPx, lPx) / 2;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const treads = 12;
      ctx.beginPath();
      for (let i = 0; i < treads; i++) {
        const a = (i / treads) * Math.PI * 2;
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.stroke();
      ctx.fillStyle = '#ddd6fe';
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(3, r * 0.14), 0, Math.PI * 2);
      ctx.fill();
      // Bidirectional spiral arc arrow
      const ccw = (st.curve_angle_deg || 90) < 0;
      const arcR = r * 0.62;
      const startA = 0.2;
      const endA = ccw ? -Math.PI * 1.35 : Math.PI * 1.35;
      ctx.setLineDash([]);
      ctx.strokeStyle = '#f5d0fe';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, arcR, startA, endA, ccw);
      ctx.stroke();
      // Arrowheads at both ends of spiral arc
      const tanEnd = endA + (ccw ? -Math.PI / 2 : Math.PI / 2);
      const tanStart = startA + (ccw ? Math.PI / 2 : -Math.PI / 2);
      this._drawArrowHead(ctx, Math.cos(endA) * arcR, Math.sin(endA) * arcR, tanEnd, 5);
      this._drawArrowHead(ctx, Math.cos(startA) * arcR, Math.sin(startA) * arcR, tanStart, 5);
    } else if (st.stair_type === 'curved') {
      const sweepRad = (((st.curve_angle_deg ?? 90) * Math.PI) / 180) || Math.PI / 2;
      const absSweep = Math.max(0.25, Math.min(Math.PI * 1.9, Math.abs(sweepRad)));
      const dir = sweepRad >= 0 ? 1 : -1;
      const midR = Math.max(wPx * 0.85, lPx / absSweep);
      const innerR = Math.max(4, midR - wPx / 2);
      const outerR = midR + wPx / 2;
      const startA = -absSweep / 2;
      const endA = absSweep / 2;

      ctx.translate(0, dir > 0 ? midR : -midR);
      ctx.beginPath();
      if (dir > 0) {
        ctx.arc(0, 0, outerR, -Math.PI / 2 + startA, -Math.PI / 2 + endA, false);
        ctx.arc(0, 0, innerR, -Math.PI / 2 + endA, -Math.PI / 2 + startA, true);
      } else {
        ctx.arc(0, 0, outerR, Math.PI / 2 - startA, Math.PI / 2 - endA, true);
        ctx.arc(0, 0, innerR, Math.PI / 2 - endA, Math.PI / 2 - startA, false);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      const steps = 8;
      ctx.beginPath();
      for (let i = 1; i < steps; i++) {
        const frac = i / steps;
        const a = dir > 0 ? -Math.PI / 2 + startA + absSweep * frac : Math.PI / 2 - startA - absSweep * frac;
        ctx.moveTo(Math.cos(a) * innerR, Math.sin(a) * innerR);
        ctx.lineTo(Math.cos(a) * outerR, Math.sin(a) * outerR);
      }
      ctx.stroke();

      // Bidirectional curved centerline arrow
      const padA = absSweep * 0.14;
      const a1 = dir > 0 ? -Math.PI / 2 + startA + padA : Math.PI / 2 - startA - padA;
      const a2 = dir > 0 ? -Math.PI / 2 + endA - padA : Math.PI / 2 - endA + padA;
      ctx.setLineDash([]);
      ctx.strokeStyle = '#f5d0fe';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, midR, a1, a2, dir < 0);
      ctx.stroke();
      this._drawArrowHead(ctx, Math.cos(a2) * midR, Math.sin(a2) * midR, a2 + (dir > 0 ? Math.PI / 2 : -Math.PI / 2), 5.5);
      this._drawArrowHead(ctx, Math.cos(a1) * midR, Math.sin(a1) * midR, a1 + (dir > 0 ? -Math.PI / 2 : Math.PI / 2), 5.5);
    } else {
      // Straight stairs / ramp / ladder / elevator
      ctx.fillRect(-lPx / 2, -wPx / 2, lPx, wPx);
      ctx.strokeRect(-lPx / 2, -wPx / 2, lPx, wPx);

      const steps = Math.max(4, Math.round(st.length_m * 3));
      ctx.beginPath();
      for (let i = 1; i < steps; i++) {
        const x = -lPx / 2 + (lPx * i) / steps;
        ctx.moveTo(x, -wPx / 2);
        ctx.lineTo(x, wPx / 2);
      }
      ctx.stroke();

      // Bidirectional arrow (<--->)
      const arrowSpan = Math.max(8, lPx * 0.36);
      ctx.setLineDash([]);
      ctx.strokeStyle = '#f5d0fe';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-arrowSpan, 0);
      ctx.lineTo(arrowSpan, 0);
      ctx.stroke();
      this._drawArrowHead(ctx, arrowSpan, 0, 0, 5.5);
      this._drawArrowHead(ctx, -arrowSpan, 0, Math.PI, 5.5);
    }

    ctx.restore();

    // Floor # labels at BOTH ends of the staircase (always upright!)
    const startLabel = ownerFloorId || this.floor?.id || '1F';
    const endLabel = st.target_floor_id || '?';
    if (st.stair_type === 'spiral') {
      const r = Math.max(wPx, lPx) / 2;
      this._drawDimensionPill(
        ctx,
        sp.x,
        sp.y + r + 13,
        `${startLabel} ↔ ${endLabel}`,
        isIncoming ? '#0284c7' : '#6d28d9'
      );
    } else {
      const rad = ((st.rotation_deg || 0) * Math.PI) / 180;
      const offsetM = st.length_m / 2 + 16 / this.zoom;
      const startEndScr = this.worldToScreen({
        x_m: st.position.x_m - Math.cos(rad) * offsetM,
        y_m: st.position.y_m - Math.sin(rad) * offsetM,
      });
      const topEndScr = this.worldToScreen({
        x_m: st.position.x_m + Math.cos(rad) * offsetM,
        y_m: st.position.y_m + Math.sin(rad) * offsetM,
      });
      this._drawDimensionPill(ctx, startEndScr.x, startEndScr.y, startLabel, '#334155');
      this._drawDimensionPill(
        ctx,
        topEndScr.x,
        topEndScr.y,
        endLabel,
        isIncoming ? '#0284c7' : '#6d28d9'
      );
    }

    // Resize & Rotate handles when selected in Select mode
    if (isSelected && this.tool === 'select') {
      const h = this._getStairHandles(st);
      this._drawHandle(ctx, h.lenScr.x, h.lenScr.y, '#a78bfa');
      if (st.stair_type !== 'spiral') {
        this._drawHandle(ctx, h.widScr.x, h.widScr.y, '#38bdf8');
      }
      this._drawHandle(ctx, h.rotScr.x, h.rotScr.y, '#f59e0b');
    }
  }

  _drawHandle(ctx, x, y, fill) {
    ctx.save();
    ctx.fillStyle = fill;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  _drawDimensionPill(ctx, x, y, text, bg) {
    ctx.save();
    ctx.font = '600 11px sans-serif';
    const padX = 7;
    const tw = ctx.measureText(text).width;
    const bx = x - tw / 2 - padX;
    const by = y - 10;
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(bx, by, tw + padX * 2, 20, 4);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  _drawCompass(ctx, cx, cy, rotationDeg) {
    const rad = (rotationDeg * Math.PI) / 180;
    const nx = Math.sin(rad);
    const ny = -Math.cos(rad);
    ctx.save();
    ctx.fillStyle = 'rgba(15, 20, 28, 0.82)';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + nx * 14, cy + ny * 14);
    ctx.stroke();

    ctx.fillStyle = '#fca5a5';
    ctx.font = '700 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', cx + nx * 19, cy + ny * 19);
    ctx.restore();
  }

  _hexToRgba(hex, alpha) {
    const clean = String(hex || '#38bdf8').replace('#', '');
    if (clean.length !== 6) return `rgba(56, 189, 248, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
}
