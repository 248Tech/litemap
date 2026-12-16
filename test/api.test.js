import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/config.js';
import { createApp } from '../server/app.js';
import { staticImageUrl } from '../server/mapbox.js';
import { localFrame, rectCornersXY } from '../public/js/geo.js';

const TOKEN = 'pk.test-token';
let server, base, dir;
const KEY = 'test-key';

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'litemap-'));
  const cfg = loadConfig({ DATA_DIR: dir, MAPBOX_TOKEN: TOKEN, LITEMAP_API_KEY: KEY, LITEMAP_AUTO_ADDRESS: '0' });
  ({ server } = await createApp(cfg));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
});

const call = async (method, p, body, key = KEY) => {
  const res = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(key ? { 'X-API-Key': key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text, res };
};

const square = (origin, w, h) => {
  const f = localFrame(origin);
  const r = rectCornersXY(0, 0, w, h, 0).map(f.toLL);
  return { type: 'Polygon', coordinates: [[...r, r[0]]] };
};
const C = [-94.58, 39.1];

test('health and openapi are public', async () => {
  const h = await call('GET', '/api/v1/health', undefined, null);
  assert.equal(h.status, 200);
  assert.equal(h.body.mapbox, true);
  assert.equal(h.body.authRequired, true);
  const o = await call('GET', '/openapi.json', undefined, null);
  assert.equal(o.body.openapi, '3.1.0');
  assert.ok(o.body.paths['/api/v1/fit'].post);
});

test('map config is public and carries the token', async () => {
  const r = await call('GET', '/api/v1/map/config', undefined, null);
  assert.equal(r.status, 200);
  assert.equal(r.body.provider, 'mapbox');
  assert.equal(r.body.accessToken, TOKEN);
  assert.equal(r.body.styles.hybrid, 'satellite-streets-v12');
});

test('map config 503 without a token', async () => {
  const d2 = await fs.mkdtemp(path.join(os.tmpdir(), 'litemap-'));
  const { server: s2 } = await createApp(loadConfig({ DATA_DIR: d2 }));
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  const r = await fetch(`http://127.0.0.1:${s2.address().port}/api/v1/map/config`);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error.code, 'mapbox_not_configured');
  s2.close();
  await fs.rm(d2, { recursive: true, force: true });
});

test('api key enforced', async () => {
  assert.equal((await call('GET', '/api/v1/sites', undefined, null)).status, 401);
  assert.equal((await call('GET', '/api/v1/sites', undefined, 'wrong')).status, 401);
  const r = await fetch(`${base}/api/v1/sites`, { headers: { Authorization: `Bearer ${KEY}` } });
  assert.equal(r.status, 200);
});

test('measure endpoint', async () => {
  const r = await call('POST', '/api/v1/measure', square(C, 100, 40));
  assert.equal(r.status, 200);
  assert.ok(Math.abs(r.body.items[0].metrics.areaM2 - 4000) < 0.5);
  const bad = await call('POST', '/api/v1/measure', { type: 'LineString', coordinates: [[0, 0]] });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'invalid_request');
});

