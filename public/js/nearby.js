// Places nearby (TA-75): pick someone who's sharing their location (or yourself), a kind of place and a
// distance, and see what's around them, listed here and pinned on the map. Tap one to add it to the trip.
import { state, on, emit, api, userById, today, tripDays, validLoc } from './store.js';
import { openSheet, esc, icon, avatar, ago, distanceM } from './ui.js';
import { myPosition, locateOnce } from './location.js';
import { openAddOne } from './add.js';
import { KINDS, RADII, closest, inTrip, kindWord, awayText } from './nearby-kinds.js';

const STALE = 15 * 60e3;
const LS = 'tabi.nearby';
const saved = () => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; } };

let sheet = null;
let who = null, spot = null, kind = 'sights', radius = 500;
let found = null, more = false, error = '', busy = false, run = 0;

const isMe = (id) => +id === state.me?.id;
const locOf = (id) => {
  const l = (isMe(id) && myPosition()) || state.locations[id];
  return validLoc(l) ? l : null;
};
const people = () => [state.me, ...state.users.filter((u) => !isMe(u.id) && locOf(u.id))].filter(Boolean);

export function openNearby(userId = state.me?.id) {
  const s = saved();
  kind = KINDS.some((k) => k.id === s.kind) ? s.kind : 'sights';
  radius = RADII.includes(s.radius) ? s.radius : 500;
  if (document.getElementById('screen-map').hidden) emit('go', 'map');
  emit('stop-follow'); // following would pull the map away from the results
  sheet = openSheet({
    title: 'Places nearby', peek: true, className: 'nearby-sheet',
    body: `
      <div class="chips flush" role="group" aria-label="Near whom" data-people></div>
      <div class="chips flush" role="group" aria-label="Kind of place">${KINDS.map((k) => `<button class="chip" data-kind="${k.id}">${esc(k.label)}</button>`).join('')}</div>
      <div class="seg" role="group" aria-label="How far">${RADII.map((r) => `<button data-radius="${r}">${r < 1000 ? `${r} m` : `${r / 1000} km`}</button>`).join('')}</div>
      <div data-list aria-live="polite"></div>`,
    onClose: () => { sheet = null; run++; emit('nearby', null); },
  });
  sheet.body.querySelectorAll('[data-kind]').forEach((b) => { b.onclick = () => { kind = b.dataset.kind; choose(); }; });
  sheet.body.querySelectorAll('[data-radius]').forEach((b) => { b.onclick = () => { radius = +b.dataset.radius; choose(); }; });
  pick(+userId);
}

function choose() {
  localStorage.setItem(LS, JSON.stringify({ kind, radius }));
  search();
}

async function pick(id) {
  who = +id; spot = null; found = null; error = ''; busy = true;
  const n = ++run;
  let l = locOf(who);
  if (!l && isMe(who)) {
    draw();
    try { l = await locateOnce(); } catch (e) { if (n === run) { error = e.message; busy = false; draw(); } return; }
    if (n !== run) return; // closed, or someone else picked meanwhile
  }
  if (!l) { busy = false; error = `${userById(who)?.name || 'They'} isn’t sharing a location right now.`; return draw(); }
  spot = { lat: l.lat, lng: l.lng, ts: l.ts };
  search();
}

async function search() {
  if (!spot) return pick(who);
  const n = ++run;
  found = null; error = ''; busy = true;
  draw({ fit: true });
  try {
    const lang = localStorage.getItem('tabi.labels') === 'ja' ? 'ja' : 'en';
    // Rounded here too, so the exact spot isn't in the request at all
    const r = await api(`/api/nearby?lat=${spot.lat.toFixed(3)}&lng=${spot.lng.toFixed(3)}&radius=${radius}&kind=${kind}&lang=${lang}`);
    if (n !== run) return;
    found = closest(r.results, spot, radius, distanceM);
    more = r.more;
  } catch (e) {
    if (n !== run) return;
    error = navigator.onLine === false ? 'You’re offline. Places nearby needs a connection.' : e.message;
  }
  busy = false;
  draw();
}

function draw({ fit = false } = {}) {
  if (!sheet) return;
  const b = sheet.body, u = userById(who) || state.me;
  const row = b.querySelector('[data-people]'), left = row.scrollLeft;
  row.innerHTML = people().map((p) => `<button class="chip nearby-who" data-who="${p.id}" aria-pressed="${p.id === who}">${avatar(p)}${isMe(p.id) ? 'You' : esc(p.name)}</button>`).join('');
  row.scrollLeft = left;
  row.querySelectorAll('[data-who]').forEach((x) => { x.onclick = () => pick(x.dataset.who); });
  b.querySelectorAll('[data-kind]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.kind === kind));
  b.querySelectorAll('[data-radius]').forEach((x) => x.setAttribute('aria-pressed', +x.dataset.radius === radius));

  const items = (found || []).map((r) => ({ ...r, dup: inTrip(r, state.places.values(), distanceM) }));
  const old = spot?.ts && Date.now() - spot.ts > STALE ? `<p class="help">Around where ${isMe(who) ? 'you' : esc(u.name)} ${isMe(who) ? 'were' : 'was'} ${ago(spot.ts)}.</p>` : '';
  const list = b.querySelector('[data-list]');
  list.innerHTML = busy ? '<p class="hint">Looking around…</p>'
    : error ? `<p class="err">${esc(error)}</p><button class="btn" data-retry>Try again</button>`
    : !items.length ? `${old}<p class="hint">Nothing on the map within ${awayText(radius)}. Try a longer distance or another kind of place.</p>`
    : `${old}${more ? `<p class="help">Lots here: these are the ${items.length} closest, all within ${awayText(items[items.length - 1].away)}.</p>` : ''}
      <div class="preview">${items.map((r, i) => `<button class="result" data-i="${i}">${icon(r.dup ? 'check' : 'pin')}<span class="result-body">
        <span class="result-name">${esc(r.name)}</span><span class="result-sub">${esc([kindWord(r.kind), r.dup ? 'In the trip' : r.address].filter(Boolean).join(', '))}</span></span>
        <span class="help num">${awayText(r.away)}</span></button>`).join('')}</div>`;
  list.querySelector('[data-retry]')?.addEventListener('click', () => pick(who));
  list.querySelectorAll('[data-i]').forEach((x) => { x.onclick = () => add(items[+x.dataset.i]); });
  emit('nearby', spot && { spot, radius, color: u.color, items, open: add, fit });
}

// Added from here, the card stays open so you can add another
function add(r) {
  openAddOne({ name: r.name, lat: r.lat, lng: r.lng, address: r.address }, { defaultDay: tripDays().includes(today()) ? today() : '', stay: true, dup: r.dup });
}

on('places', () => { if (sheet && !busy) draw(); });
on('locations', () => {
  if (!sheet) return;
  // Someone who stops sharing disappears from here at once, results and all
  if (!isMe(who) && !locOf(who) && spot) { run++; spot = null; found = null; busy = false; error = `${userById(who)?.name || 'They'} isn’t sharing a location right now.`; }
  if (!busy) draw();
});
