/* Main application controller for Ultimate Laser Tag Map Builder */

import { api } from './api.js';
import { FloorPlanView, getFloorLayerColor } from './floorplan_view.js';
import { computeBuildingFrame, distance2D, localPolygonToGps, squareLocalPolygon90 } from './geo.js';
import { ICONS } from './icons.js';
import { renderSidePanel } from './presets_panel.js';
import { SatelliteView } from './satellite_view.js';
import { formatLength, parseLengthToMeters, uid } from './units.js';

const SAT_TOOLS = [
  { id: 'select', icon: 'select', shortLabel: 'Select', label: 'Select / Edit Vertices (V)', hint: 'Click any building to open its floor plan menu, or drag corners to adjust.' },
  { divider: true },
  { id: 'lasso_building', icon: 'building', shortLabel: 'Building', label: 'Trace Building (B)', hint: 'Click roof corners around a building (90° Snap is ON — hold Shift for freehand).' },
  { id: 'lasso_playable', icon: 'outdoor', shortLabel: 'Play Area', label: 'Playable Outdoor Area (O)', hint: 'Trace the outer playable outdoor area (uses Outdoor shot audio).' },
  { id: 'lasso_audio_zone', icon: 'audioZone', shortLabel: 'Audio Zone', label: 'Audio Environment Zone (A)', hint: 'Designate an explicit Indoor or Outdoor zone (e.g. pavilion, courtyard, barn) for shot audio.' },
  { id: 'lasso_oob', icon: 'oob', shortLabel: 'Out Bounds', label: 'Out-of-Bounds Area (X)', hint: 'Trace an Out-of-Bounds area (triggers live OOB alerts).' },
  { id: 'lasso_preset_boundary', icon: 'boundary', shortLabel: 'Preset Area', label: 'Custom Preset Boundary', hint: 'Trace a tighter outer play boundary for the active preset.' },
  { divider: true },
  { id: 'test_location', icon: 'testPin', shortLabel: 'Test Player', label: 'Test Player Location (T)', hint: 'Click anywhere on the satellite map to test OOB & indoor/outdoor audio.' },
  { id: 'offline_image', icon: 'imageUpload', shortLabel: 'Offline Map', label: 'Upload Offline Satellite / Aerial Image', hint: 'Calibrate an offline screenshot or drone image.' },
];

const FLOOR_TOOLS = [
  { id: 'select', icon: 'select', shortLabel: 'Select', label: 'Select / Adjust (V)', hint: 'Click any wall, floor section, room, door, or staircase. Drag handles to adjust.' },
  { divider: true },
  { id: 'draw_wall', icon: 'wall', shortLabel: 'Draw Wall', label: 'Draw Wall (W)', hint: 'Click to draw walls with live measurements. Hold Shift for 45°/90° snap or type exact length.' },
  { id: 'draw_section', icon: 'floorArea', shortLabel: 'Floor Area', label: 'Draw Floor Layer Area (F)', hint: 'Draw an upper-floor deck, loft, or split-height floor section (1F uses the building footprint automatically).' },
  { id: 'draw_room', icon: 'room', shortLabel: 'Draw Room', label: 'Draw Room Polygon (R)', hint: 'Click room corners (snaps to walls) to define a named indoor/outdoor room zone.' },
  { id: 'place_door', icon: 'door', shortLabel: 'Add Door', label: 'Add Door / Entryway (D)', hint: 'Pick Single, Double, Sliding, Garage, or Archway below, then click any wall (auto-detects exterior walls).' },
  { id: 'place_stair', icon: 'stairs', shortLabel: 'Add Stairs', label: 'Add Staircase (S)', hint: 'Click start point (bottom) then end point (top) to place stairs. Automatically appears on both connected floors.' },
  { id: 'edit_bounds', icon: 'editBounds', shortLabel: 'Edit Bounds', label: 'Edit Building Boundary (E)', hint: 'Drag building footprint corners over the satellite underlay to adjust exterior bounds.' },
  { id: 'draw_oob', icon: 'oob', shortLabel: 'Floor OOB', label: 'Draw Floor OOB Zone (X)', hint: 'Trace an Out-of-Bounds zone on this floor.' },
  { divider: true },
  { id: 'measure', icon: 'ruler', shortLabel: 'Measure', label: 'Measure Distance (M)', hint: 'Click two points to measure distance in ft/in and meters.' },
  { id: 'test_location', icon: 'testPin', shortLabel: 'Test Player', label: 'Test Player Location (T)', hint: 'Click anywhere on the floor plan to test OOB alerts and shot audio.' },
];

const KEYS_STORAGE = 'lt_mapbuilder_provider_keys';
const BASEMAP_STORAGE = 'lt_mapbuilder_basemap';

const BASEMAP_OPTIONS = [
  { id: 'esri_clarity', label: 'Esri Clarity (Sharpest Free)' },
  { id: 'esri_clarity_labels', label: 'Esri Clarity + Labels' },
  { id: 'esri_sat', label: 'Esri Satellite (Latest)' },
  { id: 'esri_hybrid', label: 'Esri Satellite + Labels' },
  { id: 'usgs_imagery', label: 'USGS Aerial (US Free)' },
  { id: 'osm', label: 'Street Map (OSM)' },
  { id: 'offline_only', label: 'Offline Image Only' },
  { id: 'google_sat', label: 'Google Satellite', keyField: 'google' },
  { id: 'google_hybrid', label: 'Google Satellite + Labels', keyField: 'google' },
  { id: 'azure_sat', label: 'Azure Maps Satellite (Bing)', keyField: 'azure' },
  { id: 'mapbox_sat', label: 'Mapbox Satellite', keyField: 'mapbox' },
];

const state = {
  screen: 'home', // 'home' | 'editor'
  homeSelectedMap: null, // full MapDocument when viewing a map's action tile menu
  maps: [],
  doc: null,
  viewMode: 'satellite',
  sideTab: 'inspector',
  tool: 'select',
  activeBuildingId: null,
  activeFloorId: null,
  viewAllLayers: false,
  peekBelow: false,
  selected: null,
  dirty: false,
  undoStack: [],
  redoStack: [],
  lastTestResult: null,
  offlineImageDraftDataUrl: null,
  offlineImageDraftName: '',
  pendingSyncAction: null,
  pendingAddFloorCallback: null,
};

let satView = null;
let floorView = null;
let toastTimer = null;
let pendingBasemapAfterKeys = null;

