/*
 * 3D model library: parametric tent models made in the 3D Modeler, kept as
 * `litemap-model` documents in <dataDir>/models.json. A model is placed on a
 * site as an ordinary tent reference (size, `reference.tent`, colour), so it
 * keeps its 3D look on the map, and it exports as a .glb for other tools.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { newId } from './store.js';
import { writeDurable, readDurable, revert, WriteChain } from './durable.js';
import { HttpError, validateTent } from './features.js';
import { makeModelDoc, parseModelDoc } from '../public/js/modelfile.js';

export const MODEL_ID_RE = /^[\w-]{6,32}$/;
const bad = (msg) => { throw new HttpError(400, 'invalid_request', msg); };

/** Accepts a `litemap-model` document or the bare fields; strict about the tent settings. */
export function readModelBody(body) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) bad('body must be a JSON object');
  try {
    if (body.tent != null) validateTent(body.tent);
    return body.format ? parseModelDoc(body) : makeModelDoc(body);
  } catch (e) {
    if (e instanceof HttpError) return bad(e.message.replace(/reference.tent/g, 'tent'));
    return bad(e.message);
  }
}

export class ModelLibrary {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'models.json');
    this.items = new Map();
    this.committed = new Map();
    this.writes = new WriteChain();
    this.protectBackup = false;
  }

  async load() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const { data, recovered } = await readDurable(this.file, 'models.json', 'models');
    for (const m of data?.models || []) this.items.set(m.id, m);
    this.committed = new Map(this.items);
    this.protectBackup = recovered;
    return this;
  }

  /** Snapshot taken when the write runs; a failure rejects this call only, later writes still go through. */
  persist() {
    return this.writes.run(async () => {
      const snap = new Map(this.items);
      await writeDurable(this.file, JSON.stringify({ version: 1, models: [...snap.values()] }), { keepBackup: !this.protectBackup });
      this.committed = snap;
      this.protectBackup = false;
    });
  }

  /** Run persist(); if it fails, put `id` back to its last persisted value (see revert) and rethrow. `own` is the value just set (undefined for a delete). */
  async commit(id, own) {
    try { await this.persist(); } catch (e) { revert(this.items, this.committed, id, own); throw e; }
  }

  list() { return [...this.items.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
  get(id) {
    const m = MODEL_ID_RE.test(id) ? this.items.get(id) : null;
    if (!m) throw new HttpError(404, 'not_found', `Model ${id} not found`);
    return m;
  }

  async create(body) {
    const doc = readModelBody(body);
    const now = new Date().toISOString();
    const m = { id: newId(9), ...doc, createdAt: now, updatedAt: now };
    this.items.set(m.id, m);
    await this.commit(m.id, m);
    return m;
  }

  async update(id, body) {
    const m = this.get(id);
    if (body == null || typeof body !== 'object' || Array.isArray(body)) bad('body must be a JSON object');
    const { id: _i, createdAt: _c, updatedAt: _u, ...mine } = m;
    const merged = readModelBody({ ...mine, ...body });
    const next = { ...m, ...merged, updatedAt: new Date().toISOString() };
    if (!merged.tent) next.tent = null;
    this.items.set(id, next);
    await this.commit(id, next);
    return next;
  }

  async remove(id) {
    this.get(id);
    this.items.delete(id);
    await this.commit(id, undefined);
  }
}
