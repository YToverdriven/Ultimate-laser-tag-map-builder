/* Main application controller for Ultimate Laser Tag Map Builder */

import { api } from './api.js';
import { FloorPlanView } from './floorplan_view.js';
import { ICONS } from './icons.js';
import { renderSidePanel } from './presets_panel.js';
import { SatelliteView } from './satellite_view.js';
import { uid } from './units.js';

const SAT_TOOLS = [
  { id: 'select', icon: 'select', label: 'Select / Edit Vertices (V)', hint: 'Click a building or zone to inspect, drag corners to adjust, or double-click a building to open its floor plan.' },
  { divider: true },
  { id: 'lasso_building', icon: 'building', label: 'Lasso Building Footprint (B)', hint: 'Click roof corners around a building to trace its footprint. Double-click or click first point to finish.' },
  { id: 'lasso_playable', icon: 'outdoor', label: 'Lasso Playable Outdoor Area (O)', hint: 'Trace the outer playable outdoor area (uses Outdoor shot audio).' },
  { id: 'lasso_audio_zone', icon: 'audioZone', label: 'Lasso Audio Environment Zone (A)', hint: 'Designate an explicit Indoor or Outdoor zone (e.g. pavilion, courtyard, barn) for shot audio.' },
  { id: 'lasso_oob', icon: 'oob', label: 'Lasso Dynamic Out-of-Bounds (X)', hint: 'Trace an Out-of-Bounds area for the active preset (triggers location OOB alerts).' },
  { id: 'lasso_preset_boundary', icon: 'boundary', label: 'Draw Custom Preset Boundary', hint: 'Trace a tighter outer play boundary for the active preset.' },
  { divider: true },
  { id: 'test_location', icon: 'testPin', label: 'Test Player Location (T)', hint: 'Click anywhere on the satellite map to simulate a player and check OOB & indoor/outdoor audio.' },
  { id: 'offline_image', icon: 'imageUpload', label: 'Upload Offline Satellite / Aerial Image', hint: 'Calibrate an offline screenshot or drone image.' },
];

const FLOOR_TOOLS = [
  { id: 'select', icon: 'select', label: 'Select / Adjust Walls (V)', hint: 'Click any wall, door, stair, or room. Drag wall endpoints or bodies to adjust measurements.' },
  { divider: true },
  { id: 'draw_wall', icon: 'wall', label: 'Draw Wall (W)', hint: 'Click to draw walls with live measurements. Hold Shift for 45°/90° snap or type an exact length above.' },
  { id: 'draw_room', icon: 'room', label: 'Draw Room Polygon (R)', hint: 'Click room corners (snaps to wall endpoints) to define a named indoor/outdoor room zone.' },
  { id: 'place_door', icon: 'door', label: 'Place Door / Entryway (D)', hint: 'Click on any wall to snap a door or exterior indoor↔outdoor entryway.' },
  { id: 'place_stair', icon: 'stairs', label: 'Place Stairs / Level Link (S)', hint: 'Click to place stairs or a ramp linking floors.' },
  { id: 'draw_oob', icon: 'oob', label: 'Draw Floor OOB Zone (X)', hint: 'Trace a dynamic Out-of-Bounds zone on this floor.' },
  { divider: true },
  { id: 'measure', icon: 'ruler', label: 'Measure Distance (M)', hint: 'Click two points to measure distance in ft/in and meters.' },
  { id: 'test_location', icon: 'testPin', label: 'Test Player Location (T)', hint: 'Click anywhere on the floor plan to test OOB alerts and shot audio.' },
];

const state = {
  maps: [],
  doc: null,
  viewMode: 'satellite', // 'satellite' | 'floorplan'
  sideTab: 'inspector', // 'inspector' | 'presets' | 'layers' | 'tester'
  tool: 'select',
  activeBuildingId: null,
  activeFloorId: null,
  selected: null,
  dirty: false,
  undoStack: [],
  redoStack: [],
  lastTestResult: null,
  offlineImageDraftDataUrl: null,
  offlineImageDraftName: '',
};

