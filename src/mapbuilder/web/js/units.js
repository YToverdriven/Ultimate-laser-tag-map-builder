/* Units conversion & measurement formatting (ft/in default, meters toggle) */

export const METERS_PER_FOOT = 0.3048;
export const FEET_PER_METER = 1 / METERS_PER_FOOT;

export function metersToFeet(m) {
  return m * FEET_PER_METER;
}

export function feetToMeters(ft) {
  return ft * METERS_PER_FOOT;
}

/**
 * Format a metric distance according to displayUnit ('ft' -> feet & inches, 'm' -> meters).
 */
export function formatLength(meters, unit = 'ft') {
  if (!Number.isFinite(meters)) return '—';
  if (unit === 'm') {
    return `${meters.toFixed(2)} m`;
  }
  const totalInches = Math.round(meters * FEET_PER_METER * 12);
  const sign = totalInches < 0 ? '-' : '';
  const absIn = Math.abs(totalInches);
  const feet = Math.floor(absIn / 12);
  const inches = absIn % 12;
  if (inches === 0) return `${sign}${feet}'`;
  return `${sign}${feet}' ${inches}"`;
}

/**
 * Format compact measurement for grid/axis labels.
 */
export function formatShortLength(meters, unit = 'ft') {
  if (!Number.isFinite(meters)) return '';
  if (unit === 'm') {
    return `${Number(meters.toFixed(1))}m`;
  }
  const ft = meters * FEET_PER_METER;
  return `${Number(ft.toFixed(1))}'`;
}

/**
 * Format polygon area in sq ft or sq m.
 */
export function formatArea(sqMeters, unit = 'ft') {
  if (!Number.isFinite(sqMeters)) return '—';
  if (unit === 'm') {
    return `${sqMeters.toFixed(1)} m²`;
  }
  const sqFt = sqMeters * FEET_PER_METER * FEET_PER_METER;
  return `${Math.round(sqFt).toLocaleString()} sq ft`;
}

/**
 * Parse human-typed measurements into meters.
 * Supports: 12' 6", 12'6, 12.5 ft, 12.5', 36 in, 36", 4.2 m, or bare number (uses current unit).
 */
export function parseLengthToMeters(text, defaultUnit = 'ft') {
  if (typeof text === 'number' && Number.isFinite(text)) {
    return defaultUnit === 'm' ? text : feetToMeters(text);
  }
  const raw = String(text || '').trim().toLowerCase();
  if (!raw) return null;

  // Pattern: 12' 6" or 12'6" or 12' 6
  const ftInMatch = raw.match(/^(-?\d+(?:\.\d+)?)\s*(?:'|ft|feet)\s*(\d+(?:\.\d+)?)?\s*(?:"|in|inch|inches)?$/);
  if (ftInMatch) {
    const ft = parseFloat(ftInMatch[1]);
    const inches = ftInMatch[2] ? parseFloat(ftInMatch[2]) : 0;
    const sign = ft < 0 ? -1 : 1;
    return feetToMeters(sign * (Math.abs(ft) + inches / 12));
  }

  // Pattern: inches only (e.g. 36" or 36 in)
  const inMatch = raw.match(/^(-?\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)$/);
  if (inMatch) {
    return feetToMeters(parseFloat(inMatch[1]) / 12);
  }

  // Pattern: meters (e.g. 4.5 m or 4.5m)
  const mMatch = raw.match(/^(-?\d+(?:\.\d+)?)\s*(?:m|meter|meters)$/);
  if (mMatch) {
    return parseFloat(mMatch[1]);
  }

  // Pattern: cm
  const cmMatch = raw.match(/^(-?\d+(?:\.\d+)?)\s*cm$/);
  if (cmMatch) {
    return parseFloat(cmMatch[1]) / 100;
  }

  // Bare number -> interpret in defaultUnit
  const num = Number(raw);
  if (Number.isFinite(num)) {
    return defaultUnit === 'm' ? num : feetToMeters(num);
  }
  return null;
}

export function slugifyZoneId(name) {
  const slug = String(name || 'zone')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'zone';
}

export function uid(prefix) {
  return `${prefix}_${Math.random().toString(16).slice(2, 10)}`;
}
