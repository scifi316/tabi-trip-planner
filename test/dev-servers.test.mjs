// TA-72 (GitHub #58): the developer console's Servers table (Overview → Failover) sits in a narrow panel.
// Its cells wrap, so the Role and Last heard columns show without scrolling sideways. (The other half of
// #58, "1 people" in the chat list, was already fixed: it says "1 person".)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
test('TA-72: the Servers table wraps to fit its panel', () => {
  assert.match(read('js/dev.js'), /<div class="tbl-wrap tbl-fit"><table><thead><tr><th>Server<\/th><th>Version<\/th><th>Role<\/th><th>Last heard<\/th>/);
  assert.match(read('dev.html'), /\.tbl-fit th, \.tbl-fit td \{ white-space: normal;/, 'its cells wrap');
});
test('#58: a subgroup chat with one member says "1 person"', () => {
  assert.match(read('js/chat.js'), /\$\{c\.members\.length\} \$\{c\.members\.length === 1 \? 'person' : 'people'\}\. Nothing yet/);
});
