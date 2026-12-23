// Battleship's board (2.6): placing ships, aiming and firing, and the little sea on cards and lists.
// games.js owns the sheet around it and sends the moves; the rules are in games/battleship.js.
import * as bs from './games/battleship.js';
import { esc, icon } from './ui.js';

const N = bs.SIZE;
const at = (c) => `${String.fromCharCode(65 + (c % N))}${Math.floor(c / N) + 1}`; // "C4": column C, row 4
export const shipName = (k) => bs.SHIPS[k].name;

const shipStyle = (k, [x, y, d]) => `left:${x * 10}%;top:${y * 10}%;width:${(d ? 1 : bs.SHIPS[k].len) * 10}%;height:${(d ? bs.SHIPS[k].len : 1) * 10}%`;
const shipHtml = (k, pos, cls = '') => `<span class="bs-ship${pos[2] ? ' down' : ''} ${cls}" style="${shipStyle(k, pos)}"></span>`;

// What's known about player `no`'s sea: their ships if this phone has them, else the ones sunk
function shipsOf(s, no) {
  const lost = new Set(s.sunk[no - 1].map((x) => x.k)), fleet = s.fleets[no - 1];
  if (Array.isArray(fleet)) return fleet.map((pos, k) => ({ k, pos, sunk: lost.has(k) }));
  return s.sunk[no - 1].map(({ k, at: pos }) => ({ k, pos, sunk: true }));
}

// One player's sea. With `fire`, its squares are buttons: `aim` is the one aimed at, `sending` a shot on its way.
function seaHtml(s, no, { label, fire = false, aim = -1, sending = -1 } = {}) {
  const shots = s.shots[2 - no], last = s.last && s.last.by !== no ? s.last.c : -1;
  const roving = aim >= 0 ? aim : 0;
  let cells = '';
  for (let c = 0; c < bs.CELLS; c++) {
    const r = shots[c], what = r === undefined ? '' : r ? 'hit' : 'miss';
    const cls = `bs-cell${what ? ` ${what}` : ''}${c === last ? ' last' : ''}${c === aim ? ' aim' : ''}${c === sending ? ' sending' : ''}`;
    cells += fire ? `<button type="button" class="${cls}" data-cell="${c}" tabindex="${c === roving ? 0 : -1}" aria-label="${at(c)}${what ? `, ${what}` : ''}${c === aim ? ', aimed here' : ''}" ${what ? 'aria-disabled="true"' : ''}></button>` : `<span class="${cls}"></span>`;
  }
  const hits = Object.values(shots).filter(Boolean).length;
  return `<div class="bs-sea" role="group" aria-label="${esc(label)}: ${hits} hit${hits === 1 ? '' : 's'}, ${s.sunk[no - 1].length} sunk">${shipsOf(s, no).map((x) => shipHtml(x.k, x.pos, x.sunk ? 'sunk' : '')).join('')}${cells}</div>`;
}

// Which of a player's ships are still afloat, as rows of pegs
function fleetHtml(s, no) {
  const lost = new Set(s.sunk[no - 1].map((x) => x.k));
  return `<ul class="bs-fleet">${bs.SHIPS.map((x, k) => `<li class="${lost.has(k) ? 'sunk' : ''}"><span class="bs-pegs" aria-hidden="true">${'<i></i>'.repeat(x.len)}</span>${x.name}${lost.has(k) ? '<span class="sr-only"> (sunk)</span>' : ''}</li>`).join('')}</ul>`;
}

// The whole board. v: { s, me (0 watching), nameOf(no), live (being played), myTurn, aim, pending, draft }
export function boardHtml(v) {
  const { s, me } = v;
  if (me && v.live && !s.fleets[me - 1]) return placeHtml(v.draft);
  const main = me ? 3 - me : 1, small = 3 - main;
  const whose = (no) => (no === me ? 'Your ships' : `${v.nameOf(no)}’s sea`);
  const sending = v.pending?.c ?? -1;
  return `<div class="bs-main"><h3>${esc(whose(main))}</h3>
      ${seaHtml(s, main, { label: whose(main), fire: v.myTurn, aim: v.myTurn ? v.aim : -1, sending })}
      ${v.myTurn ? `<button type="button" class="btn primary bs-fire" data-fire ${v.aim >= 0 ? '' : 'disabled'}>${v.aim >= 0 ? `Fire at ${at(v.aim)}` : 'Tap a square to aim'}</button>` : ''}
    </div>
    <div class="bs-side"><div><h3>${esc(whose(small))}</h3>${seaHtml(s, small, { label: whose(small) })}</div>
      <div><h3>${me ? 'Left to sink' : `${esc(v.nameOf(main))}’s ships`}</h3>${fleetHtml(s, main)}</div></div>`;
}