test('site + feature lifecycle', async () => {
  const created = await call('POST', '/api/v1/sites', {
    name: 'Fairgrounds', tags: ['quote-1042'], metadata: { crmId: 'abc' },
    features: [
      { type: 'Feature', geometry: square(C, 60, 30), properties: { name: 'Lawn' } },
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [C, [C[0] + 0.001, C[1]]] } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { reference: { templateId: 'tent-40x80', rotation: 90 } } },
    ],
  });
  assert.equal(created.status, 201);
  const s = created.body;
  assert.equal(s.summary.counts.area, 1);
  assert.equal(s.summary.counts.distance, 1);
  assert.equal(s.summary.counts.reference, 1);
  assert.ok(s.url.includes(`site=${s.id}`));
  const ref = s.features.features[2];
  assert.equal(ref.properties.kind, 'reference');
  assert.equal(ref.geometry.type, 'Polygon');
  assert.ok(Math.abs(ref.properties.metrics.areaM2 - 40 * 80 * 0.09290304) < 0.1);

  const add = await call('POST', `/api/v1/sites/${s.id}/features`, { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { name: 'Gate', color: '#00ff00' } });
  assert.equal(add.status, 201);
  assert.equal(add.body.properties.kind, 'marker');

  const txt = await call('POST', `/api/v1/sites/${s.id}/features`, { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { text: 'Gate code 1234\nUse north entrance', style: { size: 20, box: false } } });
  assert.equal(txt.status, 201);
  assert.equal(txt.body.properties.kind, 'text');
  assert.equal(txt.body.properties.name, 'Gate code 1234');
  assert.deepEqual(txt.body.properties.style, { size: 20, box: false });
  assert.equal((await call('POST', `/api/v1/sites/${s.id}/features`, { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { kind: 'text', text: '' } })).status, 400);
  const pen = await call('POST', `/api/v1/sites/${s.id}/features`, { type: 'Feature', geometry: { type: 'LineString', coordinates: [C, [C[0] + 0.0005, C[1]], [C[0] + 0.0005, C[1] + 0.0003]] }, properties: { kind: 'drawing', color: '#ff9f0a', style: { width: 6 } } });
  assert.equal(pen.status, 201);
  assert.equal(pen.body.properties.style.width, 6);
  assert.ok(pen.body.properties.metrics.lengthM > 40);
  await call('DELETE', `/api/v1/sites/${s.id}/features/${txt.body.id}`);
  await call('DELETE', `/api/v1/sites/${s.id}/features/${pen.body.id}`);

  const patched = await call('PATCH', `/api/v1/sites/${s.id}`, { name: 'Fairgrounds North' });
  assert.equal(patched.body.name, 'Fairgrounds North');
  assert.equal(patched.body.features.features.length, 4);
  assert.deepEqual(patched.body.metadata, { crmId: 'abc' });

  const list = await call('GET', '/api/v1/sites?q=north');
  assert.equal(list.body.total, 1);
  assert.equal(list.body.items[0].features, undefined);

  const fit = await call('POST', '/api/v1/fit', { siteId: s.id, featureId: s.features.features[0].id, templateId: 'tent-40x80', clearance: 1.5 });
  assert.equal(fit.body.fits, true);

  const del = await call('DELETE', `/api/v1/sites/${s.id}/features/${add.body.id}`);
  assert.equal(del.status, 204);
  assert.equal((await call('GET', `/api/v1/sites/${s.id}`)).body.features.features.length, 3);

  const gj = await call('GET', `/api/v1/sites/${s.id}/geojson`);
  assert.equal(gj.res.headers.get('content-type'), 'application/geo+json');

  const snap = await call('GET', `/api/v1/sites/${s.id}/snapshot?size=640x480`);
  assert.ok(snap.body.url.startsWith('https://api.mapbox.com/styles/v1/mapbox/satellite-v9/static/geojson('), snap.body.url.slice(0, 120));
  assert.ok(snap.body.url.includes('/auto/640x480@2x?'));

  assert.equal((await call('DELETE', `/api/v1/sites/${s.id}`)).status, 204);
  assert.equal((await call('GET', `/api/v1/sites/${s.id}`)).status, 404);
});

test('per-feature showLabel and showMeasurements are stored only when set, and validated', async () => {
  const created = await call('POST', '/api/v1/sites', {
    name: 'Labels',
    features: [
      { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { name: 'Quiet', showLabel: false } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { name: 'Loud', showLabel: true } },
    ],
  });
  assert.equal(created.status, 201);
  const [quiet, loud] = created.body.features.features;
  assert.equal(quiet.properties.showLabel, false);
  assert.equal('showLabel' in loud.properties, false);
  const bad = await call('POST', `/api/v1/sites/${created.body.id}/features`, { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { showLabel: 'no' } });
  assert.equal(bad.status, 400);
  const m = await call('POST', `/api/v1/sites/${created.body.id}/features`, { type: 'Feature', geometry: square(C, 20, 10), properties: { showMeasurements: true } });
  assert.equal(m.status, 201);
  assert.equal(m.body.properties.showMeasurements, true);
  const pin = await call('POST', `/api/v1/sites/${created.body.id}/features`, { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { showMeasurements: true } });
  assert.equal('showMeasurements' in pin.body.properties, false); // pins have nothing to measure
  assert.equal((await call('POST', `/api/v1/sites/${created.body.id}/features`, { type: 'Feature', geometry: square(C, 5, 5), properties: { showMeasurements: 1 } })).status, 400);
});

