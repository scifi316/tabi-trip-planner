// 2.0: fixes from testing 1.9 on phone-sized screens. Press and hold the map, profile photos that don't
// blink, buttons that fit on narrow phones, Settings spacing, pool on 667 px phones, and the map's top cards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOLD_MS, HOLD_SLOP, holdMoved, isRightClick } from '../public/js/presshold.js';
import { waitsForMeetup, SHORT_SCREEN } from '../public/js/leaveby.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const css = read('public/app.css');

// ui.js listens for Escape on the document when it loads; that's all it needs here.
globalThis.document ??= { addEventListener() {} };
const { swapKeptPhotos, isPhotoUrl, avatar } = await import('../public/js/ui.js');

// ---------- press and hold to drop a pin ----------
test('a resting finger can wobble a little and the pin still drops; more is a pan', () => {
  const at = { x: 200, y: 400 };
  for (const d of [0, 2, 3, 5, 8, 12, HOLD_SLOP]) assert.equal(holdMoved(at, { x: 200 + d * 0.8, y: 400 + d * 0.6 }), false, `${d} px is a wobble`);
  for (const d of [HOLD_SLOP + 1, 20, 40]) assert.equal(holdMoved(at, { x: 200 + d * 0.8, y: 400 + d * 0.6 }), true, `${d} px is a pan`);
  assert.ok(HOLD_SLOP >= 10 && HOLD_SLOP <= 16, 'about what Google Maps allows');
  assert.ok(HOLD_MS >= 450 && HOLD_MS <= 700);
});

test('right-click drops a pin, also on a laptop with a touchscreen; a phone\'s own long-press menu doesn\'t', () => {
  const now = 1_000_000;
  assert.equal(isRightClick(0, now), true, 'never touched: a mouse');
  assert.equal(isRightClick(now - 5000, now), true, 'touched a while ago, now the mouse');
  assert.equal(isRightClick(now - 600, now), false, 'the contextmenu a long press fires');
});

test('the map no longer cancels the hold when it starts to pan, and shows a ring while holding', () => {
  const map = read('public/js/map.js');
  const hold = map.slice(map.indexOf('function setupLongPress'), map.indexOf('// ---------- search'));
  assert.doesNotMatch(hold, /movestart/, 'MapLibre pans after 3 px, so movestart cancelled every wobbly hold');
  assert.match(hold, /holdMoved\(start, e\.point\)/);
  assert.match(hold, /isRightClick\(lastTouch\)/);
  assert.doesNotMatch(hold, /'ontouchstart' in window/, 'touchscreen laptops have a mouse too');
  assert.match(hold, /press-ring/);
  assert.match(css, /\.press-ring \{/);
  assert.match(css, /\.map \{[^}]*-webkit-touch-callout: none/, 'no iOS callout or text selection while holding the map');
  assert.ok(read('public/sw.js').includes("'/js/presshold.js'"), 'works offline');
});

// ---------- profile photos that don't blink ----------
// Just enough of the DOM for swapKeptPhotos: elements with attributes, children and a parent.
class El {
  constructor(tag, attrs = {}) { this.nodeType = 1; this.tagName = tag.toUpperCase(); this.attrs = new Map(Object.entries(attrs)); this.children = []; this.parent = null; this.complete = false; this.naturalWidth = 0; }
  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })); }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  removeAttribute(n) { this.attrs.delete(n); }
  hasAttribute(n) { return this.attrs.has(n); }
  append(...cs) { for (const c of cs) { c.parent?.remove(c); c.parent = this; this.children.push(c); } return this; }
  remove(c) { this.children = this.children.filter((x) => x !== c); c.parent = null; }
  replaceWith(n) { const p = this.parent; const i = p.children.indexOf(this); n.parent?.remove(n); p.children[i] = n; n.parent = p; this.parent = null; }
  get isConnected() { let e = this; while (e.parent) e = e.parent; return e.root === true; }
  getElementsByTagName(t) { const out = []; const walk = (e) => { for (const c of e.children) { if (c.tagName === t.toUpperCase()) out.push(c); walk(c); } }; walk(this); return out; }
}
const PHOTO = '/api/avatars/' + 'a'.repeat(64) + '.webp';
const photo = (loaded = true, extra = {}) => Object.assign(new El('img', { src: PHOTO, alt: '', ...extra }), loaded ? { complete: true, naturalWidth: 320 } : {});

