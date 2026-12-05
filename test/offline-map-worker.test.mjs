// TA-73 (GitHub #55): MapLibre's worker starts from a copy fetched through the service worker, so the
// map's clustering (and drawing saved map areas) works offline. Chromium doesn't send a worker's own
// script request through the service worker, and MapLibre 6 asks for maplibre-gl-worker.mjs?v=…, which
// isn't what's cached: offline, "Worker failed to load" and no clusters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
test('TA-73: the map’s worker comes from the cached file, as a blob, before the map starts', () => {
  const map = read('public/js/map.js'), main = read('public/js/main.js'), sw = read('public/sw.js');
  assert.match(map, /export async function prepareWorker\(\) \{[\s\S]*?fetch\('\/vendor\/maplibre-gl\/maplibre-gl-worker\.mjs'\)[\s\S]*?maplibregl\.setWorkerUrl\(URL\.createObjectURL\(new Blob\(/);
  assert.match(main, /await m\.prepareWorker\(\);[^\n]*\n\s*m\.initMap\(\);/, 'set up before the map is made');
  assert.ok(sw.includes("'/vendor/maplibre-gl/maplibre-gl-worker.mjs'"), 'the worker file is in the offline shell');
  // The MapLibre we ship takes a worker URL this way
  const ml = read('node_modules/maplibre-gl/dist/maplibre-gl.mjs');
  assert.match(ml, /setWorkerUrl/);
});