let satView = null;
let floorView = null;
let toastTimer = null;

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

let pendingBasemapAfterKeys = null;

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
      if (!silent) showToast(`Switched imagery to ${opt.label}.`);
    }
  } catch (err) {
    renderBasemapOptions();
    showToast(err.message, true);
  }
}

function $(id) {
  return document.getElementById(id);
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

  $('btnBackToSat').classList.toggle('hidden', state.doc?.map_kind === 'indoor_only');
  $('btnTraceFootprint').classList.toggle('hidden', state.doc?.map_kind === 'indoor_only');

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
      if (!bldg.floors.some((f) => f.id === state.activeFloorId)) {
        state.activeFloorId = bldg.floors[0].id;
      }
    }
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

function openBuildingFloorPlan(buildingId) {
  const bldg = state.doc?.buildings.find((b) => b.id === buildingId);
  if (!bldg) return;
  if (!bldg.has_interior) {
    snapshotHistory();
    bldg.has_interior = true;
    if (bldg.default_policy === 'exterior_only') bldg.default_policy = 'allowed';
  }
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
    state.dirty = true;
    $('saveLabel').textContent = 'Save*';
  }
  state.activeBuildingId = bldg.id;
  state.activeFloorId = bldg.floors[0].id;
  state.selected = null;
  setViewMode('floorplan', true);
}

function renderToolRail() {
  const rail = $('toolRail');
  const hasActivePreset = Boolean(getActivePreset());
  const rawTools = state.viewMode === 'satellite' ? SAT_TOOLS : FLOOR_TOOLS;
  const tools = rawTools.filter((t) => !(t.id === 'lasso_preset_boundary' && !hasActivePreset));
  rail.innerHTML = tools
    .map((t) => {
      if (t.divider) return '<div class="tool-divider"></div>';
      return `<button class="tool-btn ${state.tool === t.id ? 'active' : ''}" data-tool="${t.id}" title="${t.label}">${ICONS[t.icon] || ''}</button>`;
    })
    .join('');

  rail.querySelectorAll('[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });
}

function renderHeaderAndSubbars() {
  const doc = state.doc;
  if (!doc) return;

  // Map dropdown
  $('mapSelect').innerHTML = state.maps
    .map(
      (m) =>
        `<option value="${m.id}" ${m.id === doc.id ? 'selected' : ''}>${
          m.map_kind === 'hybrid' ? '🛰 ' : '📐 '
        }${m.name}</option>`
    )
    .join('');

  // View tabs visibility
  $('tabSatellite').disabled = doc.map_kind === 'indoor_only';
  $('tabFloorplan').disabled = doc.buildings.length === 0;

  // Units toggle
  $('unitFt').classList.toggle('active', doc.display_unit === 'ft');
  $('unitM').classList.toggle('active', doc.display_unit === 'm');

  // Active preset dropdown on satellite subbar (hidden until presets exist)
  const hasPresets = (doc.presets || []).length > 0;
  $('activePresetWrap').classList.toggle('hidden', !hasPresets);
  if (hasPresets) {
    $('activePresetSelect').innerHTML = [
      `<option value="" ${!doc.active_preset_id ? 'selected' : ''}>Base Map</option>`,
      ...(doc.presets || []).map(
        (p) =>
          `<option value="${p.id}" ${p.id === doc.active_preset_id ? 'selected' : ''}>${p.name}</option>`
      ),
    ].join('');
  }

  // Floorplan building & floor tabs
  const bldg = getActiveBuilding();
  $('floorBuildingSelect').innerHTML = (doc.buildings || [])
    .map(
      (b) =>
        `<option value="${b.id}" ${bldg && b.id === bldg.id ? 'selected' : ''}>${b.name}</option>`
    )
    .join('');

  const floors = [...(bldg?.floors || [])].sort((a, b) => a.level_index - b.level_index);
  $('floorTabs').innerHTML = floors
    .map(
      (f) =>
        `<button class="floor-tab ${f.id === state.activeFloorId ? 'active' : ''}" data-floor-id="${f.id}" title="${f.name}">${f.id}</button>`
    )
    .join('');
  $('floorTabs')
    .querySelectorAll('[data-floor-id]')
    .forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeFloorId = btn.dataset.floorId;
        state.selected = null;
        renderAll();
      });
    });
}

