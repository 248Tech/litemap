export const DANCE_FLOOR_PRODUCT = {
  panelWidth: 4,
  panelLength: 4,
  edgingWidth: 0,
  crowdPresets: { typical: 40, danceHeavy: 50 },
  defaultSpacePerDancer: 5,
  preferredAspect: 4 / 3,
};

// A million panels is far beyond any real event while keeping the grid search (roughly
// sqrt(panels) short-side candidates) well inside one interactive frame.
const MAX_SIZED_PANELS = 1000000n;

const ZERO = { units: 0n, places: 0 };

function isBlank(value) {
  return value == null || (typeof value === 'string' && value.trim() === '');
}

function readDecimal(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) return null;
  const [, sign, whole, fraction = '', exponent = '0'] = match;
  if (!whole && !fraction) return null;
  const number = Number(text);
  if (!Number.isFinite(number)) return null;

  // Keep the input digits for exact ceil and floor boundaries, including scientific notation.
  const units = BigInt(`${sign}${whole}${fraction}`);
  if (units === 0n) return { units, places: 0, number };
  if (number === 0) return null;
  const places = fraction.length - Number(exponent);
  return places >= 0 ? { units, places, number }
    : { units: units * decimalScale(-places), places: 0, number };
}

function decimalScale(places) {
  return 10n ** BigInt(places);
}

function decimalToNumber(units, places) {
  return Number(`${units}e${-places}`);
}

function readPositiveInteger(value) {
  const decimal = readDecimal(value);
  if (!decimal || decimal.units <= 0n) return null;
  const scale = decimalScale(decimal.places);
  return decimal.units % scale === 0n ? decimal.units / scale : null;
}

function ceilDivide(numerator, denominator) {
  return (numerator + denominator - 1n) / denominator;
}

function readBound(value, field, errors) {
  if (isBlank(value)) return Infinity;
  const feet = readDecimal(value);
  if (feet && feet.units >= 0n) return feet;
  errors[field] = 'Enter a non-negative distance in feet.';
  return Infinity;
}

// Convert a length to integer units at a shared scale so fit tests stay exact.
function atScale(value, scale) {
  return value.units * decimalScale(scale - value.places);
}

function boundUnits(bound, scale) {
  return bound === Infinity ? null : atScale(bound, scale);
}

function fitsWithin(sideUnits, boundUnitsAtScale) {
  return boundUnitsAtScale === null || sideUnits <= boundUnitsAtScale;
}

function panelsThatFit(bound, panelSide, edging) {
  if (bound === null) return Infinity;
  if (bound < panelSide + edging) return 0;
  return Number((bound - edging) / panelSide);
}

function panelAxes(shortPanelUnits, longPanelUnits, shortBound, longBound, geometry) {
  const { scale, edgingUnits } = geometry;
  const longLimit = panelsThatFit(longBound, longPanelUnits, edgingUnits);
  const shortLimit = panelsThatFit(shortBound, shortPanelUnits, edgingUnits);
  // Long panels reaching from the short bound leave at most this much short-side room.
  const longReach = Number.isFinite(longLimit) ? BigInt(longLimit) * longPanelUnits : null;
  return {
    shortPanel: decimalToNumber(shortPanelUnits, scale),
    longPanel: decimalToNumber(longPanelUnits, scale),
    shortPanelUnits,
    longPanelUnits,
    shortLimit,
    longLimit,
    maxShort: Math.min(shortLimit, panelsThatFit(longReach, shortPanelUnits, 0n)),
    scale,
    edgingUnits,
  };
}

function makeGrid(axes, shortCount, longCount) {
  const sideA = BigInt(shortCount) * axes.shortPanelUnits;
  const sideB = BigInt(longCount) * axes.longPanelUnits;
  return {
    axes, shortCount, longCount,
    shortUnits: sideA < sideB ? sideA : sideB,
    longUnits: sideA < sideB ? sideB : sideA,
    shortSide: decimalToNumber(sideA < sideB ? sideA : sideB, axes.scale),
    longSide: decimalToNumber(sideA < sideB ? sideB : sideA, axes.scale),
    panels: shortCount * longCount,
  };
}

function shortestGrid(axes, shortCount, requiredPanels) {
  if (shortCount < 1 || shortCount > axes.maxShort) return null;
  const shortUnits = BigInt(shortCount) * axes.shortPanelUnits;
  // Keep at least one long panel from the short side so the floor never reports a thin edge;
  // compared in the same scaled integers as the fit tests.
  const longCountAtSquare = Number(shortUnits / axes.longPanelUnits);
  const squareReach = BigInt(longCountAtSquare) * axes.longPanelUnits;
  const minimumLongCount = squareReach < shortUnits ? longCountAtSquare + 1 : longCountAtSquare;
  const longCount = Math.max(Math.ceil(requiredPanels / shortCount), minimumLongCount);
  return longCount <= axes.longLimit ? makeGrid(axes, shortCount, longCount) : null;
}

