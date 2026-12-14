
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickModelFace } from '../public/js/tent3d.js';

test('3D picking selects the frontmost projected face above the footprint', () => {
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, .5, 1, 0, 0, 0, 0, 1];
  const far = { id: 'far', pts: [[-.2, 0, .8], [.2, 0, .8], [0, .3, .8]] };
  const near = { id: 'near', pts: [[-.2, .2, .4], [.2, .2, .4], [0, .5, .4]] };
  assert.equal(pickModelFace([far, near], matrix, [0, .5]), 'near');
  assert.equal(pickModelFace([near, far], matrix, [0, -.25]), null);
});
