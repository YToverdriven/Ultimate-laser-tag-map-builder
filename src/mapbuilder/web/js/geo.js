/* Client-side spatial math mirroring src/mapbuilder/geometry.py */

export const METERS_PER_DEG_LAT = 111320.0;

export function metersPerDegLng(lat) {
  return Math.max(1e-6, METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));
}

export function gpsToLocal(point, origin, rotationDeg = 0) {
  const eastM = (point.lng - origin.lng) * metersPerDegLng(origin.lat);
  const northM = (point.lat - origin.lat) * METERS_PER_DEG_LAT;
  const rad = (rotationDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  return {
    x_m: Number((eastM * cosA + northM * sinA).toFixed(4)),
    y_m: Number((-eastM * sinA + northM * cosA).toFixed(4)),
  };
}

export function localToGps(point, origin, rotationDeg = 0) {
  const rad = (rotationDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const eastM = point.x_m * cosA - point.y_m * sinA;
  const northM = point.x_m * sinA + point.y_m * cosA;
  return {
    lat: Number((origin.lat + northM / METERS_PER_DEG_LAT).toFixed(8)),
    lng: Number((origin.lng + eastM / metersPerDegLng(origin.lat)).toFixed(8)),
  };
}

export function computeBuildingFrame(footprintGps, rotationOverrideDeg = null) {
  if (!footprintGps || footprintGps.length === 0) {
    return { origin_gps: { lat: 0, lng: 0 }, rotation_deg: 0, footprint_local: [] };
  }
  const avgLat = footprintGps.reduce((s, p) => s + p.lat, 0) / footprintGps.length;
  const avgLng = footprintGps.reduce((s, p) => s + p.lng, 0) / footprintGps.length;
  const origin_gps = { lat: Number(avgLat.toFixed(8)), lng: Number(avgLng.toFixed(8)) };

  let rotation_deg = 0;
  if (rotationOverrideDeg !== null && Number.isFinite(rotationOverrideDeg)) {
    rotation_deg = rotationOverrideDeg;
  } else {
    const unrot = footprintGps.map((p) => gpsToLocal(p, origin_gps, 0));
    let bestLen = -1;
    let bestAngle = 0;
    for (let i = 0; i < unrot.length; i++) {
      const a = unrot[i];
      const b = unrot[(i + 1) % unrot.length];
      const dx = b.x_m - a.x_m;
      const dy = b.y_m - a.y_m;
      const len = Math.hypot(dx, dy);
      if (len > bestLen) {
        bestLen = len;
        bestAngle = (Math.atan2(dy, dx) * 180) / Math.PI;
      }
    }
    while (bestAngle >= 90) bestAngle -= 180;
    while (bestAngle < -90) bestAngle += 180;
    rotation_deg = Number(bestAngle.toFixed(2));
  }

  const footprint_local = footprintGps.map((p) => gpsToLocal(p, origin_gps, rotation_deg));
  return { origin_gps, rotation_deg, footprint_local };
}

export function distance2D(a, b) {
  return Math.hypot(b.x_m - a.x_m, b.y_m - a.y_m);
}

export function polygonArea2D(pts) {
  if (!pts || pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x_m * b.y_m - b.x_m * a.y_m;
  }
  return Math.abs(sum) * 0.5;
}

export function polygonCentroid2D(pts) {
  if (!pts || pts.length === 0) return { x_m: 0, y_m: 0 };
  const x = pts.reduce((s, p) => s + p.x_m, 0) / pts.length;
  const y = pts.reduce((s, p) => s + p.y_m, 0) / pts.length;
  return { x_m: x, y_m: y };
}

export function pointInPolygon2D(x, y, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x_m;
    const yi = poly[i].y_m;
    const xj = poly[j].x_m;
    const yj = poly[j].y_m;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function projectPointOnSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return { t: 0, x_m: ax, y_m: ay, dist: Math.hypot(px - ax, py - ay) };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const x_m = ax + t * dx;
  const y_m = ay + t * dy;
  return { t, x_m, y_m, dist: Math.hypot(px - x_m, py - y_m) };
}

export function gpsPolygonAreaSqM(polygonGps) {
  if (!polygonGps || polygonGps.length < 3) return 0;
  const origin = polygonGps[0];
  const local = polygonGps.map((p) => gpsToLocal(p, origin, 0));
  return polygonArea2D(local);
}

/**
 * Snap a cursor LatLng to 90-degree orthogonal angles relative to the first edge
 * of a GPS polygon being drawn (draftPoints[0] -> draftPoints[1]).
 */
export function snapOrthoLatLng(draftPoints, rawLatLng) {
  if (!draftPoints || draftPoints.length < 2) return rawLatLng;
  const p0 = draftPoints[0];
  const p1 = draftPoints[1];
  const v1 = gpsToLocal(p1, p0, 0);
  if (Math.hypot(v1.x_m, v1.y_m) < 0.05) return rawLatLng;
  const baseAngleDeg = (Math.atan2(v1.y_m, v1.x_m) * 180) / Math.PI;

  const lastPt = draftPoints[draftPoints.length - 1];
  const lastLoc = gpsToLocal(lastPt, p0, baseAngleDeg);
  const rawLoc = gpsToLocal(rawLatLng, p0, baseAngleDeg);

  const dx = rawLoc.x_m - lastLoc.x_m;
  const dy = rawLoc.y_m - lastLoc.y_m;

  let snapped;
  if (Math.abs(dx) >= Math.abs(dy)) {
    // Horizontal along building axis
    let sx = rawLoc.x_m;
    // Smart-align with start vertex X for crisp 90-degree closing corner
    if (draftPoints.length >= 3 && Math.abs(sx) < 1.2) sx = 0;
    snapped = { x_m: sx, y_m: lastLoc.y_m };
  } else {
    // Perpendicular to building axis
    let sy = rawLoc.y_m;
    if (draftPoints.length >= 3 && Math.abs(sy) < 1.2) sy = 0;
    snapped = { x_m: lastLoc.x_m, y_m: sy };
  }

  return localToGps(snapped, p0, baseAngleDeg);
}

/**
 * Square a slightly off-angle building footprint (rectangles, L-shapes, stepped outlines)
 * into clean 90-degree corners in local aligned metric space.
 */
export function squareLocalPolygon90(localPts) {
  const n = localPts?.length || 0;
  if (n < 3) return localPts || [];

  // Copy working points
  const pts = localPts.map((p) => ({ x_m: p.x_m, y_m: p.y_m }));
  const dirs = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    dirs.push(Math.abs(b.x_m - a.x_m) >= Math.abs(b.y_m - a.y_m) ? 'H' : 'V');
  }

  // Average coordinate along each H or V edge (2 passes cleanly converges stepped L-shapes)
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      if (dirs[i] === 'H') {
        const avgY = (pts[i].y_m + pts[next].y_m) / 2;
        pts[i].y_m = avgY;
        pts[next].y_m = avgY;
      } else {
        const avgX = (pts[i].x_m + pts[next].x_m) / 2;
        pts[i].x_m = avgX;
        pts[next].x_m = avgX;
      }
    }
  }

  return pts.map((p) => ({
    x_m: Number(p.x_m.toFixed(4)),
    y_m: Number(p.y_m.toFixed(4)),
  }));
}

/**
 * Convert a building's local footprint back to GPS coordinates.
 */
export function localPolygonToGps(localPts, originGps, rotationDeg) {
  if (!originGps) return [];
  return localPts.map((p) => localToGps(p, originGps, rotationDeg));
}
