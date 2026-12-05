// Mini golf (2.1): short holes, putted in turns. Players take turns putting on the same hole (the balls
// don't hit each other); a ball still out after 6 strokes is picked up and scores 6. When everyone is
// done the next hole starts, and whoever took fewer strokes goes first on it. Fewest strokes after the
// last hole wins; the same number is a draw.
//
// 2.1.0: thirty-one holes, and each game plays 3 or 4 of them picked at random (its course). The first six
// holes are the 2.0 course: a game started before 2.1.0 has no course of its own and plays those six.
// The new holes have hills, dips and a tilted green. On your own, a round is 3 or 4 random holes too,
// scored against par. 2.2.0: forty-one, the ten newest long ones (par 6 and 7) with ramps the ball jumps
// off, and other ways round. 2.3.0: forty-seven, the six newest with moving blocks to time your putt by.
//
// Like pool, everything is whole numbers, so every phone and the server roll a putt to exactly the
// same spot. Walls are straight and square to the course (so a bounce just turns a direction round),
// the sand slows the ball down, and slopes pull it downhill.
import { isqrt, hashInts } from './pool.js';

export const S = 1024;                 // one course unit
export const W = 60 * S, H = 100 * S;  // the course, upright
export const R = 1200;                 // the ball's radius
export const CUP = 2000;               // the cup's: the ball drops when its middle is over it, slowly enough
export const HZ = 120;                 // steps a second
export const FRAME_EVERY = 2;          // a frame for playing back every 2 steps: 60 a second
export const MAX_STEPS = HZ * 20;      // a putt can't roll longer than 20 seconds
export const MAX_POWER = 100;
export const DIR_MAX = 65536;          // a putt's direction is a whole-number vector, each part within ±65536
export const MAX_STROKES = 6;          // picked up after this many strokes, on holes up to par 3
const SPEED_MIN = 40, SPEED_MAX = 720; // units a step, for power 1 and 100
const ROLL = 2, SAND = 15;             // speed lost each step: on the green, in sand (so full power rolls about 125 units)
const BOUNCE = 13;                     // speed kept off a wall, in 16ths
const SINK2 = 240 * 240;               // slower than this over the cup and it drops in (it would have stopped within about 14 units)
const FINE = 256;                      // slopes pull in 256ths of a unit a step, a step: gentle ones add up over a few steps
// Ramps (2.2.0): a ball rolling up one fast enough jumps. It flies for FLY steps (half a second) at half
// its speed, so about speed / 32 units (9 to 22), over walls, sand and slopes; only the course's edge
// stops it. It can't land on a wall, so it flies on until it's clear (back to where it took off if that
// never happens), and keeps LAND/16 of its speed landing. A ramp's slope pulls back down it harder than
// the grass can hold, so a ball too slow to jump rolls back off.
const RAMP_PULL = 560, LAND = 10, FLY = 64, OVER_MAX = 240;
const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
// Moving blocks (2.3.0): a block that slides back and forth along a track at a steady speed, there and
// back in its period P steps. Where they all are depends on the time, so a putt says when it was hit:
// t, in steps, from 0 to CYCLE - 1 (every period divides CYCLE, so the time wraps round smoothly). A
// block moving into the ball pushes it ahead and knocks it on (off a moving wall, like a bounce), or out
// to the side if there's no room ahead; a ball never comes to rest where a block could reach it, so
// nothing moves through a ball that's waiting to be putted.
export const CYCLE = 2880; // 24 seconds
const KNOCK = 4;          // a block pushing a slower ball gives it this many 16ths of the difference on top of its own speed

const div = (a, b) => Math.trunc(a / b);
const u = (a) => a.map((v) => v * S);