test('per-feature hidden flag is stored only when true, validated, and kept out of snapshots', async () => {
  const site = await call('POST', '/api/v1/sites', {
    name: 'Visibility',
    features: [
      { type: 'Feature', geometry: square(C, 20, 10), properties: { name: 'Hidden lot', hidden: true } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { name: 'Shown', hidden: false } },
    ],
  });
  assert.equal(site.status, 201);
  const [hid, shown] = site.body.features.features;
  assert.equal(hid.properties.hidden, true);
  assert.equal(hid.properties.name, 'Hidden lot');
  assert.equal('hidden' in shown.properties, false);
  assert.equal((await call('POST', `/api/v1/sites/${site.body.id}/features`, { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { hidden: 'yes' } })).status, 400);
  const { url } = (await call('GET', `/api/v1/sites/${site.body.id}/snapshot`)).body;
  assert.ok(url.includes('pin-') || url.includes('marker'), 'visible pin is drawn');
  assert.ok(!decodeURIComponent(url).includes('"Polygon"'), 'hidden area is not drawn');

  const allHidden = await call('POST', '/api/v1/sites', { name: 'All hidden', features: [{ type: 'Feature', geometry: square(C, 5, 5), properties: { hidden: true } }] });
  assert.equal((await call('GET', `/api/v1/sites/${allHidden.body.id}/snapshot`)).status, 400);
});

test('showTitle is kept (true or false) on every kind but text, and validated', async () => {
  const site = await call('POST', '/api/v1/sites', {
    name: 'Titles',
    features: [
      { type: 'Feature', geometry: square(C, 20, 10), properties: { name: 'Tent lawn', showTitle: false } },
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [C, [C[0] + 0.001, C[1]]] }, properties: { name: 'Driveway', showTitle: true } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { name: 'Gate', showTitle: true } },
      { type: 'Feature', geometry: square(C, 5, 5), properties: { name: 'Plain' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { kind: 'reference', name: 'Main tent', showTitle: false, reference: { templateId: 'tent-40x60' } } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { kind: 'text', text: 'Note', showTitle: true } },
    ],
  });
  assert.equal(site.status, 201);
  const [area, line, pin, plain, tent, text] = site.body.features.features;
  assert.equal(area.properties.showTitle, false);
  assert.equal(line.properties.showTitle, true);
  assert.equal(pin.properties.showTitle, true);
  assert.equal('showTitle' in plain.properties, false);
  assert.equal(tent.properties.showTitle, false);
  assert.equal('showTitle' in text.properties, false, 'a text box is its own text');
  assert.equal((await call('POST', `/api/v1/sites/${site.body.id}/features`, { type: 'Feature', geometry: square(C, 5, 5), properties: { showTitle: 'on' } })).status, 400);
});

test('tent builder settings are validated and stored only on tents', async () => {
  const tent = (templateId, t, extra = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: C }, properties: { reference: { templateId, tent: t, ...extra } } });
  const site = await call('POST', '/api/v1/sites', { name: 'Tents', features: [tent('tent-40x60', { roof: 'auto', peak: 6, walls: { left: 'window', back: 'none' } })] });
  assert.equal(site.status, 201);
  assert.deepEqual(site.body.features.features[0].properties.reference.tent, { peak: 6, walls: { left: 'window' } }, 'defaults are not stored');
  const custom = await call('POST', `/api/v1/sites/${site.body.id}/features`, tent('tent-custom', { roof: 'hip', eave: 3, peak: 5.5, bay: 4, blocksPerLeg: 1, ballastPlates: false }, { width: 9, length: 14 }));
  assert.equal(custom.status, 201);
  assert.equal(custom.body.properties.reference.width, 9);
  const saved = await call('GET', `/api/v1/sites/${site.body.id}/features/${custom.body.id}`);
  assert.equal(saved.body.properties.reference.tent.blocksPerLeg, 1);
  assert.equal(saved.body.properties.reference.tent.ballastPlates, false);
  assert.equal((await call('POST', `/api/v1/sites/${site.body.id}/features`, tent('tent-custom', { blocksPerLeg: 3 }))).status, 400);
  assert.equal((await call('POST', `/api/v1/sites/${site.body.id}/features`, tent('tent-custom', { ballastPlates: 'false' }))).status, 400);
  const plain = await call('POST', `/api/v1/sites/${site.body.id}/features`, tent('tent-20x20', {}));
  assert.equal('tent' in plain.body.properties.reference, false);
  for (const [tpl, t] of [['car', { roof: 'gable' }], ['tent-20x20', { roof: 'dome' }], ['tent-20x20', { eave: 30 }], ['tent-20x20', { eave: 4, peak: 3 }], ['tent-20x20', { walls: { top: 'solid' } }], ['tent-20x20', { walls: { front: 'mesh' } }]]) {
    assert.equal((await call('POST', `/api/v1/sites/${site.body.id}/features`, tent(tpl, t))).status, 400, JSON.stringify([tpl, t]));
  }
});

