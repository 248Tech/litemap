import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.js';
import { ObjectLibrary } from '../server/objects.js';
import { ModelLibrary } from '../server/models.js';

let dir, file;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'litemap-store-')); file = path.join(dir, 'sites.json'); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

const site = (id, extra = {}) => ({ id, name: id, updatedAt: '2026-01-01T00:00:00.000Z', ...extra });
const onDisk = async (f = file) => JSON.parse(await fs.readFile(f, 'utf8'));

/** Make the next `n` renames fail, like a Windows EPERM from an antivirus scanner. */
function failRenames(n) {
  const real = fs.rename;
  let left = n;
  fs.rename = async (...a) => {
    if (left-- > 0) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
    return real(...a);
  };
  return () => { fs.rename = real; };
}

/** Run fn with console.error captured; returns the captured lines. */
async function captureErrors(fn) {
  const lines = [];
  const orig = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  try { await fn(); } finally { console.error = orig; }
  return lines;
}

test('a failed write rejects, rolls memory back, and does not poison later writes', async () => {
  const store = await new Store(file).load();
  await store.put(site('a'));
  const restore = failRenames(1);
  try {
    await assert.rejects(store.put(site('b')), /EPERM/);
    assert.equal(store.get('b'), null, 'failed put is rolled back in memory');
    await store.put(site('c'));
  } finally { restore(); }
  assert.deepEqual([...store.sites.keys()].sort(), ['a', 'c']);
  assert.deepEqual((await onDisk()).sites.map((s) => s.id).sort(), ['a', 'c'], 'memory equals disk');
});

test('a failed overwrite restores the previous object; a failed delete restores the site', async () => {
  const store = await new Store(file).load();
  const v1 = site('a', { name: 'one' });
  await store.put(v1);
  let restore = failRenames(1);
  try { await assert.rejects(store.put(site('a', { name: 'two' }))); } finally { restore(); }
  assert.equal(store.get('a'), v1);
  restore = failRenames(1);
  try { await assert.rejects(store.delete('a')); } finally { restore(); }
  assert.equal(store.get('a'), v1);
  assert.equal(await store.delete('a'), true);
  assert.deepEqual((await onDisk()).sites, []);
});

test('writes keep a .bak of the previous good file and leave no temp files', async () => {
  const store = await new Store(file).load();
  await store.put(site('a'));
  await store.put(site('b'));
  assert.deepEqual((await onDisk(`${file}.bak`)).sites.map((s) => s.id), ['a']);
  assert.deepEqual((await fs.readdir(dir)).filter((n) => n.endsWith('.tmp')), []);
});

test('a corrupt sites.json loads from .bak', async () => {
  const s = await new Store(file).load();
  await s.put(site('a'));
  await s.put(site('b'));
  await fs.writeFile(file, '{"version":1,"sites":[{"id":"a"'); // truncated
  let store;
  const errs = await captureErrors(async () => { store = await new Store(file).load(); });
  assert.deepEqual([...store.sites.keys()], ['a']);
  assert.ok(errs.some((e) => /sites\.json/.test(e) && /\.bak/.test(e)), 'logs the fallback');
  // the first write after recovery must not overwrite the good .bak with the corrupt main file
  await store.put(site('z'));
  assert.deepEqual((await onDisk(`${file}.bak`)).sites.map((x) => x.id), ['a']);
  assert.deepEqual((await onDisk()).sites.map((x) => x.id).sort(), ['a', 'z']);
});

test('a corrupt sites.json with no usable .bak starts empty, logs, and does not throw', async () => {
  await fs.writeFile(file, 'not json at all');
  let store;
  const errs = await captureErrors(async () => { store = await new Store(file).load(); });
  assert.equal(store.list().length, 0);
  assert.ok(errs.some((e) => /sites\.json/.test(e)), 'logs clearly');
  await store.put(site('a'));
  assert.equal((await onDisk()).sites.length, 1);
});