// The holes: rectangles [x0, y0, x1, y1] in course units. Walls are anything solid (blocks, and the
// out-of-bounds parts of a shaped hole); sand slows the ball.
// Slopes (2.1.0):
//   hills [x, y, r, k]: a round bump (k above 0) or dip (k below 0) of radius r. Its steepest part, a
//     little over half way out, pulls the ball k 256ths of a unit a step, a step: off a bump, into a dip.
//     Its height is k(1 - d²/r²)² at distance d from the middle, so the pull needs no square roots.
//   tilts [x0, y0, x1, y1, ax, ay]: a part of the green tilted one way, pulling the ball (ax, ay).
// The grass holds a stopped ball against a pull up to 512 (ROLL); anything steeper and it rolls on.
export const HOLES = [
  // The 2.0 course
  { name: 'Straight', par: 2, tee: [30, 88], cup: [30, 14], walls: [], sand: [] },
  { name: 'Dogleg', par: 3, tee: [12, 88], cup: [48, 14], walls: [[0, 0, 36, 72]], sand: [] },
  { name: 'The block', par: 2, tee: [30, 90], cup: [30, 12], walls: [[20, 42, 40, 56]], sand: [] },
  { name: 'Zigzag', par: 3, tee: [50, 90], cup: [10, 10], walls: [[0, 62, 40, 66], [20, 32, 60, 36]], sand: [] },
  { name: 'Bunker', par: 3, tee: [30, 90], cup: [30, 16], walls: [[16, 22, 22, 28], [38, 22, 44, 28]], sand: [[10, 40, 50, 56]] },
  { name: 'The shelf', par: 3, tee: [10, 90], cup: [48, 12], walls: [[0, 0, 26, 60], [40, 26, 60, 32]], sand: [] },
  // 2.1.0: hills, dips and a tilt
  { name: 'The hump', par: 2, tee: [24, 90], cup: [38, 12], walls: [], sand: [], hills: [[30, 50, 17, 1500]] },
  { name: 'The bowl', par: 3, tee: [14, 90], cup: [36, 20], walls: [[0, 52, 27, 57], [33, 52, 60, 57]], sand: [[18, 26, 25, 40], [47, 12, 54, 28]], hills: [[36, 20, 11, -900]] },
  { name: 'Twin peaks', par: 2, tee: [48, 90], cup: [12, 14], walls: [[18, 8, 22, 22]], sand: [[24, 30, 36, 38]], hills: [[14, 50, 14, 2100], [46, 50, 14, 2100]] },
  { name: 'Side slope', par: 3, tee: [12, 90], cup: [46, 14], walls: [[26, 46, 60, 50]], sand: [], tilts: [[0, 24, 60, 76, -400, 0]] },
  { name: 'The volcano', par: 3, tee: [30, 90], cup: [30, 26], walls: [], sand: [[4, 56, 20, 66], [40, 56, 56, 66]], hills: [[30, 26, 12, 2100]] },
  { name: 'Moguls', par: 2, tee: [8, 94], cup: [42, 10], walls: [], sand: [], hills: [[17, 30, 10, 1800], [43, 30, 10, 1800], [30, 49, 10, 1800], [17, 68, 10, 1800], [43, 68, 10, 1800], [30, 14, 7, 1500], [30, 84, 6, 1500], [42, 21, 5, -1100]] },
  // 2.1.0, eight more (TA-62)
  { name: 'The gully', par: 2, tee: [8, 92], cup: [30, 12], walls: [], sand: [], tilts: [[0, 20, 30, 80, 350, 0], [30, 20, 60, 80, -350, 0]] },
  { name: 'Island', par: 3, tee: [30, 90], cup: [30, 22], walls: [], sand: [[14, 8, 46, 12], [14, 12, 18, 36], [42, 12, 46, 36], [14, 32, 27, 36], [33, 32, 46, 36]], hills: [[30, 22, 9, 1300]] },
  { name: 'Switchback', par: 3, tee: [8, 92], cup: [52, 14], walls: [[0, 66, 40, 70], [20, 40, 60, 44]], sand: [], tilts: [[0, 44, 60, 66, -300, 0]] },
  { name: 'The crater', par: 3, tee: [30, 90], cup: [30, 26], walls: [[14, 38, 46, 42], [14, 16, 18, 38], [42, 16, 46, 38]], sand: [], hills: [[30, 26, 11, -1000]] },
  { name: 'S-bend', par: 3, tee: [50, 92], cup: [12, 12], walls: [[24, 48, 60, 52]], sand: [], tilts: [[0, 20, 60, 48, 470, 0], [0, 52, 60, 80, -470, 0]] },
  { name: 'Pinball', par: 3, tee: [30, 92], cup: [30, 10], walls: [[12, 28, 16, 32], [28, 22, 32, 26], [44, 28, 48, 32], [20, 44, 24, 48], [36, 44, 40, 48], [12, 60, 16, 64], [28, 54, 32, 58], [44, 60, 48, 64]], sand: [] },
  { name: 'Downhill', par: 2, tee: [30, 90], cup: [44, 16], walls: [[20, 46, 40, 50]], sand: [[32, 4, 56, 9]], tilts: [[0, 24, 60, 84, 0, -380]] },
  { name: 'The saddle', par: 2, tee: [12, 92], cup: [48, 12], walls: [], sand: [], hills: [[14, 48, 12, 1300], [46, 48, 12, 1300], [30, 30, 9, -900], [30, 66, 9, -900]] },
  // 2.1.0, four more (TA-65)
  { name: 'Uphill', par: 2, tee: [30, 90], cup: [42, 14], walls: [[36, 50, 60, 54]], sand: [], tilts: [[0, 22, 60, 82, 0, 380]] },
  { name: 'Corner pocket', par: 2, tee: [8, 92], cup: [54, 8], walls: [[0, 24, 46, 28]], sand: [[50, 36, 60, 46]], hills: [[44, 11, 7, -1000]] },
  { name: 'Ring road', par: 3, tee: [30, 92], cup: [30, 20], walls: [[18, 30, 42, 44]], sand: [[2, 30, 16, 44]], tilts: [[44, 26, 60, 48, 0, 300]] },
  { name: 'Hill and dale', par: 2, tee: [14, 92], cup: [46, 10], walls: [], sand: [], hills: [[22, 72, 9, 1300], [30, 52, 9, -1100], [38, 32, 9, 1300]] },
  // 2.1.0: long holes, par 5 and 6, and crazy ones, par 7 and 8 (TA-66)
  { name: 'Serpentine', par: 6, tee: [8, 92], cup: [50, 8], walls: [[0, 76, 46, 80], [14, 56, 60, 60], [0, 36, 46, 40], [14, 16, 60, 20]], sand: [] },
  { name: 'Mountain pass', par: 5, tee: [30, 95], cup: [10, 8], walls: [[0, 70, 26, 73], [34, 70, 60, 73], [0, 44, 46, 47], [54, 44, 60, 47], [20, 20, 60, 23]], sand: [], hills: [[30, 80, 6, 1500], [50, 54, 6, 1500], [12, 32, 9, 1400]], tilts: [[0, 0, 60, 20, 300, 0]] },
  { name: 'Long dogleg', par: 5, tee: [8, 92], cup: [6, 52], walls: [[12, 14, 38, 68], [0, 68, 38, 71], [38, 48, 50, 51], [48, 28, 60, 31]], sand: [[44, 84, 60, 100], [0, 0, 8, 6]], tilts: [[38, 8, 60, 68, 0, 380], [0, 14, 12, 40, 0, -300]] },
  { name: 'Archipelago', par: 4, tee: [30, 96], cup: [30, 5], walls: [], sand: [[0, 78, 8, 88], [14, 78, 60, 88], [0, 60, 46, 70], [52, 60, 60, 70], [0, 42, 24, 52], [30, 42, 60, 52], [0, 24, 6, 34], [12, 24, 60, 34], [0, 10, 40, 18], [46, 10, 60, 18]] },
  { name: 'The spiral', par: 7, tee: [6, 94], cup: [22, 26], walls: [[12, 12, 15, 100], [15, 12, 45, 15], [45, 12, 48, 88], [27, 85, 48, 88], [15, 44, 36, 47]], sand: [] },
  { name: 'The gauntlet', par: 8, tee: [6, 93], cup: [10, 5], walls: [[0, 82, 46, 85], [14, 64, 60, 67], [0, 46, 46, 49], [14, 28, 60, 31], [0, 10, 46, 13]], sand: [[24, 31, 36, 46]], hills: [[32, 92, 6, -1100], [30, 56, 7, 1600], [40, 20, 6, -1100]], tilts: [[14, 67, 60, 82, 250, 0]] },
  { name: 'Hairpins', par: 6, tee: [6, 92], cup: [8, 10], walls: [[0, 74, 46, 77], [14, 50, 60, 53], [0, 26, 46, 29]], sand: [], tilts: [[0, 77, 60, 100, -300, 0], [14, 53, 60, 74, 330, 0], [0, 29, 46, 50, -330, 0], [0, 0, 60, 26, 300, 0]] },
  // 2.2.0: ten holes of 6 or 7, with other ways round and ramps for cheeky shortcuts (TA-67)
  { name: 'Ski jump', par: 7, tee: [6, 93], cup: [50, 12], walls: [[0, 80, 46, 83], [14, 62, 60, 65], [0, 44, 46, 47], [14, 26, 60, 29]], sand: [[28, 48, 44, 56], [14, 14, 34, 22]], tilts: [[0, 83, 60, 100, -250, 0], [0, 65, 60, 80, 250, 0], [0, 47, 60, 62, -250, 0], [0, 29, 60, 44, 250, 0], [0, 0, 60, 26, -250, 0]], ramps: [[34, 67, 42, 73, 'up', 340], [20, 31, 28, 37, 'up', 340]] },
  { name: 'The quarry', par: 6, tee: [40, 95], cup: [50, 10], walls: [[8, 66, 11, 92], [49, 63, 60, 100], [8, 63, 49, 66], [0, 44, 46, 47], [14, 24, 60, 27]], sand: [[38, 4, 44, 16]], hills: [[30, 80, 12, -1400]], tilts: [[0, 47, 8, 92, 0, 350], [8, 47, 60, 63, -250, 0], [0, 27, 60, 44, 300, 0], [0, 0, 60, 24, -300, 0]], ramps: [[14, 67, 22, 73, 'up', 360]] },
  { name: 'Keyhole', par: 6, tee: [6, 92], cup: [29, 8], walls: [[0, 70, 48, 74], [12, 46, 60, 50], [0, 22, 26.5, 26], [31, 22, 48, 26]], sand: [[40, 4, 60, 14]], hills: [[29, 36, 5, -900]], tilts: [[0, 74, 60, 100, -250, 0], [0, 50, 60, 70, 250, 0], [0, 26, 60, 46, -250, 0], [0, 0, 60, 22, 250, 0]] },
  { name: 'Two roads', par: 6, tee: [30, 94], cup: [30, 12], walls: [[28, 22, 32, 86], [0, 72, 22, 75], [6, 56, 28, 59], [0, 40, 22, 43], [32, 72, 52, 75], [40, 56, 60, 59], [32, 40, 52, 43], [16, 16, 44, 19], [22, 8, 25, 16], [35, 8, 38, 16]], sand: [[52, 66, 60, 78], [32, 50, 40, 62], [52, 34, 60, 46]], tilts: [[32, 22, 60, 86, 0, 380]], ramps: [[36, 77, 46, 83, 'up', 380]] },
  { name: 'The castle', par: 6, tee: [52, 94], cup: [30, 30], walls: [[18, 14, 28, 17], [32, 14, 42, 17], [18, 17, 21, 44], [39, 17, 42, 44], [18, 44, 42, 47], [14, 82, 60, 85], [0, 66, 46, 69]], sand: [[10, 14, 18, 40], [42, 14, 50, 40], [22, 4, 38, 10]], hills: [[30, 30, 6, 700]], tilts: [[0, 85, 60, 100, 300, 0], [0, 69, 60, 82, -300, 0], [0, 17, 18, 66, 0, 300], [42, 17, 60, 66, 0, 300]], ramps: [[26, 48, 34, 55, 'up', 400]] },
  { name: 'Leap of faith', par: 7, tee: [6, 94], cup: [30, 18], walls: [[0, 86, 46, 89], [14, 74, 60, 77], [0, 62, 46, 65]], sand: [[4, 0, 22, 44], [38, 0, 56, 44], [22, 24, 38, 44], [22, 0, 38, 12]], hills: [[30, 18, 5, 700]], tilts: [[0, 89, 60, 100, -300, 0], [0, 77, 60, 86, 300, 0], [0, 65, 60, 74, -300, 0]], ramps: [[24, 45, 36, 51, 'up', 360]] },
  { name: 'Spiral staircase', par: 7, tee: [6, 94], cup: [22, 26], walls: [[12, 12, 15, 100], [15, 12, 45, 15], [45, 12, 48, 88], [27, 85, 48, 88], [15, 44, 36, 47]], sand: [], ramps: [[18, 48, 30, 54, 'up', 360]] },
  { name: 'Pinball wizard', par: 6, tee: [30, 94], cup: [8, 8], walls: [[2, 72, 6, 76], [18, 72, 22, 76], [34, 72, 38, 76], [50, 72, 54, 76], [10, 60, 14, 64], [26, 60, 30, 64], [42, 60, 46, 64], [55, 58, 60, 62], [2, 48, 6, 52], [18, 48, 22, 52], [34, 48, 38, 52], [50, 48, 54, 52], [10, 36, 14, 40], [26, 36, 30, 40], [42, 36, 46, 40], [55, 32, 60, 36], [0, 20, 52, 23], [14, 0, 17, 14]], sand: [[22, 4, 34, 12]], tilts: [[0, 23, 60, 86, 0, 480], [17, 0, 60, 20, 300, 0]], ramps: [[24, 80, 36, 86, 'up', 400]] },
  { name: 'Zipper', par: 6, tee: [7, 10], cup: [55, 10], walls: [[14, 0, 18, 72], [30, 28, 34, 100], [46, 0, 50, 72]], sand: [[0, 80, 14, 86], [34, 80, 46, 86]], ramps: [[22, 40, 29, 48, 'right', 300], [38, 60, 45, 68, 'right', 300]] },
  { name: 'Stepping stones', par: 6, tee: [50, 93], cup: [8, 10], walls: [[12, 80, 60, 84], [0, 20, 46, 24]], sand: [[0, 40, 60, 44], [0, 54, 60, 66], [0, 44, 6, 54], [14, 44, 44, 54], [52, 44, 60, 54]], tilts: [[0, 84, 60, 100, 250, 0], [0, 24, 60, 40, -250, 0], [0, 0, 60, 20, 250, 0]], ramps: [[6, 67, 14, 72, 'up', 330], [44, 67, 52, 72, 'up', 330]] },
  // 2.3.0: six holes with moving blocks: time your putt (TA-68)
  { name: 'Sliding doors', par: 3, tee: [30, 92], cup: [30, 10], walls: [[0, 64, 22, 68], [38, 64, 60, 68], [0, 34, 18, 38], [34, 34, 60, 38]], sand: [], movers: [[6, 64, 22, 68, 'x', 16, 360, 0], [34, 34, 50, 38, 'x', -16, 360, 120]] },
  { name: 'Windmill', par: 2, tee: [30, 92], cup: [30, 14], walls: [[16, 40, 27, 56], [33, 40, 44, 56]], sand: [[2, 36, 14, 60], [46, 36, 58, 60]], hills: [[30, 14, 5, 600]], movers: [[21, 46, 27, 50, 'x', 6, 288, 0]], sails: [30, 44, 12, 0] },
  { name: 'Goalkeeper', par: 3, tee: [12, 92], cup: [30, 12], walls: [[18, 4, 22, 22], [38, 4, 42, 22], [0, 56, 40, 60]], sand: [], movers: [[22, 22, 28, 26, 'x', 10, 288, 0]] },
  { name: 'Traffic', par: 3, tee: [30, 94], cup: [30, 11], walls: [[18, 18, 42, 21], [22, 6, 25, 18], [35, 6, 38, 18]], sand: [], movers: [[10, 76, 24, 82, 'x', 26, 360, 0], [36, 64, 50, 70, 'x', -26, 360, 120], [10, 52, 24, 58, 'x', 26, 360, 240], [36, 40, 50, 46, 'x', -26, 360, 60], [10, 28, 24, 34, 'x', 26, 360, 180]] },
  { name: 'Pistons', par: 6, tee: [8, 90], cup: [8, 8], walls: [[0, 70, 44, 74], [16, 44, 60, 48], [0, 18, 44, 22]], sand: [], movers: [[26, 74, 32, 80, 'y', 19, 360, 0], [26, 64, 32, 70, 'y', -15, 360, 90], [26, 38, 32, 44, 'y', -15, 360, 180], [26, 0, 32, 6, 'y', 11, 360, 270]] },
  { name: 'Clockwork', par: 5, tee: [6, 92], cup: [50, 8], walls: [[0, 76, 40, 79], [50, 76, 60, 79], [0, 52, 10, 55], [20, 52, 60, 55], [0, 28, 40, 31], [50, 28, 60, 31], [40, 0, 43, 14]], sand: [], movers: [[50, 76, 60, 79, 'x', -10, 480, 0], [0, 52, 10, 55, 'x', 10, 480, 240], [43, 14, 49, 17, 'x', 11, 480, 360]] },
].map((h) => ({
  ...h, tee: u(h.tee), cup: u(h.cup), walls: h.walls.map(u), sand: h.sand.map(u),
  // Each hill in units, with what its pull is worked out from: its radius squared, and 2.598k (the
  // steepest pull of (1 - d²/r²)(d/r) is 0.385 of its scale)
  hills: (h.hills || []).map(([x, y, r, k]) => ({ x: x * S, y: y * S, r: r * S, r2: r * S * r * S, a: div(k * 2598, 1000), k })),
  tilts: (h.tilts || []).map(([x0, y0, x1, y1, ax, ay]) => ({ x0: x0 * S, y0: y0 * S, x1: x1 * S, y1: y1 * S, ax, ay })),
  // ramps [x0, y0, x1, y1, 'up' | 'down' | 'left' | 'right', min]: jumps the way it points, at min units a step or faster
  ramps: (h.ramps || []).map(([x0, y0, x1, y1, dir, min]) => ({ x0: x0 * S, y0: y0 * S, x1: x1 * S, y1: y1 * S, dir, dx: DIRS[dir][0], dy: DIRS[dir][1], min })),
  // movers [x0, y0, x1, y1, 'x' | 'y', A, P, phase]: a block that slides A units along x or y (A below 0:
  // the other way) and back, every P steps, starting phase steps in; and where it can ever be (swept)
  movers: (h.movers || []).map(([x0, y0, x1, y1, axis, A, P, phase = 0]) => ({
    x0: x0 * S, y0: y0 * S, x1: x1 * S, y1: y1 * S, axis, a: A * S, P, phase,
    sx0: (x0 + (axis === 'x' ? Math.min(0, A) : 0)) * S, sx1: (x1 + (axis === 'x' ? Math.max(0, A) : 0)) * S,
    sy0: (y0 + (axis === 'y' ? Math.min(0, A) : 0)) * S, sy1: (y1 + (axis === 'y' ? Math.max(0, A) : 0)) * S,
  })),
  // sails [x, y, r, i]: a windmill's sails, only drawn, turning in step with moving block i
  sails: h.sails ? { x: h.sails[0] * S, y: h.sails[1] * S, r: h.sails[2] * S, mover: h.sails[3] } : null,
}));
export const CLASSIC = [0, 1, 2, 3, 4, 5];   // the 2.0 course: games with no course of their own
// A ball still out after this many strokes on a hole is picked up (2.1.0): 6, or par + 3 on the long
// holes, so a par 8 can be played. Every hole up to par 3, the 2.0 course included, stays at 6.
export const limitOf = (hole) => Math.max(MAX_STROKES, hole.par + 3);
export const CRAZY = 7;                     // a hole of this par or more is one of the crazy ones: at most one a game
export const LONG = 5;                      // and of this par or more a long one: at most two a game (2.2.0)
export const parOf = (course) => course.reduce((a, i) => a + HOLES[i].par, 0);
export const PAR = parOf(CLASSIC);
export const sloped = (hole) => hole.hills.length > 0 || hole.tilts.length > 0 || hole.ramps.length > 0 || hole.movers.length > 0;
// How far a moving block has slid at time T (in steps): 0 at the start of its track, A at the far end
export function slid(mv, T) {
  const t = (((T + mv.phase) % mv.P) + mv.P) % mv.P, half = mv.P - t < t ? mv.P - t : t;
  return div(mv.a * 2 * half, mv.P) || 0; // (not -0, for a block sliding the other way)
}
// The block's rectangle at time T
export function moverRect(mv, T) {
  const d = slid(mv, T);
  return mv.axis === 'x' ? [mv.x0 + d, mv.y0, mv.x1 + d, mv.y1] : [mv.x0, mv.y0 + d, mv.x1, mv.y1 + d];
}
const inside = (r, x, y) => x > r[0] - R && x < r[2] + R && y > r[1] - R && y < r[3] + R;
// A ball at (x, y) would overlap a moving block at time T
export const hitsMover = (hole, x, y, T) => hole.movers.some((mv) => inside(moverRect(mv, T), x, y));
// Somewhere a moving block can reach: a ball doesn't stop there
export const reachable = (hole, x, y) => hole.movers.some((mv) => inside([mv.sx0, mv.sy0, mv.sx1, mv.sy1], x, y));
const onRamp = (rp, x, y) => x >= rp.x0 && x <= rp.x1 && y >= rp.y0 && y <= rp.y1;
const offCourse = (x, y) => x < R || x > W - R || y < R || y > H - R;

