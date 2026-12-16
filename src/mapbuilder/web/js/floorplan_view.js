/* Focused Multi-Level 2D Floor Plan Editor (HTML5 Canvas) */

import {
  distance2D,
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
    this.onionSkin = true;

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
    this.snapType = null; // 'endpoint' | 'grid' | null

    this.dragState = null;
    this.wallStart = null;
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
      tool === 'select' ? 'default' : 'crosshair';
    this._updateFloatingBar();
    this.render();
  }

  setGridSnap(meters) {
    this.gridSnapM = Number(meters) || 0;
    this.render();
  }

  setOnionSkin(enabled) {
    this.onionSkin = Boolean(enabled);
    this.render();
  }

  showTestPin(x_m, y_m, evalResult) {
    this.testPin = { x_m, y_m, evalResult };
    this.render();
  }

  cancelDraft() {
    this.wallStart = null;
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

    if (tool === 'draw_room') {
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
    if (this.floor) {
      (this.floor.walls || []).forEach((wl) => pts.push(wl.start, wl.end));
      (this.floor.rooms || []).forEach((rm) => pts.push(...(rm.polygon || [])));
      (this.floor.stairs || []).forEach((st) => pts.push(st.position));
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
    const pad = 90;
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

    // 1. Endpoint snapping (highest priority for clean corners)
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

    // 2. Orthogonal / 45-deg snap when holding Shift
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

  _onMouseDown(e) {
    if (!this.floor) return;
    const pos = this._getCanvasPos(e);

    // Pan with middle mouse, right-click (when not drawing), or Space+left-click
    if (e.button === 1 || (e.button === 0 && this.spaceDown)) {
      this.isPanning = true;
      this.panStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    if (e.button === 2) {
      if (this.wallStart || this.draftPoly.length > 0 || this.measurePts.length > 0) {
        this.cancelDraft();
      } else {
        this.isPanning = true;
        this.panStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
        this.canvas.style.cursor = 'grabbing';
      }
      return;
    }

    const rawWorld = this.screenToWorld(pos.x, pos.y);

    if (this.tool === 'test_location') {
      this.cb.onTestLocation({
        building_id: this.building.id,
        floor_id: this.floor.id,
        x_m: Number(rawWorld.x_m.toFixed(3)),
        y_m: Number(rawWorld.y_m.toFixed(3)),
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
        this.wallStart = point; // chain next wall
      }
      this._updateFloatingBar();
      this.render();
      return;
    }

    if (this.tool === 'draw_room' || this.tool === 'draw_oob') {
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
        this.cb.onToast('Click directly on a wall to place a door or entryway.', true);
        return;
      }
      const isExt = hit.wall.wall_type === 'exterior';
      const door = {
        id: uid('door'),
        wall_id: hit.wall.id,
        offset_ratio: Number(Math.max(0.05, Math.min(0.95, hit.t)).toFixed(4)),
        width_m: 0.9144,
        door_type: isExt ? 'exterior_entry' : 'interior',
        label: isExt ? 'Exterior Entryway' : 'Interior Door',
        is_open: true,
      };
      this.floor.doors.push(door);
      this.cb.onSelect({ type: 'door', id: door.id });
      this.cb.onDocMutated(true);
      this.render();
      return;
    }

    if (this.tool === 'place_stair') {
      const { point } = this._snapWorld(rawWorld);
      const otherFloor = (this.building.floors || []).find((f) => f.id !== this.floor.id);
      const stair = {
        id: uid('stair'),
        position: point,
        width_m: 1.1,
        length_m: 2.6,
        rotation_deg: 0,
        stair_type: 'stairs',
        target_floor_id: otherFloor ? otherFloor.id : '',
        label: otherFloor ? `Stairs to ${otherFloor.id}` : 'Stairs',
      };
      this.floor.stairs.push(stair);
      this.cb.onSelect({ type: 'stair', id: stair.id });
      this.cb.onDocMutated(true);
      this.render();
      return;
    }

    // SELECT / EDIT mode
    if (this.tool === 'select') {
      this._handleSelectMouseDown(pos, rawWorld);
    }
  }

  _handleSelectMouseDown(pos, rawWorld) {
    // 1. Check handles on currently selected wall or room vertex
    if (this.selected?.type === 'wall') {
      const wall = (this.floor.walls || []).find((w) => w.id === this.selected.id);
      if (wall) {
        const sPt = this.worldToScreen(wall.start);
        const ePt = this.worldToScreen(wall.end);
        if (Math.hypot(sPt.x - pos.x, sPt.y - pos.y) < 11) {
          this.dragState = { kind: 'wall_start', wall, moved: false };
          return;
        }
        if (Math.hypot(ePt.x - pos.x, ePt.y - pos.y) < 11) {
          this.dragState = { kind: 'wall_end', wall, moved: false };
          return;
        }
      }
    }

    if (this.selected?.type === 'room') {
      const room = (this.floor.rooms || []).find((r) => r.id === this.selected.id);
      if (room) {
        for (let i = 0; i < room.polygon.length; i++) {
          const vp = this.worldToScreen(room.polygon[i]);
          if (Math.hypot(vp.x - pos.x, vp.y - pos.y) < 10) {
            this.dragState = { kind: 'room_vertex', room, index: i, moved: false };
            return;
          }
        }
      }
    }

    // 2. Hit-test doors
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

    // 3. Hit-test stairs
    for (const st of this.floor.stairs || []) {
      const sp = this.worldToScreen(st.position);
      if (Math.hypot(sp.x - pos.x, sp.y - pos.y) < Math.max(18, (st.length_m * this.zoom) / 2)) {
        this.cb.onSelect({ type: 'stair', id: st.id });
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

    // 4. Hit-test walls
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

    // 5. Hit-test floor OOB zones
    for (const oz of this._getFloorOobZones()) {
      if (pointInPolygon2D(rawWorld.x_m, rawWorld.y_m, oz.polygon_local)) {
        this.cb.onSelect({ type: oz._selType, id: oz.id });
        return;
      }
    }

    // 6. Hit-test rooms
    for (const room of this.floor.rooms || []) {
      if (pointInPolygon2D(rawWorld.x_m, rawWorld.y_m, room.polygon)) {
        this.cb.onSelect({ type: 'room', id: room.id });
        return;
      }
    }

    this.cb.onSelect(null);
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

    if (this.tool === 'draw_wall') {
      const snap = this._snapWorld(rawWorld, this.wallStart, e.shiftKey);
      this.snappedPoint = snap.point;
      this.snapType = snap.snapType;
      this.render();
    } else if (this.tool === 'draw_room' || this.tool === 'draw_oob' || this.tool === 'measure') {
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
    if (d.kind === 'wall_start') {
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
    } else if (d.kind === 'room_vertex') {
      const { point } = this._snapWorld(rawWorld);
      d.room.polygon[d.index] = point;
      d.moved = true;
    }
  }

  _onMouseUp() {
    if (this.isPanning) {
      this.isPanning = false;
      this.panStart = null;
      this.canvas.style.cursor = this.tool === 'select' ? 'default' : 'crosshair';
    }
    if (this.dragState) {
      const wasMoved = this.dragState.moved;
      this.dragState = null;
      if (wasMoved) {
        this.cb.onDocMutated(true);
      }
    }
  }

  _onDblClick() {
    if ((this.tool === 'draw_room' || this.tool === 'draw_oob') && this.draftPoly.length >= 3) {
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
    const target = this.snappedPoint || this.hoverWorld || { x_m: this.wallStart.x_m + 1, y_m: this.wallStart.y_m };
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

  _getFloorOobZones() {
    const out = [];
    for (const z of this.doc?.zones || []) {
      if (
        z.zone_kind === 'out_of_bounds' &&
        z.polygon_local?.length >= 3 &&
        (!z.building_id || z.building_id === this.building?.id) &&
        (!z.floor_id || z.floor_id === this.floor?.id)
      ) {
        out.push({ ...z, _selType: 'zone' });
      }
    }
    const preset = this._getActivePreset();
    for (const z of preset?.dynamic_oob_zones || []) {
      if (
        z.polygon_local?.length >= 3 &&
        (!z.building_id || z.building_id === this.building?.id) &&
        (!z.floor_id || z.floor_id === this.floor?.id)
      ) {
        out.push({ ...z, _selType: 'preset_oob' });
      }
    }
    return out;
  }

  _updateFloatingBar() {
    if (this.tool === 'draw_wall') {
      this.cb.onOverlayBar({
        html: this.wallStart
          ? `
            <span><strong>Draw Wall</strong> (Shift = 45°/90°, Right-click = stop)</span>
            <input id="exactWallLen" type="text" placeholder="Exact len e.g. 12' 6&quot;" style="width:130px" />
            <button id="btnApplyExactLen" class="btn btn-primary btn-sm">Place</button>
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

    if (this.tool === 'draw_room' || this.tool === 'draw_oob') {
      const label = this.tool === 'draw_room' ? 'Draw Room Polygon' : 'Draw Floor OOB Zone';
      const cnt = this.draftPoly.length;
      const areaTxt =
        cnt >= 3 ? ` • ${formatArea(polygonArea2D(this.draftPoly), this.displayUnit)}` : '';
      this.cb.onOverlayBar({
        html: `
          <span><strong>${label}</strong> (${cnt} pts${areaTxt})</span>
          <button id="btnFpUndoPt" class="btn btn-sm" ${cnt === 0 ? 'disabled' : ''}>Undo Pt</button>
          <button id="btnFpFinish" class="btn btn-primary btn-sm" ${cnt < 3 ? 'disabled' : ''}>Finish</button>
          <button id="btnFpCancel" class="btn btn-sm">Cancel</button>
        `,
        bind: (el) => {
          el.querySelector('#btnFpUndoPt')?.addEventListener('click', () => this.undoLastDraftPoint());
          el.querySelector('#btnFpFinish')?.addEventListener('click', () => this.finishDraft());
          el.querySelector('#btnFpCancel')?.addEventListener('click', () => this.cancelDraft());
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

  render() {
    if (this.canvas.classList.contains('hidden')) return;
    const ctx = this.ctx;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const w = rect.width || 800;
    const h = rect.height || 600;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0c1118';
    ctx.fillRect(0, 0, w, h);

    this._drawGrid(ctx, w, h);

    if (!this.building || !this.floor) {
      ctx.fillStyle = '#93a4bc';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Select a building with an interior floor plan to edit.', w / 2, h / 2);
      return;
    }

    // 1. Satellite Footprint Reference Outline
    if (this.building.footprint_local?.length >= 3) {
      this._drawPoly(ctx, this.building.footprint_local, {
        stroke: 'rgba(245, 158, 11, 0.7)',
        fill: 'rgba(245, 158, 11, 0.05)',
        lineWidth: 1.8,
        dash: [8, 5],
      });
    }

    // 2. Onion-skin Ghost of adjacent floor
    if (this.onionSkin && this.building.floors.length > 1) {
      const sorted = [...this.building.floors].sort((a, b) => a.level_index - b.level_index);
      const idx = sorted.findIndex((f) => f.id === this.floor.id);
      const ghostFloor = idx > 0 ? sorted[idx - 1] : sorted[idx + 1];
      if (ghostFloor) {
        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
        ctx.setLineDash([5, 5]);
        ctx.lineWidth = 2;
        for (const gw of ghostFloor.walls || []) {
          const a = this.worldToScreen(gw.start);
          const b = this.worldToScreen(gw.end);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 3. Rooms (shaded by indoor/outdoor + preset OOB status)
    const preset = this._getActivePreset();
    const floorKey = `${this.building.id}:${this.floor.id}`;
    const floorBlocked = preset?.blocked_floor_keys?.includes(floorKey);

    for (const room of this.floor.rooms || []) {
      if (!room.polygon || room.polygon.length < 3) continue;
      const isSelected = this.selected?.type === 'room' && this.selected.id === room.id;
      const roomKey = `${floorKey}:${room.id}`;
      const isBlocked =
        floorBlocked ||
        preset?.blocked_room_keys?.includes(roomKey) ||
        (!room.allowed_by_default && !preset?.allowed_room_keys?.includes(roomKey));

      const baseColor = isBlocked
        ? '#ef4444'
        : room.environment === 'outdoor'
        ? '#22c55e'
        : room.color || '#38bdf8';

      this._drawPoly(ctx, room.polygon, {
        stroke: isSelected ? '#ffffff' : baseColor,
        fill: this._hexToRgba(baseColor, isBlocked ? 0.22 : 0.16),
        lineWidth: isSelected ? 2.5 : 1.5,
        dash: isBlocked ? [6, 4] : null,
      });

      const center = this.worldToScreen(polygonCentroid2D(room.polygon));
      ctx.save();
      ctx.font = '600 12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = isBlocked ? '#fca5a5' : '#e6edf7';
      ctx.fillText(room.name, center.x, center.y - 3);
      ctx.font = '10px sans-serif';
      ctx.fillStyle = '#93a4bc';
      const tag = isBlocked
        ? 'OUT OF BOUNDS'
        : `${room.environment.toUpperCase()} • ${formatArea(
            polygonArea2D(room.polygon),
            this.displayUnit
          )}`;
      ctx.fillText(tag, center.x, center.y + 11);
      ctx.restore();

      if (isSelected && this.tool === 'select') {
        for (const vp of room.polygon) {
          const sp = this.worldToScreen(vp);
          this._drawHandle(ctx, sp.x, sp.y, '#38bdf8');
        }
      }
    }

    // 4. Floor Dynamic OOB Zones
    for (const oz of this._getFloorOobZones()) {
      const isSelected =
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

    // 5. Walls
    for (const wall of this.floor.walls || []) {
      const isSelected = this.selected?.type === 'wall' && this.selected.id === wall.id;
      this._drawWall(ctx, wall, isSelected);
    }

    // 6. Doors / Entryways
    for (const door of this.floor.doors || []) {
      const wall = (this.floor.walls || []).find((w) => w.id === door.wall_id);
      if (!wall) continue;
      const isSelected = this.selected?.type === 'door' && this.selected.id === door.id;
      this._drawDoor(ctx, door, wall, isSelected);
    }

    // 7. Stairs / Ramps
    for (const st of this.floor.stairs || []) {
      const isSelected = this.selected?.type === 'stair' && this.selected.id === st.id;
      this._drawStair(ctx, st, isSelected);
    }

    // 8. Active Drawing Previews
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

    if ((this.tool === 'draw_room' || this.tool === 'draw_oob') && this.draftPoly.length > 0) {
      const preview = this.snappedPoint ? [...this.draftPoly, this.snappedPoint] : this.draftPoly;
      const col = this.tool === 'draw_oob' ? '#ef4444' : '#38bdf8';
      this._drawPoly(ctx, preview, {
        stroke: col,
        fill: this._hexToRgba(col, 0.18),
        lineWidth: 2,
        dash: [5, 4],
      });
      this.draftPoly.forEach((p, idx) => {
        const sp = this.worldToScreen(p);
        this._drawHandle(ctx, sp.x, sp.y, idx === 0 ? '#10b981' : col);
      });
    }

    if (this.tool === 'place_door' && this.hoverDoorPreview) {
      this._drawDoor(
        ctx,
        {
          offset_ratio: this.hoverDoorPreview.t,
          width_m: 0.9144,
          door_type: this.hoverDoorPreview.wall.wall_type === 'exterior' ? 'exterior_entry' : 'interior',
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

    // 9. Snap indicator
    if (this.snappedPoint && this.tool !== 'select') {
      const sp = this.worldToScreen(this.snappedPoint);
      ctx.save();
      ctx.strokeStyle = this.snapType === 'endpoint' ? '#10b981' : '#60a5fa';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, this.snapType === 'endpoint' ? 7 : 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 10. Test Player Pin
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

    // 11. Compass Rose & Floor Blocked Banner
    this._drawCompass(ctx, w - 42, 42, this.building.rotation_deg || 0);
    if (floorBlocked) {
      this._drawDimensionPill(
        ctx,
        w / 2,
        24,
        `Floor ${this.floor.id} is marked OUT OF BOUNDS in preset "${preset.name}"`,
        '#b91c1c'
      );
    }
  }

  _drawGrid(ctx, w, h) {
    const stepM = this.displayUnit === 'ft' ? 0.3048 * 2 : 1.0; // 2 ft or 1 m minor grid
    const majorEvery = 5;
    const minWorld = this.screenToWorld(0, h);
    const maxWorld = this.screenToWorld(w, 0);

    const startX = Math.floor(minWorld.x_m / stepM) * stepM;
    const startY = Math.floor(minWorld.y_m / stepM) * stepM;

    ctx.save();
    for (let x = startX, i = Math.round(startX / stepM); x <= maxWorld.x_m; x += stepM, i++) {
      const sx = this.panX + x * this.zoom;
      const isMajor = i % majorEvery === 0;
      ctx.strokeStyle = i === 0 ? 'rgba(59,130,246,0.35)' : isMajor ? 'rgba(148,163,184,0.16)' : 'rgba(148,163,184,0.06)';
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
      ctx.strokeStyle = j === 0 ? 'rgba(59,130,246,0.35)' : isMajor ? 'rgba(148,163,184,0.16)' : 'rgba(148,163,184,0.06)';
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

  _drawWall(ctx, wall, isSelected) {
    const a = this.worldToScreen(wall.start);
    const b = this.worldToScreen(wall.end);
    const pxThickness = Math.max(3.5, Math.min(14, (wall.thickness_m || 0.15) * this.zoom));

    let color = '#e2e8f0';
    if (wall.source === 'lidar_scan') color = '#c084fc';
    else if (wall.wall_type === 'exterior') color = '#f8fafc';
    else if (wall.wall_type === 'glass') color = '#38bdf8';
    else if (wall.wall_type === 'half_wall') color = '#fbbf24';
    else if (wall.wall_type === 'fence') color = '#84cc16';

    ctx.save();
    ctx.strokeStyle = isSelected ? '#3b82f6' : color;
    ctx.lineWidth = isSelected ? pxThickness + 2 : pxThickness;
    ctx.lineCap = 'round';
    if (wall.wall_type === 'half_wall' || wall.wall_type === 'fence') {
      ctx.setLineDash([8, 4]);
    }
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();

    // Dimension label on selected wall or walls long enough on screen
    const screenLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (isSelected || screenLen > 52) {
      const lenM = distance2D(wall.start, wall.end);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      if (isSelected) {
        this._drawDimensionPill(
          ctx,
          mx,
          my - 14,
          `${formatLength(lenM, this.displayUnit)}${wall.source === 'lidar_scan' ? ' (LiDAR)' : ''}`,
          '#1d4ed8'
        );
      } else {
        const txt = formatLength(lenM, this.displayUnit);
        ctx.save();
        ctx.font = '600 10px sans-serif';
        const tw = ctx.measureText(txt).width;
        ctx.fillStyle = 'rgba(12, 17, 24, 0.82)';
        ctx.fillRect(mx - tw / 2 - 4, my - 16, tw + 8, 14);
        ctx.textAlign = 'center';
        ctx.fillStyle = '#cbd5e1';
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
    const half = Math.min(door.width_m / 2, wallLen * 0.45);

    const p1 = this.worldToScreen({ x_m: cx - ux * half, y_m: cy - uy * half });
    const p2 = this.worldToScreen({ x_m: cx + ux * half, y_m: cy + uy * half });

    const color =
      door.door_type === 'exterior_entry'
        ? '#10b981'
        : door.door_type === 'locked'
        ? '#ef4444'
        : door.door_type === 'archway'
        ? '#a78bfa'
        : '#f59e0b';

    ctx.save();
    // Clear wall gap visually
    ctx.strokeStyle = '#0c1118';
    ctx.lineWidth = Math.max(6, (wall.thickness_m || 0.15) * this.zoom + 3);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    // Door threshold + swing leaf
    ctx.strokeStyle = isSelected ? '#ffffff' : color;
    ctx.lineWidth = isSelected ? 3 : 2.2;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    if (door.door_type !== 'archway') {
      const spanPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const baseAngle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
      ctx.beginPath();
      ctx.arc(p1.x, p1.y, spanPx, baseAngle, baseAngle + Math.PI / 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawStair(ctx, st, isSelected) {
    const sp = this.worldToScreen(st.position);
    const wPx = st.width_m * this.zoom;
    const lPx = st.length_m * this.zoom;

    ctx.save();
    ctx.translate(sp.x, sp.y);
    ctx.rotate((-(st.rotation_deg || 0) * Math.PI) / 180);

    ctx.fillStyle = 'rgba(139, 92, 246, 0.25)';
    ctx.strokeStyle = isSelected ? '#ffffff' : '#a78bfa';
    ctx.lineWidth = isSelected ? 2.5 : 1.6;
    ctx.fillRect(-lPx / 2, -wPx / 2, lPx, wPx);
    ctx.strokeRect(-lPx / 2, -wPx / 2, lPx, wPx);

    // Treads
    const steps = 6;
    ctx.beginPath();
    for (let i = 1; i < steps; i++) {
      const x = -lPx / 2 + (lPx * i) / steps;
      ctx.moveTo(x, -wPx / 2);
      ctx.lineTo(x, wPx / 2);
    }
    ctx.stroke();

    // Direction arrow
    ctx.strokeStyle = '#e9d5ff';
    ctx.beginPath();
    ctx.moveTo(-lPx * 0.35, 0);
    ctx.lineTo(lPx * 0.35, 0);
    ctx.lineTo(lPx * 0.2, -5);
    ctx.moveTo(lPx * 0.35, 0);
    ctx.lineTo(lPx * 0.2, 5);
    ctx.stroke();

    ctx.restore();

    ctx.save();
    ctx.font = '600 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ddd6fe';
    ctx.fillText(st.target_floor_id ? `→ ${st.target_floor_id}` : st.label, sp.x, sp.y + wPx / 2 + 12);
    ctx.restore();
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
    // True North vector in local screen coords: (+sin(rot), -cos(rot))
    const rad = (rotationDeg * Math.PI) / 180;
    const nx = Math.sin(rad);
    const ny = -Math.cos(rad);
    ctx.save();
    ctx.fillStyle = 'rgba(15, 20, 28, 0.8)';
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
