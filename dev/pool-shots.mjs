// Records a full game of pool played by a simple script, for the hash check (TA-29, TA-34): every phone
// and the server must replay these shots to exactly the same hashes. Writes public/js/games/pool-shots.js.
//
//   node dev/pool-shots.mjs            prints which seeds give a good mix of shots
//   node dev/pool-shots.mjs --write N  records the game for seed N
//
// Run it again only when the physics or rules change on purpose: the new hashes then become the
// reference, and every tester's phone needs checking again.
import { writeFileSync } from 'node:fs';
import { record } from './pool-bot.mjs';

const i = process.argv.indexOf('--write');
if (i < 0) {
  for (let seed = 1; seed <= 60; seed++) {
    const r = record(seed);
    if (r.end) console.log(seed, r.shots.length, r.end, JSON.stringify(r.fouls), 'in hand', r.hand);
  }
} else {
  const r = record(+process.argv[i + 1]);
  const rows = r.shots.map((x) => JSON.stringify(x.c ? [x.x, x.y, x.p, x.c[0], x.c[1]] : [x.x, x.y, x.p]));
  const out = `// Recorded pool shots for the hash check (TA-29, TA-34): a full game played by dev/pool-shots.mjs, and the
// game's hash after every shot. The server (in the tests) and every phone (Games → Check pool on this
// phone) replay them and must get exactly these hashes. Made with: node dev/pool-shots.mjs --write ${r.seed}
// ${r.shots.length} shots; fouls: ${Object.entries(r.fouls).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'}; ends: ${r.end}.
export const SEED = ${r.seed};
// [x, y, power] or [x, y, power, cue ball x, cue ball y] for a shot with the ball in hand
export const SHOTS = [
${rows.map((x) => `  ${x},`).join('\n')}
];
export const HASHES = ${JSON.stringify(r.hashes)};
export const FINAL = '${r.hashes[r.hashes.length - 1]}';
export const shotOf = ([x, y, p, cx, cy]) => (cx == null ? { x, y, p } : { x, y, p, c: [cx, cy] });
`;
  writeFileSync(new URL('../public/js/games/pool-shots.js', import.meta.url), out);
  console.log(`Wrote ${r.shots.length} shots for seed ${r.seed}, ending ${r.end}. Final hash ${r.hashes[r.hashes.length - 1]}.`);
}
