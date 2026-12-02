import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/config.js';
import { createApp } from '../server/app.js';
import { PLACEHOLDER_TOKEN } from '../server/mapbox-proxy.js';

const TOKEN = 'pk.real-secret-token';
const KEY = 'test-key';
let server, base, dir, realFetch;
const seen = [];

before(async () => {
  realFetch = globalThis.fetch;
  // Fake Mapbox: echo the token back the way TileJSON does.
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input));
    if (!u.hostname.endsWith('mapbox.com')) return realFetch(input, init);
    seen.push(u);
    if (u.pathname.endsWith('.png')) return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), { headers: { 'content-type': 'image/png', 'cache-control': 'max-age=60' } });
    return Response.json({ tiles: [`https://api.mapbox.com/v4/x/{z}/{x}/{y}.webp?access_token=${u.searchParams.get('access_token')}`] });
  };
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'litemap-proxy-'));
  const cfg = loadConfig({ DATA_DIR: dir, MAPBOX_TOKEN: TOKEN, MAPBOX_PROXY: '1', LITEMAP_API_KEY: KEY, LITEMAP_AUTO_ADDRESS: '0' });
  ({ server } = await createApp(cfg));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  globalThis.fetch = realFetch;
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
});

const get = (p, key = KEY, init = {}) => realFetch(base + p, { ...init, headers: { ...(key ? { 'X-API-Key': key } : {}), ...init.headers } });

test('map config hands out a placeholder, never the real token', async () => {
  const body = await (await get('/api/v1/map/config', null)).json();
  assert.equal(body.accessToken, PLACEHOLDER_TOKEN);
  assert.equal(body.proxy, '/api/v1/mapbox');
  assert.ok(!JSON.stringify(body).includes(TOKEN));
});

test('proxy adds the real token upstream and scrubs it from responses', async () => {
  const res = await get(`/api/v1/mapbox/api/v4/mapbox.satellite.json?secure&access_token=${PLACEHOLDER_TOKEN}`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes(TOKEN), 'real token leaked to the browser');
  assert.ok(text.includes(PLACEHOLDER_TOKEN));
  const up = seen.at(-1);
  assert.equal(up.hostname, 'api.mapbox.com');
  assert.equal(up.searchParams.get('access_token'), TOKEN);
  assert.equal(up.searchParams.getAll('access_token').length, 1);
});

test('binary tiles pass through with cache headers', async () => {
  const res = await get('/api/v1/mapbox/api/v4/mapbox.satellite/3/1/2.png');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('cache-control'), 'max-age=60');
  assert.equal((await res.arrayBuffer()).byteLength, 4);
});

test('map-session check (no trailing slash) is allowed, or Mapbox GL blanks the map', async () => {
  assert.equal((await get('/api/v1/mapbox/api/map-sessions/v1?sku=abc')).status, 200);
  assert.equal((await get('/api/v1/mapbox/api/map-sessions/v1x')).status, 403);
});

test('proxy needs the API key', async () => {
  assert.equal((await get('/api/v1/mapbox/api/v4/mapbox.satellite.json', null)).status, 401);
});

test('proxy refuses paths and hosts outside the allowlist', async () => {
  for (const p of ['api/tokens/v2/me', 'api/uploads/v1/x', 'api/styles/v1/../../tokens/v2', 'api/styles/v1/%2e%2e/%2e%2e/tokens/v2', 'evil/v4/x.json', 'api', 'events/tokens/v2']) {
    assert.equal((await get(`/api/v1/mapbox/${p}`)).status, 403, p);
  }
  assert.equal((await get('/api/v1/mapbox/api/v4/x.json', KEY, { method: 'DELETE' })).status, 405);
  assert.equal((await get('/api/v1/mapbox/api/v4/x.json', KEY, { method: 'POST', body: '{}' })).status, 405);
});

test('snapshot URLs point at the proxy, without the token', async () => {
  const site = await (await get('/api/v1/sites', KEY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 's', view: { center: [-83, 42], zoom: 17 } }) })).json();
  const { url } = await (await get(`/api/v1/sites/${site.id}/snapshot`)).json();
  assert.ok(url.startsWith(`${base}/api/v1/mapbox/api/styles/v1/`), url);
  assert.ok(!url.includes(TOKEN));
  assert.ok(!url.includes('access_token'));
});
