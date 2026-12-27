// Opening hours (2.9), shared by the server and the app. No page access.
//
// Hours are kept as OpenStreetMap writes them, such as "Tu-Su 09:30-17:00; PH off; Dec 29-Jan 03 off"
// (https://wiki.openstreetmap.org/wiki/Key:opening_hours). parseHours() reads the parts that matter for a
// trip. Anything it doesn't fully understand makes the whole thing unknown (null): no warning is better
// than a wrong one. Days are 'YYYY-MM-DD' and times minutes from midnight, both local to the place.

const WD = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'];
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WD_NAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY = 1440;
const TOKEN = /\s*(?:"([^"]*)"|(24\/7)|(\d{1,2}):(\d{2})|(\d{4})(?!\d)|(\d{1,2})(?!\d)|(su|mo|tu|we|th|fr|sa)(?![a-z])|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(ph|sh)(?![a-z])|(off|closed|open|unknown)(?![a-z])|(sunrise|sunset|dawn|dusk)|([-,:+[\]]))/iy;

function tokens(s) {
  const out = [];
  TOKEN.lastIndex = 0;
  s = s.replace(/[\u2010-\u2015\u2212\uff5e\u301c~]/g, '-').trimEnd();
  while (TOKEN.lastIndex < s.length) {
    const m = TOKEN.exec(s);
    if (!m) return null;
    if (m[1] !== undefined) out.push({ t: 'note', v: m[1] });
    else if (m[2]) out.push({ t: 'always' });
    else if (m[3]) { if (+m[3] > 48 || +m[4] > 59) return null; out.push({ t: 'time', v: +m[3] * 60 + +m[4] }); }
    else if (m[5]) out.push({ t: 'year', v: +m[5] });
    else if (m[6]) out.push({ t: 'num', v: +m[6] });
    else if (m[7]) out.push({ t: 'wd', v: WD.indexOf(m[7].toLowerCase()) });
    else if (m[8]) out.push({ t: 'mon', v: MON.indexOf(m[8].toLowerCase()) + 1 });
    else if (m[9]) out.push({ t: m[9].toLowerCase() });
    else if (m[10]) out.push({ t: 'state', v: { off: 'closed', closed: 'closed', open: 'open', unknown: 'unknown' }[m[10].toLowerCase()] });
    else if (m[11]) out.push({ t: 'sun', v: /sunset|dusk/i.test(m[11]) ? 18 * 60 : 6 * 60 });
    else out.push({ t: m[12] });
  }
  return out;
}

export function parseHours(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 400 || s.includes('||')) return null;
  const rules = [];
  // Rules are separated by ; outside quotes. A later one replaces an earlier one on the days it covers.
  for (const part of s.match(/(?:"[^"]*"|[^;"])+/g) || []) {
    if (!part.trim()) continue;
    const ts = tokens(part);
    if (!ts || !readRules(ts, rules)) return null;
  }
  // "We off; 10:00-18:00": read strictly, the second rule cancels the first, which is hardly what was meant
  if (rules.some((r, i) => i && !r.more && !r.dates.length && !r.wds.length && !r.ph)) return null;
  return rules.length ? rules : null;
}

