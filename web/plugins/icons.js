const PATHS = {
  puzzle: 'M3 3h7v7H3z M3 14h7v7H3z M14 14h7v7h-7z M17 2l5 5-5 5-5-5z',
  sparkles: 'm12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4z M20 2v4 M18 4h4',
  chart: 'M4 3v17h17 M8 15v-4 M13 15V6 M18 15v-7',
  list: 'M8 5h13 M8 12h13 M8 19h13 M3 5h.01 M3 12h.01 M3 19h.01',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z',
  close: 'm6 6 12 12 M6 18 18 6',
  shield: 'M12 3 3 7v5c0 5 9 9 9 9s9-4 9-9V7z m-4 9 3 3 5-6',
  file: 'M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h6',
  plus: 'M12 4v16 M4 12h16',
  refresh: 'M20 7v5h-5 M4 17v-5h5 M6 7a7 7 0 0 1 12-1l2 3 M4 15l2 3a7 7 0 0 0 12-1',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  search: 'M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  upload: 'M12 16V3 M7 8l5-5 5 5 M4 15v6h16v-6',
  send: 'M12 19V5 M6 11l6-6 6 6',
  stop: 'M6 6h12v12H6z',
  chevron: 'm7 10 5 5 5-5',
};
export { CONTRIBUTION_ICONS } from '../../packages/plugin-sdk/manifest.js';
export function icon(name = 'puzzle', size = 20) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
  const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('d', PATHS[name] || PATHS.puzzle); svg.append(path); return svg;
}
