// Pool balls that look round and roll (1.8.22, TA-31): each ball is a lit sphere with its colours and
// numbers wrapped round it, turned as it rolls, so numbers tumble across the table the way real ones do.
// Drawing only: nothing here affects where a ball goes, so floating point is fine.
//
// A ball's look is a small map of its surface (longitude across, latitude down): a colour, or white with
// a coloured band for stripes, and a white circle with the number on two opposite sides. Each frame a
// ball's picture is worked out pixel by pixel: which point of the ball faces this pixel, given how the
// ball is turned, and how much light it catches. Pictures are kept until the ball turns or the table is
// drawn at a different size, so a still table costs nothing.

const TEX_W = 256, TEX_H = 128;
const COLOURS = ['#f6f3ea', '#f5c518', '#1f5fd1', '#d8342a', '#6a3fa8', '#f27c12', '#149150', '#8e2230', '#151515'];
const colourOf = (n) => COLOURS[n === 0 ? 0 : n === 8 ? 8 : ((n - 1) % 8) + 1];
// Light from the top left, a little in front
const LIGHT = norm([-0.42, -0.58, 0.7]);
const HALF = norm([LIGHT[0], LIGHT[1], LIGHT[2] + 1]);

function norm(v) { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); }
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

// ---------- the surface maps ----------
const textures = new Map();
function texture(n) {
  if (textures.has(n)) return textures.get(n);
  let data = null;
  try {
    const c = document.createElement('canvas');
    c.width = TEX_W; c.height = TEX_H;
    const g = c.getContext('2d');
    const stripe = n >= 9;
    g.fillStyle = stripe ? COLOURS[0] : colourOf(n);
    g.fillRect(0, 0, TEX_W, TEX_H);
    if (stripe) { // a band 60° wide round the middle
      g.fillStyle = colourOf(n);
      g.fillRect(0, TEX_H * (0.5 - 0.5 / Math.PI * 1.05), TEX_W, TEX_H * (1.05 / Math.PI));
    }
    if (n > 0) {
      // Number circles on opposite sides (longitude 0 and 180°), each drawn at both edges where it wraps
      const r = TEX_H * 0.2; // about 36° across: readable on a phone
      for (const u of [TEX_W / 2, 0, TEX_W]) {
        g.fillStyle = '#fbfaf5';
        g.beginPath(); g.ellipse(u, TEX_H / 2, r * 1.02, r, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#121212';
        g.font = `800 ${Math.round(r * (n > 9 ? 1.12 : 1.4))}px system-ui, -apple-system, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(String(n), u, TEX_H / 2 + r * 0.08);
      }
    }
    data = g.getImageData?.(0, 0, TEX_W, TEX_H)?.data || null;
  } catch { data = null; }
  const t = { data, flat: hex(colourOf(n)), stripe: n >= 9 };
  textures.set(n, t);
  return t;
}

// ---------- how each ball is turned ----------
// A 3×3 rotation from the ball's own surface to the table (x along it, y across, z up out of the cloth)
const IDENT = () => [1, 0, 0, 0, 1, 0, 0, 0, 1];
function rotation(ax, ay, az, t) {
  const c = Math.cos(t), s = Math.sin(t), k = 1 - c;
  return [
    c + ax * ax * k, ax * ay * k - az * s, ax * az * k + ay * s,
    ay * ax * k + az * s, c + ay * ay * k, ay * az * k - ax * s,
    az * ax * k - ay * s, az * ay * k + ax * s, c + az * az * k,
  ];
}
const mul = (a, b) => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
];
function orthonormal(m) { // keep a long run of small turns from going out of true
  const a = norm([m[0], m[3], m[6]]);
  let b = [m[1], m[4], m[7]];
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  b = norm([b[0] - d * a[0], b[1] - d * a[1], b[2] - d * a[2]]);
  const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  return [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];
}

export function createBalls() {
  // Racked with numbers facing up, each turned a little differently
  const turn = Array.from({ length: 16 }, (_, n) => mul(rotation(0, 0, 1, (n * 2.39) % (Math.PI * 2)), rotation(1, 0, 0, ((n * 0.61) % 0.5) - 0.25)));
  const pictures = new Map(); // n → { key, canvas }
  let rolls = 0;

  // The ball's surface moved (dx, dy) radii across the cloth: it turns by that distance about the
  // horizontal line at right angles to it, its top going the way it moved
  function roll(n, dx, dy) {
    const d = Math.hypot(dx, dy);
    if (d < 1e-4 || !Number.isFinite(d)) return;
    turn[n] = mul(rotation(-dy / d, dx / d, 0, d), turn[n]);
    if (++rolls % 64 === 0) for (let i = 0; i < 16; i++) turn[i] = orthonormal(turn[i]);
  }

  // The ball's picture, size px across (device pixels); vertical: the table is drawn turned a quarter
  // (its length running up the screen), so the light, which stays at the screen's top left, falls the
  // other way on the cloth
  function picture(n, size, vertical) {
    const t = turn[n];
    const key = `${size}|${vertical ? 1 : 0}|${t.map((x) => x.toFixed(4)).join(',')}`;
    const had = pictures.get(n);
    if (had?.key === key) return had.canvas;
    const canvas = had?.canvas || document.createElement('canvas');
    if (canvas.width !== size) { canvas.width = size; canvas.height = size; }
    const g = canvas.getContext('2d');
    const tex = texture(n);
    const img = g.createImageData?.(size, size);
    if (!img?.data || !tex.data) { flat(g, size, tex); pictures.set(n, { key, canvas }); return canvas; }
    const out = img.data, src = tex.data, half = size / 2;
    for (let j = 0; j < size; j++) {
      const sy = (j + 0.5 - half) / half;
      for (let i = 0; i < size; i++) {
        const sx = (i + 0.5 - half) / half;
        const r2 = sx * sx + sy * sy;
        const edge = (1 - Math.sqrt(r2)) * half + 0.5; // soft edge, in pixels
        if (edge <= 0) continue;
        const sz = Math.sqrt(Math.max(0, 1 - r2));
        // The point facing this pixel, on the table's axes, then on the ball's own
        const px = vertical ? -sy : sx, py = vertical ? sx : sy, pz = sz;
        const qx = t[0] * px + t[3] * py + t[6] * pz, qy = t[1] * px + t[4] * py + t[7] * pz, qz = t[2] * px + t[5] * py + t[8] * pz;
        const lon = Math.atan2(qx, qz), lat = Math.asin(qy < -1 ? -1 : qy > 1 ? 1 : qy);
        const u = ((lon / (2 * Math.PI) + 0.5) * TEX_W) | 0, v = ((lat / Math.PI + 0.5) * TEX_H) | 0;
        const k = ((v < 0 ? 0 : v >= TEX_H ? TEX_H - 1 : v) * TEX_W + (u >= TEX_W ? TEX_W - 1 : u)) * 4;
        const diff = Math.max(0, sx * LIGHT[0] + sy * LIGHT[1] + sz * LIGHT[2]);
        const shade = 0.34 + 0.78 * diff;
        const sp = Math.max(0, sx * HALF[0] + sy * HALF[1] + sz * HALF[2]);
        const shine = 255 * 0.7 * sp ** 48 + 255 * 0.12 * sp ** 6;
        const o = (j * size + i) * 4;
        out[o] = Math.min(255, src[k] * shade + shine);
        out[o + 1] = Math.min(255, src[k + 1] * shade + shine);
        out[o + 2] = Math.min(255, src[k + 2] * shade + shine);
        out[o + 3] = edge >= 1 ? 255 : edge * 255;
      }
    }
    g.putImageData(img, 0, 0);
    pictures.set(n, { key, canvas });
    return canvas;
  }
  // Without pixel access (an old browser, or the tests): a plain lit circle
  function flat(g, size, tex) {
    const h = size / 2;
    g.clearRect?.(0, 0, size, size);
    g.beginPath?.(); g.arc?.(h, h, h, 0, Math.PI * 2);
    g.fillStyle = tex.stripe ? COLOURS[0] : `rgb(${tex.flat.join(',')})`;
    g.fill?.();
  }
  return { roll, picture, get turns() { return turn.map((m) => m.slice()); } };
}

export { colourOf as ballColourOf, COLOURS as BALL_COLOURS_3D };
