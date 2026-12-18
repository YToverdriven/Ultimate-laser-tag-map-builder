/* Satellite / GPS Map Workspace powered by Leaflet + Esri World Imagery (no API key) */

import {
  computeBuildingFrame,
  gpsPolygonAreaSqM,
  gpsToLocal,
  localPolygonToGps,
  snapOrthoLatLng,
  squareLocalPolygon90,
} from './geo.js';
import { formatArea, formatLength, slugifyZoneId, uid } from './units.js';

const LASSO_TOOLS = new Set([
  'lasso_building',
  'lasso_playable',
  'lasso_audio_zone',
  'lasso_oob',
  'lasso_preset_boundary',
]);

const TOOL_STYLES = {
  lasso_building: { color: '#38bdf8', fillColor: '#38bdf8', label: 'Building Footprint' },
  lasso_playable: { color: '#22c55e', fillColor: '#22c55e', label: 'Playable Outdoor Area' },
  lasso_audio_zone: { color: '#a78bfa', fillColor: '#a78bfa', label: 'Audio Environment Zone' },
  lasso_oob: { color: '#ef4444', fillColor: '#ef4444', label: 'Dynamic Out-of-Bounds Zone' },
  lasso_preset_boundary: { color: '#06b6d4', fillColor: '#06b6d4', label: 'Preset Play Boundary' },
};

export class SatelliteView {
  constructor(containerEl, callbacks) {
    this.container = containerEl;
    this.cb = callbacks;
    this.map = null;
    this.baseLayers = {};
    this.activeBaseLayer = null;
    this.currentBasemap = 'esri_clarity';
    this.googleSessions = {};
    this.offlineOverlayLayer = null;
    this.dataGroup = null;
    this.vertexGroup = null;
    this.draftGroup = null;
    this.testMarker = null;

    this.draftPoints = [];
    this.hoverLatLng = null;
    this.currentDoc = null;
    this.currentTool = 'select';
    this.selected = null;
    this.displayUnit = 'ft';
    this.orthoSnap = true;
    this.activeTileUrlTemplate =
      'https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
    this.activeTileMaxNativeZoom = 19;
  }

