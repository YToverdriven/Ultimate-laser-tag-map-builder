/* Crisp inline SVG icons for toolbar controls & panels */

const BASE = 'width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

export const ICONS = {
  select: `<svg ${BASE}><path d="M5 3l14 9-7 2-3 7z"/></svg>`,
  building: `<svg ${BASE}><path d="M3 10l9-7 9 7v11H3z"/><path d="M9 21v-6h6v6"/></svg>`,
  outdoor: `<svg ${BASE}><polygon points="4 6 12 3 20 8 18 19 6 20"/><circle cx="12" cy="11" r="2.5"/></svg>`,
  audioZone: `<svg ${BASE}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a9.5 9.5 0 0 1 0 14"/></svg>`,
  oob: `<svg ${BASE}><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg>`,
  boundary: `<svg ${BASE}><rect x="3" y="3" width="18" height="18" rx="2" stroke-dasharray="4 3"/></svg>`,
  testPin: `<svg ${BASE}><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/></svg>`,
  imageUpload: `<svg ${BASE}><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-4 4-2-2-5 5"/></svg>`,
  wall: `<svg ${BASE}><line x1="4" y1="20" x2="20" y2="4" stroke-width="2.6"/><circle cx="4" cy="20" r="2.2" fill="currentColor"/><circle cx="20" cy="4" r="2.2" fill="currentColor"/></svg>`,
  room: `<svg ${BASE}><polygon points="4 5 19 5 20 19 4 17"/><path d="M9 11h6"/></svg>`,
  door: `<svg ${BASE}><path d="M5 20V4h10v16"/><path d="M15 20a7 7 0 0 0 6-6h-6"/><circle cx="12" cy="12" r="1" fill="currentColor"/></svg>`,
  stairs: `<svg ${BASE}><path d="M4 20h4v-4h4v-4h4V8h4V4"/><path d="M4 12l6-6"/><polyline points="6 6 10 6 10 10"/></svg>`,
  ruler: `<svg ${BASE}><path d="M3 17L17 3l4 4L7 21z"/><line x1="7" y1="13" x2="9" y2="15"/><line x1="10" y1="10" x2="12" y2="12"/><line x1="13" y1="7" x2="15" y2="9"/></svg>`,
  lidar: `<svg ${BASE}><path d="M12 3v4"/><path d="M5.6 5.6l2.8 2.8"/><path d="M18.4 5.6l-2.8 2.8"/><rect x="7" y="10" width="10" height="11" rx="2"/><circle cx="12" cy="15.5" r="2"/></svg>`,
  undo: `<svg ${BASE}><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>`,
  redo: `<svg ${BASE}><polyline points="15 14 20 9 15 4"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/></svg>`,
  save: `<svg ${BASE}><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>`,
  exportIcon: `<svg ${BASE}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  importIcon: `<svg ${BASE}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
  layers: `<svg ${BASE}><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/></svg>`,
  presets: `<svg ${BASE}><line x1="4" y1="6" x2="20" y2="6"/><circle cx="9" cy="6" r="2" fill="currentColor"/><line x1="4" y1="12" x2="20" y2="12"/><circle cx="15" cy="12" r="2" fill="currentColor"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="11" cy="18" r="2" fill="currentColor"/></svg>`,
  globe: `<svg ${BASE}><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8"/><path d="M3.6 15h16.8"/><path d="M12 3a13 13 0 0 1 0 18"/><path d="M12 3a13 13 0 0 0 0 18"/></svg>`,
  floorplan: `<svg ${BASE}><rect x="3" y="3" width="18" height="18" rx="1"/><line x1="3" y1="11" x2="14" y2="11"/><line x1="14" y1="3" x2="14" y2="15"/><line x1="14" y1="15" x2="21" y2="15"/></svg>`,
  plus: `<svg ${BASE}><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  trash: `<svg ${BASE}><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>`,
  search: `<svg ${BASE}><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  fit: `<svg ${BASE}><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
  onion: `<svg ${BASE}><rect x="3" y="7" width="12" height="12" rx="1" opacity="0.45"/><rect x="9" y="3" width="12" height="12" rx="1"/></svg>`,
};