function readRules(ts, rules) {
  let i = 0, more = false;
  const at = (t, k = 0) => ts[i + k]?.t === t;
  while (i < ts.length) {
    const r = { dates: [], wds: [], ph: false, sh: false, spans: [], state: '', more };
    // Dates: "Dec 29-Jan 03", "Mar-Oct", "2026 Dec 31", "Jan 1,2"
    while (at('mon') || at('year')) {
      const d = { y1: null, y2: null, m1: 0, d1: 1, m2: 0, d2: 31 };
      if (at('year')) d.y1 = d.y2 = ts[i++].v;
      if (!at('mon')) return false;
      d.m1 = d.m2 = ts[i++].v;
      let dayed = false;
      if (at('num')) { d.d1 = d.d2 = ts[i++].v; dayed = true; }
      if (at('-')) {
        i++;
        if (at('year')) d.y2 = ts[i++].v;
        if (at('mon')) { d.m2 = ts[i++].v; d.d2 = 31; if (at('num')) d.d2 = ts[i++].v; else if (dayed) return false; }
        else if (dayed && at('num')) d.d2 = ts[i++].v;
        else return false;
      }
      r.dates.push(d);
      while (dayed && at(',') && at('num', 1)) { i++; const n = ts[i++].v; r.dates.push({ ...d, m1: d.m2, d1: n, d2: n }); }
      if (at(',') && (at('mon', 1) || at('year', 1))) i++; else break;
    }
    if (r.dates.length && at(':')) i++;
    // Weekdays and holidays: "Mo-Fr,Su", "Tu[1,3]", "PH"
    while (at('wd') || at('ph') || at('sh')) {
      if (at('ph')) { i++; r.ph = true; }
      else if (at('sh')) { i++; r.sh = true; }
      else {
        const w = { a: ts[i++].v, nth: null }; w.b = w.a;
        if (at('-')) { i++; if (!at('wd')) return false; w.b = ts[i++].v; }
        else if (at('[')) {
          i++; w.nth = [];
          for (;;) { const neg = at('-') ? (i++, -1) : 1; if (!at('num')) return false; w.nth.push(neg * ts[i++].v); if (at(',')) { i++; continue; } if (at(']')) { i++; break; } return false; }
        }
        r.wds.push(w);
      }
      if (at('+') || at('-') || at('num')) return false; // "PH +1 day" and the like
      if (at(',') && (at('wd', 1) || at('ph', 1) || at('sh', 1))) i++; else break;
    }
    if ((r.wds.length || r.ph) && at(':')) i++;
    if (at('always')) { i++; r.spans.push({ from: 0, to: DAY }); }
    // Times: "10:00-14:00,17:00-22:00", "18:00+", "18:00-02:00"
    while (at('time') || at('sun')) {
      const a = ts[i++], span = { from: a.v, to: DAY, rough: a.t === 'sun' };
      if (at('-')) {
        i++;
        if (!at('time') && !at('sun')) return false;
        const b = ts[i++];
        span.to = b.v <= a.v ? b.v + DAY : b.v; span.rough ||= b.t === 'sun';
        if (at('+')) { i++; span.late = true; }
      } else if (at('+')) { i++; span.late = true; } else return false;
      r.spans.push(span);
      if (at(',') && (at('time', 1) || at('sun', 1))) i++; else break;
    }
    if (at('state')) r.state = ts[i++].v;
    if (at('note')) { if (!r.spans.length && !r.state) r.state = 'unknown'; i++; } // "by appointment" on its own
    if (r.state === 'open' && !r.spans.length) r.spans.push({ from: 0, to: DAY });
    if (!r.state) r.state = r.spans.length ? 'open' : 'open?';
    if (r.state === 'open?') return false; // days with no times: not enough to go on
    if (!(r.sh && !r.ph && !r.wds.length)) rules.push(r); // school holidays: we don't know when they are
    if (i >= ts.length) return true;
    if (!at(',')) return false;
    i++; more = true; // "Mo-Fr 10:00-20:00, Sa 10:00-18:00": adds to the rules before it
    if (i >= ts.length) return false;
  }
  return true;
}