test('fit with findLargest, and pack', async () => {
  const fit = await call('POST', '/api/v1/fit', { polygon: square(C, 20, 40), width: 10, length: 10, findLargest: true });
  assert.equal(fit.body.fits, true);
  assert.ok(Math.abs(fit.body.largest.scale - 2) < 0.02);
  const pack = await call('POST', '/api/v1/pack', { polygon: square(C, 20.01, 40.01), width: 5, length: 10, includeFootprints: true });
  assert.equal(pack.body.count, 16);
  assert.equal(pack.body.footprints.length, 16);
});

test('static image url encodes a simplestyle overlay', () => {
  const features = [{ type: 'Feature', geometry: square(C, 30, 20), properties: { kind: 'area', color: '#30d158' } }];
  const url = staticImageUrl({ serverToken: TOKEN }, { features, size: '600x400', mapType: 'hybrid' });
  const overlay = JSON.parse(decodeURIComponent(url.match(/geojson\((.*)\)\/auto/)[1]));
  assert.equal(overlay.features[0].properties.fill, '#30d158');
  assert.ok(url.includes('satellite-streets-v12'));
  assert.ok(url.endsWith(`access_token=${TOKEN}`));
  const empty = staticImageUrl({ serverToken: TOKEN }, { features: [], center: C, zoom: 18 });
  assert.match(empty, /static\/-94\.580000,39\.100000,18\//);
});

test('static UI is served', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /LiteMap/);
  assert.equal((await fetch(`${base}/../server/config.js`)).status, 404);
});

/* ------------------------------------------------ concurrency & If-Match */
const mkSite = async (name = 'cc') => (await call('POST', '/api/v1/sites', { name })).body;
const callH = async (method, p, body, headers = {}) => {
  const res = await fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json', 'X-API-Key': KEY, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

test('If-Match: a stale value is a 409 conflict; no header keeps the old behaviour', async () => {
  const s = await mkSite('ifmatch');
  const stale = s.updatedAt;
  const ok = await callH('PATCH', `/api/v1/sites/${s.id}`, { name: 'one' }, { 'If-Match': stale });
  assert.equal(ok.status, 200);
  assert.notEqual(ok.body.updatedAt, stale, 'updatedAt always moves forward');
  const patchStale = await callH('PATCH', `/api/v1/sites/${s.id}`, { name: 'two' }, { 'If-Match': stale });
  assert.equal(patchStale.status, 409);
  assert.equal(patchStale.body.error.code, 'conflict');
  assert.ok(patchStale.body.error.message);
  const putStale = await callH('PUT', `/api/v1/sites/${s.id}`, { name: 'three' }, { 'If-Match': stale });
  assert.equal(putStale.status, 409);
  assert.equal(putStale.body.error.code, 'conflict');
  assert.equal((await call('GET', `/api/v1/sites/${s.id}`)).body.name, 'one', 'rejected writes change nothing');
  const putFresh = await callH('PUT', `/api/v1/sites/${s.id}`, { name: 'four' }, { 'If-Match': ok.body.updatedAt });
  assert.equal(putFresh.status, 200);
  assert.equal((await call('PUT', `/api/v1/sites/${s.id}`, { name: 'five' })).status, 200, 'absent header: unconditional');
  assert.equal((await call('PATCH', `/api/v1/sites/${s.id}`, { name: 'six' })).status, 200);
});

test('a PATCH and feature POSTs sent together all survive (no address lookup involved)', async () => {
  const s = await mkSite('race');
  const pt = { type: 'Feature', geometry: { type: 'Point', coordinates: [-94.5, 39.1] }, properties: {} };
  const out = await Promise.all([
    call('PATCH', `/api/v1/sites/${s.id}`, { name: 'renamed' }),
    ...Array.from({ length: 5 }, () => call('POST', `/api/v1/sites/${s.id}/features`, pt)),
  ]);
  assert.ok(out.every((r) => r.status === 200 || r.status === 201));
  const got = (await call('GET', `/api/v1/sites/${s.id}`)).body;
  assert.equal(got.name, 'renamed');
  assert.equal(got.features.features.length, 5);
});

test('DELETE during a slow PUT leaves the site deleted (the PUT gets 404)', async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'litemap-race-'));
  let release; const gate = new Promise((r) => { release = r; });
  let started; const reached = new Promise((r) => { started = r; });
  const app = await createApp(loadConfig({ DATA_DIR: d, MAPBOX_TOKEN: TOKEN }), {
    reverseGeocode: async () => { started(); await gate; return '1 Slow St'; },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const j = (m, p, body) => fetch(b + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const id = 'racesite';
    await app.store.put({
      id, name: 'del', description: '', tags: [], metadata: {}, units: 'imperial', features: [], address: 'x', addressAuto: false,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    });
    // PUT without an address and with a view: the automatic lookup is the slow await
    const slow = j('PUT', `/api/v1/sites/${id}`, { name: 'del2', address: '', view: { center: [-70, 40] } });
    await reached;
    assert.equal((await j('DELETE', `/api/v1/sites/${id}`)).status, 204);
    release();
    assert.equal((await slow).status, 404);
    assert.equal((await j('GET', `/api/v1/sites/${id}`)).status, 404);
    assert.equal(app.store.get(id), null);
  } finally { release(); app.server.close(); await fs.rm(d, { recursive: true, force: true }); }
});

