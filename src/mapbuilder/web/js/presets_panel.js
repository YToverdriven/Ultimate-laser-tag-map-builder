/* Right-side Panel renderers: Inspector, Presets & OOB, Layers, and Live Location Tester */

import { getFloorLayerColor } from './floorplan_view.js';
import { computeBuildingFrame, distance2D, gpsPolygonAreaSqM, polygonArea2D } from './geo.js';
import { formatArea, formatLength, parseLengthToMeters, slugifyZoneId, uid } from './units.js';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderSidePanel(container, ctx) {
  const { sideTab } = ctx;
  if (sideTab === 'presets') {
    renderPresetsTab(container, ctx);
  } else if (sideTab === 'layers') {
    renderLayersTab(container, ctx);
  } else if (sideTab === 'tester') {
    renderTesterTab(container, ctx);
  } else {
    renderInspectorTab(container, ctx);
  }
}

/* ---------------- INSPECTOR TAB ---------------- */
function renderInspectorTab(container, ctx) {
  const { doc, selected, activeBuilding, activeFloor, displayUnit } = ctx;
  if (!doc) {
    container.innerHTML = '<p class="muted">Loading map...</p>';
    return;
  }

  if (!selected) {
    let elevationStackHtml = '';
    if (ctx.viewMode === 'floorplan' && activeBuilding?.floors?.length) {
      const sortedAsc = [...activeBuilding.floors].sort((a, b) => a.level_index - b.level_index);
      const sortedDesc = [...sortedAsc].reverse();
      const rows = sortedDesc
        .map((fl) => {
          const idx = sortedAsc.findIndex((x) => x.id === fl.id);
          const col = getFloorLayerColor(fl, idx);
          const isCur = activeFloor && fl.id === activeFloor.id;
          const secSummary = (fl.sections || []).length
            ? `<div class="elev-secs">${fl.sections
                .map((s) => `${esc(s.name)}: ~${esc(formatLength(s.ceiling_height_m, displayUnit))}`)
                .join(' • ')}</div>`
            : '';
          return `
            <div class="elev-level ${isCur ? 'active' : ''}" data-stack-floor="${esc(fl.id)}" style="border-left-color:${col}">
              <div>
                <strong>${esc(fl.id)}</strong> <span class="muted">${esc(fl.name)}</span>
                ${secSummary}
              </div>
              <div style="text-align:right;white-space:nowrap;">
                <div>+${esc(formatLength(fl.elevation_m, displayUnit))}</div>
                <div class="muted" style="font-size:10px;">Ceil ${esc(formatLength(fl.ceiling_height_m, displayUnit))}</div>
              </div>
            </div>
          `;
        })
        .join('');
      elevationStackHtml = `
        <div class="card">
          <div class="card-title">
            Elevation Stack
            <button id="btnStackAddFloor" class="btn btn-primary btn-sm">+ Add Floor</button>
          </div>
          <div class="elev-stack">${rows}</div>
        </div>
      `;
    }

    const floorSettingsHtml =
      ctx.viewMode === 'floorplan' && activeFloor && activeBuilding
        ? `
      <div class="card">
        <div class="card-title">
          Floor Layer: ${esc(activeFloor.id)}
          <span class="badge badge-blue">Level ${activeFloor.level_index}</span>
        </div>
        <div class="field">
          <label>Floor Name</label>
          <input id="flName" type="text" value="${esc(activeFloor.name)}" />
        </div>
        <div class="field-row">
          <div class="field">
            <label>Floor Elevation (${displayUnit})</label>
            <input id="flElev" type="text" value="${esc(formatLength(activeFloor.elevation_m, displayUnit))}" />
          </div>
          <div class="field">
            <label>Ceiling / Next Floor (${displayUnit})</label>
            <input id="flCeil" type="text" value="${esc(formatLength(activeFloor.ceiling_height_m, displayUnit))}" />
          </div>
        </div>
        <div class="field">
          <label>Default Environment</label>
          <select id="flEnv">
            <option value="indoor" ${activeFloor.default_environment === 'indoor' ? 'selected' : ''}>Indoor</option>
            <option value="outdoor" ${activeFloor.default_environment === 'outdoor' ? 'selected' : ''}>Outdoor (Roof / Deck)</option>
          </select>
        </div>
        ${
          activeBuilding.floors.length > 1
            ? '<button id="btnDeleteFloor" class="btn btn-danger btn-sm">Delete Floor</button>'
            : ''
        }
      </div>`
        : '';

    container.innerHTML = `
      ${elevationStackHtml}
      ${floorSettingsHtml}
      <div class="card">
        <div class="card-title">Map Settings <span class="badge badge-blue">${esc(doc.map_kind === 'hybrid' ? 'Hybrid GPS' : 'Indoor Only')}</span></div>
        <div class="field">
          <label>Map Name</label>
          <input id="inspMapName" type="text" value="${esc(doc.name)}" />
        </div>
        <div class="field">
          <label>Description</label>
          <textarea id="inspMapDesc" rows="2">${esc(doc.description)}</textarea>
        </div>
        <div class="field">
          <label>Default Environment (Gunshot Audio &amp; IR)</label>
          <select id="inspMapEnv">
            <option value="outdoor" ${doc.default_environment === 'outdoor' ? 'selected' : ''}>Outdoor (Open Air Audio)</option>
            <option value="indoor" ${doc.default_environment === 'indoor' ? 'selected' : ''}>Indoor (Enclosed Audio)</option>
          </select>
        </div>
        <button id="btnDeleteMap" class="btn btn-danger btn-sm">Delete Map</button>
      </div>
    `;
    container.querySelectorAll('[data-stack-floor]').forEach((el) => {
      el.addEventListener('click', () => ctx.onSelectFloor?.(el.dataset.stackFloor));
    });
    container.querySelector('#btnStackAddFloor')?.addEventListener('click', () => {
      ctx.onOpenAddFloorModal?.();
    });
    if (ctx.viewMode === 'floorplan' && activeFloor && activeBuilding) {
      container.querySelector('#flName').addEventListener('change', (e) => {
        activeFloor.name = e.target.value.trim() || activeFloor.id;
        ctx.onMutate(true);
      });
      container.querySelector('#flElev').addEventListener('change', (e) => {
        const m = parseLengthToMeters(e.target.value, displayUnit);
        if (m !== null) {
          activeFloor.elevation_m = Number(m.toFixed(3));
          ctx.onMutate(true);
        }
      });
      container.querySelector('#flCeil').addEventListener('change', (e) => {
        const m = parseLengthToMeters(e.target.value, displayUnit);
        if (m !== null && m >= 1.0) {
          activeFloor.ceiling_height_m = Number(m.toFixed(3));
          ctx.onMutate(true);
        }
      });
      container.querySelector('#flEnv').addEventListener('change', (e) => {
        activeFloor.default_environment = e.target.value;
        ctx.onMutate(true);
      });
      container.querySelector('#btnDeleteFloor')?.addEventListener('click', () => {
        ctx.onDeleteFloor(activeFloor.id);
      });
    }
    container.querySelector('#inspMapName').addEventListener('change', (e) => {
      doc.name = e.target.value.trim() || 'Untitled Map';
      ctx.onMutate(true);
    });
    container.querySelector('#inspMapDesc').addEventListener('change', (e) => {
      doc.description = e.target.value;
      ctx.onMutate(true);
    });
    container.querySelector('#inspMapEnv').addEventListener('change', (e) => {
      doc.default_environment = e.target.value;
      ctx.onMutate(true);
    });
    container.querySelector('#btnDeleteMap').addEventListener('click', () => ctx.onDeleteMap());
    return;
  }

  // BUILDING INSPECTOR
  if (selected.type === 'building') {
    const bldg = doc.buildings.find((b) => b.id === selected.id);
    if (!bldg) return;
    const areaSqM = bldg.footprint_gps?.length >= 3 ? gpsPolygonAreaSqM(bldg.footprint_gps) : polygonArea2D(bldg.footprint_local);

    container.innerHTML = `
      <div class="card">
        <div class="card-title">
          Building
          <span class="badge ${bldg.has_interior ? 'badge-blue' : 'badge-amber'}">
            ${bldg.has_interior ? `${bldg.floors.length || 1} Floor(s)` : 'Exterior Only'}
          </span>
        </div>
        <div class="field">
          <label>Building Name</label>
          <input id="bldgName" type="text" value="${esc(bldg.name)}" />
        </div>
        <div class="field checkbox-field">
          <label>
            <input id="bldgHasInterior" type="checkbox" ${bldg.has_interior ? 'checked' : ''} />
            Enable Interior Floor Plan (Multi-Level)
          </label>
        </div>
        <p class="muted">Leave unchecked for neighbors' houses where players can play outside in the yard but not indoors.</p>
        <div class="field">
          <label>Default Access Policy</label>
          <select id="bldgPolicy">
            <option value="allowed" ${bldg.default_policy === 'allowed' ? 'selected' : ''}>Allowed (Interior + Exterior)</option>
            <option value="exterior_only" ${bldg.default_policy === 'exterior_only' ? 'selected' : ''}>Exterior / Yard Only (Interior OOB)</option>
            <option value="out_of_bounds" ${bldg.default_policy === 'out_of_bounds' ? 'selected' : ''}>Completely Out of Bounds</option>
          </select>
        </div>
        <div class="field-row">
          <div class="field">
            <label>Floor Grid Angle (°)</label>
            <input id="bldgRot" type="number" step="0.5" value="${Number(bldg.rotation_deg || 0)}" />
          </div>
          <div class="field">
            <label>Footprint Area</label>
            <input type="text" value="${esc(formatArea(areaSqM, displayUnit))}" disabled />
          </div>
        </div>
        <div class="field">
          <label>Notes</label>
          <textarea id="bldgNotes" rows="2">${esc(bldg.notes)}</textarea>
        </div>
        <button id="btnOpenFloorPlan" class="btn btn-primary btn-block">
          ${bldg.has_interior ? 'Open Multi-Level Floor Plan →' : 'Enable & Build Floor Plan →'}
        </button>
        ${
          doc.map_kind === 'hybrid'
            ? '<button id="btnDeleteBuilding" class="btn btn-danger btn-sm">Delete Building</button>'
            : ''
        }
      </div>
    `;

    container.querySelector('#bldgName').addEventListener('change', (e) => {
      bldg.name = e.target.value.trim() || 'Building';
      ctx.onMutate(true);
    });
    container.querySelector('#bldgHasInterior').addEventListener('change', (e) => {
      bldg.has_interior = e.target.checked;
      if (bldg.has_interior) {
        if (!bldg.floors || bldg.floors.length === 0) {
          bldg.floors = [
            {
              id: '1F',
              name: '1st Floor',
              level_index: 0,
              elevation_m: 0,
              ceiling_height_m: 2.7432,
              default_environment: 'indoor',
              walls: [],
              doors: [],
              stairs: [],
              rooms: [],
            },
          ];
        }
        if (bldg.default_policy === 'exterior_only') bldg.default_policy = 'allowed';
      } else {
        bldg.default_policy = 'exterior_only';
      }
      ctx.onMutate(true);
    });
    container.querySelector('#bldgPolicy').addEventListener('change', (e) => {
      bldg.default_policy = e.target.value;
      ctx.onMutate(true);
    });
    container.querySelector('#bldgRot').addEventListener('change', (e) => {
      const rot = parseFloat(e.target.value);
      if (Number.isFinite(rot)) {
        bldg.rotation_deg = rot;
        if (bldg.footprint_gps?.length >= 3) {
          const frame = computeBuildingFrame(bldg.footprint_gps, rot);
          bldg.origin_gps = frame.origin_gps;
          bldg.footprint_local = frame.footprint_local;
        }
        ctx.onMutate(true);
      }
    });
    container.querySelector('#bldgNotes').addEventListener('change', (e) => {
      bldg.notes = e.target.value;
      ctx.onMutate(true);
    });
    container.querySelector('#btnOpenFloorPlan').addEventListener('click', () => {
      ctx.onOpenBuilding(bldg.id);
    });
    container.querySelector('#btnDeleteBuilding')?.addEventListener('click', () => {
      doc.buildings = doc.buildings.filter((b) => b.id !== bldg.id);
      ctx.onSelect(null);
      ctx.onMutate(true);
    });
    return;
  }

  // GEOZONE / PRESET DYNAMIC OOB INSPECTOR
  if (selected.type === 'zone' || selected.type === 'preset_oob') {
    const preset = ctx.getActivePreset();
    const list = selected.type === 'preset_oob' ? preset?.dynamic_oob_zones || [] : doc.zones;
    const zone = list.find((z) => z.id === selected.id);
    if (!zone) return;

    const areaSqM =
      zone.polygon_gps?.length >= 3
        ? gpsPolygonAreaSqM(zone.polygon_gps)
        : polygonArea2D(zone.polygon_local);

    container.innerHTML = `
      <div class="card">
        <div class="card-title">
          ${selected.type === 'preset_oob' ? 'Preset Dynamic OOB' : 'Map Zone'}
          <span class="badge ${zone.zone_kind === 'out_of_bounds' ? 'badge-red' : 'badge-green'}">
            ${esc(zone.zone_kind.replace('_', ' '))}
          </span>
        </div>
        <div class="field">
          <label>Name</label>
          <input id="zoneName" type="text" value="${esc(zone.name)}" />
        </div>
        <div class="field">
          <label>Zone ID (Master Location Contract)</label>
          <input id="zoneSlug" type="text" value="${esc(zone.zone_id)}" />
        </div>
        ${
          selected.type === 'zone'
            ? `
        <div class="field">
          <label>Zone Role</label>
          <select id="zoneKind">
            <option value="playable_area" ${zone.zone_kind === 'playable_area' ? 'selected' : ''}>Playable Area (Outer Bounds)</option>
            <option value="outdoor_zone" ${zone.zone_kind === 'outdoor_zone' ? 'selected' : ''}>Outdoor Audio Zone</option>
            <option value="indoor_zone" ${zone.zone_kind === 'indoor_zone' ? 'selected' : ''}>Indoor Audio Zone (e.g. Pavilion/Barn)</option>
            <option value="out_of_bounds" ${zone.zone_kind === 'out_of_bounds' ? 'selected' : ''}>Global Out-of-Bounds</option>
          </select>
        </div>`
            : ''
        }
        <div class="field-row">
          <div class="field">
            <label>Shot Audio Env</label>
            <select id="zoneEnv">
              <option value="outdoor" ${zone.environment === 'outdoor' ? 'selected' : ''}>Outdoor</option>
              <option value="indoor" ${zone.environment === 'indoor' ? 'selected' : ''}>Indoor</option>
            </select>
          </div>
          <div class="field">
            <label>Audio Profile</label>
            <select id="zoneAudio">
              <option value="outdoor_open" ${zone.audio_profile === 'outdoor_open' ? 'selected' : ''}>Outdoor Open</option>
              <option value="outdoor_courtyard" ${zone.audio_profile === 'outdoor_courtyard' ? 'selected' : ''}>Outdoor Courtyard</option>
              <option value="indoor_room" ${zone.audio_profile === 'indoor_room' ? 'selected' : ''}>Indoor Room</option>
              <option value="indoor_hallway" ${zone.audio_profile === 'indoor_hallway' ? 'selected' : ''}>Indoor Hallway</option>
              <option value="indoor_large" ${zone.audio_profile === 'indoor_large' ? 'selected' : ''}>Indoor Large Hall</option>
              <option value="basement" ${zone.audio_profile === 'basement' ? 'selected' : ''}>Basement</option>
            </select>
          </div>
        </div>
        ${
          zone.zone_kind === 'out_of_bounds'
            ? `
        <div class="field">
          <label>Player OOB Alert Message</label>
          <input id="zoneAlert" type="text" value="${esc(zone.alert_message)}" />
        </div>`
            : ''
        }
        <div class="muted">Area: <strong>${esc(formatArea(areaSqM, displayUnit))}</strong></div>
        <button id="btnDeleteZone" class="btn btn-danger btn-sm">Delete Zone</button>
      </div>
    `;

    container.querySelector('#zoneName').addEventListener('change', (e) => {
      zone.name = e.target.value.trim() || 'Zone';
      zone.zone_id = slugifyZoneId(zone.name);
      ctx.onMutate(true);
    });
    container.querySelector('#zoneSlug').addEventListener('change', (e) => {
      zone.zone_id = slugifyZoneId(e.target.value);
      ctx.onMutate(true);
    });
    container.querySelector('#zoneKind')?.addEventListener('change', (e) => {
      zone.zone_kind = e.target.value;
      if (zone.zone_kind === 'indoor_zone') {
        zone.environment = 'indoor';
        zone.audio_profile = 'indoor_large';
      } else if (zone.zone_kind === 'outdoor_zone' || zone.zone_kind === 'playable_area') {
        zone.environment = 'outdoor';
        zone.audio_profile = 'outdoor_open';
      }
      ctx.onMutate(true);
    });
    container.querySelector('#zoneEnv').addEventListener('change', (e) => {
      zone.environment = e.target.value;
      zone.audio_profile = zone.environment === 'indoor' ? 'indoor_room' : 'outdoor_open';
      ctx.onMutate(true);
    });
    container.querySelector('#zoneAudio').addEventListener('change', (e) => {
      zone.audio_profile = e.target.value;
      ctx.onMutate(true);
    });
    container.querySelector('#zoneAlert')?.addEventListener('change', (e) => {
      zone.alert_message = e.target.value;
      ctx.onMutate(true);
    });
    container.querySelector('#btnDeleteZone').addEventListener('click', () => {
      if (selected.type === 'preset_oob' && preset) {
        preset.dynamic_oob_zones = preset.dynamic_oob_zones.filter((z) => z.id !== zone.id);
      } else {
        doc.zones = doc.zones.filter((z) => z.id !== zone.id);
      }
      ctx.onSelect(null);
      ctx.onMutate(true);
    });
    return;
  }

  // WALL INSPECTOR
  if (selected.type === 'wall' && activeFloor) {
    const wall = activeFloor.walls.find((w) => w.id === selected.id);
    if (!wall) return;
    const lenM = distance2D(wall.start, wall.end);
    const sourceBadge =
      wall.source === 'lidar_scan'
        ? `<span class="badge badge-purple">LiDAR Scan${wall.confidence ? ` ${Math.round(wall.confidence * 100)}%` : ''}</span>`
        : wall.source === 'footprint'
        ? '<span class="badge badge-amber">Footprint</span>'
        : '<span class="badge badge-blue">Manual</span>';

    container.innerHTML = `
      <div class="card">
        <div class="card-title">Wall Segment ${sourceBadge}</div>
        <div class="field-row">
          <div class="field">
            <label>Length (${displayUnit === 'ft' ? "ft' in\"" : 'm'})</label>
            <input id="wallLen" type="text" value="${esc(formatLength(lenM, displayUnit))}" />
          </div>
          <div class="field">
            <label>Thickness (m)</label>
            <input id="wallThick" type="number" step="0.02" min="0.02" max="2" value="${wall.thickness_m}" />
          </div>
        </div>
        <div class="field">
          <label>Wall Type</label>
          <select id="wallType">
            <option value="exterior" ${wall.wall_type === 'exterior' ? 'selected' : ''}>Exterior Wall</option>
            <option value="interior" ${wall.wall_type === 'interior' ? 'selected' : ''}>Interior Wall</option>
            <option value="loft_open" ${wall.wall_type === 'loft_open' ? 'selected' : ''}>Open Loft Edge (No Wall)</option>
            <option value="loft_railing" ${wall.wall_type === 'loft_railing' ? 'selected' : ''}>Loft Railing / Balcony</option>
            <option value="half_wall" ${wall.wall_type === 'half_wall' ? 'selected' : ''}>Half-Wall / Cover</option>
            <option value="glass" ${wall.wall_type === 'glass' ? 'selected' : ''}>Window / Glass</option>
            <option value="fence" ${wall.wall_type === 'fence' ? 'selected' : ''}>Fence / Barrier</option>
          </select>
        </div>
        <div class="field checkbox-field">
          <label><input id="wallBlocksIr" type="checkbox" ${wall.blocks_ir ? 'checked' : ''} /> Blocks Laser / IR Shots</label>
        </div>
        <p class="muted">Tip: Click <strong>Split Wall</strong> to make just one section of a wall an Open Loft.</p>
        <div class="field-row">
          <button id="btnToggleLoft" class="btn btn-sm">${wall.wall_type === 'loft_open' ? 'Make Solid Wall' : 'Make Open Loft'}</button>
          <button id="btnSplitWall" class="btn btn-sm">Split Wall</button>
          <button id="btnDeleteWall" class="btn btn-danger btn-sm">Delete</button>
        </div>
      </div>
    `;

    container.querySelector('#wallLen').addEventListener('change', (e) => {
      const targetM = parseLengthToMeters(e.target.value, displayUnit);
      if (targetM && targetM > 0.05) {
        const oldStart = { ...wall.start };
        const oldEnd = { ...wall.end };
        const dx = wall.end.x_m - wall.start.x_m;
        const dy = wall.end.y_m - wall.start.y_m;
        const cur = Math.hypot(dx, dy) || 1;
        wall.end = {
          x_m: Number((wall.start.x_m + (dx / cur) * targetM).toFixed(4)),
          y_m: Number((wall.start.y_m + (dy / cur) * targetM).toFixed(4)),
        };
        ctx.onMutate(true);
        ctx.onWallAdjusted?.(activeBuilding, activeFloor, {
          wall,
          oldStart,
          oldEnd,
          newStart: { ...wall.start },
          newEnd: { ...wall.end },
        });
      }
    });
    container.querySelector('#wallThick').addEventListener('change', (e) => {
      const val = parseFloat(e.target.value);
      if (val >= 0.02 && val <= 2) {
        wall.thickness_m = val;
        ctx.onMutate(true);
      }
    });
    container.querySelector('#wallType').addEventListener('change', (e) => {
      wall.wall_type = e.target.value;
      wall.blocks_ir = !['glass', 'loft_open', 'loft_railing'].includes(wall.wall_type);
      ctx.onMutate(true);
    });
    container.querySelector('#wallBlocksIr').addEventListener('change', (e) => {
      wall.blocks_ir = e.target.checked;
      ctx.onMutate(true);
    });
    container.querySelector('#btnToggleLoft').addEventListener('click', () => {
      if (wall.wall_type === 'loft_open') {
        wall.wall_type = 'interior';
        wall.blocks_ir = true;
      } else {
        wall.wall_type = 'loft_open';
        wall.blocks_ir = false;
      }
      ctx.onMutate(true);
    });
    container.querySelector('#btnSplitWall').addEventListener('click', () => {
      const mid = {
        x_m: Number(((wall.start.x_m + wall.end.x_m) / 2).toFixed(4)),
        y_m: Number(((wall.start.y_m + wall.end.y_m) / 2).toFixed(4)),
      };
      const second = {
        ...wall,
        id: uid('wall'),
        start: mid,
        end: { ...wall.end },
      };
      wall.end = { ...mid };
      activeFloor.walls.push(second);
      ctx.onMutate(true);
    });
    container.querySelector('#btnDeleteWall').addEventListener('click', () => {
      activeFloor.walls = activeFloor.walls.filter((w) => w.id !== wall.id);
      activeFloor.doors = activeFloor.doors.filter((d) => d.wall_id !== wall.id);
      ctx.onSelect(null);
      ctx.onMutate(true);
    });
    return;
  }

  // ROOM INSPECTOR
  if (selected.type === 'room' && activeFloor) {
    const room = activeFloor.rooms.find((r) => r.id === selected.id);
    if (!room) return;
    const areaSqM = polygonArea2D(room.polygon);
    container.innerHTML = `
      <div class="card">
        <div class="card-title">Room / Sub-Zone <span class="badge ${room.environment === 'outdoor' ? 'badge-green' : 'badge-blue'}">${esc(room.environment)}</span></div>
        <div class="field">
          <label>Room Name</label>
          <input id="roomName" type="text" value="${esc(room.name)}" />
        </div>
        <div class="field">
          <label>Zone ID (Master Tracking Slug)</label>
          <input id="roomZoneId" type="text" value="${esc(room.zone_id)}" />
        </div>
        <div class="field-row">
          <div class="field">
            <label>Environment</label>
            <select id="roomEnv">
              <option value="indoor" ${room.environment === 'indoor' ? 'selected' : ''}>Indoor</option>
              <option value="outdoor" ${room.environment === 'outdoor' ? 'selected' : ''}>Outdoor (Balcony/Roof)</option>
            </select>
          </div>
          <div class="field">
            <label>Shot Audio</label>
            <select id="roomAudio">
              <option value="indoor_room" ${room.audio_profile === 'indoor_room' ? 'selected' : ''}>Indoor Room</option>
              <option value="indoor_hallway" ${room.audio_profile === 'indoor_hallway' ? 'selected' : ''}>Hallway</option>
              <option value="indoor_large" ${room.audio_profile === 'indoor_large' ? 'selected' : ''}>Large Indoor</option>
              <option value="basement" ${room.audio_profile === 'basement' ? 'selected' : ''}>Basement</option>
              <option value="outdoor_open" ${room.audio_profile === 'outdoor_open' ? 'selected' : ''}>Outdoor Open</option>
              <option value="outdoor_courtyard" ${room.audio_profile === 'outdoor_courtyard' ? 'selected' : ''}>Courtyard</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label>Ceiling Height Override (optional — e.g. 14' vaulted)</label>
          <input id="roomCeil" type="text" value="${room.ceiling_height_m ? esc(formatLength(room.ceiling_height_m, displayUnit)) : ''}" placeholder="Inherit floor/section height" />
        </div>
        <div class="field checkbox-field">
          <label><input id="roomAllowed" type="checkbox" ${room.allowed_by_default ? 'checked' : ''} /> Allowed by Default (can override per Preset)</label>
        </div>
        <div class="muted">Area: <strong>${esc(formatArea(areaSqM, displayUnit))}</strong> • Drag corners in Select mode to reshape.</div>
        <button id="btnDeleteRoom" class="btn btn-danger btn-sm">Delete Room</button>
      </div>
    `;
    container.querySelector('#roomName').addEventListener('change', (e) => {
      room.name = e.target.value.trim() || 'Room';
      room.zone_id = slugifyZoneId(room.name);
      ctx.onMutate(true);
    });
    container.querySelector('#roomZoneId').addEventListener('change', (e) => {
      room.zone_id = slugifyZoneId(e.target.value);
      ctx.onMutate(true);
    });
    container.querySelector('#roomEnv').addEventListener('change', (e) => {
      room.environment = e.target.value;
      room.audio_profile = room.environment === 'outdoor' ? 'outdoor_open' : 'indoor_room';
      ctx.onMutate(true);
    });
    container.querySelector('#roomAudio').addEventListener('change', (e) => {
      room.audio_profile = e.target.value;
      ctx.onMutate(true);
    });
    container.querySelector('#roomCeil').addEventListener('change', (e) => {
      const raw = e.target.value.trim();
      if (!raw) {
        room.ceiling_height_m = null;
        ctx.onMutate(true);
        return;
      }
      const m = parseLengthToMeters(raw, displayUnit);
      if (m !== null && m >= 1.0) {
        room.ceiling_height_m = Number(m.toFixed(3));
        ctx.onMutate(true);
      }
    });
    container.querySelector('#roomAllowed').addEventListener('change', (e) => {
      room.allowed_by_default = e.target.checked;
      ctx.onMutate(true);
    });
    container.querySelector('#btnDeleteRoom').addEventListener('click', () => {
      activeFloor.rooms = activeFloor.rooms.filter((r) => r.id !== room.id);
      ctx.onSelect(null);
      ctx.onMutate(true);
    });
    return;
  }

  // DOOR INSPECTOR
  if (selected.type === 'door' && activeFloor) {
    const door = activeFloor.doors.find((d) => d.id === selected.id);
    if (!door) return;
    const isExt = Boolean(door.is_exterior) || door.door_type === 'exterior_entry';
    const isLocked = Boolean(door.is_locked) || door.door_type === 'locked';
    const styleVal =
      door.door_type === 'exterior_entry' || door.door_type === 'locked'
        ? 'interior'
        : door.door_type || 'interior';
    const canFlipSwing = ['interior', 'double_door', 'garage_door'].includes(styleVal);
    const canFlipHinge = styleVal === 'interior';

    container.innerHTML = `
      <div class="card">
        <div class="card-title">
          Door / Entryway
          <div style="display:flex;gap:4px;">
            <span class="badge ${isExt ? 'badge-green' : 'badge-blue'}">${isExt ? 'Exterior' : 'Interior'}</span>
            ${isLocked ? '<span class="badge badge-red">Locked</span>' : ''}
          </div>
        </div>
        <div class="field">
          <label>Label</label>
          <input id="doorLabel" type="text" value="${esc(door.label)}" />
        </div>
        <div class="field">
          <label>Door Style</label>
          <select id="doorType">
            <option value="interior" ${styleVal === 'interior' ? 'selected' : ''}>Single Door</option>
            <option value="double_door" ${styleVal === 'double_door' ? 'selected' : ''}>Double Door (Wide 2-Leaf)</option>
            <option value="sliding_door" ${styleVal === 'sliding_door' ? 'selected' : ''}>Sliding Glass Door</option>
            <option value="garage_door" ${styleVal === 'garage_door' ? 'selected' : ''}>Garage Door (Overhead)</option>
            <option value="archway" ${styleVal === 'archway' ? 'selected' : ''}>Open Archway (No Door)</option>
          </select>
        </div>
        <div class="field">
          <label>Width</label>
          <input id="doorWidth" type="text" value="${esc(formatLength(door.width_m, displayUnit))}" />
        </div>
        ${
          canFlipSwing
            ? `
        <div class="field-row">
          <button id="btnFlipSwing" class="btn btn-sm">${styleVal === 'garage_door' ? 'Flip Track Side' : 'Flip Swing In/Out'}</button>
          ${canFlipHinge ? '<button id="btnFlipHinge" class="btn btn-sm">Flip Hinge L/R</button>' : ''}
        </div>`
            : ''
        }
        <div class="field checkbox-field">
          <label><input id="doorExterior" type="checkbox" ${isExt ? 'checked' : ''} /> Exterior Wall (Indoor ↔ Outdoor)</label>
        </div>
        <div class="field checkbox-field">
          <label style="color:#fca5a5;"><input id="doorLocked" type="checkbox" ${isLocked ? 'checked' : ''} /> Locked / Blocked (Red Padlock)</label>
        </div>
        <button id="btnDeleteDoor" class="btn btn-danger btn-sm">Delete Door</button>
      </div>
    `;
    container.querySelector('#doorLabel').addEventListener('change', (e) => {
      door.label = e.target.value;
      ctx.onMutate(true);
    });
    container.querySelector('#doorType').addEventListener('change', (e) => {
      const next = e.target.value;
      door.door_type = next;
      const defaults = {
        interior: 0.9144,
        double_door: 1.8288,
        sliding_door: 1.8288,
        garage_door: 4.8768,
        archway: 1.2192,
      };
      if (defaults[next]) door.width_m = defaults[next];
      ctx.onMutate(true);
    });
    container.querySelector('#doorWidth').addEventListener('change', (e) => {
      const m = parseLengthToMeters(e.target.value, displayUnit);
      if (m && m >= 0.3 && m <= 12) {
        door.width_m = Number(m.toFixed(4));
        ctx.onMutate(true);
      }
    });
    container.querySelector('#btnFlipSwing')?.addEventListener('click', () => {
      door.swing_side = door.swing_side === -1 ? 1 : -1;
      ctx.onMutate(true);
    });
    container.querySelector('#btnFlipHinge')?.addEventListener('click', () => {
      door.hinge_side = door.hinge_side === 'end' ? 'start' : 'end';
      ctx.onMutate(true);
    });
    container.querySelector('#doorExterior').addEventListener('change', (e) => {
      door.is_exterior = e.target.checked;
      if (door.door_type === 'exterior_entry' && !door.is_exterior) {
        door.door_type = 'interior';
      }
      ctx.onMutate(true);
    });
    container.querySelector('#doorLocked').addEventListener('change', (e) => {
      door.is_locked = e.target.checked;
      door.is_open = !door.is_locked;
      if (door.door_type === 'locked' && !door.is_locked) {
        door.door_type = 'interior';
      }
      ctx.onMutate(true);
    });
    container.querySelector('#btnDeleteDoor').addEventListener('click', () => {
      activeFloor.doors = activeFloor.doors.filter((d) => d.id !== door.id);
      ctx.onSelect(null);
      ctx.onMutate(true);
    });
    return;
  }

  // FLOOR SECTION INSPECTOR (Multi-height floor deck / loft section)
  if (selected.type === 'section' && activeFloor) {
    const sec = (activeFloor.sections || []).find((s) => s.id === selected.id);
    if (!sec) return;
    const areaSqM = polygonArea2D(sec.polygon);
    container.innerHTML = `
      <div class="card">
        <div class="card-title">Floor Section <span class="badge badge-purple">${esc(activeFloor.id)}</span></div>
        <div class="field">
          <label>Section Name</label>
          <input id="secName" type="text" value="${esc(sec.name)}" />
        </div>
        <div class="field-row">
          <div class="field">
            <label>Ceiling / Next Floor (${displayUnit})</label>
            <input id="secCeil" type="text" value="${esc(formatLength(sec.ceiling_height_m, displayUnit))}" />
          </div>
          <div class="field">
            <label>Floor Elevation (${displayUnit})</label>
            <input id="secElev" type="text" value="${esc(formatLength(sec.elevation_m, displayUnit))}" />
          </div>
        </div>
        <div class="muted">Area: <strong>${esc(formatArea(areaSqM, displayUnit))}</strong> • Drag corners in Select mode to resize.</div>
        <div class="field-row">
          <button id="btnTraceSecWalls" class="btn btn-sm">Trace Walls</button>
          <button id="btnDeleteSec" class="btn btn-danger btn-sm">Delete Section</button>
        </div>
      </div>
    `;
    container.querySelector('#secName').addEventListener('change', (e) => {
      sec.name = e.target.value.trim() || 'Floor Section';
      ctx.onMutate(true);
    });
    container.querySelector('#secCeil').addEventListener('change', (e) => {
      const m = parseLengthToMeters(e.target.value, displayUnit);
      if (m !== null && m >= 1.0) {
        sec.ceiling_height_m = Number(m.toFixed(3));
        ctx.onMutate(true);
      }
    });
    container.querySelector('#secElev').addEventListener('change', (e) => {
      const m = parseLengthToMeters(e.target.value, displayUnit);
      if (m !== null) {
        sec.elevation_m = Number(m.toFixed(3));
        ctx.onMutate(true);
      }
    });
    container.querySelector('#btnTraceSecWalls').addEventListener('click', () => {
      const pts = sec.polygon || [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        activeFloor.walls.push({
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
      }
      ctx.onMutate(true);
    });
    container.querySelector('#btnDeleteSec').addEventListener('click', () => {
      activeFloor.sections = activeFloor.sections.filter((s) => s.id !== sec.id);
      ctx.onSelect(null);
      ctx.onMutate(true);
    });
    return;
  }

  // STAIR INSPECTOR (works whether selected from owner floor OR destination floor)
  if (selected.type === 'stair' && activeFloor && activeBuilding) {
    let ownerFloor =
      (selected.ownerFloorId &&
        (activeBuilding.floors || []).find((f) => f.id === selected.ownerFloorId)) ||
      activeFloor;
    let stair = (ownerFloor?.stairs || []).find((s) => s.id === selected.id);
    if (!stair) {
      for (const fl of activeBuilding.floors || []) {
        const hit = (fl.stairs || []).find((s) => s.id === selected.id);
        if (hit) {
          stair = hit;
          ownerFloor = fl;
          break;
        }
      }
    }
    if (!stair) return;
    const targetFloor = (activeBuilding.floors || []).find(
      (f) => f.id === stair.target_floor_id
    );
    const startElevM =
      stair.start_elevation_m ?? Number(ownerFloor.elevation_m || 0);
    const endElevM =
      stair.end_elevation_m ?? (targetFloor ? Number(targetFloor.elevation_m || 0) : null);
    const riseM =
      endElevM !== null ? Math.abs(endElevM - startElevM) : stair.rise_height_m;

    const floorOpts = (activeBuilding.floors || [])
      .filter((f) => f.id !== ownerFloor.id)
      .map(
        (f) =>
          `<option value="${esc(f.id)}" ${stair.target_floor_id === f.id ? 'selected' : ''}>${esc(
            `${f.id} — ${f.name}`
          )}</option>`
      )
      .join('');
    const showCurve = stair.stair_type === 'curved' || stair.stair_type === 'spiral';
    container.innerHTML = `
      <div class="card">
        <div class="card-title">
          Staircase / Level Link
          <span class="badge badge-purple">${esc(ownerFloor.id)}${stair.target_floor_id ? ` ↔ ${esc(stair.target_floor_id)}` : ''}</span>
        </div>
        <div class="muted" style="background:var(--surface);padding:6px 8px;border-radius:5px;border:1px solid var(--border);">
          <strong>${esc(ownerFloor.id)}</strong> (${esc(formatLength(startElevM, displayUnit))})
          ↔
          <strong>${esc(stair.target_floor_id || '?')}</strong> (${endElevM !== null ? esc(formatLength(endElevM, displayUnit)) : '—'})
          ${riseM !== null && riseM !== undefined ? ` • Rise: <strong>${esc(formatLength(riseM, displayUnit))}</strong>` : ''}
        </div>
        <div class="field">
          <label>Label</label>
          <input id="stairLabel" type="text" value="${esc(stair.label)}" />
        </div>
        <div class="field-row">
          <div class="field">
            <label>Stair Style</label>
            <select id="stairType">
              <option value="stairs" ${stair.stair_type === 'stairs' ? 'selected' : ''}>Straight Stairs</option>
              <option value="spiral" ${stair.stair_type === 'spiral' ? 'selected' : ''}>Spiral Staircase</option>
              <option value="curved" ${stair.stair_type === 'curved' ? 'selected' : ''}>Curved Staircase</option>
              <option value="ramp" ${stair.stair_type === 'ramp' ? 'selected' : ''}>Ramp</option>
              <option value="ladder" ${stair.stair_type === 'ladder' ? 'selected' : ''}>Ladder</option>
              <option value="elevator" ${stair.stair_type === 'elevator' ? 'selected' : ''}>Elevator</option>
            </select>
          </div>
          <div class="field">
            <label>Connects To Floor</label>
            <select id="stairTarget">
              <option value="">(Select Floor)</option>
              ${floorOpts}
              <option value="__ADD_NEW_FLOOR__">+ Add New Floor...</option>
            </select>
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label>${stair.stair_type === 'spiral' ? 'Diameter' : 'Length'}</label>
            <input id="stairLen" type="text" value="${esc(formatLength(stair.length_m, displayUnit))}" />
          </div>
          <div class="field">
            <label>Width</label>
            <input id="stairWid" type="text" value="${esc(formatLength(stair.width_m, displayUnit))}" />
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label>Rotation (°)</label>
            <input id="stairRot" type="number" step="15" value="${stair.rotation_deg}" />
          </div>
          ${
            showCurve
              ? `
          <div class="field">
            <label>${stair.stair_type === 'spiral' ? 'Spiral Dir (+CW / -CCW)' : 'Curve Angle (°)'}</label>
            <input id="stairCurve" type="number" step="15" min="-360" max="360" value="${stair.curve_angle_deg ?? 90}" />
          </div>`
              : ''
          }
        </div>
        <div class="field-row">
          <button id="btnFlipStairDir" class="btn btn-sm">Flip Ends (${esc(ownerFloor.id)} ↔ ${esc(stair.target_floor_id || '?')})</button>
          <button id="btnDeleteStair" class="btn btn-danger btn-sm">Delete Stairs</button>
        </div>
      </div>
    `;
    container.querySelector('#stairLabel').addEventListener('change', (e) => {
      stair.label = e.target.value;
      ctx.onMutate(true);
    });
    container.querySelector('#stairType').addEventListener('change', (e) => {
      stair.stair_type = e.target.value;
      if (stair.stair_type === 'spiral') {
        const d = Math.max(1.2, Math.min(stair.width_m, stair.length_m));
        stair.width_m = d;
        stair.length_m = d;
      }
      ctx.onMutate(true);
    });
    const syncElev = () => {
      const tf = (activeBuilding.floors || []).find((f) => f.id === stair.target_floor_id);
      stair.start_elevation_m = Number((ownerFloor.elevation_m || 0).toFixed(3));
      if (tf) {
        stair.end_elevation_m = Number((tf.elevation_m || 0).toFixed(3));
        stair.rise_height_m = Number(
          Math.abs(stair.end_elevation_m - stair.start_elevation_m).toFixed(3)
        );
      } else {
        stair.end_elevation_m = null;
        stair.rise_height_m = null;
      }
    };
    container.querySelector('#stairTarget').addEventListener('change', (e) => {
      if (e.target.value === '__ADD_NEW_FLOOR__') {
        ctx.onOpenAddFloorModal?.((newFloorId) => {
          if (newFloorId) {
            stair.target_floor_id = newFloorId;
            stair.label = `${ownerFloor.id} ↔ ${newFloorId}`;
            syncElev();
            ctx.onMutate(true);
          }
        });
        return;
      }
      stair.target_floor_id = e.target.value;
      if (stair.target_floor_id) stair.label = `${ownerFloor.id} ↔ ${stair.target_floor_id}`;
      syncElev();
      ctx.onMutate(true);
    });
    container.querySelector('#btnFlipStairDir').addEventListener('click', () => {
      stair.rotation_deg = (((stair.rotation_deg || 0) + 180 + 180) % 360) - 180;
      syncElev();
      ctx.onMutate(true);
    });
    container.querySelector('#stairRot').addEventListener('change', (e) => {
      stair.rotation_deg = parseFloat(e.target.value) || 0;
      ctx.onMutate(true);
    });
    container.querySelector('#stairLen').addEventListener('change', (e) => {
      const m = parseLengthToMeters(e.target.value, displayUnit);
      if (m && m >= 0.5 && m <= 25) {
        stair.length_m = Number(m.toFixed(3));
        if (stair.stair_type === 'spiral') stair.width_m = stair.length_m;
        ctx.onMutate(true);
      }
    });
    container.querySelector('#stairWid').addEventListener('change', (e) => {
      const m = parseLengthToMeters(e.target.value, displayUnit);
      if (m && m >= 0.4 && m <= 12) {
        stair.width_m = Number(m.toFixed(3));
        if (stair.stair_type === 'spiral') stair.length_m = stair.width_m;
        ctx.onMutate(true);
      }
    });
    container.querySelector('#stairCurve')?.addEventListener('change', (e) => {
      const v = parseFloat(e.target.value);
      if (Number.isFinite(v)) {
        stair.curve_angle_deg = Math.max(-360, Math.min(360, v));
        ctx.onMutate(true);
      }
    });
    container.querySelector('#btnDeleteStair').addEventListener('click', () => {
      ownerFloor.stairs = ownerFloor.stairs.filter((s) => s.id !== stair.id);
      ctx.onSelect(null);
      ctx.onMutate(true);
    });
  }
}

/* ---------------- PRESETS & OOB TAB ---------------- */
function renderPresetsTab(container, ctx) {
  const { doc, displayUnit } = ctx;
  if (!doc) return;
  const isSaved = Boolean(doc.metadata?.has_been_saved) || (doc.presets && doc.presets.length > 0);
  const preset = ctx.getActivePreset();

  if (!isSaved) {
    container.innerHTML = `
      <div class="card">
        <div class="card-title">Presets &amp; Boundaries <span class="badge badge-amber">Unsaved Map</span></div>
        <p class="muted">Build your base map first — trace buildings, indoor floor plans, playable areas, and base out-of-bounds zones. Once you save the map, you can create and edit presets from it.</p>
        <button id="btnSaveMapFromPresets" class="btn btn-accent btn-block">Save Base Map to Unlock Presets</button>
      </div>
    `;
    container.querySelector('#btnSaveMapFromPresets').addEventListener('click', () => ctx.onSaveMap());
    return;
  }

  if (!doc.presets || doc.presets.length === 0) {
    container.innerHTML = `
      <div class="card">
        <div class="card-title">Presets &amp; Boundaries <span class="badge badge-green">Map Saved</span></div>
        <p class="muted">No presets yet. Create a preset from this saved map to customize play boundaries, allowed buildings/rooms, and dynamic out-of-bounds zones.</p>
        <button id="btnAddPreset" class="btn btn-primary btn-block">+ Create First Preset</button>
      </div>
    `;
    container.querySelector('#btnAddPreset').addEventListener('click', () => ctx.onAddPreset());
    return;
  }

  const presetOpts = [
    `<option value="" ${!preset ? 'selected' : ''}>Base Map (No Preset Active)</option>`,
    ...(doc.presets || []).map(
      (p) =>
        `<option value="${esc(p.id)}" ${preset && p.id === preset.id ? 'selected' : ''}>${esc(p.name)}</option>`
    ),
  ].join('');

  if (!preset) {
    container.innerHTML = `
      <div class="card">
        <div class="card-title">
          Base Map Mode
          <button id="btnAddPreset" class="btn btn-primary btn-sm">+ New Preset</button>
        </div>
        <select id="presetSelect">${presetOpts}</select>
        <p class="muted">You are editing the base map. Select a saved preset above (or create a new one) to edit preset boundaries, room/building overrides, and dynamic OOB zones.</p>
      </div>
    `;
    container.querySelector('#presetSelect').addEventListener('change', (e) => {
      doc.active_preset_id = e.target.value || null;
      ctx.onMutate(false);
    });
    container.querySelector('#btnAddPreset').addEventListener('click', () => ctx.onAddPreset());
    return;
  }

  const buildingRowsHtml = (doc.buildings || [])
    .map((b) => {
      const pol = preset.building_policies?.[b.id] ?? b.default_policy ?? 'exterior_only';
      const floorsHtml = (b.floors || [])
        .map((fl) => {
          const fk = `${b.id}:${fl.id}`;
          const flBlocked = (preset.blocked_floor_keys || []).includes(fk);
          const roomsHtml = (fl.rooms || [])
            .map((rm) => {
              const rk = `${fk}:${rm.id}`;
              const isBlocked =
                (preset.blocked_room_keys || []).includes(rk) ||
                (!rm.allowed_by_default && !(preset.allowed_room_keys || []).includes(rk));
              return `
                <label class="tree-room">
                  <input type="checkbox" data-room-key="${esc(rk)}" data-room-default="${rm.allowed_by_default ? '1' : '0'}" ${
                !isBlocked && !flBlocked ? 'checked' : ''
              } ${flBlocked ? 'disabled' : ''} />
                  ${esc(rm.name)}
                </label>
              `;
            })
            .join('');
          return `
            <div class="tree-floor">
              <label style="font-weight:600;font-size:11.5px;">
                <input type="checkbox" data-floor-key="${esc(fk)}" ${!flBlocked ? 'checked' : ''} />
                ${esc(fl.id)} — ${esc(fl.name)}
              </label>
              ${roomsHtml}
            </div>
          `;
        })
        .join('');

      return `
        <div class="policy-row">
          <div class="list-item-title">${esc(b.name)}</div>
          <div class="policy-pills">
            <button class="pill-btn ${pol === 'allowed' ? 'active-allowed' : ''}" data-bldg="${esc(b.id)}" data-pol="allowed">Allowed</button>
            <button class="pill-btn ${pol === 'exterior_only' ? 'active-exterior_only' : ''}" data-bldg="${esc(b.id)}" data-pol="exterior_only">Yard Only</button>
            <button class="pill-btn ${pol === 'out_of_bounds' ? 'active-out_of_bounds' : ''}" data-bldg="${esc(b.id)}" data-pol="out_of_bounds">OOB</button>
          </div>
          ${pol === 'allowed' && b.floors?.length ? floorsHtml : ''}
        </div>
      `;
    })
    .join('');

  const dynOobHtml = (preset.dynamic_oob_zones || [])
    .map(
      (oz) => `
      <div class="list-item" data-select-oob="${esc(oz.id)}">
        <div class="list-item-main">
          <span class="list-item-title">${esc(oz.name)}</span>
          <span class="list-item-sub">${oz.floor_id ? `Floor ${esc(oz.floor_id)}` : 'Outdoor GPS'} • ${esc(oz.alert_message)}</span>
        </div>
        <button class="btn btn-danger btn-sm" data-del-oob="${esc(oz.id)}">×</button>
      </div>
    `
    )
    .join('');

  container.innerHTML = `
    <div class="card">
      <div class="card-title">
        Active Preset
        <div style="display:flex;gap:4px;">
          <button id="btnAddPreset" class="btn btn-primary btn-sm">+ New</button>
          <button id="btnDupPreset" class="btn btn-sm">Copy</button>
          <button id="btnDelPreset" class="btn btn-danger btn-sm">Del</button>
        </div>
      </div>
      <select id="presetSelect">${presetOpts}</select>
      <div class="field">
        <label>Preset Name</label>
        <input id="presetName" type="text" value="${esc(preset.name)}" />
      </div>
      <div class="field-row">
        <div class="field">
          <label>Min Players</label>
          <input id="presetMinP" type="number" min="1" value="${preset.min_players ?? ''}" placeholder="Any" />
        </div>
        <div class="field">
          <label>Max Players</label>
          <input id="presetMaxP" type="number" min="1" value="${preset.max_players ?? ''}" placeholder="Any" />
        </div>
        <div class="field">
          <label>OOB Warn (${displayUnit})</label>
          <input id="presetWarn" type="text" value="${esc(formatLength(preset.oob_warning_buffer_m, displayUnit))}" />
        </div>
      </div>
      ${
        doc.map_kind === 'hybrid'
          ? `
      <div class="field-row">
        <button id="btnDrawPresetBounds" class="btn btn-sm">${preset.boundary_polygon_gps?.length >= 3 ? 'Redraw Boundary' : 'Draw Custom Boundary'}</button>
        ${
          preset.boundary_polygon_gps?.length >= 3
            ? '<button id="btnClearPresetBounds" class="btn btn-danger btn-sm">Clear Boundary</button>'
            : ''
        }
      </div>`
          : ''
      }
    </div>

    <div class="card">
      <div class="card-title">Buildings, Floors &amp; Rooms Access</div>
      ${buildingRowsHtml || '<p class="muted">Lasso a building on the map first to configure access rules.</p>'}
    </div>

    <div class="card">
      <div class="card-title">
        Dynamic Out-of-Bounds Zones
        <button id="btnDrawDynOob" class="btn btn-danger btn-sm">+ Draw OOB</button>
      </div>
      <p class="muted">Players entering these areas trigger real-time OOB location alerts.</p>
      ${dynOobHtml || '<p class="muted">No preset-specific dynamic OOB zones yet.</p>'}
    </div>
  `;

  container.querySelector('#presetSelect').addEventListener('change', (e) => {
    doc.active_preset_id = e.target.value || null;
    ctx.onMutate(false);
  });
  container.querySelector('#btnAddPreset').addEventListener('click', () => ctx.onAddPreset());
  container.querySelector('#btnDupPreset').addEventListener('click', () => ctx.onDuplicatePreset());
  container.querySelector('#btnDelPreset')?.addEventListener('click', () => ctx.onDeletePreset());

  container.querySelector('#presetName').addEventListener('change', (e) => {
    preset.name = e.target.value.trim() || 'Preset';
    ctx.onMutate(true);
  });
  container.querySelector('#presetMinP').addEventListener('change', (e) => {
    preset.min_players = e.target.value ? parseInt(e.target.value, 10) : null;
    ctx.onMutate(true);
  });
  container.querySelector('#presetMaxP').addEventListener('change', (e) => {
    preset.max_players = e.target.value ? parseInt(e.target.value, 10) : null;
    ctx.onMutate(true);
  });
  container.querySelector('#presetWarn').addEventListener('change', (e) => {
    const m = parseLengthToMeters(e.target.value, displayUnit);
    if (m !== null && m >= 0) {
      preset.oob_warning_buffer_m = Number(m.toFixed(2));
      ctx.onMutate(true);
    }
  });

  container.querySelector('#btnDrawPresetBounds')?.addEventListener('click', () => {
    ctx.onStartPresetBoundaryDraw();
  });
  container.querySelector('#btnClearPresetBounds')?.addEventListener('click', () => {
    preset.boundary_polygon_gps = [];
    ctx.onMutate(true);
  });
  container.querySelector('#btnDrawDynOob').addEventListener('click', () => {
    ctx.onStartDynamicOobDraw();
  });

  container.querySelectorAll('.pill-btn[data-bldg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      preset.building_policies = preset.building_policies || {};
      preset.building_policies[btn.dataset.bldg] = btn.dataset.pol;
      ctx.onMutate(true);
    });
  });

  container.querySelectorAll('input[data-floor-key]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const key = cb.dataset.floorKey;
      preset.blocked_floor_keys = preset.blocked_floor_keys || [];
      if (cb.checked) {
        preset.blocked_floor_keys = preset.blocked_floor_keys.filter((k) => k !== key);
      } else if (!preset.blocked_floor_keys.includes(key)) {
        preset.blocked_floor_keys.push(key);
      }
      ctx.onMutate(true);
    });
  });

  container.querySelectorAll('input[data-room-key]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const key = cb.dataset.roomKey;
      const defaultAllowed = cb.dataset.roomDefault === '1';
      preset.blocked_room_keys = preset.blocked_room_keys || [];
      preset.allowed_room_keys = preset.allowed_room_keys || [];

      if (cb.checked) {
        preset.blocked_room_keys = preset.blocked_room_keys.filter((k) => k !== key);
        if (!defaultAllowed && !preset.allowed_room_keys.includes(key)) {
          preset.allowed_room_keys.push(key);
        }
      } else {
        preset.allowed_room_keys = preset.allowed_room_keys.filter((k) => k !== key);
        if (!preset.blocked_room_keys.includes(key)) {
          preset.blocked_room_keys.push(key);
        }
      }
      ctx.onMutate(true);
    });
  });

  container.querySelectorAll('[data-select-oob]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.dataset.delOob) return;
      ctx.onSelect({ type: 'preset_oob', id: el.dataset.selectOob });
      ctx.onSwitchSideTab('inspector');
    });
  });
  container.querySelectorAll('[data-del-oob]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      preset.dynamic_oob_zones = preset.dynamic_oob_zones.filter(
        (z) => z.id !== btn.dataset.delOob
      );
      ctx.onMutate(true);
    });
  });
}