function renderAll() {
  if (!state.doc) return;
  renderHeaderAndSubbars();
  renderToolRail();

  if (state.viewMode === 'satellite') {
    satView.render(state.doc, state.selected, state.doc.display_unit);
  } else {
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

async function loadMapLibrary(selectId = null) {
  state.maps = await api.listMaps();
  const preferred =
    selectId ||
    state.doc?.id ||
    state.maps.find((m) => m.map_kind === 'hybrid')?.id ||
    state.maps[0]?.id;
  if (preferred) {
    await openMap(preferred);
  }
}

async function openMap(mapId) {
  const doc = await api.getMap(mapId);
  state.doc = doc;
  state.dirty = false;
  state.undoStack = [];
  state.redoStack = [];
  state.selected = null;
  state.lastTestResult = null;
  $('saveLabel').textContent = 'Save';
  updateUndoRedoButtons();

  const firstBldg = doc.buildings.find((b) => b.has_interior) || doc.buildings[0];
  state.activeBuildingId = firstBldg?.id || null;
  state.activeFloorId = firstBldg?.floors?.[0]?.id || null;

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
    $('saveLabel').textContent = 'Save';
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
    await loadMapLibrary();
    showToast('Map deleted.');
  } catch (err) {
    showToast(`Delete failed: ${err.message}`, true);
  }
}

async function evaluateTestLocation(query) {
  if (!state.doc) return;
  try {
    // Save quietly first if dirty so backend evaluates exact current geometry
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

function addFloorLevel() {
  const bldg = getActiveBuilding();
  if (!bldg) return;
  const label = prompt('New floor ID (e.g. B1, 2F, 3F, ROOF):', `${bldg.floors.length + 1}F`);
  if (!label || !label.trim()) return;
  const cleanId = label.trim().toUpperCase().slice(0, 16);
  if (bldg.floors.some((f) => f.id === cleanId)) {
    showToast(`Floor "${cleanId}" already exists.`, true);
    return;
  }
  snapshotHistory();
  const isBasement = cleanId.startsWith('B');
  const maxIdx = bldg.floors.reduce((m, f) => Math.max(m, f.level_index), -1);
  const minIdx = bldg.floors.reduce((m, f) => Math.min(m, f.level_index), 0);
  const levelIndex = isBasement ? minIdx - 1 : maxIdx + 1;
  const isRoof = cleanId.includes('ROOF');

  bldg.floors.push({
    id: cleanId,
    name: isBasement ? `Basement (${cleanId})` : isRoof ? 'Roof Deck' : `Floor ${cleanId}`,
    level_index: levelIndex,
    elevation_m: levelIndex * 3.0,
    ceiling_height_m: 2.7432,
    default_environment: isRoof ? 'outdoor' : 'indoor',
    walls: [],
    doors: [],
    stairs: [],
    rooms: [],
  });
  state.activeFloorId = cleanId;
  markDirty(false);
  showToast(`Added level ${cleanId}.`);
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

/* ---------------- MODALS ---------------- */
function openOfflineImageModal() {
  const modal = $('modalOfflineImage');
  const ov = state.doc?.geo?.offline_overlay;
  state.offlineImageDraftDataUrl = ov?.data_url || null;
  state.offlineImageDraftName = ov?.filename || '';
  const bounds = ov?.bounds || satView.getViewportBounds() || { north: 30.308, south: 30.307, east: -97.751, west: -97.753 };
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
  // Realistic noisy smartphone LiDAR wireframe with slight ~3 deg drift & corner gaps
  const demo = {
    scanner_app: 'demo_smartphone_lidar',
    walls: [
      { start: { x_m: -4.2, y_m: -3.05 }, end: { x_m: 4.18, y_m: -2.92 }, wall_type: 'exterior', confidence: 0.94 },
      { start: { x_m: 4.24, y_m: -2.86 }, end: { x_m: 4.15, y_m: 3.10 }, wall_type: 'exterior', confidence: 0.91 },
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
    onOverlayBar: (cfg) => setOverlayBar(cfg),
    onCoordsHover: (txt) => ($('statusCoords').textContent = txt),
    onToast: (msg, isErr) => showToast(msg, isErr),
    onTestLocation: (q) => evaluateTestLocation(q),
  });

  // Top bar controls
  $('mapSelect').addEventListener('change', (e) => openMap(e.target.value));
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

  $('btnSave').addEventListener('click', () => saveCurrentMap(false));

  $('btnExportMaster').addEventListener('click', async () => {
    if (!state.doc) return;
    if (state.dirty) await saveCurrentMap(true);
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

  // Restore saved preferred basemap if available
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

    // Direct lat, lng paste support
    const llMatch = q.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (llMatch) {
      const lat = parseFloat(llMatch[1]);
      const lng = parseFloat(llMatch[2]);
      satView.setViewTo(lat, lng, 19);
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
        .map(
          (r, i) =>
            `<div class="geocode-item" data-idx="${i}">${r.display_name}</div>`
        )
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
        submitBtn.textContent = 'Go';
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
  $('floorBuildingSelect').addEventListener('change', (e) => {
    openBuildingFloorPlan(e.target.value);
  });
  $('btnAddFloor').addEventListener('click', () => addFloorLevel());
  $('btnTraceFootprint').addEventListener('click', () => traceFootprintToWalls());
  $('btnOnionSkin').addEventListener('click', () => {
    const next = !$('btnOnionSkin').classList.contains('active');
    $('btnOnionSkin').classList.toggle('active', next);
    floorView.setOnionSkin(next);
  });
  $('gridSnapSelect').addEventListener('change', (e) => {
    floorView.setGridSnap(parseFloat(e.target.value));
  });
  $('btnFitFloor').addEventListener('click', () => floorView.fitToContent());
  $('btnImportLidar').addEventListener('click', () => openLidarModal());

  // Side panel tabs
  document.querySelectorAll('.side-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchSideTab(btn.dataset.sideTab));
  });

  // New Map modal
  $('newMapKind').addEventListener('change', (e) => {
    $('newMapLocationField').classList.toggle('hidden', e.target.value !== 'hybrid');
  });
  $('btnNewMap').addEventListener('click', () => {
    $('newMapName').value = '';
    $('newMapLocation').value = '';
    $('newMapDesc').value = '';
    $('newMapLocationField').classList.toggle('hidden', $('newMapKind').value !== 'hybrid');
    $('modalNewMap').classList.remove('hidden');
    $('newMapName').focus();
  });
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
            // fallback to current view or default
          }
        }
      } else if (satView?.map) {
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
      if (state.dirty) await saveCurrentMap(true);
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
      $('saveLabel').textContent = 'Save';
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
    const tag = e.target?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveCurrentMap(false);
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
      else if (e.key.toLowerCase() === 'r') setTool('draw_room');
      else if (e.key.toLowerCase() === 'd') setTool('place_door');
      else if (e.key.toLowerCase() === 's') setTool('place_stair');
      else if (e.key.toLowerCase() === 'x') setTool('draw_oob');
      else if (e.key.toLowerCase() === 'm') setTool('measure');
      else if (e.key.toLowerCase() === 't') setTool('test_location');
    }
  });
}

bindUI();
loadMapLibrary().catch((err) => showToast(`Failed to load maps: ${err.message}`, true));
