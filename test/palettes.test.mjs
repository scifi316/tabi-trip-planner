// 2.8.0 (TA-79): every set of colours, light and dark, has readable text, and the default is Tabi's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const css = read('public/app.css'), main = read('public/js/main.js');
const vars = (sel) => { const i = css.indexOf(`${sel} {`); assert.ok(i >= 0, sel); return Object.fromEntries([...css.slice(i, css.indexOf('}', i)).matchAll(/--([\w-]+): (#[0-9A-F]{6});/gi)].map((m) => [m[1], m[2]])); };
const lum = (c) => { const v = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const names = [...main.match(/export const PALETTES = \{(.*?)\};/)[1].matchAll(/(\w+): '/g)].map((m) => m[1]);

test('eight sets to choose from, and nothing picked means Tabi’s own', () => {
  assert.deepEqual(names, ['sakura', 'momiji', 'yuzu', 'matcha', 'umi', 'fuji', 'sumi']);
  assert.match(main, /PALETTES = \{ '': 'Tabi'/);
  assert.match(main, /localStorage\.getItem\('tabi\.theme'\) \|\| 'system'/, 'light or dark still follows the phone unless picked');
  assert.match(read('public/index.html'), /getItem\('tabi\.palette'\)/, 'set before the first paint, so it doesn’t flash');
});
for (const mode of ['light', 'dark']) {
  test(`${mode}: text is readable in every set`, () => {
    const base = vars(`[data-theme="${mode}"]`);
    for (const n of names) {
      const own = vars(`[data-theme="${mode}"][data-palette="${n}"]`), v = { ...base, ...own };
      for (const k of ['bg', 'surface', 'surface-2', 'surface-3', 'ink', 'ink-2', 'ink-3', 'line', 'accent', 'accent-ink', 'accent-soft']) assert.ok(own[k], `${n} sets --${k}`);
      for (const [a, b, want] of [['ink', 'bg', 10], ['ink', 'surface-2', 10], ['ink-2', 'surface', 4.5], ['ink-2', 'surface-2', 4.5], ['ink-2', 'bg', 4.5], ['ink-3', 'surface', 3], ['accent', 'surface', 4.5], ['accent', 'bg', 4.5], ['accent', 'accent-soft', 4.5], ['accent-ink', 'accent', 4.5]]) {
        assert.ok(contrast(v[a], v[b]) >= want, `${n} ${mode}: ${a} on ${b} is ${contrast(v[a], v[b]).toFixed(2)}`);
      }
    }
  });
}
