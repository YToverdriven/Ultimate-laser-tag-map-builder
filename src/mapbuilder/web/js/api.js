/* API client for FastAPI Map Builder backend */

async function request(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = body.detail || JSON.stringify(body);
    } catch {
      // ignore
    }
    throw new Error(`${res.status}: ${detail}`);
  }
  return res.json();
}

export const api = {
  listMaps: () => request('/api/maps'),
  getMap: (id) => request(`/api/maps/${encodeURIComponent(id)}`),
  createMap: (payload) =>
    request('/api/maps', { method: 'POST', body: JSON.stringify(payload) }),
  saveMap: (id, doc) =>
    request(`/api/maps/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(doc),
    }),
  deleteMap: (id) =>
    request(`/api/maps/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  importMap: (payload) =>
    request('/api/maps/import', { method: 'POST', body: JSON.stringify(payload) }),
  evaluateLocation: (id, query) =>
    request(`/api/maps/${encodeURIComponent(id)}/evaluate-location`, {
      method: 'POST',
      body: JSON.stringify(query),
    }),
  importLidar: (mapId, buildingId, floorId, payload) =>
    request(
      `/api/maps/${encodeURIComponent(mapId)}/buildings/${encodeURIComponent(
        buildingId
      )}/floors/${encodeURIComponent(floorId)}/import-lidar`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  geocode: (q) => request(`/api/geocode?q=${encodeURIComponent(q)}`),
  exportMasterUrl: (id) => `/api/maps/${encodeURIComponent(id)}/export-master`,
};
