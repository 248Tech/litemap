import test from 'node:test';
import assert from 'node:assert/strict';
import { DANCE_FLOOR_PRODUCT, sizeDanceFloor } from '../public/js/dance-floor/danceFloorSizer.js';

for (const [guestCount, dancers, targetArea, width, length, panels] of [
  [50, 20, 100, 12, 12, 9],
  [75, 30, 150, 12, 16, 12],
  [100, 40, 200, 16, 16, 16],
  [150, 60, 300, 16, 20, 20],
  [200, 80, 400, 20, 20, 25],
  [250, 100, 500, 24, 24, 36],
  [300, 120, 600, 24, 28, 42],
]) {
  test(`sizes a typical crowd of ${guestCount}`, () => {
    const result = sizeDanceFloor({ guestCount });

    assert.equal(result.status, 'ok');
    assert.deepEqual(result.errors, {});
    assert.equal(result.guestCount, guestCount);
    assert.equal(result.dancers, dancers);
    assert.equal(result.targetArea, targetArea);
    assert.deepEqual(result.recommended, {
      width, length, shortSide: width, longSide: length, panels,
      panelArea: width * length, installedWidth: width, installedLength: length,
    });
  });
}

test('uses the dance-heavy preset', () => {
  const result = sizeDanceFloor({ guestCount: '150', crowdPreset: 'danceHeavy' });
  const { width, length, panels } = result.recommended;

  assert.deepEqual([result.status, result.dancers, result.targetArea, width, length, panels],
    ['ok', 75, 375, 20, 20, 25]);
});

test('uses a wider aspect when it is the only fit, in either orientation', () => {
  for (const [clearWidth, clearLength] of [[12, 20], [20, 12]]) {
    const result = sizeDanceFloor({ guestCount: 100, clearWidth, clearLength });
    const { width, length, shortSide, longSide, panels } = result.recommended;

    assert.deepEqual([result.status, result.capacity, result.shortfall], ['ok', 48, null]);
    assert.deepEqual([width, length, shortSide, longSide, panels],
      [clearWidth, clearLength, 12, 20, 15]);
  }
});

test('uses the largest fitting floor when the target cannot fit', () => {
  const result = sizeDanceFloor({ guestCount: 150, clearWidth: '15', clearLength: '18' });

  assert.deepEqual(result, {
    status: 'limited', errors: {}, guestCount: 150, dancers: 60, dancersOverride: null,
    targetArea: 300, spacePerDancer: 5,
    recommended: {
      width: 12, length: 16, shortSide: 12, longSide: 16, panels: 12,
      panelArea: 192, installedWidth: 12, installedLength: 16,
    },
    capacity: 38, shortfall: 22, alternate: null,
  });
});

test('fits an exact panel area with decimal space per dancer', () => {
  const result = sizeDanceFloor({
    guestCount: 175, dancersOverride: 175, spacePerDancer: 4.48, clearWidth: 28, clearLength: 28,
  });
  const { width, length, panels } = result.recommended;

  assert.equal(result.targetArea, 784);
  assert.deepEqual({ status: result.status, width, length, panels, capacity: result.capacity, shortfall: result.shortfall },
    { status: 'ok', width: 28, length: 28, panels: 49, capacity: 175, shortfall: null });
});

test('reports a shortfall when a single dancer needs slightly more than one panel', () => {
  const result = sizeDanceFloor({
    guestCount: 1, spacePerDancer: '16.000000000000004', clearWidth: 4, clearLength: 4,
  });

  assert.deepEqual([result.status, result.recommended.panels, result.capacity, result.shortfall], ['limited', 1, 0, 1]);
});

test('rounds capacity down when three dancers need slightly more than one panel', () => {
  const result = sizeDanceFloor({
    guestCount: 4, dancersOverride: 4, spacePerDancer: '5.333333333333334', clearWidth: 4, clearLength: 4,
  });

  assert.deepEqual([result.status, result.capacity, result.shortfall], ['limited', 2, 2]);
});

test('reports a shortfall for a 784.175 square foot target in a 28-foot square', () => {
  const result = sizeDanceFloor({
    guestCount: 175, dancersOverride: 175, spacePerDancer: '4.481', clearWidth: 28, clearLength: 28,
  });

  assert.deepEqual([result.targetArea, result.status, result.capacity, result.shortfall], [784.175, 'limited', 174, 1]);
});

test('uses an override in place of the crowd estimate', () => {
  const result = sizeDanceFloor({ guestCount: 100, dancersOverride: '70' });
  const { width, length, panels } = result.recommended;

  assert.deepEqual([result.status, result.dancers, result.dancersOverride, result.targetArea],
    ['ok', 70, 70, 350]);
  assert.deepEqual([width, length, panels], [20, 20, 25]);
});