function $(id) {
  return document.getElementById(id);
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function hydrateIcons() {
  document.querySelectorAll('[data-icon]').forEach((el) => {
    const key = el.dataset.icon;
    if (ICONS[key]) el.innerHTML = ICONS[key];
  });
}

function showToast(msg, isError = false) {
  const el = $('statusToast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function loadProviderKeys() {
  try {
    return JSON.parse(localStorage.getItem(KEYS_STORAGE) || '{}') || {};
  } catch {
    return {};
  }
}

function saveProviderKeys(keys) {
  try {
    localStorage.setItem(KEYS_STORAGE, JSON.stringify(keys));
  } catch {
    // ignore
  }
}

function renderBasemapOptions() {
  const keys = loadProviderKeys();
  const sel = $('basemapSelect');
  if (!sel) return;
  const active = satView?.currentBasemap || 'esri_clarity';
  sel.innerHTML = BASEMAP_OPTIONS.map((opt) => {
    const needsKey = opt.keyField && !(keys[opt.keyField] || '').trim();
    const label = needsKey ? `${opt.label} (Add Key...)` : opt.label;
    return `<option value="${opt.id}" ${opt.id === active ? 'selected' : ''}>${label}</option>`;
  }).join('');
}

function openImageryKeysModal(focusField = null) {
  const keys = loadProviderKeys();
  $('keyGoogle').value = keys.google || '';
  $('keyAzure').value = keys.azure || '';
  $('keyMapbox').value = keys.mapbox || '';
  $('modalImageryKeys').classList.remove('hidden');
  if (focusField === 'google') $('keyGoogle').focus();
  else if (focusField === 'azure') $('keyAzure').focus();
  else if (focusField === 'mapbox') $('keyMapbox').focus();
}

async function selectBasemap(basemapId, silent = false) {
  const opt = BASEMAP_OPTIONS.find((o) => o.id === basemapId);
  if (!opt) return;
  const keys = loadProviderKeys();
  if (opt.keyField && !(keys[opt.keyField] || '').trim()) {
    pendingBasemapAfterKeys = basemapId;
    renderBasemapOptions();
    openImageryKeysModal(opt.keyField);
    return;
  }
  try {
    const ok = await satView.setBasemap(basemapId, keys);
    if (ok) {
      try {
        localStorage.setItem(BASEMAP_STORAGE, basemapId);
      } catch {
        // ignore
      }
      renderBasemapOptions();
      if (floorView?.showSatUnderlay) floorView.render();
      if (!silent) showToast(`Switched imagery to ${opt.label}.`);
    }
  } catch (err) {
    renderBasemapOptions();
    showToast(err.message, true);
  }
}

/* ---------------- HOME TILE SCREEN & MAP ACTION MENU ---------------- */
function showHomeScreen(selectedMapDoc = null) {
  state.screen = 'home';
  state.homeSelectedMap = selectedMapDoc;
  $('homeScreen').classList.remove('hidden');
  $('editorShell').classList.add('hidden');
  renderHomeScreen();
}

function showEditorShell() {
  state.screen = 'editor';
  $('homeScreen').classList.add('hidden');
  $('editorShell').classList.remove('hidden');
  satView?.invalidateSize();
  floorView?.resize();
}

function renderHomeScreen() {
  const grid = $('homeTileGrid');
  const titleEl = $('homeTitle');
  const subEl = $('homeSubtitle');
  const actionsEl = $('homeHeaderActions');

  if (!state.homeSelectedMap) {
    titleEl.textContent = 'Ultimate Laser Tag — Map Builder';
    subEl.textContent =
      'Build full-scale outdoor/indoor maps first, then create presets to limit boundaries, buildings, or rooms.';
    actionsEl.innerHTML = '';

    const mapTiles = (state.maps || [])
      .map(
        (m) => `
        <button class="tile-card" data-open-map-menu="${esc(m.id)}">
          <div class="tile-top">
            <span class="tile-title">${esc(m.name)}</span>
            <span class="badge ${m.map_kind === 'hybrid' ? 'badge-blue' : 'badge-purple'}">
              ${m.map_kind === 'hybrid' ? 'Hybrid GPS' : 'Indoor Only'}
            </span>
          </div>
          <div class="tile-desc">${esc(m.description || 'Full-scale laser tag map.')}</div>
          <div class="tile-meta">
            <span>${m.building_count} building(s) • ${m.preset_count} preset(s)</span>
            <span>Open Menu →</span>
          </div>
        </button>
      `
      )
      .join('');

    grid.innerHTML = `
      <button class="tile-card tile-primary" id="tileBuildNewMap">
        <div class="tile-top">
          <span class="tile-title">+ Build New Map</span>
          <span class="badge badge-blue">Create</span>
        </div>
        <div class="tile-desc">Start a fresh Hybrid GPS/Satellite neighborhood map or an Entirely Indoor multi-level floor plan.</div>
        <div class="tile-meta"><span>Full-Scale Base Map</span><span>Start →</span></div>
      </button>
      <button class="tile-card" id="tileImportJson">
        <div class="tile-top">
          <span class="tile-title">Import Map JSON</span>
          <span class="badge badge-green">.ltmap.json</span>
        </div>
        <div class="tile-desc">Load an exported Ultimate Laser Tag map bundle from disk to edit or share.</div>
        <div class="tile-meta"><span>Portable File</span><span>Browse →</span></div>
      </button>
      ${mapTiles}
    `;

    grid.querySelector('#tileBuildNewMap').addEventListener('click', () => openNewMapModal());
    grid.querySelector('#tileImportJson').addEventListener('click', () => $('fileImportJson').click());
    grid.querySelectorAll('[data-open-map-menu]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const doc = await api.getMap(btn.dataset.openMapMenu);
          showHomeScreen(doc);
        } catch (err) {
          showToast(`Could not load map: ${err.message}`, true);
        }
      });
    });
    return;
  }

  // STATE B: Selected Existing Map -> Tile Action Menu
  const doc = state.homeSelectedMap;
  titleEl.textContent = doc.name;
  subEl.textContent =
    doc.description ||
    'Edit the full-scale base map first, or create/edit presets that limit boundaries, buildings, or rooms.';

  actionsEl.innerHTML = `
    <button id="btnHomeBack" class="btn btn-sm">← All Maps</button>
    <button id="btnHomeExport" class="btn btn-sm">Export Master</button>
    <button id="btnHomeDelete" class="btn btn-danger btn-sm">Delete Map</button>
  `;
  actionsEl.querySelector('#btnHomeBack').addEventListener('click', () => showHomeScreen(null));
  actionsEl.querySelector('#btnHomeExport').addEventListener('click', () => {
    window.location.href = api.exportMasterUrl(doc.id);
  });
  actionsEl.querySelector('#btnHomeDelete').addEventListener('click', async () => {
    if (!confirm(`Delete map "${doc.name}" permanently?`)) return;
    await api.deleteMap(doc.id);
    state.maps = await api.listMaps();
    showHomeScreen(null);
  });

  const presetTiles = (doc.presets || [])
    .map((p) => {
      const playerRange =
        p.min_players || p.max_players
          ? `${p.min_players || '1'}–${p.max_players || '∞'} Players`
          : 'Any Player Count';
      return `
        <button class="tile-card" data-open-preset="${esc(p.id)}">
          <div class="tile-top">
            <span class="tile-title">${esc(p.name)}</span>
            <span class="badge badge-amber">Preset</span>
          </div>
          <div class="tile-desc">${esc(p.description || 'Limits play boundaries, buildings, rooms, or OOB areas.')}</div>
          <div class="tile-meta">
            <span>${esc(playerRange)} • ${(p.dynamic_oob_zones || []).length} OOB</span>
            <span>Edit Preset →</span>
          </div>
        </button>
      `;
    })
    .join('');

  grid.innerHTML = `
    <button class="tile-card tile-primary" id="tileEditFullMap">
      <div class="tile-top">
        <span class="tile-title">Edit Full Map</span>
        <span class="badge badge-blue">Full Scale</span>
      </div>
      <div class="tile-desc">Open the full-scale base map to trace buildings, edit multi-level floor plans, rooms, stairs, and full boundaries.</div>
      <div class="tile-meta">
        <span>${doc.buildings.length} building(s) • ${doc.zones.length} zone(s)</span>
        <span>Open Editor →</span>
      </div>
    </button>
    <button class="tile-card tile-accent" id="tileAddPreset">
      <div class="tile-top">
        <span class="tile-title">+ Add New Preset</span>
        <span class="badge badge-green">New Limit</span>
      </div>
      <div class="tile-desc">Create a new preset on top of this saved map to restrict buildings, rooms, floors, or add dynamic OOB zones.</div>
      <div class="tile-meta"><span>Based on Full Map</span><span>Create →</span></div>
    </button>
    ${presetTiles}
  `;

  grid.querySelector('#tileEditFullMap').addEventListener('click', async () => {
    await openMap(doc.id, { presetId: null, openPresetsTab: false });
  });
  grid.querySelector('#tileAddPreset').addEventListener('click', async () => {
    await openMap(doc.id, { presetId: null, openPresetsTab: true });
    if (!state.doc.metadata?.has_been_saved) {
      state.doc.metadata = { ...(state.doc.metadata || {}), has_been_saved: true };
    }
    addPreset();
  });
  grid.querySelectorAll('[data-open-preset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await openMap(doc.id, { presetId: btn.dataset.openPreset, openPresetsTab: true });
    });
  });
}

/* ---------------- CORE STATE HELPERS ---------------- */
function getActivePreset() {
  const doc = state.doc;
  if (!doc?.active_preset_id || !doc?.presets?.length) return null;
  return doc.presets.find((p) => p.id === doc.active_preset_id) || null;
}

function getActiveBuilding() {
  if (!state.doc?.buildings?.length) return null;
  return (
    state.doc.buildings.find((b) => b.id === state.activeBuildingId) ||
    state.doc.buildings.find((b) => b.has_interior) ||
    state.doc.buildings[0]
  );
}

function getActiveFloor() {
  const bldg = getActiveBuilding();
  if (!bldg?.floors?.length) return null;
  return bldg.floors.find((f) => f.id === state.activeFloorId) || bldg.floors[0];
}

function snapshotHistory() {
  if (!state.doc) return;
  state.undoStack.push(JSON.stringify(state.doc));
  if (state.undoStack.length > 40) state.undoStack.shift();
  state.redoStack = [];
  updateUndoRedoButtons();
}

