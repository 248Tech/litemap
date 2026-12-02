/*
 * Mapbox proxy (MAPBOX_PROXY=1): the browser never sees the real token.
 *
 * The client rewrites https://api.mapbox.com/<path> to /api/v1/mapbox/api/<path>
 * (and events.mapbox.com to /api/v1/mapbox/events/...). This route puts the server
 * token on the request and replaces it in any text response (TileJSON and style JSON
 * echo access_token in their tile URLs) with a placeholder.
 */
import { HttpError } from './features.js';

// Looks like a public token so Mapbox GL accepts it; carries no access.
export const PLACEHOLDER_TOKEN = 'pk.eyJ1IjoibGl0ZW1hcC1wcm94eSJ9.proxied';
export const PROXY_PREFIX = '/api/v1/mapbox/';

const HOSTS = { api: 'api.mapbox.com', events: 'events.mapbox.com' };
// Only what the map, search and snapshots use: no account, token, upload or dataset APIs.
const ALLOW = {
  api: /^(styles\/v1|fonts\/v1|v4|raster\/v1|rasterarrays\/v1|models\/v1|3dtiles\/v1|search\/geocode\/v6|map-sessions\/v1)(\/|$)/,
  events: /^events\/v2(\/|$)/,
};
const POST_OK = { api: /^map-sessions\/v1(\/|$)/, events: /^events\/v2(\/|$)/ };
const MAX_POST = 64 * 1024;
const TEXTUAL = /json|text|javascript|xml/i;

async function readSmall(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_POST) throw new HttpError(413, 'payload_too_large', 'Request body too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/** `rest` is the still-encoded path after PROXY_PREFIX, e.g. "api/v4/mapbox.satellite/3/1/2.webp". */
export async function proxyMapbox(mb, req, res, rest, query) {
  if (!mb.serverToken) throw new HttpError(503, 'mapbox_not_configured', 'Mapbox is not configured.');
  const slash = rest.indexOf('/');
  const hostKey = rest.slice(0, slash), path = rest.slice(slash + 1);
  if (slash < 0 || !HOSTS[hostKey] || /%2e|%2f|%5c|\.\.|\\/i.test(path) || !ALLOW[hostKey].test(path)) {
    throw new HttpError(403, 'forbidden', 'This Mapbox path is not allowed through the proxy');
  }
  const post = req.method === 'POST';
  if (!(req.method === 'GET' || req.method === 'HEAD' || (post && POST_OK[hostKey].test(path)))) {
    throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
  }

  const u = new URL(`https://${HOSTS[hostKey]}/${path}`);
  for (const [k, v] of query) if (k !== 'access_token') u.searchParams.append(k, v);
  u.searchParams.set('access_token', mb.serverToken);

  const headers = { accept: req.headers.accept || '*/*' };
  if (post && req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
  let up;
  try {
    up = await fetch(u, { method: post ? 'POST' : 'GET', headers, body: post ? await readSmall(req) : undefined, signal: AbortSignal.timeout(20000) });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, 'mapbox_upstream', 'Could not reach Mapbox');
  }

  const type = up.headers.get('content-type') || 'application/octet-stream';
  let body = Buffer.from(await up.arrayBuffer());
  if (TEXTUAL.test(type)) body = Buffer.from(body.toString('utf8').replaceAll(mb.serverToken, PLACEHOLDER_TOKEN));
  const out = { 'Content-Type': type, 'Content-Length': body.length, 'X-Content-Type-Options': 'nosniff' };
  for (const h of ['cache-control', 'expires', 'last-modified']) { const v = up.headers.get(h); if (v) out[h] = v; }
  res.writeHead(up.status, out);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/** Same-origin version of a Mapbox URL (token removed), for links handed to the browser. */
export function proxiedUrl(base, mapboxUrl) {
  const u = new URL(mapboxUrl);
  u.searchParams.delete('access_token');
  return `${base}${PROXY_PREFIX}${u.hostname.split('.')[0]}${u.pathname}${u.search}`;
}
