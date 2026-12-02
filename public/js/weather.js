// Weather for each trip day (TA-40): a chip on the map's day strip and at the top of a day in the
// itinerary, for where the group sleeps that night (or the day's first stop), with the hourly forecast
// a tap away. From Open-Meteo through the Tabi server, kept on the phone so it shows offline with its age.
// Days past the forecast (about 16 days ahead) show nothing rather than a guess.
import { state, on, emit, api, today, dayStops, tripDays } from './store.js';
import { esc, openSheet, ago, fmtDay } from './ui.js';

const KEY = 'tabi.weather';
let data = load(); // { points: { "lat,lng": { fetchedAt, days, hours } } }
function load() { try { return JSON.parse(localStorage.getItem(KEY)) || { points: {} }; } catch { return { points: {} }; } }
function save() { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* private mode or full */ } }

// °F where the phone's region uses it, °C everywhere else
const FAHRENHEIT = new Set(['US', 'LR', 'MM', 'BS', 'KY', 'PW', 'FM', 'MH', 'BZ']);
const region = () => { try { return new Intl.Locale(navigator.language).maximize().region; } catch { return ''; } };
export const useF = () => FAHRENHEIT.has(region());
const deg = (c) => (c == null ? '–' : `${Math.round(useF() ? c * 9 / 5 + 32 : c)}°`);

// WMO weather codes, in words and as one picture
const WMO = [
  [[0], '☀️', 'Clear'], [[1], '🌤️', 'Mostly clear'], [[2], '⛅', 'Partly cloudy'], [[3], '☁️', 'Cloudy'],
  [[45, 48], '🌫️', 'Fog'], [[51, 53, 55], '🌦️', 'Drizzle'], [[56, 57], '🌧️', 'Freezing drizzle'],
  [[61], '🌧️', 'Light rain'], [[63], '🌧️', 'Rain'], [[65], '🌧️', 'Heavy rain'], [[66, 67], '🌧️', 'Freezing rain'],
  [[71], '🌨️', 'Light snow'], [[73], '❄️', 'Snow'], [[75], '❄️', 'Heavy snow'], [[77], '🌨️', 'Snow grains'],
  [[80, 81], '🌦️', 'Showers'], [[82], '🌧️', 'Heavy showers'], [[85, 86], '🌨️', 'Snow showers'],
  [[95], '⛈️', 'Thunderstorms'], [[96, 99], '⛈️', 'Thunderstorms with hail'],
];
export const sky = (code) => { const w = WMO.find(([c]) => c.includes(code)); return w ? { icon: w[1], text: w[2] } : { icon: '🌡️', text: 'Forecast' }; };

const covers = (s, d) => (!s.startDay || s.startDay <= d) && (!s.endDay || s.endDay >= d);
const keyOf = (lat, lng) => `${(Math.round(lat * 100) / 100).toFixed(2)},${(Math.round(lng * 100) / 100).toFixed(2)}`;
// Where a day's weather is for: that night's stay, or else the day's first stop
export function placeFor(day) {
  const st = (state.stays || []).find((s) => covers(s, day));
  if (st) return { lat: st.lat, lng: st.lng, name: st.name, kind: 'stay' };
  const first = dayStops(day)[0]?.place;
  return first ? { lat: first.lat, lng: first.lng, name: first.name, kind: 'stop' } : null;
}
// The forecast for a trip day, or null (no place, beyond the forecast, or not fetched yet)
export function dayWeather(day) {
  const at = placeFor(day);
  if (!at) return null;
  const pt = data.points[keyOf(at.lat, at.lng)];
  const w = pt?.days?.[day];
  if (!w || w.max == null) return null;
  return { ...w, hours: pt.hours?.[day] || [], fetchedAt: pt.fetchedAt, place: at };
}

