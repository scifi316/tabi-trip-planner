// Recorded pool shots for the hash check (TA-29, TA-34): a full game played by dev/pool-shots.mjs, and the
// game's hash after every shot. The server (in the tests) and every phone (Games → Check pool on this
// phone) replay them and must get exactly these hashes. Made with: node dev/pool-shots.mjs --write 39
// 31 shots; fouls: 4 wrong, 3 scratch; ends: eight.
export const SEED = 39;
// [x, y, power] or [x, y, power, cue ball x, cue ball y] for a shot with the ball in hand
export const SHOTS = [
  [65056,-7917,100,786432,1156765],
  [-54074,-37027,70],
  [61443,22798,60],
  [14739,-63857,56],
  [48640,-43922,58],
  [62815,-18686,65,917504,917504],
  [49492,42960,55],
  [-62449,19876,67],
  [58940,28653,75,917504,917504],
  [35834,54871,52,917504,917504],
  [-48987,-43534,57],
  [62805,18720,87],
  [51515,-40512,78],
  [60315,-25632,79,917504,917504],
  [45406,47257,59],
  [-59164,-28189,40],
  [-11091,64591,60],
  [56630,-32986,56],
  [-61163,23538,73],
  [-65306,5486,46,917504,917504],
  [63858,-14736,84],
  [56924,32476,60],
  [51570,40441,50],
  [-28933,-58803,50],
  [-61209,23418,73],
  [45055,47592,68],
  [-10211,-64736,56],
  [52064,-39804,75,917504,917504],
  [65514,-1691,78,917504,917504],
  [-61131,23622,63],
  [-64873,-9295,51],
];
export const HASHES = ["b8122525","4965c025","b59136a7","7cca830d","4efaa211","436a04f7","f5742731","73f72d96","8a9a4ede","e1298564","34a18872","00555f95","7abac412","c3693ef9","cdf8ec18","bee7cd61","15b3b490","ab63ef42","f5bd3015","1ecc0463","6708b970","921e6780","815bbaf7","7a4af14c","14a3b22e","9611b367","818b4b1e","2357b8a7","7a8f4e47","587c11b2","0fae61a3"];
export const FINAL = '0fae61a3';
export const shotOf = ([x, y, p, cx, cy]) => (cx == null ? { x, y, p } : { x, y, p, c: [cx, cy] });
