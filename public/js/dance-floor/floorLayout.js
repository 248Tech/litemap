export function tileAt(pattern, col, row, primary, secondary) {
  if (pattern !== 'checkerboard' && pattern !== 'reverse') return primary;
  const origin = (col + row) % 2 === 0;
  const primaryOnOrigin = pattern === 'checkerboard';
  return origin === primaryOnOrigin ? primary : secondary;
}

function optionalFeet(value) {
  if (value == null || String(value).trim() === '') return null;
  const feet = Number(String(value).trim());
  return Number.isFinite(feet) && feet > 0 ? feet : null;
}

export function layoutFloor(floor, product, clearWidth, clearLength) {
  const cols = Math.round(floor.width / product.panelWidth);
  const rows = Math.round(floor.length / product.panelLength);
  const widthBound = optionalFeet(clearWidth);
  const lengthBound = optionalFeet(clearLength);
  const showRoom = widthBound != null && lengthBound != null;
  const sceneW = showRoom ? Math.max(widthBound, floor.installedWidth) : floor.installedWidth;
  const sceneL = showRoom ? Math.max(lengthBound, floor.installedLength) : floor.installedLength;
  return {
    cols,
    rows,
    showRoom,
    sceneW,
    sceneL,
    originX: (sceneW - floor.installedWidth) / 2,
    originY: (sceneL - floor.installedLength) / 2,
    insetX: (floor.installedWidth - floor.width) / 2,
    insetY: (floor.installedLength - floor.length) / 2,
    cellW: floor.width / cols,
    cellH: floor.length / rows,
  };
}
