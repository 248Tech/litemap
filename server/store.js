/* Tiny JSON-file store with atomic, durable, serialized writes. Good for thousands of sites. */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeDurable, readDurable, revert, WriteChain } from './durable.js';

export const newId = (bytes = 9) => crypto.randomBytes(bytes).toString('base64url');

export class Store {
  constructor(file) {
    this.file = file;
    this.sites = new Map();
    this.committed = new Map(); // id -> the value last written to disk successfully
    this.writes = new WriteChain();
    this.protectBackup = false; // true after recovering from .bak: don't overwrite it with the damaged file
  }

  async load() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const { data, recovered } = await readDurable(this.file, path.basename(this.file), 'sites');
    for (const s of data?.sites || []) this.sites.set(s.id, s);
    this.committed = new Map(this.sites);
    this.protectBackup = recovered;
    return this;
  }

  /**
   * Write the current in-memory state. The snapshot is taken when the write runs (not when it
   * is queued), so a write that follows a rolled-back failure never resurrects the failed change.
   * A failure rejects this call only; later calls still write.
   */
  persist() {
    return this.writes.run(async () => {
      const snap = new Map(this.sites);
      await writeDurable(this.file, JSON.stringify({ version: 1, sites: [...snap.values()] }), { keepBackup: !this.protectBackup });
      this.committed = snap;
      this.protectBackup = false;
    });
  }

  list() { return [...this.sites.values()]; }
  get(id) { return this.sites.get(id) || null; }

  /** Insert or replace a site. If the write fails the in-memory change is undone and this rejects. */
  async put(site) {
    this.sites.set(site.id, site);
    try {
      await this.persist();
    } catch (e) {
      revert(this.sites, this.committed, site.id, site);
      throw e;
    }
    return site;
  }

  async delete(id) {
    if (!this.sites.delete(id)) return false;
    try {
      await this.persist();
    } catch (e) {
      revert(this.sites, this.committed, id, undefined);
      throw e;
    }
    return true;
  }
}
