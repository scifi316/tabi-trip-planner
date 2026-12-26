// Opening hours for the trip's places (2.9), from OpenStreetMap through the Overpass API.
//
// Looked up in the background, a batch of places per request and at most one request a minute, then kept
// with the place and checked again every few weeks. Only the places' own coordinates are sent. An entry is
// used only when its name clearly matches; hours someone typed in are never replaced.
import { parseHours } from '../public/js/hours.js';

export const BATCH = 20;
export const NEAR_M = 150;               // how far from the pin to look: big sights are mapped as areas
const AGAIN_MS = 21 * 864e5;             // look again after three weeks
const ERROR_WAIT_MS = 15 * 60e3;

// Names compare without case, accents, spaces and punctuation: "Sensō-ji" and "Senso ji" are the same
export const plain = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const words = (s) => new Set(String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;
const PLAIN_WORDS = new Set(['the', 'tokyo', 'kyoto', 'osaka', 'japan', 'shop', 'store', 'cafe', 'restaurant', 'museum', 'temple', 'shrine', 'park', 'of', 'and', 'station', 'market', 'main', 'branch']);

// How well an OpenStreetMap entry's names match a place's: 3 the same, 2 one contains the other, 1 the same
// telling words, 0 not enough to say
export function nameMatch(name, tags) {
  const a = plain(name);
  if (a.length < 2) return 0;
  let best = 0;
  for (const k of ['name', 'name:en', 'name:ja', 'name:ja-Latn', 'name:ja_rm', 'alt_name', 'alt_name:en', 'official_name', 'official_name:en', 'short_name', 'old_name']) {
    for (const one of String(tags[k] || '').split(';')) {
      const b = plain(one);
      if (b.length < 2) continue;
      if (a === b) return 3;
      const short = a.length < b.length ? a : b, long = short === a ? b : a;
      if (long.includes(short) && short.length >= (CJK.test(short) ? 3 : 5) && short.length / long.length >= 0.4 && !PLAIN_WORDS.has(short)) best = Math.max(best, 2);
      const wa = [...words(name)].filter((w) => !PLAIN_WORDS.has(w)), wb = new Set([...words(one)].filter((w) => !PLAIN_WORDS.has(w)));
      if (wa.length >= 2 && wb.size >= 2 && wa.filter((w) => wb.has(w)).length / Math.max(wa.length, wb.size) >= 0.66) best = Math.max(best, 1);
    }
  }
  return best;
}
const metres = (a, b) => { const r = Math.PI / 180, x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r; return Math.hypot(x, y) * 6371e3; };

// The entry that is this place, if one clearly is: best name first, then nearest
export function pickEntry(place, elements) {
  return elements.map((e) => ({ e, at: { lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon } }))
    .filter(({ e, at }) => e.tags?.opening_hours && Number.isFinite(at.lat) && Number.isFinite(at.lng))
    .map((x) => ({ ...x, m: nameMatch(place.name, x.e.tags), d: metres(place, x.at) }))
    .filter((x) => x.m && x.d < (x.e.type === 'node' ? NEAR_M * 1.2 : 1500)) // the middle of a large park can be far from its pin
    .sort((a, b) => b.m - a.m || a.d - b.d)[0]?.e || null;
}

export const queryFor = (places) => `[out:json][timeout:40];(${places.map((p) => `nwr(around:${NEAR_M},${p.lat.toFixed(4)},${p.lng.toFixed(4)})[opening_hours][name];`).join('')});out tags center;`;

export function createHours({ db, now = Date.now, ua, url = 'https://overpass-api.de/api/interpreter', onChange = () => {}, fetcher = (...a) => fetch(...a) }) {
  let busy = false, waitUntil = 0;
  // Never looked up first, then the oldest
  const due = () => db.prepare(`SELECT id, name, lat, lng, hours, hours_at FROM places WHERE removed_at IS NULL AND status != 'vetoed' AND COALESCE(hours_src, '') != 'user'
    AND (hours_at IS NULL OR hours_at < ?) ORDER BY hours_at IS NOT NULL, hours_at LIMIT ?`).all(now() - AGAIN_MS, BATCH);

  async function tick() {
    if (busy || now() < waitUntil) return 0;
    const places = due();
    if (!places.length) return 0;
    busy = true;
    try {
      const r = await fetcher(url, { method: 'POST', headers: { 'User-Agent': ua, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(queryFor(places))}`, signal: AbortSignal.timeout(50000) });
      if (!r.ok) throw new Error(`Overpass returned ${r.status}`);
      const j = await r.json();
      if (!Array.isArray(j.elements) || j.remark) throw new Error(`Overpass: ${String(j.remark || 'no answer').slice(0, 120)}`);
      const changed = [];
      for (const p of places) {
        const e = pickEntry(p, j.elements), hours = e && parseHours(e.tags.opening_hours) ? e.tags.opening_hours.trim() : null;
        // Only if it's still the same place: it may have been moved, renamed or given hours meanwhile
        const done = db.prepare(`UPDATE places SET hours = ?, hours_src = ?, hours_at = ? WHERE id = ? AND name = ? AND lat = ? AND lng = ? AND COALESCE(hours_src, '') != 'user'`)
          .run(hours, hours ? 'osm' : null, now(), p.id, p.name, p.lat, p.lng);
        if (done.changes && (p.hours || null) !== hours) changed.push(p.id);
      }
      if (changed.length) onChange(changed);
      return places.length;
    } catch (e) {
      waitUntil = now() + ERROR_WAIT_MS; // busy or down: leave it alone for a while
      console.log(`[hours] lookup failed, trying again later: ${e.message}`);
      return 0;
    } finally { busy = false; }
  }
  return { tick };
}