test('ignores an incomplete custom percentage while an override is active', () => {
  const result = sizeDanceFloor({ guestCount: 100, crowdPreset: 'custom', customPercent: '', dancersOverride: 70 });

  assert.equal(result.status, 'ok');
  assert.equal(result.dancers, 70);
});

test('restores the crowd estimate when the override is cleared', () => {
  for (const dancersOverride of ['', null]) {
    const result = sizeDanceFloor({ guestCount: 100, dancersOverride });

    assert.equal(result.status, 'ok');
    assert.equal(result.dancers, 40);
    assert.equal(result.dancersOverride, null);
  }
});

test('returns no-panel if either supplied side is too small on its own', () => {
  for (const [clearWidth, clearLength] of [['3.9', ''], ['', '3.9'], ['0', '']]) {
    assert.deepEqual(sizeDanceFloor({ guestCount: 100, clearWidth, clearLength }), {
      status: 'no-panel', errors: {}, guestCount: 100, dancers: 40, dancersOverride: null,
      targetArea: 200, spacePerDancer: 5,
      recommended: null, capacity: null, shortfall: null, alternate: null,
    });
  }
});

test('accepts 100 percent and rounds fractional custom dancer estimates up', () => {
  for (const [customPercent, dancers] of [['100', 11], ['27.5', 4]]) {
    const result = sizeDanceFloor({ guestCount: '11', crowdPreset: 'custom', customPercent, spacePerDancer: '2.5' });

    assert.equal(result.status, 'ok');
    assert.equal(result.dancers, dancers);
    assert.equal(result.spacePerDancer, 2.5);
    assert.equal(result.targetArea, dancers * 2.5);
  }
});

test('keeps an exact dancer count with a decimal crowd percentage', () => {
  for (const customPercent of [64.4, ' +64.400 ', '6.44e1']) {
    const result = sizeDanceFloor({ guestCount: 250, crowdPreset: 'custom', customPercent });
    const { width, length, panels } = result.recommended;

    assert.deepEqual({ dancers: result.dancers, targetArea: result.targetArea, width, length, panels },
      { dancers: 161, targetArea: 805, width: 28, length: 32, panels: 56 });
  }
});

test('rounds up when a decimal crowd estimate genuinely exceeds a whole dancer', () => {
  for (const customPercent of ['40.00000000000001', '40.000000000000001']) {
    const result = sizeDanceFloor({ guestCount: 100, crowdPreset: 'custom', customPercent });

    assert.equal(result.dancers, 41, customPercent);
  }
});

test('rounds up a fractional typical crowd estimate', () => {
  const result = sizeDanceFloor({ guestCount: 51 });

  assert.equal(result.dancers, 21);
});

test('returns the field error for each invalid active input', () => {
  for (const [input, field] of [
    [{ guestCount: '' }, 'guestCount'],
    [{ guestCount: '1.5' }, 'guestCount'],
    [{ guestCount: '1.00000000000000001' }, 'guestCount'],
    [{ guestCount: 0 }, 'guestCount'],
    [{ guestCount: '0x64' }, 'guestCount'],
    [{ crowdPreset: 'custom', customPercent: '' }, 'crowdPercent'],
    [{ crowdPreset: 'custom', customPercent: 0 }, 'crowdPercent'],
    [{ crowdPreset: 'custom', customPercent: 101 }, 'crowdPercent'],
    [{ crowdPreset: 'custom', customPercent: '100.000000000000001' }, 'crowdPercent'],
    [{ spacePerDancer: '' }, 'spacePerDancer'],
    [{ spacePerDancer: 0 }, 'spacePerDancer'],
    [{ dancersOverride: 101 }, 'dancersOverride'],
    [{ dancersOverride: '2.5' }, 'dancersOverride'],
    [{ dancersOverride: '2.00000000000000001' }, 'dancersOverride'],
    [{ clearWidth: -1 }, 'clearWidth'],
    [{ clearLength: 'Infinity' }, 'clearLength'],
  ]) {
    const result = sizeDanceFloor({ guestCount: 100, ...input });

    assert.equal(result.status, 'invalid', JSON.stringify(input));
    assert.deepEqual(Object.keys(result.errors), [field]);
    assert.ok(result.errors[field]);
    assert.deepEqual([result.recommended, result.capacity, result.shortfall, result.alternate],
      [null, null, null, null]);
  }
});

test('keeps validated values and clears estimates that depend on invalid inputs', () => {
  // A bad guest count clears the dancer estimate and target. A bad bound only clears the layout.
  const missingGuests = sizeDanceFloor({ guestCount: '' });
  assert.deepEqual([missingGuests.guestCount, missingGuests.dancers, missingGuests.targetArea, missingGuests.spacePerDancer],
    [null, null, null, 5]);

  const badBound = sizeDanceFloor({ guestCount: 100, clearWidth: -1 });
  assert.deepEqual([badBound.guestCount, badBound.dancers, badBound.targetArea], [100, 40, 200]);

  const badOverride = sizeDanceFloor({ guestCount: 100, dancersOverride: 101 });
  assert.deepEqual([badOverride.dancersOverride, badOverride.dancers, badOverride.targetArea], [null, null, null]);
});

