// Meet-up pin (TA-38): the words on the banner, pin and sheet. Plain functions with no DOM, so they can be
// tested in Node. meetups.js draws everything.
import { clock, duration, distanceKm } from './leaveby.js';

export const STATE_LABEL = { coming: 'On my way', late: 'Running late', cant: 'Can’t make it', here: 'Here' };
export const LATE_PICKS = [5, 10, 15];
export const FRESH_MS = 10 * 60e3; // a live location newer than this counts as "now"
const MIN = 60e3;

// "in 18 min", "in 1 h 20 min", "now", "12 min ago"
export function countdownText(at, now = Date.now()) {
  const m = Math.round((at - now) / MIN);
  if (m >= 1) return `in ${duration(m)}`;
  if (m > -1) return 'now';
  return `${duration(-m)} ago`;
}
// "350 m", "1.2 km", "14 km"
export function distanceText(km) {
  if (km == null || !Number.isFinite(km)) return '';
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m`;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}
// The banner's second line: "18:00 · in 18 min · 1.2 km away"
export function bannerLine(m, { now = Date.now(), tz = 'Asia/Tokyo', from = null } = {}) {
  const km = from ? distanceKm(from, m) : null;
  const near = km != null && km * 1000 <= 50;
  return [clock(m.at, tz), countdownText(m.at, now), km == null ? '' : near ? 'you’re here' : `${distanceText(km)} away`].filter(Boolean).join(' · ');
}
// One person's answer in words: "Running late, there by 18:10"
export function answerText(a, { tz = 'Asia/Tokyo' } = {}) {
  if (!a) return 'Hasn’t answered';
  if (a.state === 'late') return a.lateUntil ? `Running late, there by ${clock(a.lateUntil, tz)}` : 'Running late';
  if (a.state === 'here') return a.auto ? 'Here (from their location)' : 'Here';
  return STATE_LABEL[a.state] || 'Hasn’t answered';
}
// Counts for the banner: "2 on the way, 1 late, 1 here"
export function tally(m) {
  const c = { coming: 0, late: 0, cant: 0, here: 0, none: 0 };
  for (const id of m.people || []) c[m.answers?.[id]?.state || 'none']++;
  const parts = [];
  if (c.here) parts.push(`${c.here} here`);
  if (c.coming) parts.push(`${c.coming} on the way`);
  if (c.late) parts.push(`${c.late} late`);
  if (c.cant) parts.push(`${c.cant} can’t`);
  if (c.none) parts.push(`${c.none} not answered`);
  return { counts: c, text: parts.join(', ') };
}
// Quick picks when making one: 15 or 30 minutes, or an hour, from now, rounded up to the next 5 minutes
export function quickTime(mins, now = Date.now()) {
  const t = now + mins * MIN;
  return Math.ceil(t / (5 * MIN)) * 5 * MIN;
}
// A time picked as "18:30": today in the trip's zone, or tomorrow if that's already gone
export function pickedTime(hhmm, { now = Date.now(), tz = 'Asia/Tokyo', zonedMs, zonedDay, addDay }) {
  if (!/^\d{2}:\d{2}$/.test(hhmm || '')) return null;
  const today = zonedDay(now, tz);
  let t = zonedMs(today, hhmm, tz);
  if (t < now - 5 * MIN) t = zonedMs(addDay(today, 1), hhmm, tz);
  return t;
}
// Google Maps directions to the spot
export const directionsUrl = (m, mode = 'transit') => `https://www.google.com/maps/dir/?api=1&destination=${m.lat},${m.lng}&travelmode=${mode}`;