function aspect(grid) {
  return grid.longSide / grid.shortSide;
}

function findGrid(availableAxes, requiredPanels, preferredAspect = Infinity) {
  let best = null;
  for (const axes of availableAxes) {
    const panelRatio = axes.longPanel / axes.shortPanel;
    const firstShort = Math.max(1, Math.ceil(requiredPanels / axes.longLimit),
      Math.floor(Math.sqrt(requiredPanels * panelRatio / preferredAspect)));
    const nearSquare = Math.ceil(Math.sqrt(requiredPanels * panelRatio));
    // Past the near-square point, the minimum long count only grows. Allow enough
    // room for rounding up by one panel to come within the preferred aspect.
    const roundingLimit = panelRatio === 1 ? nearSquare : Math.ceil(panelRatio / (preferredAspect - 1));
    const lastShort = Math.min(axes.maxShort, Math.max(nearSquare, roundingLimit));

    for (let shortCount = lastShort; shortCount >= firstShort; shortCount--) {
      const grid = shortestGrid(axes, shortCount, requiredPanels);
      if (!grid || grid.longSide > grid.shortSide * preferredAspect) continue;
      if (!best || grid.panels < best.panels || (grid.panels === best.panels && aspect(grid) < aspect(best))) {
        best = grid;
      }
      // At equal area, the largest short side in this panel orientation is closest to square.
      if (grid.panels === requiredPanels) break;
    }
  }
  return best;
}

function panelCount(grid) {
  return BigInt(grid.shortCount) * BigInt(grid.longCount);
}

function displayGrid(grid, widthBound, lengthBound, panelAreaUnits, panelAreaPlaces) {
  const { shortSide, longSide, panels, shortUnits, longUnits, axes } = grid;
  const { scale, edgingUnits } = axes;
  // Compare the installed footprint against the bounds in the same scaled integers.
  const shortFirst = fitsWithin(shortUnits + edgingUnits, widthBound)
    && fitsWithin(longUnits + edgingUnits, lengthBound);
  const shortInstalled = decimalToNumber(shortUnits + edgingUnits, scale);
  const longInstalled = decimalToNumber(longUnits + edgingUnits, scale);
  return {
    width: shortFirst ? shortSide : longSide,
    length: shortFirst ? longSide : shortSide,
    shortSide,
    longSide,
    panels,
    panelArea: decimalToNumber(panelCount(grid) * panelAreaUnits, panelAreaPlaces),
    installedWidth: shortFirst ? shortInstalled : longInstalled,
    installedLength: shortFirst ? longInstalled : shortInstalled,
  };
}

function findAlternate(grid, requiredPanels) {
  return shortestGrid(grid.axes, grid.shortCount - 1, requiredPanels);
}

