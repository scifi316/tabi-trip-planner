// Places nearby (TA-75): the kinds of place and distances on offer, used by the server (which map tags to ask
// for) and the app (the buttons). No DOM here, so it can be tested on its own.
export const KINDS = [
  { id: 'sights', label: 'Sights', tags: ['tourism:attraction', 'tourism:museum', 'tourism:gallery', 'tourism:viewpoint', 'tourism:zoo', 'tourism:aquarium', 'tourism:theme_park', 'historic:castle', 'historic:monument', 'historic:ruins', 'amenity:place_of_worship'] },
  { id: 'food', label: 'Food', tags: ['amenity:restaurant', 'amenity:fast_food', 'amenity:food_court'] },
  { id: 'cafes', label: 'Cafés and bars', tags: ['amenity:cafe', 'amenity:bar', 'amenity:pub', 'shop:bakery', 'shop:confectionery', 'shop:pastry'] },
  { id: 'shops', label: 'Shops', tags: ['shop:department_store', 'shop:mall', 'shop:gift', 'shop:books', 'shop:toys', 'shop:games', 'shop:anime', 'shop:electronics', 'shop:clothes', 'shop:variety_store', 'shop:second_hand', 'amenity:marketplace'] },
  { id: 'parks', label: 'Parks', tags: ['leisure:park', 'leisure:garden', 'leisure:nature_reserve', 'natural:beach', 'natural:peak'] },
  { id: 'fun', label: 'Fun and baths', tags: ['amenity:public_bath', 'leisure:amusement_arcade', 'leisure:bowling_alley', 'amenity:karaoke_box', 'amenity:cinema', 'amenity:theatre', 'amenity:arts_centre'] },
];
export const RADII = [300, 500, 1000, 2000]; // metres
export const LIMIT = 50; // the closest this many

// The spot sent to the search service is rounded to about 100 m: enough to search by, not someone's exact place,
// and people standing near each other share one saved answer.
export const roundSpot = (n) => Math.round(n * 1000) / 1000;
export const ROUND_M = 90; // the most the rounding can move the spot, added to the distance asked for

const WORDS = { place_of_worship: 'Temple, shrine or church', fast_food: 'Fast food', public_bath: 'Public bath', karaoke_box: 'Karaoke', amusement_arcade: 'Arcade', arts_centre: 'Arts centre', attraction: 'Attraction' };
export const kindWord = (k) => WORDS[k] || String(k || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

// Distance from the exact spot (which never leaves the phone), closest first, and nothing past the radius
export function closest(results, spot, radius, distance) {
  return results.map((r) => ({ ...r, away: distance(spot, r) })).filter((r) => r.away <= radius).sort((a, b) => a.away - b.away);
}
// Is this one already in the trip? Restaurants share buildings, so being close isn't enough (as it is when
// importing): it has to have the same name, or be the very same spot.
const norm = (n) => String(n || '').trim().toLowerCase();
export function inTrip(r, places, distance) {
  for (const p of places) { const d = distance(p, r); if (d < 2 || (d < 150 && norm(p.name) === norm(r.name))) return p; }
  return null;
}
export const awayText = (m) => (m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`);