// ---------- fetching ----------
const ahead = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
function wantedKeys() {
  const t = today(), last = ahead(t, 15);
  const keys = new Map();
  for (const d of tripDays()) {
    if (d < t || d > last) continue;
    const at = placeFor(d);
    if (at) keys.set(keyOf(at.lat, at.lng), at);
  }
  return keys;
}
let busy = false, lastTry = 0;
export async function refreshWeather({ force = false } = {}) {
  if (busy || state.conn !== 'online') return;
  const want = wantedKeys();
  if (!want.size) return;
  const stale = [...want.keys()].filter((k) => force || !data.points[k] || Date.now() - data.points[k].fetchedAt > 45 * 60e3);
  if (!stale.length || (!force && Date.now() - lastTry < 60e3)) return;
  busy = true; lastTry = Date.now();
  try {
    const r = await api(`/api/weather?tz=${encodeURIComponent(state.trip.timezone || 'Asia/Tokyo')}&at=${stale.map((k) => k).join(';')}`);
    for (const pt of r.points || []) data.points[pt.key] = { fetchedAt: pt.fetchedAt, days: pt.days, hours: pt.hours };
    // forget places nobody needs any more
    for (const k of Object.keys(data.points)) if (!want.has(k) && Date.now() - data.points[k].fetchedAt > 864e5) delete data.points[k];
    save();
    emit('weather');
  } catch { /* offline or the server is busy: try again later */ } finally { busy = false; }
}
let soon = 0;
const refreshSoon = () => { clearTimeout(soon); soon = setTimeout(() => refreshWeather(), 1500); };
on('state', refreshSoon);
on('stays', refreshSoon);
on('places', refreshSoon);
setInterval(() => refreshWeather(), 15 * 60e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSoon(); });

// ---------- the chip and the hourly sheet ----------
const rainText = (w) => (w.snow > 0.2 ? `${Math.round(w.snow)} cm snow` : w.rain != null && w.rain >= 20 ? `${w.rain}% rain` : '');
export function weatherChip(day) {
  const w = dayWeather(day);
  if (!w) return '';
  const s = sky(w.code), wet = rainText(w);
  return `<button class="wx-chip" data-wx="${esc(day)}" aria-label="Weather: ${esc(s.text)}, high ${deg(w.max)}, low ${deg(w.min)}${wet ? `, ${esc(wet)}` : ''}. Hourly forecast" title="${esc(s.text)}">
    <span class="wx-icon" aria-hidden="true">${s.icon}</span><span class="num">${deg(w.max)}</span></button>`; // the day strip is tight: the rest is a tap away
}
// A line for the top of a day in the itinerary
export function weatherLine(day) {
  const w = dayWeather(day);
  if (!w) return '';
  const s = sky(w.code), wet = rainText(w);
  return `<button class="itin-wx" data-wx="${esc(day)}"><span class="wx-icon" aria-hidden="true">${s.icon}</span>
    <span class="grow">${esc(s.text)}, <span class="num">${deg(w.max)} / ${deg(w.min)}</span>${wet ? `, ${esc(wet)}` : ''}<span class="help"> at ${esc(w.place.name)}</span></span></button>`;
}
export function bindWeather(el) {
  el.querySelectorAll('[data-wx]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openWeather(b.dataset.wx); }));
}

export function openWeather(day) {
  const w = dayWeather(day);
  if (!w) return;
  const s = sky(w.code), wet = rainText(w);
  const hours = w.hours.filter(([h]) => h >= 6 && h <= 23 && h % 2 === 0);
  const old = Date.now() - w.fetchedAt > 3 * 3600e3;
  openSheet({
    title: `Weather, ${fmtDay(day, { weekday: 'short', day: 'numeric', month: 'short' })}`,
    sub: `${w.place.kind === 'stay' ? 'Where you’re staying' : 'The day’s first stop'}: ${w.place.name}`,
    className: 'wx-sheet',
    body: `
      <div class="wx-today"><span class="wx-big" aria-hidden="true">${s.icon}</span>
        <div><b>${esc(s.text)}</b><div class="num wx-range">${deg(w.max)} <span class="wx-low">${deg(w.min)}</span></div>${wet ? `<div class="help">${esc(wet)}</div>` : ''}</div></div>
      ${hours.length ? `<div class="wx-hours" role="list">${hours.map(([h, t, c, r]) => `<div class="wx-hour" role="listitem" aria-label="${h}:00, ${esc(sky(c).text)}, ${deg(t)}${r != null ? `, ${r}% rain` : ''}">
        <span class="wx-h num">${String(h).padStart(2, '0')}:00</span><span aria-hidden="true">${sky(c).icon}</span><span class="num">${deg(t)}</span><span class="wx-r num">${r != null && r >= 10 ? `${r}%` : ''}</span></div>`).join('')}</div>` : ''}
      <p class="help ${old ? 'wx-old' : ''}">Updated ${esc(ago(w.fetchedAt))}${state.conn !== 'online' || navigator.onLine === false ? ', and you’re offline' : ''}. Forecasts more than a few days ahead change often.</p>
      <p class="faint wx-credit"><a href="https://open-meteo.com/" target="_blank" rel="noopener">Weather data by Open-Meteo.com</a></p>`,
  });
}