function updateUndoRedoButtons() {
  $('btnUndo').disabled = state.undoStack.length === 0;
  $('btnRedo').disabled = state.redoStack.length === 0;
}

function markDirty(pushHistory = false) {
  if (pushHistory) snapshotHistory();
  state.dirty = true;
  $('saveLabel').textContent = 'Save*';
  renderAll();
}

function setOverlayBar(config) {
  const bar = $('canvasOverlayBar');
  if (!config) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.innerHTML = config.html;
  bar.classList.remove('hidden');
  if (config.bind) config.bind(bar);
}

function setTool(toolId) {
  if (toolId === 'offline_image') {
    openOfflineImageModal();
    return;
  }
  state.tool = toolId;
  const tools = state.viewMode === 'satellite' ? SAT_TOOLS : FLOOR_TOOLS;
  const def = tools.find((t) => t.id === toolId);
  $('statusToolHint').textContent = def ? def.hint : 'Ready.';
  if (state.viewMode === 'satellite') {
    satView.setTool(toolId);
  } else {
    floorView.setTool(toolId);
  }
  renderToolRail();
}

function setViewMode(mode, fit = false) {
  if (mode === 'satellite' && state.doc?.map_kind === 'indoor_only') {
    mode = 'floorplan';
  }
  state.viewMode = mode;
  state.tool = 'select';
  setOverlayBar(null);

  $('tabSatellite').classList.toggle('active', mode === 'satellite');
  $('tabFloorplan').classList.toggle('active', mode === 'floorplan');

  $('satelliteSubbar').classList.toggle('hidden', mode !== 'satellite');
  $('floorplanSubbar').classList.toggle('hidden', mode !== 'floorplan');
  $('satelliteMap').classList.toggle('hidden', mode !== 'satellite');
  $('floorCanvas').classList.toggle('hidden', mode !== 'floorplan');
  $('layerOverlayBar').classList.toggle('hidden', mode !== 'floorplan');

  const isIndoorOnly = state.doc?.map_kind === 'indoor_only';
  $('btnBackToSat').classList.toggle('hidden', isIndoorOnly);
  $('btnTraceFootprint').classList.toggle('hidden', isIndoorOnly);
  $('btnSquareFootprint').classList.toggle('hidden', isIndoorOnly);
  $('btnSatUnderlay').classList.toggle('hidden', isIndoorOnly);
  $('satUnderlayOpacity').classList.toggle('hidden', isIndoorOnly || !floorView?.showSatUnderlay);

  if (mode === 'satellite') {
    satView.setTool('select');
    satView.invalidateSize();
    if (fit) satView.fitToDocument(state.doc);
  } else {
    const bldg = getActiveBuilding();
    if (bldg) {
      state.activeBuildingId = bldg.id;
      if (!bldg.floors || bldg.floors.length === 0) {
        bldg.has_interior = true;
        bldg.floors = [createBlankFloor('1F', '1st Floor', 0)];
      }
      if (!bldg.floors.some((f) => f.id === state.activeFloorId)) {
        state.activeFloorId = bldg.floors[0].id;
      }
    }
    floorView.setViewAllLayers(state.viewAllLayers);
    floorView.setContext(
      state.doc,
      getActiveBuilding(),
      getActiveFloor(),
      state.selected,
      state.doc.display_unit
    );
    floorView.setTool('select');
    floorView.resize();
    if (fit) floorView.fitToContent();
  }

  renderToolRail();
  renderAll();
}

function createBlankFloor(id, name, levelIndex, isRoof = false) {
  return {
    id,
    name,
    level_index: levelIndex,
    elevation_m: Number((levelIndex * 3.048).toFixed(3)),
    ceiling_height_m: 2.7432,
    default_environment: isRoof ? 'outdoor' : 'indoor',
    layer_color: '',
    sections: [],
    walls: [],
    doors: [],
    stairs: [],
    rooms: [],
    nav_nodes: [],
  };
}

function openBuildingFloorPlan(buildingId) {
  const bldg = state.doc?.buildings.find((b) => b.id === buildingId);
  if (!bldg) return;
  if (!bldg.has_interior) {
    snapshotHistory();
    bldg.has_interior = true;
    if (bldg.default_policy === 'exterior_only') bldg.default_policy = 'allowed';
  }
  if (!bldg.floors || bldg.floors.length === 0) {
    bldg.floors = [createBlankFloor('1F', '1st Floor', 0)];
    state.dirty = true;
    $('saveLabel').textContent = 'Save*';
  }
  state.activeBuildingId = bldg.id;
  state.activeFloorId = bldg.floors[0].id;
  state.viewAllLayers = false;
  state.selected = null;
  setViewMode('floorplan', true);
}

/* ---------------- RENDERERS ---------------- */
function renderToolRail() {
  const rail = $('toolRail');
  const hasActivePreset = Boolean(getActivePreset());
  const isIndoorOnly = state.doc?.map_kind === 'indoor_only';
  const rawTools = state.viewMode === 'satellite' ? SAT_TOOLS : FLOOR_TOOLS;
  const tools = rawTools.filter((t) => {
    if (t.id === 'lasso_preset_boundary' && !hasActivePreset) return false;
    if (t.id === 'edit_bounds' && isIndoorOnly) return false;
    return true;
  });

  rail.innerHTML = tools
    .map((t) => {
      if (t.divider) return '<div class="tool-divider"></div>';
      return `<button class="tool-btn ${state.tool === t.id ? 'active' : ''}" data-tool="${t.id}" title="${t.label}">
        <span>${ICONS[t.icon] || ''}</span>
        <span class="tool-lbl">${t.shortLabel}</span>
      </button>`;
    })
    .join('');

  rail.querySelectorAll('[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });
}

function renderLayerOverlay() {
  const bar = $('layerOverlayBar');
  const bldg = getActiveBuilding();
  if (state.viewMode !== 'floorplan' || !bldg) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const sorted = [...(bldg.floors || [])].sort((a, b) => a.level_index - b.level_index);

  const pillsHtml = sorted
    .map((fl, idx) => {
      const col = getFloorLayerColor(fl, idx);
      const isActive = !state.viewAllLayers && fl.id === state.activeFloorId;
      return `<button class="layer-pill ${isActive ? 'active' : ''}" data-layer-id="${esc(
        fl.id
      )}" style="${isActive ? `border-color:${col}` : ''}" title="Show only ${esc(fl.name)}">
        <span class="layer-dot" style="background:${col}"></span>${esc(fl.id)}
      </button>`;
    })
    .join('');

  bar.innerHTML = `
    <span class="layer-overlay-title">Layer</span>
    <button class="layer-pill all-pill ${state.viewAllLayers ? 'active' : ''}" id="btnLayerAll" title="Overlay all floor layers together">All Layers</button>
    ${pillsHtml}
    <button class="layer-pill" id="btnLayerAdd" title="Add a new floor layer">+ Layer</button>
  `;

  bar.querySelector('#btnLayerAll').addEventListener('click', () => {
    state.viewAllLayers = true;
    floorView.setViewAllLayers(true);
    renderAll();
  });
  bar.querySelector('#btnLayerAdd').addEventListener('click', () => openAddFloorModal());
  bar.querySelectorAll('[data-layer-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.viewAllLayers = false;
      state.activeFloorId = btn.dataset.layerId;
      state.selected = null;
      floorView.setViewAllLayers(false);
      renderAll();
    });
  });
}

function renderHeaderAndSubbars() {
  const doc = state.doc;
  if (!doc) return;

  $('mapSelect').innerHTML = state.maps
    .map(
      (m) =>
        `<option value="${m.id}" ${m.id === doc.id ? 'selected' : ''}>${
          m.map_kind === 'hybrid' ? '🛰 ' : '📐 '
        }${m.name}</option>`
    )
    .join('');

  $('tabSatellite').disabled = doc.map_kind === 'indoor_only';
  $('tabFloorplan').disabled = doc.buildings.length === 0;

  $('unitFt').classList.toggle('active', doc.display_unit === 'ft');
  $('unitM').classList.toggle('active', doc.display_unit === 'm');

  const hasPresets = (doc.presets || []).length > 0;
  $('activePresetWrap').classList.toggle('hidden', !hasPresets);
  if (hasPresets) {
    $('activePresetSelect').innerHTML = [
      `<option value="" ${!doc.active_preset_id ? 'selected' : ''}>Full Map</option>`,
      ...(doc.presets || []).map(
        (p) =>
          `<option value="${p.id}" ${p.id === doc.active_preset_id ? 'selected' : ''}>${p.name}</option>`
      ),
    ].join('');
  }

  const bldg = getActiveBuilding();
  $('floorBuildingSelect').innerHTML = (doc.buildings || [])
    .map(
      (b) =>
        `<option value="${b.id}" ${bldg && b.id === bldg.id ? 'selected' : ''}>${b.name}</option>`
    )
    .join('');

  renderLayerOverlay();
}