/* ---------------- LAYERS TAB ---------------- */
function renderLayersTab(container, ctx) {
  const { doc, selected } = ctx;
  if (!doc) return;

  const bldgsHtml = (doc.buildings || [])
    .map(
      (b) => `
      <div class="list-item ${selected?.type === 'building' && selected.id === b.id ? 'selected' : ''}" data-sel-bldg="${esc(b.id)}">
        <div class="list-item-main">
          <span class="list-item-title">${esc(b.name)}</span>
          <span class="list-item-sub">${b.has_interior ? `${b.floors.length} level(s)` : 'No interior'} • ${esc(b.default_policy.replace('_', ' '))}</span>
        </div>
        <button class="btn btn-sm" data-edit-bldg="${esc(b.id)}">Floors</button>
      </div>
    `
    )
    .join('');

  const zonesHtml = (doc.zones || [])
    .map(
      (z) => `
      <div class="list-item ${selected?.type === 'zone' && selected.id === z.id ? 'selected' : ''}" data-sel-zone="${esc(z.id)}">
        <div class="list-item-main">
          <span class="list-item-title">${esc(z.name)}</span>
          <span class="list-item-sub">${esc(z.zone_kind.replace('_', ' '))} • ${esc(z.environment.toUpperCase())} audio</span>
        </div>
      </div>
    `
    )
    .join('');

  container.innerHTML = `
    <div class="card">
      <div class="card-title">Buildings (${doc.buildings.length})</div>
      ${bldgsHtml || '<p class="muted">No buildings yet.</p>'}
    </div>
    <div class="card">
      <div class="card-title">Areas, Audio &amp; Global OOB (${doc.zones.length})</div>
      ${zonesHtml || '<p class="muted">No zones yet.</p>'}
    </div>
  `;

  container.querySelectorAll('[data-sel-bldg]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.dataset.editBldg) return;
      ctx.onSelect({ type: 'building', id: el.dataset.selBldg });
      ctx.onSwitchSideTab('inspector');
    });
  });
  container.querySelectorAll('[data-edit-bldg]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      ctx.onOpenBuilding(btn.dataset.editBldg);
    });
  });
  container.querySelectorAll('[data-sel-zone]').forEach((el) => {
    el.addEventListener('click', () => {
      ctx.onSelect({ type: 'zone', id: el.dataset.selZone });
      ctx.onSwitchSideTab('inspector');
    });
  });
}

