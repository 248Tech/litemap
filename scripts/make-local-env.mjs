import fs from 'node:fs';

const envPath = new URL('../.env', import.meta.url);
const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
const token = (fs.readFileSync(envPath, 'utf8').match(/^MAPBOX_TOKEN=(.+)$/m) || [])[1]?.trim();

if (!token) {
  console.error('No MAPBOX_TOKEN in .env — refusing to write .env.local');
  process.exit(1);
}

const out = [
  '# Local-only dev instance (gitignored by the .env.* rule).',
  '# HOST=127.0.0.1: nothing off this machine can reach it.',
  '# No LITEMAP_API_KEY on purpose: the Mapbox proxy route requires the key, and the UI',
  '# has no way to supply one before the map initialises, so the map 401s and the',
  '# "Connect Mapbox" overlay covers the app.',
  `MAPBOX_TOKEN=${token}`,
  'PORT=8790',
  'HOST=127.0.0.1',
  'DATA_DIR=.local-data',
  'MAPBOX_PROXY=1',
  'CORS_ORIGINS=http://127.0.0.1:8790,http://localhost:8790',
  '',
];

fs.writeFileSync(new URL('../.env.local', import.meta.url), out.join('\n'));
console.log('wrote .env.local; token copied, length', token.length);
