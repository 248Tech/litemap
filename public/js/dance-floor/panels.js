// Calculator and layout modules from 248Tech/dance-floor-sizer at 4b96f04.
import { tileAt } from './floorLayout.js';

export const FLOOR = 'modular-dance-floor';
export const rampFeet = settings => settings?.edging === 'silver' ? 0.5 : 0;
export const rampMeters = settings => rampFeet(settings) * 0.3048;
export const finishes = { black: '#1c1c1c', white: '#f4f1ea', cherry: '#7a3032', birch: '#e6d3b0' };
export const patterns = ['checkerboard', 'reverse', 'solid'];
export const defaults = {
  guestCount: '100', crowdPreset: 'typical', customPercent: '', spacePerDancer: '5',
  dancersOverride: '', clearWidth: '', clearLength: '',
  tile: 'black', tileB: 'white', pattern: 'checkerboard', edging: 'none',
};

// Keep the original sizing inputs separate from the editable panel dimensions.
export function floorSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = input[key] ?? fallback;
    if (typeof value !== 'string' || value.length > 32) return null;
    out[key] = value;
  }
  if (!Object.hasOwn(finishes, out.tile) || !Object.hasOwn(finishes, out.tileB)
      || !['none', 'silver'].includes(out.edging) || !patterns.includes(out.pattern) || !['typical', 'danceHeavy', 'custom'].includes(out.crowdPreset)) return null;
  return out;
}

export function panelColor({ pattern, tile, tileB } = defaults, col, row) {
  return finishes[tileAt(pattern, col, row, tile, tileB)];
}

// Each sloping strip meets its neighbours along a 45-degree mitre.
export function rampSides(w, l, inset) {
  const ring = d => [[d, d], [w - d, d], [w - d, l - d], [d, l - d]];
  const outer = ring(0), inner = ring(inset);
  return outer.map((point, i) => [point, outer[(i + 1) % 4], inner[(i + 1) % 4], inner[i]]);
}

export function paintFloor(g, x, y, w, l, cols, rows, settings, inset) {
  g.save();
  g.translate(x, y);
  if (inset) {
    for (const [a, b, c, d] of rampSides(w, l, inset)) {
      const gradient = g.createLinearGradient(a[0], a[1], a[0] === b[0] ? d[0] : a[0], a[1] === b[1] ? d[1] : a[1]);
      gradient.addColorStop(0, '#818b97');
      gradient.addColorStop(0.15, '#dce1e6');
      gradient.addColorStop(0.72, '#adb7c1');
      gradient.addColorStop(0.95, '#f5f7fa');
      gradient.addColorStop(1, '#89939f');
      g.fillStyle = gradient;
      g.beginPath();
      g.moveTo(...a);
      for (const p of [b, c, d]) g.lineTo(...p);
      g.closePath();
      g.fill();
      g.lineWidth = inset * 0.035;
      g.strokeStyle = '#56616d';
      g.stroke();
    }
  }
  paintPanels(g, inset, inset, w - 2 * inset, l - 2 * inset, cols, rows, settings);
  g.restore();
}

// Repeat a two-panel motif so even very large layouts take constant drawing work.
function paintPanels(g, x, y, width, length, cols, rows, settings) {
  const motif = document.createElement('canvas');
  motif.width = motif.height = 128;
  const ctx = motif.getContext('2d');
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
    ctx.fillStyle = panelColor(settings, i, j);
    ctx.fillRect(i * 64, j * 64, 64, 64);
    ctx.strokeStyle = settings?.tile === 'black' && settings.pattern === 'solid' ? '#444' : '#0003';
    ctx.strokeRect(i * 64 + 0.5, j * 64 + 0.5, 63, 63);
  }
  g.save();
  g.translate(x, y);
  g.scale(width / (64 * cols), length / (64 * rows));
  g.fillStyle = g.createPattern(motif, 'repeat');
  g.fillRect(0, 0, cols * 64, rows * 64);
  g.restore();
}