function renderAll() {
  if (!state.doc || state.screen !== 'editor') return;
  renderHeaderAndSubbars();
  renderToolRail();

  if (state.viewMode === 'satellite') {
    satView.render(state.doc, state.selected, state.doc.display_unit);
  } else {
    floorView.setViewAllLayers(state.viewAllLayers);
    floorView.setContext(
      state.doc,
      getActiveBuilding(),
      getActiveFloor(),
      state.selected,
      state.doc.display_unit
    );
  }

  renderSidePanel($('sidePanelBody'), {
    doc: state.doc,
    viewMode: state.viewMode,
    sideTab: state.sideTab,
    selected: state.selected,
    activeBuilding: getActiveBuilding(),
    activeFloor: getActiveFloor(),
    displayUnit: state.doc.display_unit,
    lastTestResult: state.lastTestResult,
    getActivePreset,
    onMutate: (pushHist) => markDirty(pushHist),
    onSelect: (sel) => {
      state.selected = sel;
      renderAll();
    },
    onSwitchSideTab: (tab) => switchSideTab(tab),
    onOpenBuilding: (bldgId) => openBuildingFloorPlan(bldgId),
    onSaveMap: () => saveCurrentMap(false, true),
    onDeleteMap: () => deleteCurrentMap(),
    onAddPreset: () => addPreset(),
    onDuplicatePreset: () => duplicatePreset(),
    onDeletePreset: () => deletePreset(),
    onSelectFloor: (flId) => {
      state.viewAllLayers = false;
      state.activeFloorId = flId;
      state.selected = null;
      floorView.setViewAllLayers(false);
      renderAll();
    },
    onOpenAddFloorModal: (cb) => openAddFloorModal(cb),
    onDeleteFloor: (flId) => deleteFloorLevel(flId),
    onWallAdjusted: (bldg, fl, change) => promptSyncWallToOtherFloors(bldg, fl, change),
    onStartPresetBoundaryDraw: () => {
      setViewMode('satellite');
      setTool('lasso_preset_boundary');
    },
    onStartDynamicOobDraw: () => {
      setTool(state.viewMode === 'satellite' ? 'lasso_oob' : 'draw_oob');
    },
    onActivateTestTool: () => setTool('test_location'),
  });
}

function switchSideTab(tab) {
  state.sideTab = tab;
  document.querySelectorAll('.side-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.sideTab === tab);
  });
  renderAll();
}

/* ---------------- PER-FLOOR WALL & BOUNDARY SYNC ---------------- */
function _findMatchingWall(floor, oldStart, oldEnd, tolM = 0.55) {
  for (const w of floor.walls || []) {
    const direct =
      distance2D(w.start, oldStart) <= tolM && distance2D(w.end, oldEnd) <= tolM;
    if (direct) return { wall: w, reversed: false };
    const rev =
      distance2D(w.start, oldEnd) <= tolM && distance2D(w.end, oldStart) <= tolM;
    if (rev) return { wall: w, reversed: true };
  }
  return null;
}

function promptSyncWallToOtherFloors(bldg, sourceFloor, change) {
  if (!bldg || !sourceFloor || (bldg.floors || []).length <= 1) return;
  const otherFloors = bldg.floors
    .filter((f) => f.id !== sourceFloor.id)
    .sort((a, b) => a.level_index - b.level_index);
  if (otherFloors.length === 0) return;

  const matches = otherFloors.map((fl) => ({
    floor: fl,
    match: _findMatchingWall(fl, change.oldStart, change.oldEnd),
  }));

  $('syncFloorsDesc').textContent =
    `Wall adjusted on ${sourceFloor.id} (${sourceFloor.name}). Choose which other floors should be adjusted to match (leave overhangs or recessed floors unchecked):`;
  const listEl = $('syncFloorsList');
  listEl.innerHTML = matches
    .map(({ floor, match }) => {
      const status = match
        ? 'Matching wall found — adjust to match'
        : 'No matching wall here (overhang / different footprint) — check to add wall';
      return `
        <div class="sync-floor-row">
          <label>
            <input type="checkbox" data-sync-floor-id="${esc(floor.id)}" ${match ? 'checked' : ''} />
            <div>
              <strong>${esc(floor.id)} — ${esc(floor.name)}</strong>
              <div class="muted">${status}</div>
            </div>
          </label>
        </div>
      `;
    })
    .join('');

  state.pendingSyncAction = (selectedFloorIds) => {
    let updatedCount = 0;
    for (const flId of selectedFloorIds) {
      const item = matches.find((m) => m.floor.id === flId);
      if (!item) continue;
      if (item.match) {
        if (item.match.reversed) {
          item.match.wall.start = { ...change.newEnd };
          item.match.wall.end = { ...change.newStart };
        } else {
          item.match.wall.start = { ...change.newStart };
          item.match.wall.end = { ...change.newEnd };
        }
      } else {
        item.floor.walls.push({
          ...change.wall,
          id: uid('wall'),
          start: { ...change.newStart },
          end: { ...change.newEnd },
        });
      }
      updatedCount++;
    }
    if (updatedCount > 0) {
      markDirty(false);
      showToast(`Adjusted ${updatedCount} additional floor(s) to match.`);
    }
  };

  $('modalSyncFloors').classList.remove('hidden');
}

function promptSyncFootprintToFloors(bldg, oldFootprintLocal) {
  if (!bldg || !bldg.floors || bldg.floors.length === 0) return;
  const floors = [...bldg.floors].sort((a, b) => a.level_index - b.level_index);

  $('syncFloorsDesc').textContent =
    `Building boundary for "${bldg.name}" changed. Choose which floor(s) should update their exterior perimeter walls to match the new boundary (leave floors with overhangs/setbacks unchecked):`;
  const listEl = $('syncFloorsList');
  listEl.innerHTML = floors
    .map((fl) => {
      const hasExt = (fl.walls || []).some((w) => w.source === 'footprint' || w.wall_type === 'exterior');
      return `
        <div class="sync-floor-row">
          <label>
            <input type="checkbox" data-sync-floor-id="${esc(fl.id)}" ${hasExt ? 'checked' : ''} />
            <div>
              <strong>${esc(fl.id)} — ${esc(fl.name)}</strong>
              <div class="muted">${
                hasExt
                  ? 'Replace footprint/exterior perimeter walls to match new boundary'
                  : 'No footprint walls yet — check to trace new exterior walls'
              }</div>
            </div>
          </label>
        </div>
      `;
    })
    .join('');

  state.pendingSyncAction = (selectedFloorIds) => {
    const newPts = bldg.footprint_local || [];
    if (newPts.length < 3) return;
    let updatedCount = 0;
    for (const flId of selectedFloorIds) {
      const fl = bldg.floors.find((f) => f.id === flId);
      if (!fl) continue;
      // Replace footprint-derived exterior walls (preserve interior walls & doors on interior walls)
      const removedIds = new Set(
        (fl.walls || [])
          .filter((w) => w.source === 'footprint')
          .map((w) => w.id)
      );
      if (removedIds.size > 0) {
        fl.walls = fl.walls.filter((w) => !removedIds.has(w.id));
        fl.doors = (fl.doors || []).filter((d) => !removedIds.has(d.wall_id));
      }
      for (let i = 0; i < newPts.length; i++) {
        const a = newPts[i];
        const b = newPts[(i + 1) % newPts.length];
        fl.walls.push({
          id: uid('wall'),
          start: { x_m: a.x_m, y_m: a.y_m },
          end: { x_m: b.x_m, y_m: b.y_m },
          thickness_m: 0.2,
          wall_type: 'exterior',
          source: 'footprint',
          label: '',
          blocks_movement: true,
          blocks_ir: true,
          confidence: null,
        });
      }
      updatedCount++;
    }
    if (updatedCount > 0) {
      markDirty(false);
      showToast(`Synced exterior boundary walls on ${updatedCount} floor(s).`);
    }
  };

  $('modalSyncFloors').classList.remove('hidden');
}