  init() {
    if (this.map) return;
    if (typeof window.L === 'undefined') {
      this.container.innerHTML = '<div style="padding:20px;color:#fca5a5;">Leaflet failed to load.</div>';
      return;
    }

    this.map = window.L.map(this.container, {
      center: [30.3075, -97.752],
      zoom: 19,
      maxZoom: 22,
      doubleClickZoom: false,
      zoomControl: true,
    });

    const esriClarity = window.L.tileLayer(
      'https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 22,
        maxNativeZoom: 19,
        attribution: 'Imagery &copy; Esri World Imagery (Clarity)',
      }
    );
    const esriSat = window.L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 22,
        maxNativeZoom: 19,
        attribution: 'Imagery &copy; Esri World Imagery',
      }
    );
    const esriLabels = window.L.tileLayer(
      'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 22,
        maxNativeZoom: 19,
        opacity: 0.9,
      }
    );
    const usgsImagery = window.L.tileLayer(
      'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 22,
        maxNativeZoom: 16,
        attribution: 'Imagery &copy; USGS The National Map',
      }
    );
    const osm = window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 22,
      maxNativeZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    });

    this.baseLayers = {
      esri_clarity: window.L.layerGroup([esriClarity]),
      esri_clarity_labels: window.L.layerGroup([esriClarity, esriLabels]),
      esri_sat: window.L.layerGroup([esriSat]),
      esri_hybrid: window.L.layerGroup([esriSat, esriLabels]),
      usgs_imagery: window.L.layerGroup([usgsImagery]),
      osm: window.L.layerGroup([osm]),
      offline_only: window.L.layerGroup([]),
    };
    this.activeBaseLayer = this.baseLayers.esri_clarity.addTo(this.map);

    this.dataGroup = window.L.layerGroup().addTo(this.map);
    this.vertexGroup = window.L.layerGroup().addTo(this.map);
    this.draftGroup = window.L.layerGroup().addTo(this.map);

    this.map.on('click', (e) => this._onMapClick(e));
    this.map.on('mousemove', (e) => this._onMouseMove(e));
    this.map.on('dblclick', (e) => this._onMapDblClick(e));
    this.map.on('moveend', () => this._syncGeoCenter());
  }

  invalidateSize() {
    if (this.map) {
      setTimeout(() => this.map.invalidateSize(), 40);
    }
  }

  async _getGoogleSession(apiKey, hybrid = false) {
    const cacheKey = `${apiKey}:${hybrid ? 'hybrid' : 'sat'}`;
    const cached = this.googleSessions[cacheKey];
    if (cached && cached.expiryMs > Date.now() + 60_000) {
      return cached.session;
    }
    const body = hybrid
      ? { mapType: 'satellite', layerTypes: ['layerRoadmap'], language: 'en-US', region: 'US' }
      : { mapType: 'satellite', language: 'en-US', region: 'US' };
    const res = await fetch(
      `https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    );
    if (!res.ok) {
      let detail = res.statusText;
      try {
        const err = await res.json();
        detail = err?.error?.message || detail;
      } catch {
        // ignore
      }
      throw new Error(`Google Map Tiles API error (${res.status}): ${detail}`);
    }
    const data = await res.json();
    this.googleSessions[cacheKey] = {
      session: data.session,
      expiryMs: Number(data.expiry || 0) * 1000 || Date.now() + 3600_000,
    };
    return data.session;
  }

  async setBasemap(key, providerKeys = {}) {
    if (!this.map) return false;

    let nextLayer = this.baseLayers[key] || null;

    if (key === 'google_sat' || key === 'google_hybrid') {
      const apiKey = (providerKeys.google || '').trim();
      if (!apiKey) return false;
      const session = await this._getGoogleSession(apiKey, key === 'google_hybrid');
      const url = `https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${encodeURIComponent(
        session
      )}&key=${encodeURIComponent(apiKey)}`;
      nextLayer = window.L.tileLayer(url, {
        maxZoom: 22,
        maxNativeZoom: 21,
        attribution: 'Imagery &copy; Google Maps',
      });
    } else if (key === 'azure_sat') {
      const apiKey = (providerKeys.azure || '').trim();
      if (!apiKey) return false;
      const url = `https://atlas.microsoft.com/map/tile?api-version=2024-04-01&tilesetId=microsoft.imagery&zoom={z}&x={x}&y={y}&subscription-key=${encodeURIComponent(
        apiKey
      )}`;
      nextLayer = window.L.tileLayer(url, {
        maxZoom: 22,
        maxNativeZoom: 19,
        attribution: 'Imagery &copy; Microsoft Azure Maps',
      });
    } else if (key === 'mapbox_sat') {
      const token = (providerKeys.mapbox || '').trim();
      if (!token) return false;
      const url = `https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}@2x.jpg90?access_token=${encodeURIComponent(
        token
      )}`;
      nextLayer = window.L.tileLayer(url, {
        maxZoom: 22,
        maxNativeZoom: 20,
        attribution: 'Imagery &copy; Mapbox',
      });
    }

    if (!nextLayer) return false;

    // Track active tile URL template for the Floor Plan semi-transparent Satellite Underlay
    const staticTemplates = {
      esri_clarity: [
        'https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        19,
      ],
      esri_clarity_labels: [
        'https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        19,
      ],
      esri_sat: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        19,
      ],
      esri_hybrid: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        19,
      ],
      usgs_imagery: [
        'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
        16,
      ],
      osm: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png', 19],
      offline_only: [null, 19],
    };
    if (staticTemplates[key]) {
      this.activeTileUrlTemplate = staticTemplates[key][0];
      this.activeTileMaxNativeZoom = staticTemplates[key][1];
    } else if (nextLayer._url) {
      this.activeTileUrlTemplate = nextLayer._url;
      this.activeTileMaxNativeZoom = nextLayer.options?.maxNativeZoom || 19;
    }

    if (this.activeBaseLayer && this.map.hasLayer(this.activeBaseLayer)) {
      this.map.removeLayer(this.activeBaseLayer);
    }
    this.activeBaseLayer = nextLayer.addTo(this.map);
    this.currentBasemap = key;
    return true;
  }

  getActiveTileConfig() {
    return {
      urlTemplate: this.activeTileUrlTemplate,
      maxNativeZoom: this.activeTileMaxNativeZoom,
    };
  }

  setOrthoSnap(enabled) {
    this.orthoSnap = Boolean(enabled);
    this._renderDraft();
    this._updateFloatingBar();
  }

  setTool(tool) {
    this.currentTool = tool;
    this.cancelDraft();
    if (this.map) {
      this.container.style.cursor =
        LASSO_TOOLS.has(tool) || tool === 'test_location' ? 'crosshair' : '';
    }
    this._updateFloatingBar();
  }

  setViewTo(lat, lng, zoom = 19) {
    if (!this.map) return;
    this.map.setView([lat, lng], zoom);
  }

  getViewportBounds() {
    if (!this.map) return null;
    const b = this.map.getBounds();
    return {
      north: Number(b.getNorth().toFixed(6)),
      south: Number(b.getSouth().toFixed(6)),
      east: Number(b.getEast().toFixed(6)),
      west: Number(b.getWest().toFixed(6)),
    };
  }

  fitToDocument(doc) {
    if (!this.map || !doc) return;
    const pts = [];
    (doc.zones || []).forEach((z) => (z.polygon_gps || []).forEach((p) => pts.push([p.lat, p.lng])));
    (doc.buildings || []).forEach((b) => (b.footprint_gps || []).forEach((p) => pts.push([p.lat, p.lng])));
    const preset = this._getActivePreset(doc);
    if (preset) {
      (preset.boundary_polygon_gps || []).forEach((p) => pts.push([p.lat, p.lng]));
      (preset.dynamic_oob_zones || []).forEach((z) =>
        (z.polygon_gps || []).forEach((p) => pts.push([p.lat, p.lng]))
      );
    }
    if (doc.geo?.offline_overlay?.bounds) {
      const ob = doc.geo.offline_overlay.bounds;
      pts.push([ob.north, ob.west], [ob.south, ob.east]);
    }
    if (pts.length >= 2) {
      this.map.fitBounds(window.L.latLngBounds(pts), { padding: [36, 36], maxZoom: 20 });
    } else if (doc.geo?.center) {
      this.map.setView([doc.geo.center.lat, doc.geo.center.lng], doc.geo.default_zoom || 19);
    }
  }

  render(doc, selected, displayUnit = 'ft') {
    this.currentDoc = doc;
    this.selected = selected;
    this.displayUnit = displayUnit;
    if (!this.map || !doc) return;

    this.dataGroup.clearLayers();
    this.vertexGroup.clearLayers();

    // Offline Image Overlay
    if (this.offlineOverlayLayer) {
      this.map.removeLayer(this.offlineOverlayLayer);
      this.offlineOverlayLayer = null;
    }
    const ov = doc.geo?.offline_overlay;
    if (ov && ov.data_url && ov.bounds) {
      this.offlineOverlayLayer = window.L.imageOverlay(
        ov.data_url,
        [
          [ov.bounds.south, ov.bounds.west],
          [ov.bounds.north, ov.bounds.east],
        ],
        { opacity: ov.opacity ?? 0.85, interactive: false }
      ).addTo(this.map);
    }

    const preset = this._getActivePreset(doc);

    // 1. Base Zones (Playable Area, Audio Environment Zones, Global OOB)
    for (const zone of doc.zones || []) {
      if (!zone.polygon_gps || zone.polygon_gps.length < 3) continue;
      const isSelected = selected?.type === 'zone' && selected.id === zone.id;
      const isOob = zone.zone_kind === 'out_of_bounds';
      const isPlayable = zone.zone_kind === 'playable_area';

      const color = isOob ? '#ef4444' : zone.color || (isPlayable ? '#22c55e' : '#a78bfa');
      const poly = window.L.polygon(
        zone.polygon_gps.map((p) => [p.lat, p.lng]),
        {
          color: isSelected ? '#ffffff' : color,
          weight: isSelected ? 3 : 2,
          dashArray: isPlayable ? '8 5' : isOob ? '5 4' : null,
          fillColor: color,
          fillOpacity: isPlayable ? 0.1 : isOob ? 0.28 : 0.18,
        }
      ).addTo(this.dataGroup);

      const envBadge = zone.environment === 'indoor' ? 'Indoor Audio' : 'Outdoor Audio';
      poly.bindTooltip(`${zone.name} (${isOob ? 'OOB' : envBadge})`, { sticky: true });
      poly.on('click', (e) => {
        if (this.currentTool !== 'select') return;
        window.L.DomEvent.stopPropagation(e);
        this.cb.onSelect({ type: 'zone', id: zone.id });
      });

      if (isSelected && this.currentTool === 'select') {
        this._renderVertexHandles(zone.polygon_gps, (idx, latlng) => {
          zone.polygon_gps[idx] = {
            lat: Number(latlng.lat.toFixed(8)),
            lng: Number(latlng.lng.toFixed(8)),
          };
          this.cb.onDocMutated(true);
        });
      }
    }

    // 2. Active Preset Custom Play Boundary
    if (preset && preset.boundary_polygon_gps && preset.boundary_polygon_gps.length >= 3) {
      const bPoly = window.L.polygon(
        preset.boundary_polygon_gps.map((p) => [p.lat, p.lng]),
        {
          color: '#06b6d4',
          weight: 3,
          dashArray: '10 6',
          fillColor: '#06b6d4',
          fillOpacity: 0.06,
          interactive: false,
        }
      ).addTo(this.dataGroup);
      bPoly.bindTooltip(`Preset Boundary: ${preset.name}`, { sticky: true });
    }

    // 3. Active Preset Dynamic OOB Zones
    if (preset) {
      for (const oz of preset.dynamic_oob_zones || []) {
        if (!oz.polygon_gps || oz.polygon_gps.length < 3) continue;
        const isSelected = selected?.type === 'preset_oob' && selected.id === oz.id;
        const poly = window.L.polygon(
          oz.polygon_gps.map((p) => [p.lat, p.lng]),
          {
            color: isSelected ? '#ffffff' : '#f97316',
            weight: isSelected ? 3 : 2,
            dashArray: '4 4',
            fillColor: '#ef4444',
            fillOpacity: 0.34,
          }
        ).addTo(this.dataGroup);
        poly.bindTooltip(`Dynamic OOB (${preset.name}): ${oz.name}`, { sticky: true });
        poly.on('click', (e) => {
          if (this.currentTool !== 'select') return;
          window.L.DomEvent.stopPropagation(e);
          this.cb.onSelect({ type: 'preset_oob', id: oz.id });
        });
        if (isSelected && this.currentTool === 'select') {
          this._renderVertexHandles(oz.polygon_gps, (idx, latlng) => {
            oz.polygon_gps[idx] = {
              lat: Number(latlng.lat.toFixed(8)),
              lng: Number(latlng.lng.toFixed(8)),
            };
            this.cb.onDocMutated(true);
          });
        }
      }
    }

    // 4. Buildings
    for (const bldg of doc.buildings || []) {
      if (!bldg.footprint_gps || bldg.footprint_gps.length < 3) continue;
      const isSelected = selected?.type === 'building' && selected.id === bldg.id;
      const policy =
        preset?.building_policies?.[bldg.id] ?? bldg.default_policy ?? 'exterior_only';

      let stroke = '#38bdf8';
      let fill = '#38bdf8';
      let dash = null;
      let policyLabel = 'Interior Allowed';
      if (policy === 'exterior_only') {
        stroke = '#f59e0b';
        fill = '#f59e0b';
        dash = '6 4';
        policyLabel = 'Exterior / Yard Only';
      } else if (policy === 'out_of_bounds') {
        stroke = '#ef4444';
        fill = '#ef4444';
        dash = '4 4';
        policyLabel = 'Building OOB';
      }

      const poly = window.L.polygon(
        bldg.footprint_gps.map((p) => [p.lat, p.lng]),
        {
          color: isSelected ? '#ffffff' : stroke,
          weight: isSelected ? 3.5 : 2.5,
          dashArray: dash,
          fillColor: fill,
          fillOpacity: bldg.has_interior ? 0.35 : 0.25,
        }
      ).addTo(this.dataGroup);

      const floorsInfo = bldg.has_interior
        ? `${bldg.floors.length || 1} floor(s) — Click for floor plan menu`
        : 'Exterior only — Click to edit floor plan';
      poly.bindTooltip(`<strong>${bldg.name}</strong><br>${policyLabel} • ${floorsInfo}`, {
        sticky: true,
      });

      poly.on('click', (e) => {
        if (this.currentTool !== 'select') return;
        window.L.DomEvent.stopPropagation(e);
        this.cb.onSelect({ type: 'building', id: bldg.id });
        this.openBuildingMenu(bldg, e.latlng);
      });

      poly.on('dblclick', (e) => {
        if (this.currentTool !== 'select') return;
        window.L.DomEvent.stopPropagation(e);
        this.map.closePopup();
        this.cb.onOpenBuilding(bldg.id);
      });

      if (isSelected && this.currentTool === 'select') {
        this._renderVertexHandles(bldg.footprint_gps, (idx, latlng) => {
          const oldLocal = (bldg.footprint_local || []).map((p) => ({ ...p }));
          bldg.footprint_gps[idx] = {
            lat: Number(latlng.lat.toFixed(8)),
            lng: Number(latlng.lng.toFixed(8)),
          };
          if (bldg.origin_gps) {
            bldg.footprint_local = bldg.footprint_gps.map((p) =>
              gpsToLocal(p, bldg.origin_gps, bldg.rotation_deg || 0)
            );
          } else {
            const frame = computeBuildingFrame(bldg.footprint_gps, bldg.rotation_deg);
            bldg.origin_gps = frame.origin_gps;
            bldg.footprint_local = frame.footprint_local;
          }
          this.cb.onDocMutated(true);
          if (this.cb.onFootprintAdjusted) {
            this.cb.onFootprintAdjusted(bldg, oldLocal);
          }
        });
      }
    }

    this._renderDraft();
  }

  showTestMarker(lat, lng, evalResult) {
    if (!this.map) return;
    if (this.testMarker) {
      this.map.removeLayer(this.testMarker);
      this.testMarker = null;
    }
    const color = !evalResult.in_bounds
      ? '#ef4444'
      : evalResult.near_oob_warning
      ? '#f59e0b'
      : '#10b981';

    this.testMarker = window.L.circleMarker([lat, lng], {
      radius: 8,
      color: '#ffffff',
      weight: 2.5,
      fillColor: color,
      fillOpacity: 1,
    }).addTo(this.map);

    const status = !evalResult.in_bounds
      ? 'OUT OF BOUNDS'
      : evalResult.near_oob_warning
      ? 'NEAR BOUNDARY'
      : 'IN BOUNDS';
    this.testMarker
      .bindTooltip(`${status} • ${evalResult.environment.toUpperCase()} AUDIO`, {
        permanent: true,
        direction: 'top',
        offset: [0, -8],
      })
      .openTooltip();
  }

  openBuildingMenu(bldg, atLatLng = null) {
    if (!this.map || !bldg) return;
    const anchor =
      atLatLng ||
      (bldg.origin_gps
        ? [bldg.origin_gps.lat, bldg.origin_gps.lng]
        : bldg.footprint_gps?.[0]
        ? [bldg.footprint_gps[0].lat, bldg.footprint_gps[0].lng]
        : null);
    if (!anchor) return;

    const areaSqM = gpsPolygonAreaSqM(bldg.footprint_gps || []);
    const wrap = document.createElement('div');
    wrap.className = 'bldg-menu';
    wrap.innerHTML = `
      <div class="bldg-menu-header">
        <div>
          <div class="bldg-menu-title">${String(bldg.name || 'Building').replace(/</g, '&lt;')}</div>
          <div class="bldg-menu-sub">${
            bldg.has_interior
              ? `${bldg.floors?.length || 1} floor(s) • ${formatArea(areaSqM, this.displayUnit)}`
              : `No interior plan • ${formatArea(areaSqM, this.displayUnit)}`
          }</div>
        </div>
      </div>
      <div class="bldg-menu-actions">
        <button type="button" class="btn btn-primary btn-sm btn-block" data-act="edit-floor">
          ${bldg.has_interior ? 'Edit Floor Plans →' : 'Create / Edit Floor Plans →'}
        </button>
        <div class="bldg-menu-row">
          <button type="button" class="btn btn-sm" style="flex:1" data-act="square-90">Square 90°</button>
          <button type="button" class="btn btn-sm" style="flex:1" data-act="toggle-exterior">
            ${bldg.has_interior ? 'Exterior Only' : 'Keep Exterior'}
          </button>
          <button type="button" class="btn btn-danger btn-sm" data-act="delete">Delete</button>
        </div>
      </div>
    `;

    wrap.querySelector('[data-act="edit-floor"]').addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.map.closePopup();
      this.cb.onOpenBuilding(bldg.id);
    });

    wrap.querySelector('[data-act="square-90"]').addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.map.closePopup();
      const oldLocal = (bldg.footprint_local || []).map((p) => ({ ...p }));
      const frame = computeBuildingFrame(bldg.footprint_gps);
      bldg.origin_gps = frame.origin_gps;
      bldg.rotation_deg = frame.rotation_deg;
      bldg.footprint_local = squareLocalPolygon90(frame.footprint_local);
      bldg.footprint_gps = localPolygonToGps(bldg.footprint_local, bldg.origin_gps, bldg.rotation_deg);
      this.cb.onDocMutated(true);
      this.cb.onToast(`Squared ${bldg.name} corners to 90°.`);
      if (this.cb.onFootprintAdjusted) {
        this.cb.onFootprintAdjusted(bldg, oldLocal);
      }
    });

    wrap.querySelector('[data-act="toggle-exterior"]').addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (bldg.has_interior) {
        bldg.has_interior = false;
        bldg.default_policy = 'exterior_only';
        this.cb.onDocMutated(true);
        this.cb.onToast(`${bldg.name} set to Exterior / Yard Only.`);
      }
      this.map.closePopup();
    });

    wrap.querySelector('[data-act="delete"]').addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.map.closePopup();
      if (this.currentDoc) {
        this.currentDoc.buildings = this.currentDoc.buildings.filter((b) => b.id !== bldg.id);
        this.cb.onSelect(null);
        this.cb.onDocMutated(true);
        this.cb.onToast(`Deleted ${bldg.name}.`);
      }
    });

    window.L.popup({ closeButton: true, autoPan: true, offset: [0, -4] })
      .setLatLng(anchor)
      .setContent(wrap)
      .openOn(this.map);
  }

  _renderVertexHandles(polygonGps, onDragEnd) {
    polygonGps.forEach((pt, idx) => {
      const icon = window.L.divIcon({
        className: 'vertex-handle',
        html: '<div style="width:10px;height:10px;border-radius:50%;background:#fff;border:2px solid #2563eb;box-shadow:0 0 4px rgba(0,0,0,0.8);"></div>',
        iconSize: [10, 10],
        iconAnchor: [5, 5],
      });
      const marker = window.L.marker([pt.lat, pt.lng], {
        draggable: true,
        icon,
        zIndexOffset: 900,
      }).addTo(this.vertexGroup);
      marker.on('dragend', () => onDragEnd(idx, marker.getLatLng()));
    });
  }

  _resolveDraftPoint(latlng, shiftKey = false) {
    const raw = { lat: Number(latlng.lat.toFixed(8)), lng: Number(latlng.lng.toFixed(8)) };
    const useOrtho =
      this.currentTool === 'lasso_building' ? this.orthoSnap !== shiftKey : shiftKey;
    if (useOrtho && this.draftPoints.length >= 2) {
      return snapOrthoLatLng(this.draftPoints, raw);
    }
    return raw;
  }

  _onMapClick(e) {
    if (!this.currentDoc) return;
    const { lat, lng } = e.latlng;

    if (this.currentTool === 'test_location') {
      this.cb.onTestLocation({ lat, lng });
      return;
    }

    if (!LASSO_TOOLS.has(this.currentTool)) {
      this.cb.onSelect(null);
      return;
    }

    // Close polygon if user clicks close to the first point
    if (this.draftPoints.length >= 3) {
      const firstPt = this.map.latLngToContainerPoint([
        this.draftPoints[0].lat,
        this.draftPoints[0].lng,
      ]);
      const clickPt = this.map.latLngToContainerPoint(e.latlng);
      if (firstPt.distanceTo(clickPt) < 16) {
        this.finishDraft();
        return;
      }
    }

    const pt = this._resolveDraftPoint(e.latlng, Boolean(e.originalEvent?.shiftKey));
    this.draftPoints.push(pt);
    this._renderDraft();
    this._updateFloatingBar();
  }

  _onMapDblClick(e) {
    if (LASSO_TOOLS.has(this.currentTool) && this.draftPoints.length >= 3) {
      window.L.DomEvent.stopPropagation(e);
      this.finishDraft();
    }
  }

  _onMouseMove(e) {
    this.hoverLatLng = this._resolveDraftPoint(e.latlng, Boolean(e.originalEvent?.shiftKey));
    this.cb.onCoordsHover(`${e.latlng.lat.toFixed(6)}, ${e.latlng.lng.toFixed(6)}`);
    if (LASSO_TOOLS.has(this.currentTool) && this.draftPoints.length > 0) {
      this._renderDraft();
    }
  }

  _syncGeoCenter() {
    if (!this.currentDoc || !this.currentDoc.geo || !this.map) return;
    const c = this.map.getCenter();
    this.currentDoc.geo.center = {
      lat: Number(c.lat.toFixed(7)),
      lng: Number(c.lng.toFixed(7)),
    };
    this.currentDoc.geo.default_zoom = this.map.getZoom();
  }

  _renderDraft() {
    if (!this.draftGroup) return;
    this.draftGroup.clearLayers();
    if (!LASSO_TOOLS.has(this.currentTool) || this.draftPoints.length === 0) return;

    const style = TOOL_STYLES[this.currentTool];
    const pts = this.draftPoints.map((p) => [p.lat, p.lng]);
    const previewPts = this.hoverLatLng
      ? [...pts, [this.hoverLatLng.lat, this.hoverLatLng.lng]]
      : pts;

    if (previewPts.length >= 3) {
      window.L.polygon(previewPts, {
        color: style.color,
        weight: 2,
        dashArray: '5 4',
        fillColor: style.fillColor,
        fillOpacity: 0.2,
        interactive: false,
      }).addTo(this.draftGroup);
    } else if (previewPts.length >= 2) {
      window.L.polyline(previewPts, {
        color: style.color,
        weight: 2.5,
        dashArray: '5 4',
        interactive: false,
      }).addTo(this.draftGroup);
    }

    this.draftPoints.forEach((p, idx) => {
      window.L.circleMarker([p.lat, p.lng], {
        radius: idx === 0 ? 6 : 4,
        color: '#fff',
        weight: 2,
        fillColor: idx === 0 ? '#10b981' : style.color,
        fillOpacity: 1,
        interactive: false,
      }).addTo(this.draftGroup);
    });
  }

  _updateFloatingBar() {
    if (!LASSO_TOOLS.has(this.currentTool)) {
      this.cb.onOverlayBar(null);
      return;
    }
    const style = TOOL_STYLES[this.currentTool];
    const count = this.draftPoints.length;
    let metrics = '';
    if (count >= 2) {
      const last = this.draftPoints[count - 1];
      const prev = this.draftPoints[count - 2];
      const loc = gpsToLocal(last, prev, 0);
      const segLen = Math.hypot(loc.x_m, loc.y_m);
      metrics = ` • Last edge: ${formatLength(segLen, this.displayUnit)}`;
    }
    if (count >= 3) {
      metrics += ` • Area: ${formatArea(gpsPolygonAreaSqM(this.draftPoints), this.displayUnit)}`;
    }

    this.cb.onOverlayBar({
      html: `
        <span><strong>${style.label}</strong> (${count} pts${metrics})</span>
        <button id="btnUndoPoint" class="btn btn-sm" ${count === 0 ? 'disabled' : ''}>Undo Pt</button>
        <button id="btnFinishLasso" class="btn btn-primary btn-sm" ${count < 3 ? 'disabled' : ''}>Finish</button>
        <button id="btnCancelLasso" class="btn btn-sm">Cancel</button>
      `,
      bind: (el) => {
        el.querySelector('#btnUndoPoint')?.addEventListener('click', () => this.undoLastDraftPoint());
        el.querySelector('#btnFinishLasso')?.addEventListener('click', () => this.finishDraft());
        el.querySelector('#btnCancelLasso')?.addEventListener('click', () => this.cancelDraft());
      },
    });
  }

  undoLastDraftPoint() {
    if (this.draftPoints.length > 0) {
      this.draftPoints.pop();
      this._renderDraft();
      this._updateFloatingBar();
    }
  }

  cancelDraft() {
    this.draftPoints = [];
    this._renderDraft();
    this._updateFloatingBar();
  }

  finishDraft() {
    if (this.draftPoints.length < 3 || !this.currentDoc) return;
    const pts = this.draftPoints.map((p) => ({ ...p }));
    const tool = this.currentTool;
    this.draftPoints = [];
    this._renderDraft();

    if (tool === 'lasso_building') {
      const idx = this.currentDoc.buildings.length + 1;
      const frame = computeBuildingFrame(pts);
      const bldg = {
        id: uid('bldg'),
        name: `Building ${idx}`,
        footprint_gps: pts,
        footprint_local: frame.footprint_local,
        origin_gps: frame.origin_gps,
        rotation_deg: frame.rotation_deg,
        has_interior: false,
        default_policy: 'exterior_only',
        color: '#f59e0b',
        notes: '',
        floors: [],
      };
      this.currentDoc.buildings.push(bldg);
      this.cb.onSelect({ type: 'building', id: bldg.id });
      this.cb.onDocMutated(true);
      this.cb.onToolReset();
      this.openBuildingMenu(bldg);
      return;
    }

    if (tool === 'lasso_preset_boundary') {
      const preset = this._getActivePreset(this.currentDoc);
      if (preset) {
        preset.boundary_polygon_gps = pts;
        this.cb.onDocMutated(true);
        this.cb.onToolReset();
        this.cb.onToast(`Updated play boundary for preset "${preset.name}".`);
      }
      return;
    }

    if (tool === 'lasso_oob') {
      const preset = this._getActivePreset(this.currentDoc);
      const zone = {
        id: uid('gzone'),
        zone_id: slugifyZoneId(`oob_${Date.now().toString().slice(-4)}`),
        name: `Out-of-Bounds Area`,
        zone_kind: 'out_of_bounds',
        environment: 'outdoor',
        audio_profile: 'outdoor_open',
        polygon_gps: pts,
        polygon_local: [],
        building_id: null,
        floor_id: null,
        color: '#ef4444',
        alert_message: 'Out of bounds! Return to the playable area.',
        notes: '',
      };
      if (preset) {
        zone.name = `${preset.name} OOB #${preset.dynamic_oob_zones.length + 1}`;
        preset.dynamic_oob_zones.push(zone);
        this.cb.onSelect({ type: 'preset_oob', id: zone.id });
        this.cb.onToast(`Added dynamic OOB zone to preset "${preset.name}".`);
      } else {
        this.currentDoc.zones.push(zone);
        this.cb.onSelect({ type: 'zone', id: zone.id });
        this.cb.onToast('Added global Out-of-Bounds zone.');
      }
      this.cb.onDocMutated(true);
      this.cb.onToolReset();
      return;
    }

    const isPlayable = tool === 'lasso_playable';
    const zone = {
      id: uid('gzone'),
      zone_id: slugifyZoneId(isPlayable ? `playable_${this.currentDoc.zones.length + 1}` : `audio_zone_${this.currentDoc.zones.length + 1}`),
      name: isPlayable ? 'Playable Outdoor Area' : 'Outdoor / Indoor Audio Zone',
      zone_kind: isPlayable ? 'playable_area' : 'outdoor_zone',
      environment: 'outdoor',
      audio_profile: 'outdoor_open',
      polygon_gps: pts,
      polygon_local: [],
      building_id: null,
      floor_id: null,
      color: isPlayable ? '#22c55e' : '#a78bfa',
      alert_message: 'Out of bounds! Return to the playable area.',
      notes: '',
    };
    this.currentDoc.zones.push(zone);
    this.cb.onSelect({ type: 'zone', id: zone.id });
    this.cb.onDocMutated(true);
    this.cb.onToolReset();
    this.cb.onToast(`Added ${zone.name}.`);
  }

  _getActivePreset(doc) {
    if (!doc || !doc.active_preset_id || !doc.presets || doc.presets.length === 0) return null;
    return doc.presets.find((p) => p.id === doc.active_preset_id) || null;
  }
}
