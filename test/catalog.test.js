import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/config.js';
import { createApp } from '../server/app.js';
import { vehicleMesh } from '../public/js/vehicle3d.js';

let server, base, dir;
before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'litemap-cat-'));
  await fs.writeFile(path.join(dir, 'catalog.json'), JSON.stringify({ items: [
    { id: 'tent-acme-40x60-hip', category: 'Our tents', name: '40×60 hip', width: 12.192, length: 18.288, tent: { roof: 'hip', eave: 2.44, walls: { back: 'solid' } } },
    { id: 'BAD ID', name: 'skipped', width: 1, length: 1 },
    { id: 'tent-acme-zero', name: 'skipped too', width: 0 },
  ] }));
  ({ server } = await createApp(loadConfig({ DATA_DIR: dir, LITEMAP_AUTO_ADDRESS: '0' })));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await fs.rm(dir, { recursive: true, force: true }); });

const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

test('data/catalog.json joins the catalog first; bad entries are skipped', async () => {
  const { body } = await call('GET', '/api/v1/reference-objects');
  assert.equal(body.items[0].id, 'tent-acme-40x60-hip');
  assert.equal(body.items[0].category, 'Our tents');
  assert.ok(!body.items.some((i) => /skipped/.test(i.name)));
});

test('a catalog tent brings its own roof, heights and walls unless the request sets them', async () => {
  const pt = { type: 'Point', coordinates: [-83, 42.5] };
  const site = await call('POST', '/api/v1/sites', { name: 'Cat', features: [
    { type: 'Feature', geometry: pt, properties: { reference: { templateId: 'tent-acme-40x60-hip' } } },
    { type: 'Feature', geometry: pt, properties: { reference: { templateId: 'tent-acme-40x60-hip', tent: { roof: 'gable' } } } },
  ] });
  assert.equal(site.status, 201);
  const [a, b] = site.body.features.features.map((f) => f.properties.reference);
  assert.deepEqual(a.tent, { roof: 'hip', eave: 2.44, walls: { back: 'solid' } });
  assert.equal(a.width, 12.192);
  assert.deepEqual(b.tent, { roof: 'gable' });
});

test('the equipment catalog includes ready-to-place chair groups and exact 4 ft subfloor tiles', async () => {
  const { body } = await call('GET', '/api/v1/reference-objects');
  const chairs = body.items.find((item) => item.id === 'chair-group');
  const subfloor = body.items.find((item) => item.id === 'black-subfloor-4x4');
  assert.ok(chairs, 'chair group is available in the catalog');
  assert.equal(chairs.width, 2.4384);
  assert.equal(chairs.length, 1.8288);
  assert.ok(subfloor, 'black subfloor is available in the catalog');
  assert.equal(subfloor.width, 1.2192);
  assert.equal(subfloor.length, 1.2192);
});

test('saved grid equipment expands in whole units and reloads as one object per grid', async () => {
  const geometry = { type: 'Point', coordinates: [-83, 42.5] };
  const grid = (templateId, width, length) => ({
    type: 'Feature', geometry, properties: { reference: { templateId, width, length, rotation: 45 } },
  });
  const site = await call('POST', '/api/v1/sites', { name: 'Equipment', features: [
    grid('chair-group', 3.03, 2.74),
    grid('black-subfloor-4x4', 12.1, 7.2),
  ] });
  assert.equal(site.status, 201);
  const saved = await call('GET', `/api/v1/sites/${site.body.id}`);
  const features = saved.body.features.features;
  assert.equal(features.length, 2);
  const [[chairWidth, chairLength], [floorWidth, floorLength]] = features.map((feature) => {
    const { width, length, rotation } = feature.properties.reference;
    assert.equal(rotation, 45);
    return [width, length];
  });
  assert.ok(Math.abs(chairWidth - 3.048) < 1e-10);
  assert.ok(Math.abs(chairLength - 2.7432) < 1e-10);
  assert.ok(Math.abs(floorWidth - 12.192) < 1e-10);
  assert.ok(Math.abs(floorLength - 7.3152) < 1e-10);
});

test('modular staging can be placed and resized to whole 4 × 8 ft decks', async () => {
  const { body } = await call('GET', '/api/v1/reference-objects');
  const staging = body.items.find((item) => item.id === 'modular-staging');
  assert.ok(staging, 'modular staging is available in the object catalog');
  const site = await call('POST', '/api/v1/sites', { name: 'Staging', features: [{
    type: 'Feature', geometry: { type: 'Point', coordinates: [-83, 42.5] },
    properties: { reference: { templateId: staging.id, width: 7.3, length: 4.9 } },
  }] });
  assert.equal(site.status, 201);
  const { width, length } = site.body.features.features[0].properties.reference;
  assert.ok(Math.abs(width - 7.3152) < 1e-10);
  assert.ok(Math.abs(length - 4.8768) < 1e-10);
  const points = vehicleMesh(staging.id, width, length).flatMap(({ pts }) => pts);
  const top = points.filter(([, , z]) => z === 1.2192);
  assert.equal(Math.max(...top.map(([x]) => x)), width);
  assert.equal(Math.max(...top.map(([, y]) => y)), length);
});