/* ---------------- MAP LIFECYCLE ---------------- */
async function loadMapLibrary(openDirectlyId = null) {
  state.maps = await api.listMaps();
  if (openDirectlyId) {
    await openMap(openDirectlyId, { presetId: null, openPresetsTab: false });
  } else {
    showHomeScreen(null);
  }
}

async function openMap(mapId, opts = {}) {
  const doc = await api.getMap(mapId);
  state.doc = doc;
  if ('presetId' in opts) {
    state.doc.active_preset_id = opts.presetId;
  }
  state.dirty = false;
  state.undoStack = [];
  state.redoStack = [];
  state.selected = null;
  state.lastTestResult = null;
  state.viewAllLayers = false;
  $('saveLabel').textContent = 'Save Map';
  updateUndoRedoButtons();

  const firstBldg = doc.buildings.find((b) => b.has_interior) || doc.buildings[0];
  state.activeBuildingId = firstBldg?.id || null;
  state.activeFloorId = firstBldg?.floors?.[0]?.id || null;

  showEditorShell();

  if (opts.openPresetsTab) {
    switchSideTab('presets');
  } else {
    switchSideTab('inspector');
  }

  if (doc.map_kind === 'indoor_only') {
    setViewMode('floorplan', true);
  } else {
    setViewMode('satellite', true);
    if (doc.buildings.length === 0 && doc.zones.length === 0) {
      $('geocodeInput')?.focus();
    }
  }
}

async function saveCurrentMap(silent = false, markSaved = true) {
  if (!state.doc) return;
  try {
    const wasUnsaved = !state.doc.metadata?.has_been_saved;
    if (markSaved) {
      state.doc.metadata = { ...(state.doc.metadata || {}), has_been_saved: true };
    }
    const saved = await api.saveMap(state.doc.id, state.doc);
    state.doc = saved;
    state.dirty = false;
    $('saveLabel').textContent = 'Save Map';
    state.maps = await api.listMaps();
    renderAll();
    if (!silent) {
      showToast(
        wasUnsaved
          ? 'Base map saved! You can now create Presets in the Presets tab.'
          : 'Map saved to local library.'
      );
    }
  } catch (err) {
    showToast(`Save failed: ${err.message}`, true);
  }
}

async function deleteCurrentMap() {
  if (!state.doc) return;
  if (!confirm(`Delete map "${state.doc.name}" permanently?`)) return;
  try {
    await api.deleteMap(state.doc.id);
    state.doc = null;
    state.maps = await api.listMaps();
    showHomeScreen(null);
    showToast('Map deleted.');
  } catch (err) {
    showToast(`Delete failed: ${err.message}`, true);
  }
}

async function evaluateTestLocation(query) {
  if (!state.doc) return;
  try {
    if (state.dirty) {
      await saveCurrentMap(true, false);
    }
    const preset = getActivePreset();
    const res = await api.evaluateLocation(state.doc.id, {
      preset_id: preset?.id || null,
      ...query,
    });
    state.lastTestResult = res;
    if (state.viewMode === 'satellite' && query.lat !== undefined) {
      satView.showTestMarker(query.lat, query.lng, res);
    } else if (state.viewMode === 'floorplan' && query.x_m !== undefined) {
      floorView.showTestPin(query.x_m, query.y_m, res);
    }
    switchSideTab('tester');
  } catch (err) {
    showToast(`Evaluation failed: ${err.message}`, true);
  }
}

function addPreset() {
  if (!state.doc) return;
  snapshotHistory();
  const p = {
    id: uid('preset'),
    name: `Preset ${state.doc.presets.length + 1}`,
    description: '',
    min_players: null,
    max_players: null,
    boundary_polygon_gps: [],
    boundary_polygon_local: [],
    building_policies: {},
    blocked_floor_keys: [],
    blocked_room_keys: [],
    allowed_room_keys: [],
    dynamic_oob_zones: [],
    oob_warning_buffer_m: 2.0,
  };
  state.doc.presets.push(p);
  state.doc.active_preset_id = p.id;
  markDirty(false);
}

function duplicatePreset() {
  const cur = getActivePreset();
  if (!cur || !state.doc) return;
  snapshotHistory();
  const copy = JSON.parse(JSON.stringify(cur));
  copy.id = uid('preset');
  copy.name = `${cur.name} (Copy)`;
  state.doc.presets.push(copy);
  state.doc.active_preset_id = copy.id;
  markDirty(false);
}

function deletePreset() {
  const cur = getActivePreset();
  if (!cur || !state.doc) return;
  snapshotHistory();
  state.doc.presets = state.doc.presets.filter((p) => p.id !== cur.id);
  state.doc.active_preset_id = state.doc.presets[0]?.id || null;
  markDirty(false);
}

function openAddFloorModal(onCreatedCallback = null) {
  const bldg = getActiveBuilding();
  if (!bldg) return;
  state.pendingAddFloorCallback = onCreatedCallback || null;

  const sorted = [...(bldg.floors || [])].sort((a, b) => a.level_index - b.level_index);
  const topFloor = sorted[sorted.length - 1] || null;
  const nextNum = (topFloor ? Math.max(1, topFloor.level_index + 2) : 2);
  const suggestedId = `${nextNum}F`;
  const suggestedName =
    nextNum === 2 ? '2nd Floor' : nextNum === 3 ? '3rd Floor' : `${nextNum}th Floor`;
  const unit = state.doc?.display_unit || 'ft';
  const suggestedElevM = topFloor
    ? Number(topFloor.elevation_m || 0) + Number(topFloor.ceiling_height_m || 2.7432)
    : 3.048;

  $('addFloorUnit1').textContent = unit;
  $('addFloorUnit2').textContent = unit;
  $('addFloorId').value = suggestedId;
  $('addFloorName').value = suggestedName;
  $('addFloorElev').value = formatLength(suggestedElevM, unit);
  $('addFloorCeil').value = formatLength(2.7432, unit);
  $('addFloorStarter').value = 'partial_loft';
  $('modalAddFloor').classList.remove('hidden');
  $('addFloorId').focus();
}

function confirmAddFloorFromModal() {
  const bldg = getActiveBuilding();
  if (!bldg) return;
  const rawId = $('addFloorId').value.trim().toUpperCase().slice(0, 16);
  if (!rawId) {
    showToast('Enter a floor ID like 2F, 3F, B1, or ROOF.', true);
    return;
  }
  if (bldg.floors.some((f) => f.id === rawId)) {
    showToast(`Floor "${rawId}" already exists.`, true);
    return;
  }

  const unit = state.doc?.display_unit || 'ft';
  const floorName = $('addFloorName').value.trim() || `Floor ${rawId}`;
  const elevM = parseLengthToMeters($('addFloorElev').value, unit);
  const ceilM = parseLengthToMeters($('addFloorCeil').value, unit);
  const starter = $('addFloorStarter').value;

  snapshotHistory();
  const isBasement = rawId.startsWith('B');
  const isRoof = rawId.includes('ROOF');
  const maxIdx = bldg.floors.reduce((m, f) => Math.max(m, f.level_index), -1);
  const minIdx = bldg.floors.reduce((m, f) => Math.min(m, f.level_index), 0);
  const levelIndex = isBasement ? minIdx - 1 : maxIdx + 1;

  const newFloor = createBlankFloor(rawId, floorName, levelIndex, isRoof);
  if (elevM !== null) newFloor.elevation_m = Number(elevM.toFixed(3));
  if (ceilM !== null && ceilM >= 1.0) newFloor.ceiling_height_m = Number(ceilM.toFixed(3));

  if (starter === 'copy_below') {
    const sorted = [...bldg.floors].sort((a, b) => a.level_index - b.level_index);
    const refFloor = isBasement ? sorted[0] : sorted[sorted.length - 1];
    const extWalls = (refFloor?.walls || []).filter(
      (w) => w.wall_type === 'exterior' || w.source === 'footprint'
    );
    if (extWalls.length > 0) {
      newFloor.walls = extWalls.map((w) => ({
        ...w,
        id: uid('wall'),
        start: { ...w.start },
        end: { ...w.end },
      }));
    } else if (bldg.footprint_local?.length >= 3) {
      const pts = bldg.footprint_local;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        newFloor.walls.push({
          id: uid('wall'),
          start: { x_m: a.x_m, y_m: a.y_m },
          end: { x_m: b.x_m, y_m: b.y_m },
          thickness_m: 0.2,
          wall_type: 'exterior',
          source: 'footprint',
          label: '',
          blocks_movement: true,
          blocks_ir: true,
          confidence: null,
        });
      }
    }
  }

  bldg.floors.push(newFloor);
  const cb = state.pendingAddFloorCallback;
  state.pendingAddFloorCallback = null;
  $('modalAddFloor').classList.add('hidden');

  if (cb) {
    cb(rawId);
  } else {
    state.viewAllLayers = false;
    state.activeFloorId = rawId;
    floorView.setViewAllLayers(false);
    if (starter === 'partial_loft') {
      state.peekBelow = true;
      $('btnPeekBelow').classList.add('active');
      floorView.setPeekBelow(true);
      markDirty(false);
      setTool('draw_section');
      showToast(`Added ${rawId} with Peek Below ON — draw its Floor Area over the floor beneath.`);
      return;
    }
  }

  markDirty(false);
  showToast(`Added floor layer ${rawId} (${floorName}).`);
}

