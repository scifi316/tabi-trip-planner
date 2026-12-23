// Battleship rules (2.6), shared by the server (which checks every move) and the app. No page access.
//
// Each player has a 10 by 10 sea; cell = y * 10 + x. First both place their five ships, in either order.
// Then they take turns firing at the other's sea. A hit means another shot; a miss passes the turn.
// Sinking all five ships wins.
//
// The fleets are secret. The server knows both; a phone only ever gets its own (hide() below) until the
// game is over. So each stored shot carries its result, and a phone replays the game from the results.
//
// Moves as stored: { p, f: [[x, y, d] × 5] } places player p's ships (d: 0 across, 1 down), in the order
// of SHIPS. { c, r } is a shot at cell c, r 1 for a hit and 0 for a miss; one that sinks a ship adds
// k (which ship) and at ([x, y, d], where it was).

export const SIZE = 10;
export const CELLS = SIZE * SIZE;
export const SHIPS = [
  { name: 'Carrier', len: 5 }, { name: 'Battleship', len: 4 }, { name: 'Cruiser', len: 3 },
  { name: 'Submarine', len: 3 }, { name: 'Destroyer', len: 2 },
];
const int = Number.isInteger;

// The cells a ship covers, or null if it doesn't fit on the sea
export function cellsOf(k, at) {
  if (!Array.isArray(at)) return null;
  const [x, y, d] = at, len = SHIPS[k].len;
  if (!int(x) || !int(y) || (d !== 0 && d !== 1) || x < 0 || y < 0 || x + (d ? 1 : len) > SIZE || y + (d ? len : 1) > SIZE) return null;
  return Array.from({ length: len }, (_, i) => (d ? (y + i) * SIZE + x : y * SIZE + x + i));
}
// All five ships on the sea, none overlapping (side by side is fine)
export function validFleet(f) {
  if (!Array.isArray(f) || f.length !== SHIPS.length) return false;
  const used = new Set();
  return f.every((at, k) => cellsOf(k, at)?.every((c) => !used.has(c) && used.add(c)) || false);
}
// Can ship k go there, with the rest of the fleet where it is?
export const fits = (f, k, at) => validFleet(f.map((x, i) => (i === k ? at : x)));

export function randomFleet(random = Math.random) {
  for (;;) {
    const f = SHIPS.map(({ len }) => {
      const d = random() < 0.5 ? 0 : 1, a = Math.floor(random() * (SIZE - len + 1)), b = Math.floor(random() * SIZE);
      return d ? [b, a, 1] : [a, b, 0];
    });
    if (validFleet(f)) return f;
  }
}

// fleets[p - 1]: null until placed, then the ships, or true where they're hidden from this phone.
// shots[p - 1]: what player p has fired at the other's sea, cell → 1 hit or 0 miss.
// sunk[p - 1]: the ships player p has lost, [{ k, at }].
export function newGame() {
  return { fleets: [null, null], shots: [{}, {}], sunk: [[], []], next: 0, winner: 0, last: null };
}
export const placing = (s) => !s.fleets[0] || !s.fleets[1];
export const over = (s) => s.winner !== 0;
// Can player `no` make a move now? While placing, anyone who hasn't yet.
export const canMove = (s, no) => !over(s) && (no === 1 || no === 2) && (placing(s) ? !s.fleets[no - 1] : s.next === no);

// A move from a phone: only a fleet or a cell, never a result
export function parse(m) {
  if (validFleet(m?.f)) return { f: m.f.map(([x, y, d]) => [x, y, d]) };
  if (int(m?.c) && m.c >= 0 && m.c < CELLS && m.f === undefined) return { c: m.c };
  return null;
}
export function illegal(s, m, no) {
  if (!m) return 'That move isn’t allowed.';
  if (m.f) return s.fleets[no - 1] ? 'Your ships are already placed.' : '';
  if (placing(s)) return 'Place your ships first.';
  return m.c in s.shots[no - 1] ? 'You already fired there.' : '';
}

// What a shot does, from the real fleets (the server only)
function resolve(s, no, c) {
  const fleet = s.fleets[2 - no];
  const k = fleet.findIndex((at, i) => cellsOf(i, at).includes(c));
  if (k < 0) return { c, r: 0 };
  const sunk = cellsOf(k, fleet[k]).every((x) => x === c || s.shots[no - 1][x] === 1);
  return sunk ? { c, r: 1, k, at: fleet[k] } : { c, r: 1 };
}

// The game after player `no` makes a checked move. `move` on the result is what to store.
export function play(s, m, no) {
  if (m.f) return apply(s, { p: no, f: m.f });
  return apply(s, resolve(s, no, m.c));
}
// The game after a stored move
function apply(s, m) {
  if (m.p) {
    const fleets = s.fleets.slice();
    fleets[m.p - 1] = m.f || true;
    return { ...s, fleets, next: fleets[0] && fleets[1] ? 1 : 0, last: null, move: m };
  }
  const no = s.next, foe = 3 - no;
  const shots = s.shots.slice(), sunk = s.sunk.slice();
  shots[no - 1] = { ...shots[no - 1], [m.c]: m.r };
  if (m.k !== undefined) sunk[foe - 1] = [...sunk[foe - 1], { k: m.k, at: m.at }];
  const won = sunk[foe - 1].length === SHIPS.length;
  return { ...s, shots, sunk, winner: won ? no : 0, next: m.r ? no : foe, last: { by: no, ...m }, move: m };
}
export const replay = (moves) => moves.reduce(apply, newGame());

// The stored move as player `no` may see it (0: someone watching): other people's ships left out
export const hide = (m, no) => (m.p && m.p !== no ? { p: m.p } : m);
export const afloat = (s, no) => SHIPS.length - s.sunk[no - 1].length;