test('a failed disk write is a 500 and leaves the site unchanged; the next write works', async () => {
  const s = await mkSite('failwrite');
  const realFs = (await import('node:fs/promises')).default;
  const real = realFs.rename; let n = 0;
  realFs.rename = async (...a) => { if (n++ === 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return real(...a); };
  const logged = []; const realErr = console.error; console.error = (...a) => logged.push(a); // the server logs unexpected 500s
  try {
    const bad = await call('PATCH', `/api/v1/sites/${s.id}`, { name: 'nope' });
    assert.equal(logged.length, 1);
    assert.equal(bad.status, 500);
    assert.equal((await call('GET', `/api/v1/sites/${s.id}`)).body.name, 'failwrite');
    assert.equal((await call('PATCH', `/api/v1/sites/${s.id}`, { name: 'yes' })).status, 200);
  } finally { realFs.rename = real; console.error = realErr; }
});

test('the startup address backfill never reverts a concurrent edit or resurrects a deleted site', async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'litemap-backfill-'));
  const mk = (id) => ({ id, name: id, description: '', tags: [], metadata: {}, units: 'imperial', view: { center: [-83, 42.5] }, features: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  await fs.writeFile(path.join(d, 'sites.json'), JSON.stringify({ version: 1, sites: [mk('edited'), mk('removed')] }));
  let release; const gate = new Promise((r) => { release = r; });
  let lookingUp; const both = new Promise((r) => { lookingUp = r; });
  const app = await createApp(loadConfig({ DATA_DIR: d, MAPBOX_TOKEN: TOKEN }), {
    reverseGeocode: async () => { lookingUp(); await gate; return '9 Backfill Rd'; },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${app.server.address().port}`;
  try {
    await both; // the backfill is now waiting inside its first lookup
    const j = (m, p, body) => fetch(b + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    // whichever site the backfill is on, edit one and delete the other, mid-lookup
    assert.equal((await j('PATCH', '/api/v1/sites/edited', { name: 'Edited by user', address: 'Typed St' })).status, 200);
    assert.equal((await j('DELETE', '/api/v1/sites/removed')).status, 204);
    release();
    await app.addressBackfill;
    assert.equal(app.store.get('removed'), null, 'deleted site stays deleted');
    assert.equal(app.store.get('edited').name, 'Edited by user');
    assert.equal(app.store.get('edited').address, 'Typed St');
  } finally { release(); app.server.close(); await fs.rm(d, { recursive: true, force: true }); }
});

test('a PATCH waiting on its address lookup rebuilds on top of a feature added meanwhile (both survive)', async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'litemap-retry-'));
  let release; const gate = new Promise((r) => { release = r; });
  let lookingUp; const reached = new Promise((r) => { lookingUp = r; });
  let lookups = 0;
  const app = await createApp(loadConfig({ DATA_DIR: d, MAPBOX_TOKEN: TOKEN }), {
    reverseGeocode: async () => { lookups++; lookingUp(); await gate; return '2 Gate St'; },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const j = (m, p, body) => fetch(b + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const id = 'retrysite';
    await app.store.put({
      id, name: 'r', description: '', tags: [], metadata: {}, units: 'imperial', features: [], address: 'typed', addressAuto: false,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const patch = j('PATCH', `/api/v1/sites/${id}`, { name: 'patched', address: '', view: { center: [-70, 40] } });
    await reached;
    const pt = { type: 'Feature', geometry: { type: 'Point', coordinates: [-70, 40] }, properties: {} };
    assert.equal((await j('POST', `/api/v1/sites/${id}/features`, pt)).status, 201);
    release();
    assert.equal((await patch).status, 200);
    const got = app.store.get(id);
    assert.equal(got.name, 'patched');
    assert.equal(got.features.length, 1, 'the feature added during the lookup is kept');
    assert.deepEqual(got.view.center, [-70, 40]);
    assert.ok(lookups >= 2, 'the PATCH was rebuilt on the new version');
  } finally { release(); app.server.close(); await fs.rm(d, { recursive: true, force: true }); }
});

test('If-Match accepts a comma-separated list and *; CORS allows the header', async () => {
  const s = await mkSite('iflist');
  const stale = '2020-01-01T00:00:00.000Z';
  const a = await callH('PATCH', `/api/v1/sites/${s.id}`, { name: 'a' }, { 'If-Match': `"${stale}", "${s.updatedAt}"` });
  assert.equal(a.status, 200);
  assert.equal((await callH('PATCH', `/api/v1/sites/${s.id}`, { name: 'b' }, { 'If-Match': `${stale}, "${s.updatedAt}"` })).status, 409);
  assert.equal((await callH('PATCH', `/api/v1/sites/${s.id}`, { name: 'c' }, { 'If-Match': '*' })).status, 200);
  const pre = await fetch(`${base}/api/v1/sites/${s.id}`, { method: 'OPTIONS', headers: { Origin: 'http://x.test' } });
  assert.match(pre.headers.get('access-control-allow-headers') || '', /If-Match/);
});

/* ------------------------------------------------------------ input hardening */

test('null and array JSON bodies are 400, not 500, on every body-reading analysis route', async () => {
  for (const p of ['/api/v1/measure', '/api/v1/fit', '/api/v1/footprint', '/api/v1/pack', '/api/v1/imagery/skyfi/archives']) {
    for (const body of [null, []]) {
      const r = await call('POST', p, body);
      assert.equal(r.status, 400, `${p} ${JSON.stringify(body)}`);
      assert.equal(r.body.error.code, 'invalid_request');
    }
  }
});

test('malformed percent-escapes are 400 in route parameters and static paths', async () => {
  const a = await call('GET', '/api/v1/sites/%E0');
  assert.equal(a.status, 400);
  assert.equal(a.body.error.code, 'invalid_request');
  const b = await fetch(`${base}/%E0`);
  assert.equal(b.status, 400);
  assert.equal((await b.json()).error.code, 'invalid_request');
});

test('/fit and /pack reject a non-numeric rotation and over-complex polygons', async () => {
  const lot = square(C, 100, 100);
  const dims = { templateId: 'tent-40x80' };
  for (const rotation of ['abc', {}, [1, 2], 'NaN']) {
    const r = await call('POST', '/api/v1/fit', { polygon: lot, ...dims, rotation });
    assert.equal(r.status, 400, JSON.stringify(rotation));
  }
  assert.equal((await call('POST', '/api/v1/fit', { polygon: lot, ...dims, rotation: 30 })).status, 200);
  assert.equal((await call('POST', '/api/v1/pack', { polygon: lot, ...dims, rotation: 'abc' })).status, 400);

  const ring = (n) => {
    const pts = Array.from({ length: n }, (_, i) => [C[0] + 0.001 * Math.cos((2 * Math.PI * i) / n), C[1] + 0.001 * Math.sin((2 * Math.PI * i) / n)]);
    return { type: 'Polygon', coordinates: [[...pts, pts[0]]] };
  };
  for (const route of ['fit', 'pack']) {
    const big = await call('POST', `/api/v1/${route}`, { polygon: ring(501), ...dims });
    assert.equal(big.status, 400, route);
    assert.match(big.body.error.message, /500/);
  }
  // storage keeps its own, larger vertex cap
  const stored = await call('POST', '/api/v1/sites', { name: 'Detailed', features: [{ type: 'Feature', geometry: ring(600), properties: { kind: 'area' } }] });
  assert.equal(stored.status, 201);
});

test('a bad SkyFi date is 400, not 500', async () => {
  const d2 = await fs.mkdtemp(path.join(os.tmpdir(), 'litemap-'));
  const { server: s2 } = await createApp(loadConfig({ DATA_DIR: d2, SKYFI_API_KEY: 'sk-test', LITEMAP_AUTO_ADDRESS: '0' }));
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${s2.address().port}/api/v1/imagery/skyfi/archives`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ polygon: square(C, 50, 50), fromDate: 'not-a-date' }),
    });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error.code, 'invalid_request');
  } finally { s2.close(); await fs.rm(d2, { recursive: true, force: true }); }
});