function deleteFloorLevel(floorId) {
  const bldg = getActiveBuilding();
  if (!bldg || bldg.floors.length <= 1) return;
  if (!confirm(`Delete floor layer "${floorId}" and all its walls/rooms?`)) return;
  snapshotHistory();
  bldg.floors = bldg.floors.filter((f) => f.id !== floorId);
  state.activeFloorId = bldg.floors[0].id;
  state.selected = null;
  markDirty(false);
}

function traceFootprintToWalls() {
  const bldg = getActiveBuilding();
  const floor = getActiveFloor();
  if (!bldg || !floor || !bldg.footprint_local || bldg.footprint_local.length < 3) {
    showToast('No satellite footprint available to trace.', true);
    return;
  }
  snapshotHistory();
  const pts = bldg.footprint_local;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    floor.walls.push({
      id: uid('wall'),
      start: { x_m: a.x_m, y_m: a.y_m },
      end: { x_m: b.x_m, y_m: b.y_m },
      thickness_m: 0.2,
      wall_type: 'exterior',
      source: 'footprint',
      label: '',
      blocks_movement: true,
      blocks_ir: true,
      confidence: null,
    });
  }
  markDirty(false);
  showToast('Generated editable exterior walls from footprint.');
}

function squareCurrentBuildingFootprint() {
  const bldg = getActiveBuilding();
  if (!bldg || !bldg.footprint_local || bldg.footprint_local.length < 3) {
    showToast('No building footprint to square.', true);
    return;
  }
  snapshotHistory();
  const oldLocal = bldg.footprint_local.map((p) => ({ ...p }));
  bldg.footprint_local = squareLocalPolygon90(bldg.footprint_local);
  if (bldg.origin_gps) {
    bldg.footprint_gps = localPolygonToGps(
      bldg.footprint_local,
      bldg.origin_gps,
      bldg.rotation_deg || 0
    );
  }
  markDirty(false);
  showToast(`Squared ${bldg.name} exterior angles to 90°.`);
  promptSyncFootprintToFloors(bldg, oldLocal);
}

/* ---------------- MODALS ---------------- */
function openNewMapModal() {
  $('newMapName').value = '';
  $('newMapLocation').value = '';
  $('newMapDesc').value = '';
  $('newMapLocationField').classList.toggle('hidden', $('newMapKind').value !== 'hybrid');
  $('modalNewMap').classList.remove('hidden');
  $('newMapName').focus();
}

function openOfflineImageModal() {
  const modal = $('modalOfflineImage');
  const ov = state.doc?.geo?.offline_overlay;
  state.offlineImageDraftDataUrl = ov?.data_url || null;
  state.offlineImageDraftName = ov?.filename || '';
  const bounds = ov?.bounds ||
    satView.getViewportBounds() || { north: 30.308, south: 30.307, east: -97.751, west: -97.753 };
  $('offlineNorth').value = bounds.north;
  $('offlineSouth').value = bounds.south;
  $('offlineWest').value = bounds.west;
  $('offlineEast').value = bounds.east;
  const pct = Math.round((ov?.opacity ?? 0.85) * 100);
  $('offlineOpacity').value = pct;
  $('offlineOpacityVal').textContent = `${pct}%`;
  modal.classList.remove('hidden');
}

function openLidarModal() {
  if (!getActiveBuilding() || !getActiveFloor()) {
    showToast('Open a building floor first to import a LiDAR scan.', true);
    return;
  }
  $('modalLidar').classList.remove('hidden');
}

function loadDemoLidarScan() {
  const demo = {
    scanner_app: 'demo_smartphone_lidar',
    walls: [
      { start: { x_m: -4.2, y_m: -3.05 }, end: { x_m: 4.18, y_m: -2.92 }, wall_type: 'exterior', confidence: 0.94 },
      { start: { x_m: 4.24, y_m: -2.86 }, end: { x_m: 4.15, y_m: 3.1 }, wall_type: 'exterior', confidence: 0.91 },
      { start: { x_m: 4.08, y_m: 3.14 }, end: { x_m: -4.16, y_m: 2.98 }, wall_type: 'exterior', confidence: 0.93 },
      { start: { x_m: -4.22, y_m: 2.94 }, end: { x_m: -4.18, y_m: -2.98 }, wall_type: 'exterior', confidence: 0.92 },
      { start: { x_m: 0.05, y_m: -2.95 }, end: { x_m: -0.04, y_m: 3.04 }, wall_type: 'interior', confidence: 0.86, label: 'Hallway Partition' },
      { start: { x_m: -4.15, y_m: 0.12 }, end: { x_m: -0.05, y_m: 0.04 }, wall_type: 'interior', confidence: 0.84, label: 'Room Divider' },
    ],
  };
  $('lidarJsonInput').value = JSON.stringify(demo, null, 2);
}

