/* Tiny JSON-file store with atomic, durable, serialized writes. Good for thousands of sites. */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeDurable, readDurable, WriteChain } from './durable.js';

export const newId = (bytes = 9) => crypto.randomBytes(bytes).toString('base64url');

export class Store {
  constructor(file) {
    this.file = file;
    this.sites = new Map();
    this.writes = new WriteChain();
    this.protectBackup = false; // true after recovering from .bak: don't overwrite it with the damaged file
  }

  async load() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const { data, recovered } = await readDurable(this.file, path.basename(this.file));
    for (const s of data?.sites || []) this.sites.set(s.id, s);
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
      const snapshot = JSON.stringify({ version: 1, sites: [...this.sites.values()] });
      await writeDurable(this.file, snapshot, { keepBackup: !this.protectBackup });
      this.protectBackup = false;
    });
  }

  list() { return [...this.sites.values()]; }
  get(id) { return this.sites.get(id) || null; }

  /** Insert or replace a site. If the write fails the in-memory change is undone and this rejects. */
  async put(site) {
    const prev = this.sites.get(site.id);
    this.sites.set(site.id, site);
    try {
      await this.persist();
    } catch (e) {
      if (this.sites.get(site.id) === site) {
        if (prev) this.sites.set(site.id, prev); else this.sites.delete(site.id);
      }
      throw e;
    }
    return site;
  }

  async delete(id) {
    const prev = this.sites.get(id);
    if (!prev) return false;
    this.sites.delete(id);
    try {
      await this.persist();
    } catch (e) {
      if (!this.sites.has(id)) this.sites.set(id, prev);
      throw e;
    }
    return true;
  }
}
