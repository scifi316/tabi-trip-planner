// Check pool on this phone (TA-34): replays a recorded game (games/pool-shots.js) with this phone's
// JavaScript engine and shows the final hash. Every phone and the server must get the same one, or pool
// would look different for different players. Testers compare the hash shown here.
//
// It also times the shots (TA-29: well under a second on a mid-range phone), and can send a test mismatch
// to the developer console, to see that a phone which disagrees switches to the server's result (TA-30).
import { esc, openSheet } from './ui.js';
import * as P from './games/pool.js';
import { SEED, SHOTS, HASHES, FINAL, shotOf } from './games/pool-shots.js';
import { clientLog } from './games.js';

export function runCheck() {
  let s = P.newGame(SEED), bad = -1, mine = '', slowest = 0, total = 0, steps = 0;
  for (let i = 0; i < SHOTS.length; i++) {
    const t0 = performance.now();
    const r = P.shoot(s, shotOf(SHOTS[i]), { record: true }); // with the frames, as when a shot plays back
    const ms = performance.now() - t0;
    slowest = Math.max(slowest, ms); total += ms; steps += r.sim.steps;
    s = r.s;
    if (bad < 0 && s.h !== HASHES[i]) { bad = i; mine = s.h; }
  }
  return { ok: bad < 0 && s.h === FINAL, final: s.h, bad, mine, slowest, total, steps, shots: SHOTS.length };
}

let sheet = null;
export function openPoolCheck() {
  if (sheet && !sheet.closed) sheet.close();
  sheet = openSheet({ title: 'Check pool on this phone', sub: 'Every phone should show the same hash', className: 'pool-check-sheet', onClose: () => { sheet = null; } });
  sheet.body.innerHTML = '<p class="help">Replaying a recorded game…</p>';
  sheet.body.addEventListener('click', onClick);
  setTimeout(render, 30); // let the sheet open first
}

function render() {
  if (!sheet) return;
  const r = runCheck();
  if (!r.ok) clientLog(`Pool check failed on this phone: shot ${r.bad + 1} of ${r.shots} gave ${r.mine}, expected ${HASHES[r.bad]}`, 'poolcheck.js');
  const ua = navigator.userAgent.replace(/\s*\(KHTML, like Gecko\)/, '').slice(0, 140);
  sheet.body.innerHTML = `
    <div class="pool-check ${r.ok ? 'ok' : 'bad'}">
      <p class="pool-check-result">${r.ok ? `All ${r.shots} shots match` : `Shot ${r.bad + 1} of ${r.shots} doesn’t match`}</p>
      <p class="pool-check-hash"><span>This phone</span><b class="num">${esc(r.final)}</b></p>
      <p class="pool-check-hash"><span>Expected</span><b class="num">${esc(FINAL)}</b></p>
      ${r.ok ? '' : `<p class="help">This phone got ${esc(r.mine)} after shot ${r.bad + 1}, where ${esc(HASHES[r.bad])} was expected. It’s been reported to the developer console.</p>`}
    </div>
    <dl class="pool-check-facts">
      <dt>Slowest shot</dt><dd class="num">${r.slowest.toFixed(1)} ms</dd>
      <dt>All ${r.shots} shots</dt><dd class="num">${r.total.toFixed(0)} ms (${r.steps.toLocaleString()} physics steps)</dd>
      <dt>Browser</dt><dd>${esc(ua)}</dd>
    </dl>
    <p class="help">Note the hash, the phone and the browser in the beta checklist.</p>
    <div class="g-actions">
      <button class="btn" data-again>Run again</button>
      <button class="btn" data-mismatch>Send a test mismatch</button>
    </div>
    <p class="help" data-mismatch-note hidden></p>`;
}

// A shot whose stored result (the server's, in a real game) has a different hash: this phone must keep
// the stored result, and the report shows under App errors in the developer console.
function testMismatch() {
  const before = P.newGame(SEED);
  const shot = shotOf(SHOTS[0]);
  const fake = { ...P.play(before, shot), h: '00000000' };
  const r = P.check(before, { ...shot, r: fake });
  clientLog(`Pool shot replay mismatch (test from Check pool on this phone): phone ${r.mine}, server ${fake.h}`, 'poolcheck.js');
  const note = sheet.body.querySelector('[data-mismatch-note]');
  note.hidden = false;
  note.textContent = !r.ok && r.s.h === fake.h
    ? `Sent. This phone’s replay gave ${r.mine}, so it switched to the stored result (${fake.h}). The report shows in the developer console under App errors.`
    : 'The test didn’t go as expected: this phone kept its own result. Please report it with this phone and browser.';
}

function onClick(e) {
  if (e.target.closest('[data-again]')) { sheet.body.innerHTML = '<p class="help">Replaying a recorded game…</p>'; setTimeout(render, 30); }
  if (e.target.closest('[data-mismatch]')) testMismatch();
}