// A course for a new game: 3 or 4 different holes in a random order, with at most one crazy hole and two
// long ones (so a game doesn't turn into an hour). `random` gives numbers from 0 to 1.
export function pickCourse(random = Math.random) {
  let left = HOLES.map((_, i) => i);
  const out = [], n = random() < 0.5 ? 3 : 4;
  while (out.length < n) {
    const h = left.splice(Math.min(left.length - 1, Math.floor(random() * left.length)), 1)[0];
    out.push(h);
    if (HOLES[h].par >= CRAZY) left = left.filter((i) => HOLES[i].par < CRAZY);
    if (out.filter((i) => HOLES[i].par >= LONG).length >= 2) left = left.filter((i) => HOLES[i].par < LONG);
  }
  return out;
}
// A course from a phone or the database: 3 to 6 different holes that exist
export function validCourse(c) {
  return Array.isArray(c) && c.length >= 3 && c.length <= 6 && c.every((i) => Number.isInteger(i) && i >= 0 && i < HOLES.length) && new Set(c).size === c.length;
}

// ---------- rolling a putt ----------
export function blocked(hole, x, y) {
  if (x < R || x > W - R || y < R || y > H - R) return true;
  for (const [x0, y0, x1, y1] of hole.walls) if (x > x0 - R && x < x1 + R && y > y0 - R && y < y1 + R) return true;
  return false;
}
export const inSand = (hole, x, y) => hole.sand.some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
export const speedOf = (p) => SPEED_MIN + div((SPEED_MAX - SPEED_MIN) * (p - 1), MAX_POWER - 1);
export function velocity(shot) {
  const len = isqrt(shot.x * shot.x + shot.y * shot.y) || 1, sp = speedOf(shot.p);
  return [div(shot.x * sp, len), div(shot.y * sp, len)];
}