test('a redraw puts the photo already on screen back, so nothing loads again and nothing blinks', () => {
  const page = Object.assign(new El('div'), { root: true });
  const oldSpan = new El('span').append(photo());
  const shown = oldSpan.children[0];
  page.append(oldSpan);
  // innerHTML = …: the old markup goes, new markup with a new <img> for the same photo comes in
  page.remove(oldSpan);
  const newSpan = new El('span').append(photo(false, { class: 'big' }));
  page.append(newSpan);
  const kept = swapKeptPhotos([oldSpan], [newSpan], 1000);
  assert.equal(kept, 1);
  assert.equal(newSpan.children[0], shown, 'the element that was showing is back');
  assert.equal(shown.getAttribute('class'), 'big', 'with the new markup\'s attributes');
});

test('the swap doesn\'t feed itself: undoing it in the next batch changes nothing (it used to loop for ever)', () => {
  const page = Object.assign(new El('div'), { root: true });
  const a = new El('span').append(photo()); page.append(a);
  const shown = a.children[0];
  page.remove(a);
  const b = new El('span').append(photo(true)); page.append(b); // the new one is already loaded (memory cache)
  const fresh = b.children[0];
  swapKeptPhotos([a], [b], 1000);
  // What the observer sees next: the new <img> removed, the old one added. That's our own swap.
  assert.equal(swapKeptPhotos([fresh], [shown], 1001), 0);
  assert.equal(b.children[0], shown);
});

test('a photo only changes when its address does, and a list redrawn in two steps still gets its photos back', () => {
  const page = Object.assign(new El('div'), { root: true });
  const a = new El('span').append(photo()); page.append(a);
  const shown = a.children[0];
  page.remove(a);
  swapKeptPhotos([a], [], 2000); // emptied now…
  const changed = new El('span').append(new El('img', { src: '/api/avatars/' + 'b'.repeat(64) + '.webp' }));
  page.append(changed);
  assert.equal(swapKeptPhotos([], [changed], 2100), 0, 'a new picture is a real change: it loads');
  const again = new El('span').append(photo(false)); page.append(again);
  assert.equal(swapKeptPhotos([], [again], 2200), 1, '…filled a moment later: the old photo comes back');
  assert.equal(again.children[0], shown);
  assert.ok(isPhotoUrl(PHOTO) && !isPhotoUrl('/api/chat/f/x.webp'), 'only profile photos');
});