test('uses edging for fit and installed dimensions while capacity uses the panel surface', () => {
  const product = { ...DANCE_FLOOR_PRODUCT, edgingWidth: 0.5 };
  const result = sizeDanceFloor({ guestCount: 100, clearWidth: 17, clearLength: 17 }, product);

  assert.equal(result.status, 'ok');
  assert.equal(result.capacity, 51);
  assert.deepEqual(result.recommended, {
    width: 16, length: 16, shortSide: 16, longSide: 16, panels: 16,
    panelArea: 256, installedWidth: 17, installedLength: 17,
  });
  assert.equal(sizeDanceFloor({ guestCount: 100, clearWidth: 4.9 }, product).status, 'no-panel');
  const exactFit = sizeDanceFloor({ guestCount: 1, clearWidth: 4.6, clearLength: 4.6 },
    { ...product, edgingWidth: 0.3 });
  assert.equal(exactFit.status, 'ok');
  assert.equal(exactFit.recommended.panels, 1);
});

test('honors each one-sided bound and preserves display orientation', () => {
  for (const [bounds, width, length] of [[{ clearWidth: 12 }, 4, 52], [{ clearLength: 12 }, 52, 4]]) {
    const result = sizeDanceFloor({ guestCount: 100, ...bounds });

    assert.equal(result.status, 'ok');
    assert.deepEqual([result.recommended.width, result.recommended.length, result.recommended.panels],
      [width, length, 13]);
  }
});

test('offers the shortest fitting narrower alternate even outside the preferred aspect', () => {
  const result = sizeDanceFloor({ guestCount: 100 });

  assert.deepEqual([result.recommended.width, result.recommended.length], [16, 16]);
  assert.deepEqual(result.alternate, {
    width: 12, length: 20, shortSide: 12, longSide: 20, panels: 15, panelArea: 240,
    installedWidth: 12, installedLength: 20,
  });
});

test('reports the installed footprint of the narrower alternate', () => {
  const product = { ...DANCE_FLOOR_PRODUCT, edgingWidth: 0.5 };
  const result = sizeDanceFloor({ guestCount: 100 }, product);

  assert.deepEqual([result.alternate.width, result.alternate.length,
    result.alternate.installedWidth, result.alternate.installedLength], [12, 20, 13, 21]);
});

test('fits an exact installed footprint with decimal edging', () => {
  const product = { ...DANCE_FLOOR_PRODUCT, edgingWidth: 0.28 };
  const exact = sizeDanceFloor({ guestCount: 1, clearWidth: '4.56' }, product);

  assert.equal(exact.status, 'ok');
  assert.equal(exact.recommended.panels, 1);
  assert.equal(exact.recommended.installedWidth, 4.56);
});

test('rejects a bound just short of the installed footprint', () => {
  const product = { ...DANCE_FLOOR_PRODUCT, edgingWidth: 0.28 };

  assert.equal(sizeDanceFloor({ guestCount: 1, clearWidth: '4.559' }, product).status, 'no-panel');
});

test('rejects a bound that only rounds up to the panel side', () => {
  assert.equal(sizeDanceFloor({ guestCount: 1, clearWidth: '3.9999999999999999' }).status, 'no-panel');
});

test('returns a guest count field error instead of searching an absurd target', () => {
  const result = sizeDanceFloor({ guestCount: '99999999999999999' });

  assert.equal(result.status, 'invalid');
  assert.deepEqual(Object.keys(result.errors), ['guestCount']);
  assert.deepEqual([result.recommended, result.capacity, result.shortfall, result.alternate],
    [null, null, null, null]);
});

test('returns a space per dancer field error when the space needs too many panels', () => {
  const result = sizeDanceFloor({ guestCount: 100, spacePerDancer: '2.5e15' });

  assert.equal(result.status, 'invalid');
  assert.deepEqual(result.errors, { spacePerDancer: 'The target area requires too many panels to calculate.' });
  assert.equal(result.recommended, null);
});

test('still sizes a 10,000-guest event', () => {
  const result = sizeDanceFloor({ guestCount: 10000 });

  assert.deepEqual([result.status, result.dancers, result.targetArea], ['ok', 4000, 20000]);
});