// How the slopes pull a ball at (x, y), in 256ths of a unit a step, a step. A wall the ball is resting
// against takes the part of the pull into it, so a ball rolled against a wall stays there.
export function pull(hole, x, y) {
  let gx = 0, gy = 0;
  for (const h of hole.hills) {
    const dx = x - h.x, dy = y - h.y, q = h.r2 - (dx * dx + dy * dy);
    if (q <= 0) continue;
    const qn = div(q * 4096, h.r2); // how far in, 0 at the edge to 4096 in the middle
    gx += div(h.a * qn * dx, 4096 * h.r);
    gy += div(h.a * qn * dy, 4096 * h.r);
  }
  for (const t of hole.tilts) if (x >= t.x0 && x <= t.x1 && y >= t.y0 && y <= t.y1) { gx += t.ax; gy += t.ay; }
  for (const rp of hole.ramps) if (onRamp(rp, x, y)) { gx -= rp.dx * RAMP_PULL; gy -= rp.dy * RAMP_PULL; }
  if (gx && blocked(hole, x + Math.sign(gx) * 64, y)) gx = 0;
  if (gy && blocked(hole, x, y + Math.sign(gy) * 64)) gy = 0;
  return [gx, gy];
}
// How high the green is at (x, y), for drawing: hills and dips only (a tilt is drawn by its direction)
export function height(hole, x, y) {
  let z = 0;
  for (const h of hole.hills) {
    const d2 = (x - h.x) ** 2 + (y - h.y) ** 2;
    if (d2 < h.r2) z += h.k * (1 - d2 / h.r2) ** 2;
  }
  return z;
}