function placeHtml(draft) {
  return `<div class="bs-main bs-place"><h3>Place your ships</h3>
    <div class="bs-sea" data-place>${draft.map(([x, y, d], k) => `<button type="button" class="bs-ship${d ? ' down' : ''}" data-ship="${k}" style="${shipStyle(k, [x, y, d])}" aria-label="${shipName(k)}, ${bs.SHIPS[k].len} long, ${d ? 'down' : 'across'} from ${at(y * N + x)}. Arrow keys move it, Enter turns it."></button>`).join('')}</div>
    <p class="help">Drag a ship to move it, tap it to turn it. Only you can see them.</p>
    <div class="bs-btns"><button type="button" class="btn" data-shuffle>${icon('restore')}Shuffle</button><button type="button" class="btn primary" data-ready>Ready</button></div></div>`;
}

// The closest place ship k fits, pointing `d`, to having its middle at mx, my (in squares), at most `within` away
function nearest(fleet, k, d, mx, my, within = Infinity) {
  const len = bs.SHIPS[k].len;
  let best = null, bestD = within;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const far = Math.hypot(x + (d ? 1 : len) / 2 - mx, y + (d ? len : 1) / 2 - my);
    if (far <= bestD && (best === null || far < bestD) && bs.fits(fleet, k, [x, y, d])) { best = [x, y, d]; bestD = far; }
  }
  return best;
}
const middle = (k, [x, y, d]) => [x + (d ? 1 : bs.SHIPS[k].len) / 2, y + (d ? bs.SHIPS[k].len : 1) / 2];
const withShip = (fleet, k, pos) => (pos ? fleet.map((x, i) => (i === k ? pos : x)) : fleet);
export const turnShip = (fleet, k) => withShip(fleet, k, nearest(fleet, k, 1 - fleet[k][2], ...middle(k, fleet[k])));
export const moveShip = (fleet, k, dx, dy) => { const [x, y, d] = fleet[k], to = [x + dx, y + dy, d]; return bs.fits(fleet, k, to) ? withShip(fleet, k, to) : fleet; };

// Dragging ships about while placing. `get` and `set` the draft fleet; set() redraws. busy() while dragging.
export function wirePlacing(root, { get, set }) {
  let drag = null, justDragged = false;
  root.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('[data-place] [data-ship]');
    if (!el || drag || e.button) return;
    justDragged = false;
    drag = { el, id: e.pointerId, k: +el.dataset.ship, x: e.clientX, y: e.clientY, size: el.parentElement.clientWidth / N, moved: false };
    try { el.setPointerCapture(e.pointerId); } catch { /* already lifted */ }
  });
  const target = (e) => {
    const [mx, my] = middle(drag.k, get()[drag.k]);
    return nearest(get(), drag.k, get()[drag.k][2], mx + (e.clientX - drag.x) / drag.size, my + (e.clientY - drag.y) / drag.size, 1.5);
  };
  root.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    drag.el.style.transform = `translate(${dx}px, ${dy}px)`;
    drag.el.classList.add('held');
    drag.el.classList.toggle('bad', !target(e));
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { k, moved } = drag;
    const to = moved && e.type === 'pointerup' ? target(e) : null;
    drag = null;
    if (!moved) return; // a tap: the click turns it
    justDragged = true; setTimeout(() => { justDragged = false; }, 0);
    set(withShip(get(), k, to));
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  return { busy: () => !!drag, dragged: () => justDragged };
}

// The sea on a card or in a list: the shots at one player's ships
export function miniSea(s, no) {
  const shots = s.shots[2 - no];
  const ships = s.sunk[no - 1].map(({ at: [x, y, d], k }) => `<rect x="${x + 0.1}" y="${y + 0.1}" width="${(d ? 1 : bs.SHIPS[k].len) - 0.2}" height="${(d ? bs.SHIPS[k].len : 1) - 0.2}" rx=".4" class="s"/>`).join('');
  return `<svg class="bs-mini" viewBox="-.5 -.5 11 11" aria-hidden="true">${ships}${Object.entries(shots).map(([c, r]) => `<circle cx="${(c % N) + 0.5}" cy="${Math.floor(c / N) + 0.5}" r="${r ? 0.42 : 0.25}" class="${r ? 'h' : 'm'}"/>`).join('')}</svg>`;
}