// ---------- days ----------
const utc = (day) => new Date(`${day}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
const shift = (day, n) => iso(new Date(utc(day).getTime() + n * 864e5));
export const weekday = (day) => utc(day).getUTCDay();

// Japan's public holidays (what PH means here): fixed days, Monday holidays, the equinoxes, then a substitute
// day after one on a Sunday, and a day between two holidays
const holidayCache = new Map();
function holidays(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const d = (m, n) => `${y}-${String(m).padStart(2, '0')}-${String(n).padStart(2, '0')}`;
  const monday = (m, nth) => d(m, 1 + ((8 - weekday(d(m, 1))) % 7) + (nth - 1) * 7);
  const equinox = (base) => Math.floor(base + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  const set = new Set([d(1, 1), monday(1, 2), d(2, 11), d(2, 23), d(3, equinox(20.8431)), d(4, 29), d(5, 3), d(5, 4), d(5, 5), monday(7, 3), d(8, 11), monday(9, 3), d(9, equinox(23.2488)), monday(10, 2), d(11, 3), d(11, 23)]);
  const own = [...set];
  for (const h of own) if (weekday(h) === 0) { let n = shift(h, 1); while (set.has(n)) n = shift(n, 1); set.add(n); }
  for (const h of own) { const n = shift(h, 1); if (!set.has(n) && own.includes(shift(h, 2)) && weekday(n) !== 0) set.add(n); }
  holidayCache.set(y, set);
  return set;
}
export const isHoliday = (day) => holidays(+day.slice(0, 4)).has(day);

function inDates(d, day) {
  const [y, m, n] = day.split('-').map(Number);
  const a = d.m1 * 100 + d.d1, b = d.m2 * 100 + d.d2, x = m * 100 + n;
  if (d.y1) { const lo = d.y1 * 1e4 + a, hi = (d.y2 === d.y1 && b < a ? d.y2 + 1 : d.y2) * 1e4 + b; return y * 1e4 + x >= lo && y * 1e4 + x <= hi; }
  return a <= b ? x >= a && x <= b : x >= a || x <= b; // over New Year
}
function inWeek(w, day) {
  const wd = weekday(day);
  if (!(w.a <= w.b ? wd >= w.a && wd <= w.b : wd >= w.a || wd <= w.b)) return false;
  if (!w.nth) return true;
  const n = +day.slice(8), last = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7), 0)).getUTCDate();
  return w.nth.includes(Math.ceil(n / 7)) || w.nth.includes(-Math.ceil((last - n + 1) / 7));
}
const covers = (r, day) => (!r.dates.length || r.dates.some((d) => inDates(d, day)))
  && ((!r.wds.length && !r.ph) || (r.ph && isHoliday(day)) || r.wds.some((w) => inWeek(w, day)));

// One day: { state: 'open' | 'closed' | 'unknown', spans }
export function hoursOn(rules, day) {
  // Days no rule covers are closed, unless the rules only say when it's closed
  let state = rules.some((r) => r.state === 'open') ? 'closed' : 'unknown', spans = [];
  for (const r of rules) {
    if (!covers(r, day)) continue;
    if (r.more && r.state === 'open' && state === 'open') spans = [...spans, ...r.spans];
    else { state = r.state; spans = r.state === 'open' ? r.spans : []; }
  }
  return { state, spans: [...spans].sort((a, b) => a.from - b.from) };
}

// ---------- words ----------
const clock = (m) => `${Math.floor(m / 60) % 24}:${String(m % 60).padStart(2, '0')}`;
export function hoursText({ state, spans }) {
  if (state === 'closed') return 'Closed';
  if (state === 'unknown' || !spans.length) return 'Hours vary';
  if (spans.some((s) => s.to - s.from >= DAY && !s.late)) return 'Open 24 hours';
  return spans.map((s) => (s.rough ? 'Daylight hours' : s.late && s.to === DAY ? `From ${clock(s.from)}` : `${clock(s.from)}–${clock(s.to)}${s.late ? ' or later' : ''}`)).join(', ');
}
// The week around a day, Monday first: [{ day, text }]
export function weekHours(rules, day) {
  const mon = shift(day, -((weekday(day) + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => { const d = shift(mon, i); return { day: d, holiday: isHoliday(d), text: hoursText(hoursOn(rules, d)) }; });
}

// What's wrong with going on this day, at this time (HH:MM, or none)? '' if nothing we know of.
export function hoursWarning(rules, day, time) {
  if (!rules || !day) return '';
  const now = hoursOn(rules, day);
  if (now.state === 'unknown') return '';
  const t = /^\d\d:\d\d$/.test(time || '') ? +time.slice(0, 2) * 60 + +time.slice(3) : null;
  // Still open from the night before (18:00 to 2:00)
  if (t !== null && hoursOn(rules, shift(day, -1)).spans.some((s) => t < s.to - DAY)) return '';
  if (now.state === 'closed') {
    const usual = [-14, -7, 7, 14].map((n) => shift(day, n)).filter((d) => !isHoliday(d));
    if (usual.length && usual.every((d) => hoursOn(rules, d).state === 'closed')) return `Closed on ${WD_NAME[weekday(day)]}s`;
    return isHoliday(day) ? 'Closed for the public holiday' : 'Closed that day';
  }
  if (t === null || now.spans.some((s) => s.rough)) return '';
  const inside = now.spans.find((s) => t >= s.from && t < s.to);
  if (inside) return !inside.late && inside.to - inside.from < DAY && inside.to - t <= 30 ? `Closes at ${clock(inside.to)}` : '';
  const next = now.spans.find((s) => s.from > t);
  if (!next) return `Closes at ${clock(now.spans.at(-1).to)}`;
  return next === now.spans[0] ? `Doesn’t open until ${clock(next.from)}` : `Closed until ${clock(next.from)}`;
}
// Dec 29 to Jan 3: most of Japan keeps other hours then, and OpenStreetMap rarely says so
export const newYearUnsure = (rules, day) => !!rules && /-(12-(29|3[01])|01-0[1-3])$/.test(day || '') && !rules.some((r) => r.dates.length && covers(r, day)) && hoursOn(rules, day).state === 'open';

// ---------- the simple form people fill in ----------
// { from: '10:00', to: '18:00', off: [2] (weekdays, 0 Sunday), always } to text, and back when hours are that simple
export function formToHours({ from, to, off = [], always = false }) {
  const days = [1, 2, 3, 4, 5, 6, 0].filter((d) => off.includes(d)).map((d) => WD[d][0].toUpperCase() + WD[d][1]);
  if (days.length === 7) return '';
  if (!always && !(/^\d\d:\d\d$/.test(from || '') && /^\d\d:\d\d$/.test(to || ''))) return '';
  return `${always ? (days.length ? '00:00-24:00' : '24/7') : `${from}-${to}`}${days.length ? `; ${days.join(',')} off` : ''}`;
}
export function hoursToForm(rules) {
  if (!rules || rules.some((r) => r.dates.length || r.ph || r.wds.some((w) => w.nth) || r.state === 'unknown')) return null;
  const two = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const wk = Array.from({ length: 7 }, (_, i) => hoursOn(rules, shift('2026-06-07', i))); // 7 June 2026: a Sunday, with no holiday that week
  const open = wk.filter((x) => x.state === 'open');
  if (!open.length || open.some((x) => x.spans.length !== 1 || x.spans[0].rough || x.spans[0].late || x.spans[0].from !== open[0].spans[0].from || x.spans[0].to !== open[0].spans[0].to)) return null;
  const { from, to } = open[0].spans[0], always = to - from >= DAY;
  return { always, from: always ? '' : two(from), to: always ? '' : two(to), off: wk.flatMap((x, i) => (x.state === 'closed' ? [i] : [])) };
}