// Roll from `start` with velocity (vx, vy). Each step moves in pieces no longer than half the ball, one
// direction at a time, so a wall turns round just the part of the movement that hit it. On a flat hole
// this is exactly the 2.0 rolling: slopes only add to it.
export function roll(hole, start, vx, vy, { record = false, t = 0 } = {}) {
  let x = start[0], y = start[1], sunk = false, steps = 0, bounces = 0;
  let fx = 0, fy = 0; // the slopes' pull not yet added to the speed
  let air = 0, over = 0, launch = null; // a jump (2.2.0): steps left in the air, steps waiting to land, where it took off
  const frames = record ? [x, y] : null, lift = record ? [0] : null; // lift: how high the ball is in each frame, 0 to 1, for drawing
  const [cx, cy] = hole.cup;
  const slopes = sloped(hole), ramps = hole.ramps.length > 0, movers = hole.movers.length > 0;
  let T = t; // the time (2.3.0): where the moving blocks are
  const wall = movers ? (px, py) => blocked(hole, px, py) || hitsMover(hole, px, py, T) : (px, py) => blocked(hole, px, py);
  for (; steps < MAX_STEPS; steps++) {
    const big = Math.max(Math.abs(vx), Math.abs(vy)), half = R >> 1;
    const n = Math.max(1, div(big + half - 1, half));
    if (air) {
      // In the air: over walls, sand and slopes, and past the cup; only the course's edge stops it
      const hx = div(vx, 2), hy = div(vy, 2); // half speed in the air
      for (let k = 0; k < n; k++) {
        const dx = div(hx * (k + 1), n) - div(hx * k, n), dy = div(hy * (k + 1), n) - div(hy * k, n);
        if (dx) { if (offCourse(x + dx, y)) { vx = -div(vx * BOUNCE, 16); bounces++; } else x += dx; }
        if (dy) { if (offCourse(x, y + dy)) { vy = -div(vy * BOUNCE, 16); bounces++; } else y += dy; }
      }
      air--;
      if (!air && wall(x, y)) { // over a wall: it can't land there
        air = 1;
        if (++over > OVER_MAX) { x = launch[0]; y = launch[1]; vx = 0; vy = 0; air = 0; }
      }
      if (!air) { vx = div(vx * LAND, 16); vy = div(vy * LAND, 16); fx = 0; fy = 0; }
      if (record && steps % FRAME_EVERY === FRAME_EVERY - 1) {
        const t = FLY - air;
        frames.push(x, y); lift.push(air ? Math.round(((4 * t * (FLY - t)) / (FLY * FLY)) * 100) / 100 : 0);
      }
      if (movers) T++;
      continue;
    }
    for (let k = 0; k < n; k++) {
      const dx = div(vx * (k + 1), n) - div(vx * k, n), dy = div(vy * (k + 1), n) - div(vy * k, n);
      if (dx) { if (wall(x + dx, y)) { vx = -div(vx * BOUNCE, 16); bounces++; } else x += dx; }
      if (dy) { if (wall(x, y + dy)) { vy = -div(vy * BOUNCE, 16); bounces++; } else y += dy; }
      const ox = x - cx, oy = y - cy;
      if (ox * ox + oy * oy < CUP * CUP && vx * vx + vy * vy < SINK2) { sunk = true; x = cx; y = cy; break; }
    }
    if (sunk) break;
    // Rolling resistance: the same speed lost every step, whichever way it's going
    const grip = inSand(hole, x, y) ? SAND : ROLL;
    const sp = isqrt(vx * vx + vy * vy), left = sp - grip;
    if (record && steps % FRAME_EVERY === FRAME_EVERY - 1) { frames.push(x, y); lift.push(0); }
    const [gx, gy] = slopes ? pull(hole, x, y) : [0, 0];
    if (left <= 0) {
      // Stopped, unless it's on a slope steeper than the grass can hold, or where a moving block can reach
      // it: then it waits there to be pushed out of the way
      if (gx * gx + gy * gy <= grip * grip * FINE * FINE && !(movers && reachable(hole, x, y))) { steps++; break; }
      vx = 0; vy = 0;
    } else { vx = div(vx * left, sp); vy = div(vy * left, sp); }
    if (slopes) {
      fx += gx; fy += gy;
      const ix = div(fx, FINE), iy = div(fy, FINE);
      vx += ix; vy += iy; fx -= ix * FINE; fy -= iy * FINE;
    }
    if (ramps) for (const rp of hole.ramps) {
      if (!onRamp(rp, x, y)) continue;
      const along = vx * rp.dx + vy * rp.dy; // its speed up the ramp
      if (along >= rp.min) { air = FLY; over = 0; launch = [x, y]; }
      break;
    }
    if (movers) {
      T++;
      for (const mv of hole.movers) {
        const now = moverRect(mv, T), was = moverRect(mv, T - 1), ax = mv.axis === 'x';
        const d = ax ? now[0] - was[0] : now[1] - was[1];
        if (!d || !inside(now, x, y)) continue;
        // A block moved into the ball: pushed ahead of it, a little faster than the block, so it rolls on a bit
        const sg = Math.sign(d), vm = Math.abs(d);
        const nx = ax ? (sg > 0 ? now[2] + R : now[0] - R) : x, ny = ax ? y : sg > 0 ? now[3] + R : now[1] - R;
        if (!wall(nx, ny)) {
          x = nx; y = ny;
          const along = sg * (ax ? vx : vy);
          if (along < vm) { const v = sg * (vm + div((vm - along) * KNOCK, 16)); if (ax) vx = v; else vy = v; }
        } else {
          // No room ahead: squeezed out to the side, the nearer side first; nowhere at all, back where it was putted from
          const sides = ax ? [[x, now[1] - R], [x, now[3] + R]] : [[now[0] - R, y], [now[2] + R, y]];
          if (Math.abs(sides[1][0] - x) + Math.abs(sides[1][1] - y) < Math.abs(sides[0][0] - x) + Math.abs(sides[0][1] - y)) sides.reverse();
          const out = sides.find(([px, py]) => !wall(px, py)) || start;
          x = out[0]; y = out[1];
          vx = out === start || !ax ? 0 : sg * vm; vy = out === start || ax ? 0 : sg * vm;
        }
        fx = 0; fy = 0; bounces++;
      }
    }
  }
  if (record) { frames.push(x, y); lift.push(0); }
  return { at: [x, y], sunk, steps, bounces, frames, lift };
}

