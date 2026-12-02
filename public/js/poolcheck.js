// Check pool on this phone (TA-34): replays two recorded games with this phone's JavaScript engine and
// shows the final hashes: one with spin (games/pool-shots2.js, the physics new games use) and one from
// before spin (games/pool-shots.js, for games already going). Every phone and the server must get the
// same, or pool would look different for different players. Testers compare the hashes shown here.
//
// It also times the shots (TA-29: well under a second on a mid-range phone), and can send a test mismatch
// to the developer console, to see that a phone which disagrees switches to the server's result (TA-30).
import { esc, openSheet } from './ui.js';
import * as P from './games/pool.js';
import * as V1 from './games/pool-shots.js';
import * as V2 from './games/pool-shots2.js';
import { clientLog } from './games.js';

function replay({ SEED, SHOTS, HASHES, FINAL, shotOf, VERSION = 1 }) {
  let s = P.newGame(SEED, VERSION), bad = -1, mine = '', slowest = 0, total = 0, steps = 0;
  for (let i = 0; i < SHOTS.length; i++) {
    const t0 = performance.now();
    const r = P.shoot(s, shotOf(SHOTS[i]), { record: true }); // with the frames, as when a shot plays back
    const ms = performance.now() - t0;
    slowest = Math.max(slowest, ms); total += ms; steps += r.sim.steps;
    s = r.s;
    if (bad < 0 && s.h !== HASHES[i]) { bad = i; mine = s.h; }
  }
  return { ok: bad < 0 && s.h === FINAL, final: s.h, expected: FINAL, bad, mine, want: HASHES[bad], slowest, total, steps, shots: SHOTS.length };
}
export function runCheck() {
  const spin = replay(V2), old = replay(V1);
  return {
    ok: spin.ok && old.ok, spin, old,
    slowest: Math.max(spin.slowest, old.slowest), total: spin.total + old.total, steps: spin.steps + old.steps, shots: spin.shots + old.shots,
  };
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
  for (const [label, x] of [['spin', r.spin], ['before spin', r.old]]) {
    if (!x.ok) clientLog(`Pool check failed on this phone (${label}): shot ${x.bad + 1} of ${x.shots} gave ${x.mine}, expected ${x.want}`, 'poolcheck.js');
  }
  const ua = navigator.userAgent.replace(/\s*\(KHTML, like Gecko\)/, '').slice(0, 140);
  const rows = (label, x) => `
      <p class="pool-check-hash"><span>${label}: this phone</span><b class="num">${esc(x.final)}</b></p>
      <p class="pool-check-hash"><span>Expected</span><b class="num">${esc(x.expected)}</b></p>
      ${x.ok ? '' : `<p class="help">This phone got ${esc(x.mine)} after shot ${x.bad + 1}, where ${esc(x.want)} was expected. It’s been reported to the developer console.</p>`}`;
  sheet.body.innerHTML = `
    <div class="pool-check ${r.ok ? 'ok' : 'bad'}">
      <p class="pool-check-result">${r.ok ? `All ${r.shots} shots match` : 'Some shots don’t match'}</p>
      ${rows('With spin (new games)', r.spin)}
      ${rows('Before spin', r.old)}
    </div>
    <dl class="pool-check-facts">
      <dt>Slowest shot</dt><dd class="num">${r.slowest.toFixed(1)} ms</dd>
      <dt>All ${r.shots} shots (two games)</dt><dd class="num">${r.total.toFixed(0)} ms (${r.steps.toLocaleString()} physics steps)</dd>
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
  const before = P.newGame(V2.SEED, V2.VERSION);
  const shot = V2.shotOf(V2.SHOTS[0]);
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