test('HEAD works like GET without a body', async () => {
  const h = await fetch(`${base}/api/v1/health`, { method: 'HEAD' });
  assert.equal(h.status, 200);
  assert.equal(await h.text(), '');
  assert.match(h.headers.get('content-type'), /json/);
  assert.equal((await fetch(`${base}/openapi.json`, { method: 'HEAD' })).status, 200);
  const s = await call('POST', '/api/v1/sites', { name: 'Headed', view: { center: C, zoom: 17 } });
  const withKey = await fetch(`${base}/api/v1/sites/${s.body.id}`, { method: 'HEAD', headers: { 'X-API-Key': KEY } });
  assert.equal(withKey.status, 200);
  assert.equal((await fetch(`${base}/api/v1/sites/${s.body.id}`, { method: 'HEAD' })).status, 401);
  assert.equal((await fetch(`${base}/api/v1/measure`, { method: 'HEAD', headers: { 'X-API-Key': KEY } })).status, 405);
});

test('a 413 tells the client to close the connection', async () => {
  const net = await import('node:net');
  const port = server.address().port;
  const head = await new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1');
    let data = '';
    sock.on('connect', () => {
      sock.write(`POST /api/v1/measure HTTP/1.1\r\nHost: x\r\nX-API-Key: ${KEY}\r\nContent-Type: application/json\r\nContent-Length: 6500000\r\n\r\n`);
      sock.write(Buffer.alloc(6 * 1024 * 1024, 0x20));
    });
    sock.on('data', (d) => { data += d.toString('latin1'); if (data.includes('\r\n\r\n')) { sock.destroy(); resolve(data); } });
    sock.on('error', () => {});
    sock.on('close', () => resolve(data));
  });
  assert.match(head, /^HTTP\/1\.1 413 /);
  assert.match(head, /connection: close/i);
});