test('omits the alternate when one fewer panel on the short side cannot fit', () => {
  const result = sizeDanceFloor({ guestCount: 150, crowdPreset: 'danceHeavy', spacePerDancer: 10, clearWidth: 28, clearLength: 32 });

  assert.deepEqual([result.recommended.width, result.recommended.length], [24, 32]);
  assert.equal(result.alternate, null);
  assert.equal(sizeDanceFloor({ guestCount: 100, clearWidth: 16, clearLength: 16 }).alternate, null);
});

test('compares aspect ratios in feet for rectangular panels', () => {
  const product = { ...DANCE_FLOOR_PRODUCT, panelWidth: 2, panelLength: 4 };
  const result = sizeDanceFloor({ guestCount: 10, dancersOverride: 10, spacePerDancer: 1 }, product);

  assert.equal(result.status, 'ok');
  assert.deepEqual(result.recommended, {
    width: 4, length: 4, shortSide: 4, longSide: 4, panels: 2,
    panelArea: 16, installedWidth: 4, installedLength: 4,
  });
  assert.equal(sizeDanceFloor({ guestCount: 10, clearWidth: 3, clearLength: 3 }, product).status, 'no-panel');
});

test('keeps an exact square grid with fractional panel dimensions', () => {
  const product = { ...DANCE_FLOOR_PRODUCT, panelWidth: 0.1, panelLength: 0.1 };
  const clearSide = 0.1 * 3;
  const result = sizeDanceFloor({ guestCount: 1, spacePerDancer: 0.08, clearWidth: clearSide, clearLength: clearSide }, product);

  assert.equal(result.status, 'ok');
  assert.equal(result.recommended.panels, 9);
  assert.equal(result.recommended.panelArea, 0.09);
});

test('breaks equal-area ties in favor of the more square floor', () => {
  const result = sizeDanceFloor({ guestCount: 600, spacePerDancer: 8, clearWidth: 12, clearLength: 240 });

  assert.equal(result.status, 'ok');
  assert.deepEqual([result.recommended.width, result.recommended.length, result.recommended.panels],
    [12, 160, 120]);
});

test('searches the rotated layout when the panel sides share a digit string at another scale', () => {
  // 1.25 and 12.5 both read as units 125, so a units-only comparison treats the panel as square.
  const product = { ...DANCE_FLOOR_PRODUCT, panelWidth: 1.25, panelLength: 12.5 };
  const result = sizeDanceFloor({ guestCount: 100, clearWidth: 17, clearLength: 17 }, product);

  assert.equal(result.status, 'ok');
  assert.notEqual(result.recommended, null);
  assert.ok(result.recommended.panels > 0);
});

test('sizes a rotated fractional panel the same way in either orientation', () => {
  const upright = sizeDanceFloor({ guestCount: 100, clearWidth: 2, clearLength: 10 },
    { ...DANCE_FLOOR_PRODUCT, panelWidth: 0.5, panelLength: 5 });
  const rotated = sizeDanceFloor({ guestCount: 100, clearWidth: 10, clearLength: 2 },
    { ...DANCE_FLOOR_PRODUCT, panelWidth: 5, panelLength: 0.5 });

  assert.equal(rotated.status, upright.status);
  assert.equal(rotated.recommended.panels, upright.recommended.panels);
});

test('sizes a tiny panel inside an effectively unlimited bound', () => {
  const product = { ...DANCE_FLOOR_PRODUCT, panelWidth: 0.5, panelLength: 0.5 };
  const result = sizeDanceFloor({ guestCount: 100, clearWidth: '1e308', clearLength: '1e308' }, product);

  assert.equal(result.status, 'ok');
  assert.equal(result.recommended.panels, 800);
});

test('never throws and never reports a missing recommendation unless it is no-panel', () => {
  // Defence in depth: after the panel sides are compared by value no input reaches the empty
  // grid search, but a grid-less layout must report no-panel instead of destructuring null.
  const cases = [
    [{ panelWidth: 1.25, panelLength: 12.5 }, { guestCount: 100, clearWidth: 17, clearLength: 17 }],
    [{ panelWidth: 0.5, panelLength: 5 }, { guestCount: 100, clearWidth: 2, clearLength: 10 }],
    [{ panelWidth: 5, panelLength: 0.5 }, { guestCount: 100, clearWidth: 10, clearLength: 2 }],
    [{ panelWidth: 1, panelLength: 100 }, { guestCount: 100, clearWidth: 10, clearLength: 10 }],
    [{ panelWidth: 40, panelLength: 40 }, { guestCount: 100, clearWidth: 12, clearLength: 12 }],
  ];

  for (const [product, input] of cases) {
    const result = sizeDanceFloor(input, { ...DANCE_FLOOR_PRODUCT, ...product });
    const label = JSON.stringify({ product, input });

    assert.ok(['ok', 'limited', 'no-panel'].includes(result.status), label);
    assert.equal(result.recommended === null, result.status === 'no-panel', label);
    assert.equal(result.capacity === null, result.status === 'no-panel', label);
  }
});
