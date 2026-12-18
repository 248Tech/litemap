import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Store, newId } from './store.js';
import { ObjectLibrary, MAX_IMAGE_BYTES } from './objects.js';
import { parseImagine, fetchAreaImage, editImage } from './imagine.js';
import { ModelLibrary } from './models.js';
import { buildGlb, fileStem } from '../public/js/modelfile.js';
import { buildOpenApi, API_VERSION } from './openapi.js';
import * as mapbox from './mapbox.js';
import { proxyMapbox, proxiedUrl, PLACEHOLDER_TOKEN, PROXY_PREFIX } from './mapbox-proxy.js';
import { imageryDatesAt, skyfiSearch, gibsDatesAt } from './imagery.js';
import { IMAGERY_SOURCES, IMAGERY_BY_ID } from '../public/js/imagery.js';
import {
  HttpError, normalizeFeature, normalizeFeatureList, normalizeSiteFields, presentSite, validateGeometry, lonLat,
} from './features.js';
import { measureGeometry, fitFootprint, largestFit, packFootprints, footprintRing, bboxCenter, distance } from '../public/js/geo.js';
import { REFERENCE_OBJECTS, REFERENCE_BY_ID } from '../public/js/references.js';
import { loadLocalCatalog } from './catalog.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};
const MAX_BODY = 5 * 1024 * 1024;
const MAX_PACK_WORK = 60e6; // cells x edges the packer may test per request (about 2 s of CPU)
const MAX_ANALYSIS_VERTICES = 500; // /fit, /pack and SkyFi search cost grows steeply with vertices; stored polygons may be larger

const sendJson = (res, status, body, headers = {}) => {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(data), ...headers });
  res.end(data);
};

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, 'payload_too_large', 'Request body exceeds 5 MB');
    chunks.push(c);
  }
  if (!size) throw new HttpError(400, 'invalid_request', 'Request body is required');
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
    throw new HttpError(400, 'invalid_json', 'Request body is not valid JSON');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid_request', 'Request body must be a JSON object');
  return body;
}

/** decodeURIComponent that answers a malformed escape (%E0) with a 400 instead of a URIError. */
const decode = (s) => {
  try { return decodeURIComponent(s); } catch { throw new HttpError(400, 'invalid_request', 'Malformed percent-encoding in the URL'); }
};

/** A rotation in degrees, or undefined when absent; anything that is not a finite number is a 400. */
const rotationOf = (body) => {
  const v = body.rotation;
  if (v == null) return undefined;
  const n = typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new HttpError(400, 'invalid_request', 'rotation must be a number of degrees');
  return n;
};

const vertexCount = (g) => g.coordinates.reduce((n, ring) => n + ring.length - 1, 0); // rings are closed: the last point repeats the first

async function readRaw(req, max) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > max) throw new HttpError(413, 'payload_too_large', `Image exceeds ${Math.round(max / 1048576)} MB`);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

/** Where a site is: the middle of its features, else its saved map view. */
export function siteLocation(site) {
  const pts = [];
  for (const f of site.features || []) {
    const g = f.geometry;
    if (g?.type === 'Point') pts.push(g.coordinates);
    else if (g?.type === 'LineString') pts.push(...g.coordinates);
    else if (g?.type === 'Polygon') pts.push(...g.coordinates[0]);
  }
  if (pts.length) return bboxCenter(pts);
  return site.view?.center || null;
}
const ADDRESS_REFRESH_M = 150; // re-look-up an automatic address once the site moves this far

