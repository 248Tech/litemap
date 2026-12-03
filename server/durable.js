/*
 * Durable JSON files shared by the sites, objects and models stores.
 *
 * Writes go to a temp file that is fsynced, then renamed over the real file; the previous good
 * file is first copied to `<file>.bak`. Reads fall back to that `.bak` when the main file is
 * unparseable, and never throw because of a damaged file.
 */
import fs from 'node:fs/promises';

/**
 * Atomically replace `file` with `data` (a string). Rejects if anything fails (the old file stays).
 * `keepBackup: false` skips refreshing `.bak` (used right after a recovery from `.bak`, so the
 * good backup is not overwritten by the corrupt main file).
 */
export async function writeDurable(file, data, { keepBackup = true } = {}) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fh = await fs.open(tmp, 'w');
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally { await fh.close(); }
    if (keepBackup) {
      try { await fs.copyFile(file, `${file}.bak`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

const readParsed = async (file, arrayKey) => {
  const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a JSON object');
  if (arrayKey && parsed[arrayKey] != null && !Array.isArray(parsed[arrayKey])) throw new Error(`"${arrayKey}" is not a list`);
  return parsed;
};

/**
 * Load a JSON document. Returns `{ data, recovered }`:
 *  - main file parses: `{ data, recovered: false }`
 *  - main file missing: `{ data: null, recovered: false }` (a deleted file is not resurrected from .bak)
 *  - main file corrupt: use `.bak` (`recovered: true`), else `{ data: null, recovered: true }`; logs either way.
 */
export async function readDurable(file, label = file, arrayKey = null) {
  let first;
  try { return { data: await readParsed(file, arrayKey), recovered: false }; } catch (e) { first = e; }
  let bak;
  try { bak = await readParsed(`${file}.bak`, arrayKey); } catch (e) { bak = e; }
  if (first.code === 'ENOENT') return { data: null, recovered: false }; // first run (or deliberately deleted): start empty
  // corrupt main file: keep a copy for forensics, then fall back
  await fs.copyFile(file, `${file}.corrupt`).catch(() => {});
  if (!(bak instanceof Error)) {
    console.error(`[litemap] ${label} is unreadable (${first.message}); loaded the previous good copy from ${file}.bak. The damaged file was kept as ${file}.corrupt`);
    return { data: bak, recovered: true };
  }
  console.error(`[litemap] ${label} is unreadable (${first.message}) and ${file}.bak could not be used (${bak.code === 'ENOENT' ? 'no backup' : bak.message}). STARTING EMPTY. The damaged file was kept as ${file}.corrupt`);
  return { data: null, recovered: true };
}

/** A serialized write queue. A failed write rejects its caller but never blocks later writes. */
export class WriteChain {
  constructor() { this.tail = Promise.resolve(); }
  run(task) {
    const p = this.tail.catch(() => {}).then(task);
    this.tail = p;
    return p;
  }
}

/**
 * Undo a failed write's in-memory change for `id`, but only if nothing newer has been applied since
 * (`own` is the value this call set, or undefined for a delete). The id goes back to its last
 * *persisted* value (`committed`), not to whatever it held when the call started, which could
 * itself be another in-flight, doomed change. A newer in-flight write handles its own outcome.
 */
export function revert(map, committed, id, own) {
  if (own === undefined ? map.has(id) : map.get(id) !== own) return;
  const good = committed.get(id);
  if (good !== undefined) map.set(id, good); else map.delete(id);
}