// ---------- the game ----------
// `course`: which holes, in order. `players`: 2, or 1 on your own.
export function newGame(course = CLASSIC, players = 2) {
  const tee = HOLES[course[0]].tee;
  const each = (f) => Array.from({ length: players }, f);
  return { course: course.slice(), hole: 0, at: each(() => tee.slice()), strokes: each(() => []), done: each(() => false), lead: 1, next: 1, winner: 0, draw: false, end: false, last: null, n: 0 };
}
export const holeOf = (s, i = s.hole) => HOLES[s.course[i]];
export const over = (s) => s.end || s.winner !== 0 || s.draw;
export const total = (s, p) => s.strokes[p - 1].reduce((a, b) => a + (b || 0), 0);
export const onHole = (s, p) => s.strokes[p - 1][s.hole] || 0;
// Strokes against par on the holes finished so far (on your own: the round's score, lower is better)
export function toPar(s, p = 1) {
  let d = 0;
  s.strokes[p - 1].forEach((k, i) => { if (k && (i < s.hole || s.done[p - 1] || over(s))) d += k - holeOf(s, i).par; });
  return d;
}

export function parse(m) {
  if (!m || typeof m !== 'object') return null;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!int(m.x, -DIR_MAX, DIR_MAX) || !int(m.y, -DIR_MAX, DIR_MAX) || (m.x === 0 && m.y === 0) || !int(m.p, 1, MAX_POWER)) return null;
  if (m.t !== undefined && !int(m.t, 0, CYCLE - 1)) return null;
  return m.t ? { x: m.x, y: m.y, p: m.p, t: m.t } : { x: m.x, y: m.y, p: m.p }; // t: when it was hit (2.3.0), for the moving blocks
}
export const illegal = (s, shot) => (over(s) ? 'The game is over.' : !parse(shot) ? 'That putt isn’t allowed.' : '');
export const legal = (s, shot) => !illegal(s, shot);