test('photos aren\'t lazy any more, and the app keeps them steady from the start', () => {
  const html = avatar({ name: 'Mia', color: '#00A672', avatar: PHOTO });
  assert.doesNotMatch(html, /loading="lazy"/, 'a lazy photo waits for layout, so redrawn lists showed initials first');
  const main = read('public/js/main.js');
  assert.match(main, /keepPhotosSteady\(document\.body\)/);
  assert.match(main, /preloadPhotos\(/);
});

// ---------- buttons that fit on narrow phones ----------
test('the dropped pin\'s three buttons fit on a 360 px phone: Cancel steps aside, anything else wraps', () => {
  assert.match(css, /\.sheet-foot \{[^}]*flex-wrap: wrap/);
  assert.match(css, /@media \(max-width: 400px\) \{ \.sheet-foot:has\(> \.btn:nth-child\(3\)\) > \.btn\[data-close\]:not\(\.primary\) \{ display: none; \} \}/);
  assert.match(read('public/js/add.js'), /<button class="btn" data-close>Cancel<\/button>\$\{meet \?/, 'the dropped pin sheet still has its Cancel for wide screens');
});

test('two-button rows like the friend card\'s money buttons wrap their words instead of running off the screen', () => {
  const rule = css.match(/\.links \.btn \{[^}]*\}/)[0];
  assert.match(rule, /min-width: 0/);
  assert.match(rule, /white-space: normal/);
});

// ---------- Settings ----------
test('Settings: a heading sits right above its explanation in every row, and "1 map file"', () => {
  assert.match(css, /\.row\.stack \{ flex-direction: column; align-items: stretch; gap: 0; \}/);
  assert.match(css, /\.row\.stack > \.help \{ margin-top: 1px; \}/);
  const settings = read('public/js/settings.js');
  assert.doesNotMatch(settings, /class="help" style="margin:2px 0 8px"/, 'Invite friends and Vetoes had their own spacing');
  assert.match(settings, /map file\$\{i\.entries === 1 \? '' : 's'\}/);
});

// ---------- pool ----------
test('pool sizes the table from the room the sheet really has, so the spin ball and aim wheel stay on screen', () => {
  const pv = read('public/js/poolview.js');
  const m = pv.slice(pv.indexOf('function measure()'), pv.indexOf('// Radii on the table'));
  assert.match(m, /getComputedStyle\(sheetEl\)\.maxHeight/, 'the sheet\'s tallest, not its height now (it grows with the table)');
  assert.match(m, /controls\.getBoundingClientRect\(\)\.bottom/);
  assert.match(m, /CONTROLS_ROOM/, 'the same size whether or not it\'s your turn');
});

// ---------- the map's top cards ----------
test('a travel card hours away waits as a pill while a meet-up banner is open on a smaller phone', () => {
  const base = { state: 'later', legId: 'l1', meetOpen: true, height: 740, openedLeg: null };
  assert.equal(waitsForMeetup(base), true);
  assert.equal(waitsForMeetup({ ...base, state: 'soon' }), false, 'the last hour always shows in full');
  assert.equal(waitsForMeetup({ ...base, meetOpen: false }), false, 'no meet-up, or its banner made small');
  assert.equal(waitsForMeetup({ ...base, height: SHORT_SCREEN + 100 }), false, 'a tall phone has room for both');
  assert.equal(waitsForMeetup({ ...base, openedLeg: 'l1' }), false, 'you opened it: it stays open');
  assert.match(css, /\.meet-tally \{[^}]*-webkit-line-clamp: 2/, 'the answers wrap instead of "3 not an…"');
});

// ---------- 2.0.1: the Games sheet and chat dates, found on an iPhone running 2.0 ----------
test('the games fit across a phone: three equal tiles a row, in both menus (2.8; before that, buttons that wrapped)', () => {
  assert.match(css, /\.g-tiles \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); gap: 8px; \}/, 'minmax(0, …): a long name can\'t push a tile off the edge');
  assert.equal(read('public/js/games.js').match(/tilesHtml\(others/g).length, 3, 'one set of tiles: defined once, used by both menus');
});

test('scrolling back through a chat, only the day you\'re reading shows its date at the top', () => {
  const chat = read('public/js/chat.js');
  const rule = chat.match(/const dayCovered = (\(box, next\) => [^;]+);/);
  assert.ok(rule, 'dayCovered decides when a date label is under the next one');
  const dayCovered = (0, eval)(rule[1]);
  assert.equal(dayCovered({ top: 6, bottom: 28 }, { top: 6, bottom: 28 }), true, 'both stuck at the top: the earlier day hides');
  assert.equal(dayCovered({ top: 6, bottom: 28 }, { top: 20, bottom: 42 }), true, 'the next day is pushing in: it takes over');
  assert.equal(dayCovered({ top: 6, bottom: 28 }, { top: 300, bottom: 322 }), false, 'the next day is further down: still showing');
  assert.equal(dayCovered({ top: 6, bottom: 28 }, undefined), false, 'the latest day always shows');
  const scroll = chat.slice(chat.indexOf('function onScroll()'), chat.indexOf('function settleDays()'));
  assert.match(scroll, /settleDays\(\)/, 'checked as you scroll');
  assert.match(chat, /updateJump\(\);\n  settleDays\(\);\n\}/, '…and after the list is drawn');
  assert.match(css, /\.chat-day\.under \{ visibility: hidden; \}/);
  assert.match(css, /\.chat-day \{[^}]*position: sticky/, 'the labels still stick while you read that day');
});

test('the games button describes every game', () => {
  const chat = read('public/js/chat.js');
  assert.doesNotMatch(chat, /Connect 4 and pool with anyone/);
  assert.match(chat, /Games: Connect 4, pool, mini golf, Battleship and Temari/);
});