/* ---------------- LIVE TESTER TAB ---------------- */
function renderTesterTab(container, ctx) {
  const { lastTestResult, displayUnit } = ctx;

  if (!lastTestResult) {
    container.innerHTML = `
      <div class="card">
        <div class="card-title">Live OOB &amp; Audio Simulator</div>
        <p class="muted">Test how the Master tracking engine evaluates player GPS &amp; indoor positions for out-of-bounds alerts and indoor vs. outdoor gunshot audio.</p>
        <button id="btnActivateTester" class="btn btn-primary btn-block">Click Map to Test Player Position</button>
      </div>
    `;
    container.querySelector('#btnActivateTester').addEventListener('click', () => {
      ctx.onActivateTestTool();
    });
    return;
  }

  const r = lastTestResult;
  const bannerClass = !r.in_bounds ? 'oob' : r.near_oob_warning ? 'warn' : 'ok';
  const bannerText = !r.in_bounds
    ? 'OUT OF BOUNDS — ALERT TRIGGERED'
    : r.near_oob_warning
    ? 'WARNING — APPROACHING BOUNDARY'
    : 'IN BOUNDS — PLAYABLE';

  const reasonsHtml = r.oob_reasons?.length
    ? `<ul style="margin:4px 0 0 16px;padding:0;color:#fca5a5;font-size:11.5px;">${r.oob_reasons
        .map((x) => `<li>${esc(x)}</li>`)
        .join('')}</ul>`
    : '';

  container.innerHTML = `
    <div class="card">
      <div class="card-title">Live Evaluation Result</div>
      <div class="test-banner ${bannerClass}">${bannerText}</div>
      ${r.alert_message ? `<p class="muted" style="color:#fecaca;"><strong>Alert:</strong> ${esc(r.alert_message)}</p>` : ''}
      ${reasonsHtml}
      <div class="kv-grid">
        <span class="kv-key">Gunshot Audio</span>
        <span class="kv-val">
          <span class="badge ${r.environment === 'outdoor' ? 'badge-green' : 'badge-blue'}">${esc(r.environment.toUpperCase())}</span>
          ${esc(r.audio_profile)}
        </span>
        <span class="kv-key">IR Power Mode</span>
        <span class="kv-val">${esc(r.recommended_ir_power_mode.toUpperCase())}</span>
        <span class="kv-key">Active Preset</span>
        <span class="kv-val">${esc(r.preset_name || 'None')}</span>
        <span class="kv-key">Building</span>
        <span class="kv-val">${esc(r.building_name || 'Outdoor / None')}</span>
        <span class="kv-key">Floor / Zone</span>
        <span class="kv-val">${esc([r.floor_id, r.zone_name || r.zone_id].filter(Boolean).join(' / ') || '—')}</span>
        <span class="kv-key">Edge Distance</span>
        <span class="kv-val">${r.distance_to_boundary_m !== null ? esc(formatLength(r.distance_to_boundary_m, displayUnit)) : '—'}</span>
      </div>
      <button id="btnActivateTester" class="btn btn-sm">Click Map to Test Another Point</button>
    </div>
  `;
  container.querySelector('#btnActivateTester').addEventListener('click', () => {
    ctx.onActivateTestTool();
  });
}
