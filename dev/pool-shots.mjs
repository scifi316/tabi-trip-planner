// Records a full game of pool played by a simple script, for the hash check (TA-29, TA-34): every phone
// and the server must replay these shots to exactly the same hashes. Writes public/js/games/pool-shots.js
// (version 1 physics) or, with --v2, pool-shots2.js (version 2: spin).
//
//   node dev/pool-shots.mjs [--v2]            prints which seeds give a good mix of shots
//   node dev/pool-shots.mjs [--v2] --write N  records the game for seed N
//
// Run it again only when the physics or rules change on purpose: the new hashes then become the
// reference, and every tester's phone needs checking again.
import { writeFileSync } from 'node:fs';
import { record } from './pool-bot.mjs';

const i = process.argv.indexOf('--write');
const v = process.argv.includes('--v2') ? 2 : 1;
const file = v === 2 ? 'pool-shots2.js' : 'pool-shots.js';
if (i < 0) {
  for (let seed = 1; seed <= 60; seed++) {
    const r = record(seed, v);
    if (r.end) console.log(seed, r.shots.length, r.end, JSON.stringify(r.fouls), 'in hand', r.hand);
  }
} else {
  const r = record(+process.argv[i + 1], v);
  const rows = r.shots.map((x) => JSON.stringify(v === 2 ? [x.x, x.y, x.p, x.c?.[0] ?? null, x.c?.[1] ?? null, x.s?.[0] ?? 0, x.s?.[1] ?? 0]
    : x.c ? [x.x, x.y, x.p, x.c[0], x.c[1]] : [x.x, x.y, x.p]));
  const out = `// Recorded pool shots for the hash check (TA-29, TA-34): a full game played by dev/pool-shots.mjs, and the
// game's hash after every shot. The server (in the tests) and every phone (Games → Check pool on this
// phone) replay them and must get exactly these hashes. Made with: node dev/pool-shots.mjs${v === 2 ? ' --v2' : ''} --write ${r.seed}
// ${v === 2 ? 'Version 2 physics (spin). ' : ''}${r.shots.length} shots; fouls: ${Object.entries(r.fouls).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}; ends: ${r.end}.
export const SEED = ${r.seed};
${v === 2 ? `export const VERSION = 2;
// [x, y, power, cue ball x, cue ball y, side spin, top spin]: the cue ball spot is null unless it's in hand
export const SHOTS = [
${rows.map((x) => `  ${x},`).join('\n')}
];
export const HASHES = ${JSON.stringify(r.hashes)};
export const FINAL = '${r.hashes[r.hashes.length - 1]}';
export const shotOf = ([x, y, p, cx, cy, sx, sy]) => ({ x, y, p, ...(cx == null ? {} : { c: [cx, cy] }), ...(sx || sy ? { s: [sx, sy] } : {}) });
` : `// [x, y, power] or [x, y, power, cue ball x, cue ball y] for a shot with the ball in hand
export const SHOTS = [
${rows.map((x) => `  ${x},`).join('\n')}
];
export const HASHES = ${JSON.stringify(r.hashes)};
export const FINAL = '${r.hashes[r.hashes.length - 1]}';
export const shotOf = ([x, y, p, cx, cy]) => (cx == null ? { x, y, p } : { x, y, p, c: [cx, cy] });
`}`;
  writeFileSync(new URL(`../public/js/games/${file}`, import.meta.url), out);
  console.log(`Wrote ${r.shots.length} shots for seed ${r.seed}, ending ${r.end}. Final hash ${r.hashes[r.hashes.length - 1]}.`);
}