/* ---------------- WIRE EVENTS ---------------- */
function bindUI() {
  hydrateIcons();

  satView = new SatelliteView($('satelliteMap'), {
    onSelect: (sel) => {
      state.selected = sel;
      if (sel) switchSideTab('inspector');
      else renderAll();
    },
    onOpenBuilding: (bldgId) => openBuildingFloorPlan(bldgId),
    onDocMutated: (pushHist) => markDirty(pushHist),
    onFootprintAdjusted: (bldg, oldLocal) => promptSyncFootprintToFloors(bldg, oldLocal),
    onOverlayBar: (cfg) => setOverlayBar(cfg),
    onCoordsHover: (txt) => ($('statusCoords').textContent = txt),
    onToolReset: () => setTool('select'),
    onToast: (msg, isErr) => showToast(msg, isErr),
    onTestLocation: (q) => evaluateTestLocation(q),
  });
  satView.init();

  floorView = new FloorPlanView($('floorCanvas'), {
    onSelect: (sel) => {
      state.selected = sel;
      if (sel) switchSideTab('inspector');
      else renderAll();
    },
    onDocMutated: (pushHist) => markDirty(pushHist),
    onWallAdjusted: (bldg, fl, change) => promptSyncWallToOtherFloors(bldg, fl, change),
    onFootprintAdjusted: (bldg, oldLocal) => promptSyncFootprintToFloors(bldg, oldLocal),
    getSatelliteTileConfig: () => satView.getActiveTileConfig(),
    onToolReset: () => setTool('select'),
    onOverlayBar: (cfg) => setOverlayBar(cfg),
    onCoordsHover: (txt) => ($('statusCoords').textContent = txt),
    onToast: (msg, isErr) => showToast(msg, isErr),
    onTestLocation: (q) => evaluateTestLocation(q),
  });

  // Top bar controls
  $('btnMapsHome').addEventListener('click', async () => {
    if (state.dirty) {
      if (confirm('Save changes before returning to Maps Home?')) {
        await saveCurrentMap(true, true);
      }
    }
    state.maps = await api.listMaps();
    showHomeScreen(null);
  });
  $('mapSelect').addEventListener('change', (e) => openMap(e.target.value, { presetId: null }));
  $('tabSatellite').addEventListener('click', () => setViewMode('satellite'));
  $('tabFloorplan').addEventListener('click', () => setViewMode('floorplan', true));
  $('btnBackToSat').addEventListener('click', () => setViewMode('satellite'));

  $('unitFt').addEventListener('click', () => {
    if (!state.doc) return;
    state.doc.display_unit = 'ft';
    markDirty(false);
  });
  $('unitM').addEventListener('click', () => {
    if (!state.doc) return;
    state.doc.display_unit = 'm';
    markDirty(false);
  });

  $('btnUndo').addEventListener('click', () => {
    if (state.undoStack.length === 0) return;
    state.redoStack.push(JSON.stringify(state.doc));
    state.doc = JSON.parse(state.undoStack.pop());
    state.selected = null;
    updateUndoRedoButtons();
    renderAll();
  });
  $('btnRedo').addEventListener('click', () => {
    if (state.redoStack.length === 0) return;
    state.undoStack.push(JSON.stringify(state.doc));
    state.doc = JSON.parse(state.redoStack.pop());
    state.selected = null;
    updateUndoRedoButtons();
    renderAll();
  });

  $('btnSave').addEventListener('click', () => saveCurrentMap(false, true));

  $('btnExportMaster').addEventListener('click', async () => {
    if (!state.doc) return;
    if (state.dirty) await saveCurrentMap(true, true);
    window.location.href = api.exportMasterUrl(state.doc.id);
    showToast('Exporting Master JSON bundle (.ltmap.json)...');
  });

  $('btnImportJson').addEventListener('click', () => $('fileImportJson').click());
  $('fileImportJson').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const imported = await api.importMap(parsed);
      await loadMapLibrary(imported.id);
      showToast(`Imported "${imported.name}".`);
    } catch (err) {
      showToast(`Import failed: ${err.message}`, true);
    } finally {
      e.target.value = '';
    }
  });

  // Satellite subbar
  $('btnOrthoSnap').addEventListener('click', () => {
    const next = !$('btnOrthoSnap').classList.contains('active');
    $('btnOrthoSnap').classList.toggle('active', next);
    satView.setOrthoSnap(next);
    showToast(next ? '90° Building Snap ON (hold Shift for freehand).' : '90° Building Snap OFF (hold Shift for 90°).');
  });

  renderBasemapOptions();
  $('basemapSelect').addEventListener('change', (e) => selectBasemap(e.target.value));
  $('btnImageryKeys').addEventListener('click', () => {
    pendingBasemapAfterKeys = null;
    openImageryKeysModal();
  });
  $('btnCancelImageryKeys').addEventListener('click', () => {
    pendingBasemapAfterKeys = null;
    $('modalImageryKeys').classList.add('hidden');
    renderBasemapOptions();
  });
  $('btnClearImageryKeys').addEventListener('click', () => {
    saveProviderKeys({});
    satView.googleSessions = {};
    $('keyGoogle').value = '';
    $('keyAzure').value = '';
    $('keyMapbox').value = '';
    selectBasemap('esri_clarity', true);
    $('modalImageryKeys').classList.add('hidden');
    showToast('Cleared local imagery API keys.');
  });
  $('btnSaveImageryKeys').addEventListener('click', async () => {
    const nextKeys = {
      google: $('keyGoogle').value.trim(),
      azure: $('keyAzure').value.trim(),
      mapbox: $('keyMapbox').value.trim(),
    };
    saveProviderKeys(nextKeys);
    satView.googleSessions = {};
    $('modalImageryKeys').classList.add('hidden');
    renderBasemapOptions();
    if (pendingBasemapAfterKeys) {
      const target = pendingBasemapAfterKeys;
      pendingBasemapAfterKeys = null;
      await selectBasemap(target);
    } else {
      showToast('Saved local imagery keys in browser.');
    }
  });

  try {
    const savedBasemap = localStorage.getItem(BASEMAP_STORAGE);
    if (savedBasemap && savedBasemap !== 'esri_clarity') {
      const opt = BASEMAP_OPTIONS.find((o) => o.id === savedBasemap);
      const keys = loadProviderKeys();
      if (opt && (!opt.keyField || (keys[opt.keyField] || '').trim())) {
        selectBasemap(savedBasemap, true);
      }
    }
  } catch {
    // ignore
  }

  $('activePresetSelect').addEventListener('change', (e) => {
    if (!state.doc) return;
    state.doc.active_preset_id = e.target.value || null;
    renderAll();
  });
  $('btnFitSatellite').addEventListener('click', () => satView.fitToDocument(state.doc));

  $('geocodeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('geocodeInput').value.trim();
    if (!q) return;

    const llMatch = q.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (llMatch) {
      satView.setViewTo(parseFloat(llMatch[1]), parseFloat(llMatch[2]), 19);
      $('geocodeResults').classList.add('hidden');
      return;
    }

    const box = $('geocodeResults');
    const submitBtn = $('geocodeForm').querySelector('button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '...';
    }
    try {
      const results = await api.geocode(q);
      if (!results.length) {
        showToast('No locations found for that query.', true);
        box.classList.add('hidden');
        return;
      }
      box.innerHTML = results
        .map((r, i) => `<div class="geocode-item" data-idx="${i}">${r.display_name}</div>`)
        .join('');
      box.classList.remove('hidden');
      box.querySelectorAll('.geocode-item').forEach((el) => {
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const item = results[parseInt(el.dataset.idx, 10)];
          satView.setViewTo(item.lat, item.lng, 19);
          box.classList.add('hidden');
        });
      });
    } catch (err) {
      showToast(err.message, true);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Find Place';
      }
    }
  });

  document.addEventListener('click', (e) => {
    const box = $('geocodeResults');
    const form = $('geocodeForm');
    if (box && !box.classList.contains('hidden')) {
      if (!box.contains(e.target) && !form.contains(e.target)) {
        box.classList.add('hidden');
      }
    }
  });

  // Floorplan subbar
  $('floorBuildingSelect').addEventListener('change', (e) => openBuildingFloorPlan(e.target.value));
  $('btnAddFloor').addEventListener('click', () => openAddFloorModal());
  $('btnTraceFootprint').addEventListener('click', () => traceFootprintToWalls());
  $('btnSquareFootprint').addEventListener('click', () => squareCurrentBuildingFootprint());

  $('btnPeekBelow').addEventListener('click', () => {
    state.peekBelow = !state.peekBelow;
    $('btnPeekBelow').classList.toggle('active', state.peekBelow);
    floorView.setPeekBelow(state.peekBelow);
    showToast(
      state.peekBelow
        ? 'Peek Below ON: faint trace of floor directly beneath shown for alignment.'
        : 'Peek Below OFF: showing active floor only.'
    );
  });

  // Smart Add Floor modal
  $('floorPresetChips').querySelectorAll('[data-fl-preset]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const id = chip.dataset.flPreset;
      const name = chip.dataset.flName;
      const idx = parseInt(chip.dataset.flIdx, 10);
      const unit = state.doc?.display_unit || 'ft';
      $('addFloorId').value = id;
      $('addFloorName').value = name;
      if (id === 'B1') {
        $('addFloorElev').value = formatLength(-2.7432, unit);
        $('addFloorCeil').value = formatLength(2.4384, unit);
      } else if (id === 'ROOF') {
        const bldg = getActiveBuilding();
        const top = [...(bldg?.floors || [])].sort((a, b) => a.level_index - b.level_index).pop();
        const elev = top ? Number(top.elevation_m || 0) + Number(top.ceiling_height_m || 2.7432) : 6.096;
        $('addFloorElev').value = formatLength(elev, unit);
      } else {
        $('addFloorElev').value = formatLength(idx * 3.048, unit);
      }
    });
  });
  $('btnCancelAddFloor').addEventListener('click', () => {
    state.pendingAddFloorCallback = null;
    $('modalAddFloor').classList.add('hidden');
  });
  $('btnConfirmAddFloor').addEventListener('click', () => confirmAddFloorFromModal());

  $('btnSatUnderlay').addEventListener('click', () => {
    const next = !$('btnSatUnderlay').classList.contains('active');
    $('btnSatUnderlay').classList.toggle('active', next);
    $('satUnderlayOpacity').classList.toggle('hidden', !next);
    floorView.setSatelliteUnderlay(next, parseInt($('satUnderlayOpacity').value, 10) / 100);
  });
  $('satUnderlayOpacity').addEventListener('input', (e) => {
    floorView.setSatelliteUnderlay(true, parseInt(e.target.value, 10) / 100);
  });

  $('gridSnapSelect').addEventListener('change', (e) => {
    floorView.setGridSnap(parseFloat(e.target.value));
  });
  $('btnFitFloor').addEventListener('click', () => floorView.fitToContent());
  $('btnImportLidar').addEventListener('click', () => openLidarModal());

  // Sync Floors modal
  $('btnSyncNone').addEventListener('click', () => {
    state.pendingSyncAction = null;
    $('modalSyncFloors').classList.add('hidden');
  });
  $('btnSyncApply').addEventListener('click', () => {
    const checkedIds = Array.from(
      $('syncFloorsList').querySelectorAll('input[data-sync-floor-id]:checked')
    ).map((cb) => cb.dataset.syncFloorId);
    const fn = state.pendingSyncAction;
    state.pendingSyncAction = null;
    $('modalSyncFloors').classList.add('hidden');
    if (fn) fn(checkedIds);
  });

  // Side panel tabs
  document.querySelectorAll('.side-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchSideTab(btn.dataset.sideTab));
  });

  // New Map modal
  $('newMapKind').addEventListener('change', (e) => {
    $('newMapLocationField').classList.toggle('hidden', e.target.value !== 'hybrid');
  });
  $('btnNewMap').addEventListener('click', () => openNewMapModal());
  $('btnCancelNewMap').addEventListener('click', () => $('modalNewMap').classList.add('hidden'));
  $('btnConfirmNewMap').addEventListener('click', async () => {
    const name = $('newMapName').value.trim() || 'Untitled Map';
    const map_kind = $('newMapKind').value;
    const description = $('newMapDesc').value.trim();
    const locQuery = $('newMapLocation').value.trim();

    let center = null;
    if (map_kind === 'hybrid') {
      if (locQuery) {
        const llMatch = locQuery.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
        if (llMatch) {
          center = { lat: parseFloat(llMatch[1]), lng: parseFloat(llMatch[2]) };
        } else {
          try {
            const matches = await api.geocode(locQuery);
            if (matches.length > 0) {
              center = { lat: matches[0].lat, lng: matches[0].lng };
            }
          } catch {
            // fallback
          }
        }
      } else if (state.screen === 'editor' && satView?.map) {
        const c = satView.map.getCenter();
        center = { lat: Number(c.lat.toFixed(7)), lng: Number(c.lng.toFixed(7)) };
      }
    }

    try {
      const created = await api.createMap({
        name,
        map_kind,
        description,
        display_unit: state.doc?.display_unit || 'ft',
        center,
      });
      $('modalNewMap').classList.add('hidden');
      await loadMapLibrary(created.id);
      showToast(`Created "${created.name}". Draw buildings or OOB areas, then Save to create presets.`);
    } catch (err) {
      showToast(`Could not create map: ${err.message}`, true);
    }
  });

  // Offline Image modal
  $('offlineImgFile').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      state.offlineImageDraftDataUrl = reader.result;
      state.offlineImageDraftName = file.name;
    };
    reader.readAsDataURL(file);
  });
  $('offlineOpacity').addEventListener('input', (e) => {
    $('offlineOpacityVal').textContent = `${e.target.value}%`;
  });
  $('btnUseViewportBounds').addEventListener('click', () => {
    const b = satView.getViewportBounds();
    if (!b) return;
    $('offlineNorth').value = b.north;
    $('offlineSouth').value = b.south;
    $('offlineWest').value = b.west;
    $('offlineEast').value = b.east;
  });
  $('btnRemoveOfflineImg').addEventListener('click', () => {
    if (state.doc?.geo) {
      snapshotHistory();
      state.doc.geo.offline_overlay = null;
      markDirty(false);
    }
    $('modalOfflineImage').classList.add('hidden');
  });
  $('btnCancelOfflineImg').addEventListener('click', () =>
    $('modalOfflineImage').classList.add('hidden')
  );
  $('btnApplyOfflineImg').addEventListener('click', () => {
    if (!state.offlineImageDraftDataUrl) {
      showToast('Select an image file first.', true);
      return;
    }
    if (!state.doc.geo) state.doc.geo = { center: { lat: 30.3075, lng: -97.752 }, default_zoom: 19 };
    snapshotHistory();
    state.doc.geo.offline_overlay = {
      data_url: state.offlineImageDraftDataUrl,
      filename: state.offlineImageDraftName,
      calibration_mode: 'gps_corners',
      bounds: {
        north: parseFloat($('offlineNorth').value),
        south: parseFloat($('offlineSouth').value),
        east: parseFloat($('offlineEast').value),
        west: parseFloat($('offlineWest').value),
      },
      opacity: parseInt($('offlineOpacity').value, 10) / 100,
    };
    $('modalOfflineImage').classList.add('hidden');
    markDirty(false);
    satView.fitToDocument(state.doc);
    showToast('Applied offline calibrated image overlay.');
  });

  // LiDAR modal
  $('btnLoadDemoLidar').addEventListener('click', () => loadDemoLidarScan());
  $('btnCancelLidar').addEventListener('click', () => $('modalLidar').classList.add('hidden'));
  $('btnConfirmLidar').addEventListener('click', async () => {
    const bldg = getActiveBuilding();
    const floor = getActiveFloor();
    if (!state.doc || !bldg || !floor) return;
    let parsed;
    try {
      parsed = JSON.parse($('lidarJsonInput').value);
    } catch {
      showToast('Invalid JSON in LiDAR wireframe payload.', true);
      return;
    }
    try {
      if (state.dirty) await saveCurrentMap(true, false);
      const payload = {
        scanner_app: parsed.scanner_app || 'smartphone_lidar_v1',
        unit: $('lidarUnit').value,
        offset_x_m: parseFloat($('lidarOffsetX').value) || 0,
        offset_y_m: parseFloat($('lidarOffsetY').value) || 0,
        rotation_deg: parseFloat($('lidarRotation').value) || 0,
        snap_endpoints_m: parseFloat($('lidarSnapEndpoints').value) || 0,
        snap_orthogonal_deg: parseFloat($('lidarSnapOrtho').value) || 0,
        replace_existing_lidar_walls: $('lidarReplace').checked,
        walls: Array.isArray(parsed) ? parsed : parsed.walls || [],
      };
      const res = await api.importLidar(state.doc.id, bldg.id, floor.id, payload);
      state.doc = res.map_document;
      state.dirty = false;
      $('saveLabel').textContent = 'Save Map';
      $('modalLidar').classList.add('hidden');
      renderAll();
      floorView.fitToContent();
      showToast(`Imported ${res.imported_count} editable LiDAR walls onto ${floor.id}.`);
    } catch (err) {
      showToast(`LiDAR import failed: ${err.message}`, true);
    }
  });

  // Global keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (state.screen !== 'editor') return;
    const tag = e.target?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveCurrentMap(false, true);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) {
      e.preventDefault();
      $('btnUndo').click();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) {
      e.preventDefault();
      $('btnRedo').click();
      return;
    }
    if (typing) return;

    if (e.key === 'Escape') {
      if (state.viewMode === 'satellite') satView.cancelDraft();
      else floorView.cancelDraft();
      setTool('select');
    } else if (e.key === 'Enter') {
      if (state.viewMode === 'satellite') satView.finishDraft();
      else floorView.finishDraft();
    } else if (e.key === 'Backspace') {
      if (state.viewMode === 'satellite') satView.undoLastDraftPoint();
      else floorView.undoLastDraftPoint();
    } else if (e.key.toLowerCase() === 'v') {
      setTool('select');
    } else if (state.viewMode === 'satellite') {
      if (e.key.toLowerCase() === 'b') setTool('lasso_building');
      else if (e.key.toLowerCase() === 'o') setTool('lasso_playable');
      else if (e.key.toLowerCase() === 'a') setTool('lasso_audio_zone');
      else if (e.key.toLowerCase() === 'x') setTool('lasso_oob');
      else if (e.key.toLowerCase() === 't') setTool('test_location');
    } else {
      if (e.key.toLowerCase() === 'w') setTool('draw_wall');
      else if (e.key.toLowerCase() === 'f') setTool('draw_section');
      else if (e.key.toLowerCase() === 'r') setTool('draw_room');
      else if (e.key.toLowerCase() === 'd') setTool('place_door');
      else if (e.key.toLowerCase() === 's') setTool('place_stair');
      else if (e.key.toLowerCase() === 'e' && state.doc?.map_kind !== 'indoor_only') setTool('edit_bounds');
      else if (e.key.toLowerCase() === 'x') setTool('draw_oob');
      else if (e.key.toLowerCase() === 'm') setTool('measure');
      else if (e.key.toLowerCase() === 't') setTool('test_location');
    }
  });
}

bindUI();
loadMapLibrary().catch((err) => showToast(`Failed to load maps: ${err.message}`, true));