export async function createApp(cfg, deps = {}) {
  const reverse = deps.reverseGeocode || ((pt) => mapbox.reverseGeocode(cfg.mapbox, pt));
  const store = await new Store(path.join(cfg.dataDir, 'sites.json')).load();
  await loadLocalCatalog(cfg.dataDir);
  const objects = await new ObjectLibrary(cfg.dataDir).load();
  const models = await new ModelLibrary(cfg.dataDir).load();
  const keyHashes = cfg.apiKeys.map(sha);

  const baseUrl = (req) => {
    if (cfg.publicUrl) return cfg.publicUrl.replace(/\/$/, '');
    const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0] || (req.socket.encrypted ? 'https' : 'http');
    return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
  };
  const withLinks = (req, site) => ({
    ...site,
    url: `${baseUrl(req)}/?site=${site.id}`,
    embedUrl: `${baseUrl(req)}/?embed=1&site=${site.id}`,
  });

  const authorized = (req) => {
    if (!keyHashes.length) return true;
    const auth = req.headers.authorization || '';
    const key = req.headers['x-api-key'] || (auth.startsWith('Bearer ') ? auth.slice(7) : null);
    if (!key) return false;
    const h = sha(key);
    return keyHashes.some((k) => crypto.timingSafeEqual(k, h));
  };

  const getSite = (id) => {
    const s = store.get(id);
    if (!s) throw new HttpError(404, 'not_found', `Site ${id} not found`);
    return s;
  };
  const getFeature = (site, fid) => {
    const i = site.features.findIndex((f) => f.id === fid);
    if (i < 0) throw new HttpError(404, 'not_found', `Feature ${fid} not found in site ${site.id}`);
    return i;
  };
  const touch = (site) => { site.updatedAt = new Date().toISOString(); return site; };

  /** True when an If-Match header (a bare or quoted updatedAt, or *) names the site's current version. */
  const matches = (site, header) => {
    return String(header).split(',').some((part) => {
      const h = part.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1');
      return h === '*' || h === site.updatedAt;
    });
  };
  const checkIfMatch = (site, header) => {
    if (header == null || header === '') return;
    if (!matches(site, header)) throw new HttpError(409, 'conflict', 'This site changed since you loaded it (If-Match does not match its updatedAt). Re-read it and try again.');
  };

  /**
   * Read-modify-write one site without lost updates. `build(base)` returns the replacement site and
   * may await (address lookup); sites are never mutated in place. After every await the site is
   * re-read: if it is gone the request is a 404 (a deleted site is never resurrected); if it was
   * replaced meanwhile, `If-Match` callers get a 409 and everyone else rebuilds from the new
   * version. The check and the put happen in the same synchronous step.
   */
  async function updateSite(id, ifMatch, build) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const base = getSite(id);
      checkIfMatch(base, ifMatch);
      const site = await build(base);
      const cur = getSite(id);
      if (cur !== base) { checkIfMatch(cur, ifMatch); continue; }
      if (site.updatedAt <= base.updatedAt) site.updatedAt = new Date(Date.parse(base.updatedAt) + 1).toISOString(); // If-Match tokens never repeat
      await store.put(site);
      return site;
    }
    throw new HttpError(409, 'conflict', 'This site is being changed by other requests. Try again.');
  }

  /**
   * Fill in an automatic address from the site's location. Best-effort: a lookup
   * failure never fails the request, and a typed-in (manual) address is never replaced.
   */
  const canAutoAddress = () => cfg.autoAddress && Boolean(deps.reverseGeocode || cfg.mapbox.serverToken);
  async function ensureAddress(site) {
    if (!canAutoAddress() || site.addressAuto === false) return false;
    const at = siteLocation(site);
    if (!at) return false;
    if (site.address && site.addressPoint && distance(at, site.addressPoint) < ADDRESS_REFRESH_M) return false;
    try {
      const address = await reverse(at);
      if (!address) return false;
      Object.assign(site, { address, addressAuto: true, addressPoint: [+at[0].toFixed(6), +at[1].toFixed(6)] });
      return true;
    } catch { return false; }
  }
  // Backfill sites saved before addresses existed (in the background, one at a time).
  const addressBackfill = (async () => {
    if (!canAutoAddress()) return;
    for (const s of store.list()) {
      if (s.address || s.addressAuto === false) continue;
      const live = store.get(s.id);
      if (!live) continue;
      const draft = { ...live };
      if (!(await ensureAddress(draft))) continue;
      if (store.get(s.id) !== live) continue; // edited or deleted while we looked it up: their version wins
      await store.put(draft);
    }
  })().catch(() => {});

  function resolveArea(body) {
    let g;
    if (body.polygon) {
      g = validateGeometry(body.polygon.type === 'Feature' ? body.polygon.geometry : body.polygon, 'Polygon');
    } else if (body.siteId && body.featureId) {
      const site = getSite(body.siteId);
      const f = site.features[getFeature(site, body.featureId)];
      if (f.geometry.type !== 'Polygon') throw new HttpError(400, 'invalid_request', 'featureId must reference an area (Polygon) feature');
      g = f.geometry;
    } else throw new HttpError(400, 'invalid_request', 'Provide `polygon`, or `siteId` and `featureId`');
    if (vertexCount(g) > MAX_ANALYSIS_VERTICES) throw new HttpError(400, 'invalid_request', `Area has too many vertices to analyze (limit ${MAX_ANALYSIS_VERTICES}). Simplify the outline.`);
    return g;
  }

  function resolveDims(body) {
    const tpl = body.templateId ? REFERENCE_BY_ID[body.templateId] : null;
    if (body.templateId && !tpl) throw new HttpError(400, 'invalid_request', `unknown templateId: ${body.templateId}`);
    const shape = body.shape ?? tpl?.shape ?? 'rect';
    if (!['rect', 'circle'].includes(shape)) throw new HttpError(400, 'invalid_request', 'shape must be rect or circle');
    const width = Number(body.width ?? tpl?.width);
    const length = shape === 'circle' ? width : Number(body.length ?? tpl?.length ?? width);
    const clearance = Number(body.clearance ?? 0);
    if (!(width > 0) || !(length > 0) || !(clearance >= 0)) throw new HttpError(400, 'invalid_request', 'width/length must be > 0 and clearance >= 0 (or give a templateId)');
    return { shape, width, length, clearance };
  }

  /* ---------------------------------------------------------------- routes */
  const routes = [];
  const route = (method, pattern, handler, opts = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}/?$`);
    routes.push({ method, re, keys, handler, public: !!opts.public });
  };

  route('GET', '/api/v1/health', () => ({
    status: 'ok', version: API_VERSION,
    mapbox: Boolean(cfg.mapbox.token),
    skyfi: Boolean(cfg.skyfi.apiKey),
    imagine: Boolean(cfg.openai.apiKey),
    authRequired: keyHashes.length > 0,
  }), { public: true });

  route('GET', '/api/v1/map/config', (_req, res) => {
    if (!cfg.mapbox.token) throw new HttpError(503, 'mapbox_not_configured', 'Mapbox is not configured. Set MAPBOX_TOKEN in .env and restart.');
    res.setHeader('Cache-Control', 'no-store');
    const proxy = cfg.mapbox.proxy ? { accessToken: PLACEHOLDER_TOKEN, proxy: PROXY_PREFIX.slice(0, -1) } : { accessToken: cfg.mapbox.token };
    return { provider: 'mapbox', ...proxy, styles: mapbox.STYLES, skyfi: Boolean(cfg.skyfi.apiKey), imagine: Boolean(cfg.openai.apiKey) };
  }, { public: true });

  route('GET', '/api/v1/reference-objects', () => ({ items: REFERENCE_OBJECTS }), { public: true });

  route('GET', '/api/v1/geocode', async (req, _res, { query }) => {
    const q = query.get('q');
    if (!q) throw new HttpError(400, 'invalid_request', 'q is required');
    return {
      results: await mapbox.geocode(cfg.mapbox, q, {
        language: query.get('language') || 'en', country: query.get('country'), proximity: query.get('proximity'),
        limit: Math.min(10, Math.max(1, Number(query.get('limit')) || 5)),
      }),
    };
  });

  route('GET', '/api/v1/imagery/sources', () => ({ items: IMAGERY_SOURCES, skyfi: Boolean(cfg.skyfi.apiKey) }), { public: true });

  route('GET', '/api/v1/imagery/dates', async (_req, _res, { query }) => {
    let point;
    if (query.get('siteId')) {
      const site = getSite(query.get('siteId'));
      const c = site.view?.center || site.features[0]?.properties.reference?.center || site.features[0]?.geometry.coordinates.flat(2).slice(0, 2);
      if (!c) throw new HttpError(400, 'invalid_request', 'Site has no view or features to locate it');
      point = lonLat(c);
    } else point = lonLat([query.get('lon'), query.get('lat')], 'lon/lat');
    return imageryDatesAt(point);
  });

  route('GET', '/api/v1/imagery/available-dates', async (_req, _res, { query }) => {
    const src = IMAGERY_BY_ID[query.get('source')];
    if (!src?.dated) throw new HttpError(400, 'invalid_request', 'source must be a daily (dated) layer, e.g. gibs-hls-s30');
    const point = lonLat([query.get('lon'), query.get('lat')], 'lon/lat');
    const days = Math.min(120, Math.max(7, Number(query.get('days')) || 45));
    return { source: src.id, point, dates: await gibsDatesAt(src, point, days) };
  });

  route('POST', '/api/v1/imagery/skyfi/archives', async (req) => {
    const body = await readJson(req);
    let aoi;
    if (Array.isArray(body.bbox)) {
      const [w, s, e, n] = body.bbox.map(Number);
      if (![w, s, e, n].every(Number.isFinite) || w >= e || s >= n) throw new HttpError(400, 'invalid_request', 'bbox must be [west, south, east, north]');
      aoi = { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
    } else aoi = resolveArea(body);
    return skyfiSearch(cfg.skyfi, aoi, body);
  });

  route('POST', '/api/v1/measure', async (req) => {
    const body = await readJson(req);
    let items;
    if (body.type === 'FeatureCollection') {
      if (!Array.isArray(body.features)) throw new HttpError(400, 'invalid_request', 'features must be an array');
      items = body.features.map((f, i) => {
        if (f?.properties?.reference || f?.properties?.kind === 'reference') {
          const n = normalizeFeature(f, i);
          return { id: n.id, geometry: n.geometry };
        }
        return { id: f?.id ?? null, geometry: validateGeometry(f?.geometry) };
      });
    } else if (body.type === 'Feature') {
      const n = body.properties?.reference ? normalizeFeature(body) : { id: body.id ?? null, geometry: validateGeometry(body.geometry) };
      items = [{ id: n.id, geometry: n.geometry }];
    } else items = [{ id: null, geometry: validateGeometry(body) }];
    const out = items.map(({ id, geometry }) => ({ id, geometryType: geometry.type, metrics: measureGeometry(geometry) }));
    const sum = (k) => Math.round(out.reduce((s, i) => s + (i.metrics[k] || 0), 0) * 1000) / 1000;
    return { items: out, totals: { lengthM: sum('lengthM'), areaM2: sum('areaM2'), perimeterM: sum('perimeterM') } };
  });

  route('POST', '/api/v1/footprint', async (req) => {
    const body = await readJson(req);
    return normalizeFeature({
      type: 'Feature',
      properties: {
        kind: 'reference', name: body.name,
        reference: { templateId: body.templateId, shape: body.shape, width: body.width, length: body.length, rotation: body.rotation, clearance: body.clearance, center: body.center, stageStairs: body.stageStairs, stageSkirt: body.stageSkirt, danceFloor: body.danceFloor },
      },
    });
  });

  route('POST', '/api/v1/fit', async (req) => {
    const body = await readJson(req);
    const area = resolveArea(body);
    const dims = resolveDims(body);
    const opts = { ...dims, allowRotation: body.allowRotation !== false, rotation: rotationOf(body) };
    const result = fitFootprint(area, opts);
    if (body.findLargest) result.largest = largestFit(area, opts);
    return result;
  });

  route('POST', '/api/v1/pack', async (req) => {
    const body = await readJson(req);
    const area = resolveArea(body);
    const dims = resolveDims(body);
    let r;
    try {
      r = packFootprints(area, { ...dims, rotation: rotationOf(body), maxWork: MAX_PACK_WORK });
    } catch (e) {
      if (e.code === 'too_many_cells') throw new HttpError(400, 'too_many_cells', e.message);
      throw e;
    }
    if (body.includeFootprints) {
      r.footprints = r.centers.slice(0, 5000).map((center) => ({
        type: 'Polygon', coordinates: [footprintRing({ center, shape: dims.shape, width: dims.width, length: dims.length, rotation: r.rotation })],
      }));
    }
    return r;
  });

  /* ---- uploaded objects (cut-out images with a real-world size) */
  const presentObject = (req, o) => ({ ...o, imageUrl: `${baseUrl(req)}/api/v1/objects/${o.id}/image` });

  route('GET', '/api/v1/objects', (req) => ({ items: objects.list().map((o) => presentObject(req, o)) }));

  route('POST', '/api/v1/objects', async (req, res, { query }) => {
    const ct = (req.headers['content-type'] || '').split(';')[0].trim();
    if (!/^image\/(png|webp|jpeg)$/.test(ct)) throw new HttpError(415, 'unsupported_media_type', 'Send the image bytes with Content-Type image/png, image/webp or image/jpeg');
    const buf = await readRaw(req, MAX_IMAGE_BYTES);
    const o = await objects.create(buf, { name: query.get('name'), width: query.get('width'), length: query.get('length') });
    res.statusCode = 201;
    return presentObject(req, o);
  });

  /* ---- AI Imagine: redraw a block of map tiles from a prompt, saved as a to-scale object */
  let imagining = 0;
  route('POST', '/api/v1/imagine', async (req, res) => {
    if (!cfg.openai.apiKey) throw new HttpError(503, 'ai_not_configured', 'AI Imagine needs OPENAI_API_KEY in .env (then restart the server).');
    const job = parseImagine(await readJson(req));
    if (imagining >= 2) throw new HttpError(429, 'busy', 'Two AI renders are already running. Try again in a minute.');
    imagining++;
    try {
      const image = await fetchAreaImage(cfg.mapbox, job.area);
      const png = await editImage(cfg.openai, image, job);
      const o = await objects.create(png, { name: `AI: ${job.prompt.slice(0, 70)}`, width: job.area.width, length: job.area.length });
      res.statusCode = 201;
      return { object: presentObject(req, o), area: job.area };
    } finally { imagining--; }
  });

  route('GET', '/api/v1/objects/:oid', (req, _res, { params }) => presentObject(req, objects.get(params.oid)));

  route('PATCH', '/api/v1/objects/:oid', async (req, _res, { params }) => presentObject(req, await objects.update(params.oid, await readJson(req))));

  route('DELETE', '/api/v1/objects/:oid', async (_req, res, { params }) => {
    await objects.remove(params.oid);
    res.writeHead(204).end();
  });

  // Public so map layers and <img> tags can load it; ids are unguessable and images are immutable.
  route('GET', '/api/v1/objects/:oid/image', async (req, res, { params }) => {
    const { object: o, data } = await objects.read(params.oid);
    res.writeHead(200, {
      'Content-Type': o.contentType, 'Content-Length': data.length,
      'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  }, { public: true });

  /* ---- 3D models (parametric tents from the 3D Modeler; placed as tent references, exported as .glb) */
  const presentModel = (req, m) => ({ ...m, glbUrl: `${baseUrl(req)}/api/v1/models/${m.id}/glb` });

  route('GET', '/api/v1/models', (req) => ({ items: models.list().map((m) => presentModel(req, m)) }));

  route('POST', '/api/v1/models', async (req, res) => {
    const m = await models.create(await readJson(req));
    res.statusCode = 201;
    return presentModel(req, m);
  });

  route('GET', '/api/v1/models/:mid', (req, _res, { params }) => presentModel(req, models.get(params.mid)));

  route('PATCH', '/api/v1/models/:mid', async (req, _res, { params }) => presentModel(req, await models.update(params.mid, await readJson(req))));

  route('DELETE', '/api/v1/models/:mid', async (_req, res, { params }) => {
    await models.remove(params.mid);
    res.writeHead(204).end();
  });

  route('GET', '/api/v1/models/:mid/glb', (req, res, { params }) => {
    const m = models.get(params.mid);
    const data = Buffer.from(buildGlb(m));
    res.writeHead(200, {
      'Content-Type': 'model/gltf-binary', 'Content-Length': data.length,
      'Content-Disposition': `attachment; filename="${fileStem(m.name)}.glb"`, 'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });

  route('GET', '/api/v1/sites', (req, _res, { query }) => {
    const q = (query.get('q') || '').toLowerCase();
    const tag = query.get('tag');
    const limit = Math.min(500, Math.max(1, Number(query.get('limit')) || 50));
    const offset = Math.max(0, Number(query.get('offset')) || 0);
    let items = store.list();
    if (q) items = items.filter((s) => `${s.name}\n${s.address || ''}\n${s.description}\n${s.tags.join(' ')}`.toLowerCase().includes(q));
    if (tag) items = items.filter((s) => s.tags.includes(tag));
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { total: items.length, items: items.slice(offset, offset + limit).map((s) => withLinks(req, presentSite(s, { withFeatures: false }))) };
  });

  route('POST', '/api/v1/sites', async (req, res) => {
    const body = await readJson(req);
    const fields = normalizeSiteFields(body);
    if (fields.address && !fields.view) {
      const [hit] = await mapbox.geocode(cfg.mapbox, fields.address, { limit: 1 });
      if (!hit) throw new HttpError(400, 'address_not_found', `Could not geocode: ${fields.address}`);
      fields.view = { center: hit.coordinate, zoom: 18 };
      fields.address = hit.formattedAddress || fields.address;
      if (!body.description) fields.description = hit.formattedAddress;
    }
    const now = new Date().toISOString();
    const site = { id: newId(), ...fields, createdAt: now, updatedAt: now };
    await ensureAddress(site);
    await store.put(site);
    res.statusCode = 201;
    return withLinks(req, presentSite(site));
  });

  route('GET', '/api/v1/sites/:id', (req, _res, { params }) => withLinks(req, presentSite(getSite(params.id))));

  route('PUT', '/api/v1/sites/:id', async (req, _res, { params }) => {
    getSite(params.id);
    const body = await readJson(req);
    const site = await updateSite(params.id, req.headers['if-match'], async (existing) => {
      const { name, address, addressAuto, addressPoint } = existing; // the address survives a PUT that leaves it out
      const fields = normalizeSiteFields(body, { name, address, addressAuto, addressPoint });
      const next = touch({ ...fields, id: existing.id, createdAt: existing.createdAt });
      await ensureAddress(next);
      return next;
    });
    return withLinks(req, presentSite(site));
  });

  route('PATCH', '/api/v1/sites/:id', async (req, _res, { params }) => {
    getSite(params.id);
    const body = await readJson(req);
    const site = await updateSite(params.id, req.headers['if-match'], async (existing) => {
      const next = touch(normalizeSiteFields(body, existing));
      await ensureAddress(next);
      return next;
    });
    return withLinks(req, presentSite(site));
  });

  route('DELETE', '/api/v1/sites/:id', async (_req, res, { params }) => {
    getSite(params.id);
    await store.delete(params.id);
    res.writeHead(204).end();
  });

  route('GET', '/api/v1/sites/:id/features', (_req, _res, { params }) => ({ type: 'FeatureCollection', features: getSite(params.id).features }));

  route('POST', '/api/v1/sites/:id/features', async (req, res, { params }) => {
    getSite(params.id);
    const body = await readJson(req);
    let f;
    await updateSite(params.id, undefined, (site) => {
      f = normalizeFeature(body, site.features.length);
      if (site.features.some((x) => x.id === f.id)) f.id = newId(6);
      return touch({ ...site, features: [...site.features, f] });
    });
    res.statusCode = 201;
    return f;
  });

  route('GET', '/api/v1/sites/:id/features/:fid', (_req, _res, { params }) => {
    const site = getSite(params.id);
    return site.features[getFeature(site, params.fid)];
  });

  route('PUT', '/api/v1/sites/:id/features/:fid', async (req, _res, { params }) => {
    const site = getSite(params.id);
    getFeature(site, params.fid);
    const body = await readJson(req);
    let f;
    await updateSite(params.id, undefined, (cur) => {
      const i = getFeature(cur, params.fid);
      f = normalizeFeature({ ...body, id: params.fid }, i);
      return touch({ ...cur, features: cur.features.map((x, j) => (j === i ? f : x)) });
    });
    return f;
  });

  route('DELETE', '/api/v1/sites/:id/features/:fid', async (_req, res, { params }) => {
    const site = getSite(params.id);
    getFeature(site, params.fid);
    await updateSite(params.id, undefined, (cur) => {
      const i = getFeature(cur, params.fid);
      return touch({ ...cur, features: cur.features.filter((_, j) => j !== i) });
    });
    res.writeHead(204).end();
  });

  route('GET', '/api/v1/sites/:id/geojson', (_req, res, { params }) => {
    const site = getSite(params.id);
    const fc = {
      type: 'FeatureCollection',
      properties: { siteId: site.id, name: site.name, address: site.address || '', description: site.description, exportedAt: new Date().toISOString() },
      features: site.features,
    };
    const safe = site.name.replace(/[^\w.-]+/g, '_').slice(0, 80) || 'site';
    const data = JSON.stringify(fc, null, 2);
    res.writeHead(200, { 'Content-Type': 'application/geo+json', 'Content-Disposition': `attachment; filename="${safe}.geojson"` });
    res.end(data);
  });

  route('GET', '/api/v1/sites/:id/snapshot', (req, res, { params, query }) => {
    const site = getSite(params.id);
    const visible = site.features.filter((f) => !f.properties.hidden);
    if (!visible.length && !site.view) throw new HttpError(400, 'invalid_request', 'Site has no visible features or view to snapshot');
    const size = /^[1-9]\d{1,3}x[1-9]\d{1,3}$/.test(query.get('size') || '') ? query.get('size') : '600x400';
    const mapType = mapbox.snapshotMapType(query.get('mapType'));
    const direct = mapbox.staticImageUrl(cfg.mapbox, {
      features: visible, center: site.view?.center, zoom: site.view?.zoom ?? 17, size, retina: query.get('retina') !== 'false', mapType,
    });
    const url = cfg.mapbox.proxy ? proxiedUrl(baseUrl(req), direct) : direct;
    if (query.get('format') === 'redirect') { res.writeHead(302, { Location: url }).end(); return; }
    return { url, mapType }; // mapType is the style actually rendered (city and unknown values give satellite)
  });

  /* --------------------------------------------------------------- serving */
  const corsFor = (req) => {
    const origin = req.headers.origin;
    if (cfg.corsOrigins.includes('*')) return '*';
    return origin && cfg.corsOrigins.includes(origin) ? origin : null;
  };

  async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
    if (pathname === '/' ) pathname = '/index.html';
    if (pathname === '/docs' || pathname === '/docs/') pathname = '/docs.html';
    if (pathname === '/modeler' || pathname === '/modeler/') pathname = '/modeler.html';
    const file = path.normalize(path.join(cfg.publicDir, decode(pathname)));
    if (!file.startsWith(cfg.publicDir + path.sep)) throw new HttpError(404, 'not_found', 'Not found');
    let data;
    try { data = await fs.readFile(file); } catch { throw new HttpError(404, 'not_found', 'Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      // Cross-origin isolation lets in-browser AI use several CPU threads (SharedArrayBuffer).
      // `credentialless` keeps cross-origin scripts, tiles and fonts working without CORP headers.
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    if (pathname.startsWith('/api/') || pathname === '/openapi.json') {
      const allow = corsFor(req);
      if (allow) {
        res.setHeader('Access-Control-Allow-Origin', allow);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, If-Match');
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Max-Age', '600');
      }
      if (req.method === 'OPTIONS') return res.writeHead(204).end();
    }

    if (pathname === '/openapi.json') return sendJson(res, 200, buildOpenApi(baseUrl(req)));
    if (!pathname.startsWith('/api/')) return serveStatic(req, res, pathname);

    if (cfg.mapbox.proxy && pathname.startsWith(PROXY_PREFIX)) {
      if (!authorized(req)) throw new HttpError(401, 'unauthorized', 'Missing or invalid API key (X-API-Key header or Bearer token)');
      return proxyMapbox(cfg.mapbox, req, res, pathname.slice(PROXY_PREFIX.length), url.searchParams);
    }

    let matchedPath = false;
    for (const r of routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      matchedPath = true;
      if (r.method !== (req.method === 'HEAD' ? 'GET' : req.method)) continue; // HEAD is GET; Node drops the body
      if (!r.public && !authorized(req)) throw new HttpError(401, 'unauthorized', 'Missing or invalid API key (X-API-Key header or Bearer token)');
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decode(m[i + 1])]));
      const result = await r.handler(req, res, { params, query: url.searchParams });
      if (!res.writableEnded && result !== undefined) sendJson(res, res.statusCode || 200, result);
      return;
    }
    if (matchedPath) throw new HttpError(405, 'method_not_allowed', `${req.method} not allowed on ${pathname}`);
    throw new HttpError(404, 'not_found', `No route for ${pathname}`);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : err.status || 500;
      if (status >= 500 && !(err instanceof HttpError)) console.error(err);
      if (res.headersSent) return res.end();
      // A 413 stops reading the body, so the socket is not reusable: say so instead of resetting it under the client.
      sendJson(res, status, { error: { code: err.code && typeof err.code === 'string' ? err.code : 'internal_error', message: status === 500 ? 'Internal server error' : err.message, ...(err.details ? { details: err.details } : {}) } }, status === 413 ? { Connection: 'close' } : {});
    });
  });

  return { server, store, objects, models, addressBackfill };
}