test('snapshot: city falls back to a satellite style explicitly; size rejects zero dimensions; docs are complete', async () => {
  const s = await call('POST', '/api/v1/sites', { name: 'Snap', view: { center: C, zoom: 17 } });
  const id = s.body.id;
  const city = await call('GET', `/api/v1/sites/${id}/snapshot?mapType=city`);
  assert.equal(city.status, 200);
  assert.ok(city.body.url.includes('/styles/v1/mapbox/satellite-v9/static/'), city.body.url);
  assert.equal(city.body.mapType, 'satellite');
  const streets = await call('GET', `/api/v1/sites/${id}/snapshot?mapType=streets`);
  assert.equal(streets.body.mapType, 'streets');
  assert.ok(streets.body.url.includes('/streets-v12/'));
  const zero = await call('GET', `/api/v1/sites/${id}/snapshot?size=0000x0000`);
  assert.ok(zero.body.url.includes('/600x400@2x'), zero.body.url);
  assert.ok((await call('GET', `/api/v1/sites/${id}/snapshot?size=10x10`)).body.url.includes('/10x10@2x'));

  const spec = (await call('GET', '/openapi.json', undefined, null)).body;
  assert.ok(spec.components.schemas.View.properties.mapType.enum.includes('city'));
  const op = spec.paths['/api/v1/sites/{siteId}/snapshot'].get;
  assert.match(op.description, /city/i);
  assert.ok(op.responses['400'] && op.responses['502'], 'snapshot documents 400 and 502');
  assert.match(op.parameters.find((p) => p.name === 'size').schema.pattern, /\[1-9\]/);
  const one = spec.paths['/api/v1/sites/{siteId}'];
  assert.ok(one.patch.responses['409'] && one.put.responses['409'], 'PUT/PATCH document 409');
  assert.ok(spec.paths['/api/v1/measure'].post.responses['413'], 'JSON bodies document 413');
  assert.match(spec.paths['/api/v1/sites'].get.parameters.find((p) => p.name === 'q').description, /address/i);
});