test('both stages have black skirting and six stair treads beyond the deck', () => {
  for (const templateId of ['stage-16x24', 'modular-staging']) {
    const width = 4.8768, length = 7.3152;
    const faces = vehicleMesh(templateId, width, length);
    const stairTreads = faces.filter(({ pts }) =>
      pts.every(([, y, z]) => y >= length && z === pts[0][2] && z > 0) &&
      Math.max(...pts.map(([x]) => x)) - Math.min(...pts.map(([x]) => x)) > 0.8);
    assert.equal(stairTreads.length, 6);
    assert.equal(new Set(stairTreads.map(({ pts }) => pts[0][2])).size, 6);
    assert.ok(stairTreads.every(({ pts }) => Math.max(...pts.map(([, y]) => y)) - Math.min(...pts.map(([, y]) => y)) < 0.28));
    const topTread = Math.max(...stairTreads.map(({ pts }) => pts[0][2]));
    const stairFaces = faces.filter(({ pts }) => pts.every(([, y]) => y >= length + 0.02));
    assert.ok(stairFaces.some(({ pts }) => pts.some(([, , z]) => z > topTread + 0.7)), 'handrails rise above the stair treads');
    assert.ok(faces.some(({ color, pts }) => color === '#202126' && pts.some(([, , z]) => z === 0)));
  }
});

test('stage stair placement survives saving and drives the 3D layout', async () => {
  const geometry = { type: 'Point', coordinates: [-83, 42.5] };
  const layouts = ['left', 'right', 'both'];
  const site = await call('POST', '/api/v1/sites', { name: 'Stair layouts', features: layouts.map((stageStairs) => ({
    type: 'Feature', geometry, properties: { reference: { templateId: 'modular-staging', stageStairs, stageSkirt: stageStairs !== 'left' } },
  })) });
  assert.equal(site.status, 201);
  const saved = await call('GET', `/api/v1/sites/${site.body.id}`);
  const references = saved.body.features.features.map((f) => f.properties.reference);
  assert.deepEqual(references.map((r) => r.stageStairs), layouts);
  assert.deepEqual(references.map((r) => r.stageSkirt), [false, true, true]);
  const { templateId, width, length } = references[0];
  const withoutSkirt = vehicleMesh(templateId, width, length, { stageSkirt: false });
  assert.ok(!withoutSkirt.some(({ color }) => color === '#202126'));
  assert.ok(withoutSkirt.some(({ pts }) => pts.every(([x, y]) => x > 0 && x < width && y > 0 && y < length) && pts.some(([, , z]) => z === 0)));
  const sides = references.map(({ templateId, width, length, stageStairs }) => {
    const points = vehicleMesh(templateId, width, length, { stageStairs })
      .flatMap(({ pts }) => pts).filter(([, y]) => y > length + 0.02);
    return [points.some(([x]) => x < width / 2), points.some(([x]) => x > width / 2)];
  });
  assert.deepEqual(sides, [[true, false], [false, true], [true, true]]);
});

test('modular dance floor settings and panel geometry survive a site round trip', async () => {
  const danceFloor = { guestCount: '150', tile: 'cherry', tileB: 'birch', pattern: 'reverse' };
  const reference = { templateId: 'modular-dance-floor', width: 4.9, length: 6.1, danceFloor };
  const feature = { type: 'Feature', geometry: { type: 'Point', coordinates: [-83, 42.5] }, properties: { reference } };
  const create = () => call('POST', '/api/v1/sites', { name: 'Reception', features: [feature] });
  const site = await create();
  assert.equal(site.status, 201);
  const saved = await call('GET', '/api/v1/sites/' + site.body.id);
  const floor = saved.body.features.features[0].properties.reference;
  for (const [key, value] of Object.entries(danceFloor)) assert.equal(floor.danceFloor[key], value);
  assert.equal(floor.width, 4 * 1.2192);
  assert.equal(floor.length, 5 * 1.2192);
  const mesh = vehicleMesh(floor.templateId, floor.width, floor.length, floor);
  assert.equal(mesh.length, 5 * 20);
  assert.equal(mesh[0].color, '#e6d3b0');
  assert.equal(mesh[5].color, '#7a3032');
  reference.templateId = 'car';
  assert.equal((await create()).status, 400);
  reference.templateId = 'modular-dance-floor';
  danceFloor.tile = 'invalid';
  assert.equal((await create()).status, 400);
});

test('silver dance floor ramp adds a foot overall and slopes to grade on all four sides', async () => {
  const reference = { templateId: 'modular-dance-floor', width: 17 * 0.3048, length: 21 * 0.3048,
    danceFloor: { edging: 'silver' } };
  const feature = { type: 'Feature', geometry: { type: 'Point', coordinates: [-83, 42.5] }, properties: { reference } };
  const create = () => call('POST', '/api/v1/sites', { name: 'Ramp', features: [feature] });
  const site = await create();
  assert.equal(site.status, 201);
  const saved = await call('GET', '/api/v1/sites/' + site.body.id);
  const floor = saved.body.features.features[0].properties.reference;
  assert.equal(floor.danceFloor.edging, 'silver');
  assert.ok(Math.abs(floor.width - reference.width) < 1e-9);
  assert.ok(Math.abs(floor.length - reference.length) < 1e-9);
  const mesh = vehicleMesh(floor.templateId, floor.width, floor.length, floor);
  assert.equal(mesh.length, 20 * 5 + 4);
  assert.deepEqual(mesh[0].pts[0], [0.1524, 0.1524, 0.035]);
  for (const face of mesh.slice(-4)) {
    assert.deepEqual(face.pts.map(p => p[2]), [0, 0, 0.035, 0.035]);
    assert.equal(face.color, '#d2dae2');
  }
  reference.danceFloor.edging = 'invalid';
  assert.equal((await create()).status, 400);
});