// A putt by whoever's turn it is: where it ends up, and what happens next
export function putt(s, shot, { record = false } = {}) {
  const p = s.next, hole = holeOf(s), two = s.at.length === 2;
  const [vx, vy] = velocity(shot);
  const r = roll(hole, s.at[p - 1], vx, vy, { record, t: shot.t || 0 });
  const t = { ...s, at: s.at.map((a) => a.slice()), strokes: s.strokes.map((x) => x.slice()), done: s.done.slice(), n: s.n + 1 };
  const k = (t.strokes[p - 1][t.hole] || 0) + 1;
  t.strokes[p - 1][t.hole] = k;
  t.at[p - 1] = r.at;
  const picked = !r.sunk && k >= limitOf(hole);
  if (r.sunk || picked) t.done[p - 1] = true;
  t.last = { p, hole: s.hole, sunk: r.sunk, picked, strokes: k };
  if (t.done.every(Boolean)) {
    if (t.hole === t.course.length - 1) { // the last hole: fewest strokes wins
      t.end = true;
      if (two) {
        const a = total(t, 1), b = total(t, 2);
        if (a === b) t.draw = true; else t.winner = a < b ? 1 : 2;
      }
    } else { // next hole: fewer strokes on this one goes first (the same: whoever went first)
      if (two) {
        const a = t.strokes[0][t.hole], b = t.strokes[1][t.hole];
        t.lead = a < b ? 1 : b < a ? 2 : t.lead;
      }
      t.hole++;
      const tee = holeOf(t).tee;
      t.at = t.at.map(() => tee.slice());
      t.done = t.done.map(() => false);
      t.next = t.lead;
    }
  } else if (two) {
    t.next = t.done[2 - p] ? p : 3 - p; // the other player, unless they're done on this hole
  }
  return { s: t, r };
}
export const play = (s, shot) => putt(s, shot).s;
export const current = (moves, course = CLASSIC, players = 2) => moves.reduce((s, m) => { const shot = parse(m); return shot && !over(s) ? play(s, shot) : s; }, newGame(course, players));
export const stored = (shot) => (shot.t ? { x: shot.x, y: shot.y, p: shot.p, t: shot.t } : { x: shot.x, y: shot.y, p: shot.p });
export const hash = (s) => hashInts([s.hole, s.next, ...s.at.flat(), ...s.strokes.flat().map((v) => v || 0)]);

// A round on your own, checked: every putt allowed, and the round finished with the last one.
// Returns { strokes, par, score } (score: strokes against par), or null.
export function checkRound(course, moves) {
  if (!validCourse(course) || course.length > 4 || !Array.isArray(moves) || !moves.length || moves.length > course.reduce((a, i) => a + limitOf(HOLES[i]), 0)) return null;
  let s = newGame(course, 1);
  for (const m of moves) {
    const shot = parse(m);
    if (!shot || over(s)) return null;
    s = play(s, shot);
  }
  if (!over(s)) return null;
  const strokes = total(s, 1), par = parOf(course);
  return { strokes, par, score: strokes - par };
}