export function sizeDanceFloor(input, product = DANCE_FLOOR_PRODUCT) {
  const errors = {};
  const guests = readPositiveInteger(input.guestCount);
  const guestCount = guests === null ? null : Number(guests);
  if (guestCount === null) errors.guestCount = 'Enter a positive whole number of guests.';

  const space = readDecimal(input.spacePerDancer === undefined ? product.defaultSpacePerDancer : input.spacePerDancer);
  const spacePerDancer = space && space.units > 0n ? space.number : null;
  if (spacePerDancer === null) errors.spacePerDancer = 'Enter a positive area per dancer.';

  let dancersOverride = null;
  let dancerCount = null;
  if (!isBlank(input.dancersOverride)) {
    const override = readPositiveInteger(input.dancersOverride);
    if (override === null || (guests !== null && override > guests)) {
      errors.dancersOverride = 'Enter a whole number of dancers from 1 to the guest count.';
    } else if (guests !== null) {
      dancersOverride = Number(override);
      dancerCount = override;
    }
  } else {
    const preset = input.crowdPreset ?? 'typical';
    const percent = readDecimal(preset === 'custom' ? input.customPercent : product.crowdPresets[preset]);
    const percentBase = percent && 100n * decimalScale(percent.places);
    if (!percent || percent.units <= 0n || percent.units > percentBase) {
      errors.crowdPercent = 'Enter a percentage above 0 and at most 100.';
    } else if (guests !== null) {
      dancerCount = ceilDivide(guests * percent.units, percentBase);
    }
  }

  const clearWidth = readBound(input.clearWidth, 'clearWidth', errors);
  const clearLength = readBound(input.clearLength, 'clearLength', errors);
  const dancers = dancerCount === null ? null : Number(dancerCount);
  let targetArea = dancerCount !== null && spacePerDancer !== null
    ? decimalToNumber(dancerCount * space.units, space.places) : null;
  if (targetArea === Infinity) {
    errors.spacePerDancer = 'The target area is too large to calculate.';
    targetArea = null;
  }
  const result = {
    status: 'invalid', errors, guestCount, dancers, dancersOverride, targetArea, spacePerDancer,
    recommended: null, capacity: null, shortfall: null, alternate: null,
  };
  if (Object.keys(errors).length) return result;

  const { panelWidth, panelLength, edgingWidth, preferredAspect } = product;
  const width = readDecimal(panelWidth);
  const length = readDecimal(panelLength);
  if (!(width?.units > 0n && length?.units > 0n)) return { ...result, status: 'no-panel' };
  const panelAreaUnits = width.units * length.units;
  const panelAreaPlaces = width.places + length.places;

  // Clearance and orientation use the same scaled integers as the rest of the sizing, so an
  // installed footprint that is exactly equal to a bound fits and a smaller bound does not.
  const edging = readDecimal(edgingWidth);
  const edgingValue = edging && edging.units > 0n ? edging : ZERO;
  const scale = Math.max(width.places, length.places, edgingValue.places,
    clearWidth === Infinity ? 0 : clearWidth.places, clearLength === Infinity ? 0 : clearLength.places);
  const geometry = { scale, edgingUnits: 2n * atScale(edgingValue, scale) };
  const widthBound = boundUnits(clearWidth, scale);
  const lengthBound = boundUnits(clearLength, scale);
  const bounds = [widthBound, lengthBound].filter((bound) => bound !== null);
  const shortBound = bounds.length ? bounds.reduce((a, b) => (a < b ? a : b)) : null;
  const longBound = bounds.length === 2 ? bounds.reduce((a, b) => (a > b ? a : b)) : null;

  // Compare the panel sides by value at the shared scale: two sides can share a digit string
  // (1.25 and 12.5 both read as units 125) while being different lengths.
  const widthUnits = atScale(width, scale);
  const lengthUnits = atScale(length, scale);
  const axes = [panelAxes(widthUnits, lengthUnits, shortBound, longBound, geometry)];
  if (widthUnits !== lengthUnits) {
    axes.push(panelAxes(lengthUnits, widthUnits, shortBound, longBound, geometry));
  }
  const fittingAxes = axes.filter(({ shortLimit, longLimit }) => shortLimit >= 1 && longLimit >= 1);
  if (!fittingAxes.length) return { ...result, status: 'no-panel' };

  // Cross-multiply so the panel and per-dancer areas share the same decimal scale.
  const panelAreaScaled = panelAreaUnits * decimalScale(space.places);
  const dancerAreaScaled = space.units * decimalScale(panelAreaPlaces);
  const exactRequiredPanels = ceilDivide(dancerCount * dancerAreaScaled, panelAreaScaled);
  if (exactRequiredPanels > MAX_SIZED_PANELS) {
    // Blame the input that actually drove the target past the searchable range: a dancer
    // count beyond the bound can only come from the guest count or the override.
    const field = dancerCount > MAX_SIZED_PANELS ? (dancersOverride === null ? 'guestCount' : 'dancersOverride')
      : 'spacePerDancer';
    errors[field] = 'The target area requires too many panels to calculate.';
    return result;
  }

  let largest = null;
  let largestPanelCount = 0n;
  if (longBound !== null) {
    for (const axis of fittingAxes) {
      // A side count that overflowed Number can fit any target the search can size.
      if (!Number.isFinite(axis.shortLimit) || !Number.isFinite(axis.longLimit)) {
        largest = null;
        break;
      }
      const grid = makeGrid(axis, axis.shortLimit, axis.longLimit);
      const count = panelCount(grid);
      if (count > largestPanelCount || (count === largestPanelCount && aspect(grid) < aspect(largest))) {
        largest = grid;
        largestPanelCount = count;
      }
    }
  }

  const limited = largest !== null && largestPanelCount < exactRequiredPanels;
  const requiredPanels = Number(exactRequiredPanels);
  if (!limited && !Number.isSafeInteger(requiredPanels)) {
    errors.spacePerDancer = 'The target area requires too many panels to calculate.';
    return result;
  }

  const grid = limited ? largest
    : findGrid(fittingAxes, requiredPanels, preferredAspect) ?? findGrid(fittingAxes, requiredPanels);
  // A rotated-only fit or an aspect-constrained search can leave no grid at all; report the
  // no-panel status instead of destructuring null.
  if (!grid) return { ...result, status: 'no-panel' };
  const floor = displayGrid(grid, widthBound, lengthBound, panelAreaUnits, panelAreaPlaces);
  const capacity = panelCount(grid) * panelAreaScaled / dancerAreaScaled;
  const alternate = limited ? null : findAlternate(grid, requiredPanels);
  return {
    ...result,
    status: limited ? 'limited' : 'ok',
    recommended: floor,
    capacity: Number(capacity),
    shortfall: limited ? Number(dancerCount - capacity) : null,
    alternate: alternate ? displayGrid(alternate, widthBound, lengthBound, panelAreaUnits, panelAreaPlaces) : null,
  };
}