test('object and model libraries recover after a failed write and roll memory back', async () => {
  const png = Buffer.alloc(40);
  png.writeUInt32BE(0x89504e47, 0); png.write('IHDR', 12, 'ascii'); png.writeUInt32BE(10, 16); png.writeUInt32BE(10, 20);
  const objs = await new ObjectLibrary(dir).load();
  let restore = failRenames(1);
  try {
    await assert.rejects(objs.create(png, { name: 'x', width: 2 }), /EPERM/);
    assert.equal(objs.list().length, 0, 'failed create is rolled back');
    const o = await objs.create(png, { name: 'y', width: 2 });
    assert.deepEqual((await onDisk(path.join(dir, 'objects.json'))).objects.map((x) => x.id), [o.id]);
  } finally { restore(); }
  const [o] = objs.list();
  restore = failRenames(1);
  try {
    await assert.rejects(objs.update(o.id, { name: 'renamed' }), /EPERM/);
    assert.equal(objs.get(o.id).name, 'y', 'failed update is rolled back');
  } finally { restore(); }
  restore = failRenames(1);
  try {
    await assert.rejects(objs.remove(o.id), /EPERM/);
    assert.equal(objs.get(o.id).id, o.id, 'failed remove is rolled back');
    assert.equal((await objs.read(o.id)).data.length, png.length, 'and the image file is still there');
  } finally { restore(); }

  const models = await new ModelLibrary(dir).load();
  restore = failRenames(1);
  try {
    await assert.rejects(models.create({ name: 'Tent', width: 6, length: 9 }), /EPERM/);
    assert.equal(models.list().length, 0);
    const m = await models.create({ name: 'Tent', width: 6, length: 9 });
    assert.deepEqual((await onDisk(path.join(dir, 'models.json'))).models.map((x) => x.id), [m.id]);
  } finally { restore(); }
});

test('two overlapping puts to one id that both fail leave memory equal to disk (the last good value)', async () => {
  const store = await new Store(file).load();
  const v1 = site('a', { name: 'v1' });
  await store.put(v1);
  const restore = failRenames(2);
  try {
    const A = store.put(site('a', { name: 'v2-A' }));
    const B = store.put(site('a', { name: 'v3-B' })); // built on A's unpersisted object
    await assert.rejects(A, /EPERM/);
    await assert.rejects(B, /EPERM/);
  } finally { restore(); }
  assert.equal(store.get('a'), v1, 'failed changes are not left live');
  assert.equal((await onDisk()).sites[0].name, 'v1');
  await store.put(site('b'));
  assert.deepEqual((await onDisk()).sites.map((s) => `${s.id}:${s.name}`).sort(), ['a:v1', 'b:b'], 'and the next write does not flush them');
  assert.equal(store.get('a').name, 'v1');
});

test('overlapping puts where only the first fails keep the later value in memory and on disk', async () => {
  const store = await new Store(file).load();
  await store.put(site('a', { name: 'v1' }));
  const restore = failRenames(1);
  try {
    const A = store.put(site('a', { name: 'v2-A' }));
    const B = store.put(site('a', { name: 'v3-B' }));
    await assert.rejects(A, /EPERM/);
    await B;
  } finally { restore(); }
  assert.equal(store.get('a').name, 'v3-B');
  assert.equal((await onDisk()).sites[0].name, 'v3-B');
});

test('overlapping failing updates in the model and object libraries also end at the last good value', async () => {
  const models = await new ModelLibrary(dir).load();
  const m = await models.create({ name: 'Tent', width: 6, length: 9 });
  let restore = failRenames(2);
  try {
    const A = models.update(m.id, { name: 'A' });
    const B = models.update(m.id, { name: 'B' });
    await assert.rejects(A, /EPERM/);
    await assert.rejects(B, /EPERM/);
  } finally { restore(); }
  assert.equal(models.get(m.id).name, m.name);
  assert.equal((await onDisk(path.join(dir, 'models.json'))).models[0].name, m.name);

  const png = Buffer.alloc(40);
  png.writeUInt32BE(0x89504e47, 0); png.write('IHDR', 12, 'ascii'); png.writeUInt32BE(10, 16); png.writeUInt32BE(10, 20);
  const objs = await new ObjectLibrary(dir).load();
  const o = await objs.create(png, { name: 'orig', width: 2 });
  restore = failRenames(2);
  try {
    const A = objs.update(o.id, { name: 'A' });
    const B = objs.update(o.id, { name: 'B' });
    await assert.rejects(A, /EPERM/);
    await assert.rejects(B, /EPERM/);
  } finally { restore(); }
  assert.equal(objs.get(o.id).name, 'orig');
  assert.equal((await onDisk(path.join(dir, 'objects.json'))).objects[0].name, 'orig');
});

test('a sites.json of the wrong shape falls back to .bak instead of throwing at startup', async () => {
  const s = await new Store(file).load();
  await s.put(site('a'));
  await s.put(site('b'));
  await fs.writeFile(file, '{"version":1,"sites":5}');
  let store;
  const errs = await captureErrors(async () => { store = await new Store(file).load(); });
  assert.deepEqual([...store.sites.keys()], ['a']);
  assert.ok(errs.some((e) => /\.bak/.test(e)));
  await fs.writeFile(file, '{"version":1,"sites":{"x":1}}');
  await fs.rm(`${file}.bak`);
  await captureErrors(async () => { store = await new Store(file).load(); });
  assert.equal(store.list().length, 0, 'wrong shape and no backup: start empty');
});
