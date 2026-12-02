// Travel days (TA-37): when to leave for the next flight or train. Plain functions with no DOM, so the
// card's times and words can be tested in Node. legs.js draws the card and the sheets.
//
// A leg's times are local to the trip (Asia/Tokyo): "2027-01-13" and "13:55".
// Leave-by = departure - the leg's buffer - the time to get there from the stay you slept in last night.

export const KINDS = ['flight', 'train', 'bus', 'ferry', 'other'];
export const KIND_LABEL = { flight: 'Flight', train: 'Train', bus: 'Bus', ferry: 'Ferry', other: 'Other' };
export const KIND_ICON = { flight: 'plane', train: 'train', bus: 'train', ferry: 'route', other: 'route' };
// Minutes to be there before departure, unless the leg says otherwise
export const BUFFER_DEFAULT = { flight: 120, train: 20, bus: 20, ferry: 30, other: 20 };
// A stay's own checkout time (TA-39, "Checkout by" on the stay), or 10:00 when it hasn't been set
export const CHECKOUT_DEFAULT = '10:00';
export const SOON_MIN = 60; // the card counts down for the last hour before leave-by
const MIN = 60e3;

// ---------- trip time ----------
const parts = (ms, tz) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
}).formatToParts(new Date(ms)).filter((p) => p.type !== 'literal').map((p) => [p.type, +p.value]));
const offsetOf = (ms, tz) => { const p = parts(ms, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000; };
// "2027-01-13" + "13:55" in the trip's zone, as a timestamp
export function zonedMs(day, time, tz = 'Asia/Tokyo') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '') || !/^\d{2}:\d{2}$/.test(time || '')) return null;
  const [y, m, d] = day.split('-').map(Number), [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let t = guess - offsetOf(guess, tz);
  const again = guess - offsetOf(t, tz); // across a clock change the offset can differ
  if (again !== t) t = again;
  return t;
}
// A timestamp as the trip's day and clock time
export function zonedDay(ms, tz = 'Asia/Tokyo') { const p = parts(ms, tz); return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`; }
export function clock(ms, tz = 'Asia/Tokyo') { const p = parts(ms, tz); return `${p.hour}:${String(p.minute).padStart(2, '0')}`; }
export const addDay = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

// "15 min", "1 h", "1 h 30 min"
export function duration(min) {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

// ---------- places ----------
export function distanceKm(a, b) {
  if (![a?.lat, a?.lng, b?.lat, b?.lng].every(Number.isFinite)) return null;
  const R = 6371, r = Math.PI / 180;
  const x = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
// Door to door from the distance, until Tabi has real travel times: a quarter hour to get going, then
// about 30 km/h (trains with a change, or a taxi in traffic), rounded up to 5 minutes.
export function estimateMinutes(from, to) {
  const km = distanceKm(from, to);
  if (km == null) return null;
  return Math.max(15, Math.ceil((15 + 2 * km) / 5) * 5);
}
// The trip's airports by name, so a search result like "Kansai International Airport" is KIX on the card
const AIRPORTS = [
  [/Kansai|関西国際/, 'KIX'], [/Itami|Osaka International|伊丹|大阪国際/, 'ITM'], [/Kobe|神戸/, 'UKB'],
  [/Haneda|Tokyo International|羽田|東京国際/, 'HND'], [/Narita|成田/, 'NRT'], [/Chitose|千歳/, 'CTS'], [/Okadama|丘珠/, 'OKD'],
  [/Naha|那覇/, 'OKA'], [/Fukuoka|福岡/, 'FUK'], [/Chubu|Centrair|中部/, 'NGO'], [/Hiroshima|広島/, 'HIJ'], [/Sendai|仙台/, 'SDJ'],
];
export function airportCode(name = '') {
  if (!/airport|空港/i.test(name)) return null;
  return AIRPORTS.find(([re]) => re.test(name))?.[1] || null;
}
// "Kansai Airport (KIX)" and "Kansai International Airport" are KIX on the card; anything else keeps its name
export const shortName = (p) => (/\(([A-Z0-9]{2,5})\)\s*$/.exec(p?.name || '')?.[1]) || airportCode(p?.name) || p?.name || '';

// ---------- stays ----------
const covers = (s, d) => (!s.startDay || s.startDay <= d) && (!s.endDay || s.endDay >= d);
// The stay you leave from on a travel day: the one you slept in last night, else tonight's
export function originStay(stays = [], day) {
  return stays.find((s) => covers(s, addDay(day, -1))) || stays.find((s) => covers(s, day)) || null;
}
// The morning you check out of a stay: the day after its last night
export const checkoutDay = (s) => (s?.endDay ? addDay(s.endDay, 1) : null);
export const checkoutTime = (s) => (/^\d{2}:\d{2}$/.test(s?.checkoutBy || '') ? s.checkoutBy : CHECKOUT_DEFAULT);

// ---------- who's on a leg ----------
// Everyone, unless the leg is for one subgroup
export function onLeg(leg, userId, groups = []) {
  if (!leg.groupId) return true;
  const g = groups.find((x) => x.id === leg.groupId);
  return !g || g.memberIds.includes(userId); // a deleted subgroup falls back to everyone
}

// ---------- the leave-by time ----------
export function leaveBy(leg, { stays = [], tz = 'Asia/Tokyo', now = Date.now() } = {}) {
  const depart = zonedMs(leg.departDay, leg.departTime, tz);
  if (depart == null) return null;
  const buffer = Number.isFinite(leg.bufferMin) ? leg.bufferMin : BUFFER_DEFAULT[leg.kind] ?? 20;
  const atBy = depart - buffer * MIN;
  const stay = originStay(stays, leg.departDay);
  const set = Number.isFinite(leg.travelMin);
  const travelMin = set ? leg.travelMin : (stay ? estimateMinutes(stay, leg.from) : null);
  const leave = travelMin == null ? null : atBy - travelMin * MIN;
  // Checking out of that stay this morning, before the leave-by time: you'll be out by then anyway,
  // so what matters is being at the airport or station on time.
  const out = stay && checkoutDay(stay) === leg.departDay ? zonedMs(leg.departDay, checkoutTime(stay), tz) : null;
  const lead = leave != null && !(out != null && out < leave) ? 'leave' : 'be-at';
  // later: before the last hour; soon: the last hour; go: leave-by passed; late: past the buffer.
  // When the card leads with "Be at", you've checked out and could be anywhere, so it has no "go".
  const key = lead === 'leave' ? leave : atBy;
  const state = now >= atBy ? 'late' : lead === 'leave' && now >= leave ? 'go' : key - now <= SOON_MIN * MIN ? 'soon' : 'later';
  return {
    leg, depart, atBy, leave, buffer, travelMin, estimated: !set && travelMin != null, stay, checkout: out, lead, state,
    minsToLeave: leave == null ? null : Math.ceil((leave - now) / MIN), minsToAt: Math.ceil((atBy - now) / MIN), minsToDepart: Math.ceil((depart - now) / MIN),
  };
}

// The leg for this person's card: departing today (or within 12 hours of its leave-by), not gone yet
export function nextLeg(legs = [], { userId, groups = [], stays = [], tz = 'Asia/Tokyo', now = Date.now() } = {}) {
  const today = zonedDay(now, tz);
  return legs
    .filter((l) => onLeg(l, userId, groups))
    .map((l) => leaveBy(l, { stays, tz, now }))
    .filter((m) => m && m.depart > now && (m.leg.departDay === today || (m.leave ?? m.atBy) - now <= 12 * 60 * MIN))
    .sort((a, b) => a.depart - b.depart)[0] || null;
}

// ---------- sharing the top of the map with a meet-up (1.9.1) ----------
// A meet-up banner and this card together cover about half of a smaller phone's map. While a meet-up banner is
// open there, a card that's hours away waits as its small pill, unless you opened it for this leg.
export const SHORT_SCREEN = 820;
export function waitsForMeetup({ state: when, legId, meetOpen, height, openedLeg }) {
  return when === 'later' && !!meetOpen && height < SHORT_SCREEN && openedLeg !== legId;
}

// ---------- the card's words ----------
export function cardText(m, tz = 'Asia/Tokyo') {
  const { leg } = m;
  const from = shortName(leg.from), to = shortName(leg.to), at = clock(m.atBy, tz);
  const stayName = m.stay?.name || 'your stay';
  const title = `${from} to ${to} ${clock(m.depart, tz)}`;
  let main, sub;
  if (m.state === 'late') {
    main = m.minsToDepart <= 1 ? 'Departing now' : `Departs in ${duration(m.minsToDepart)}`;
    sub = `Past the be-there time of ${at}. Head straight to ${from}.`;
  } else if (m.state === 'go') {
    main = `Time to go: be at ${from} by ${at}`;
    sub = `${m.estimated ? 'About ' : ''}${duration(m.travelMin)} from ${stayName}.`;
  } else if (m.lead === 'leave') {
    const left = m.minsToLeave;
    main = `Leave ${stayName} by ${clock(m.leave, tz)}${m.state === 'soon' ? ` · in ${duration(left)}` : ''}`;
    sub = `${m.estimated ? 'About ' : ''}${duration(m.travelMin)} to ${from}, there ${duration(m.buffer)} before.`;
  } else {
    main = `Be at ${from} by ${at}${m.state === 'soon' ? ` · in ${duration(m.minsToAt)}` : ''}`;
    sub = m.checkout != null
      ? `Checkout from ${stayName} by ${clock(m.checkout, tz)}${m.travelMin != null ? `, ${m.estimated ? 'about ' : ''}${duration(m.travelMin)} from there` : ''}.`
      : `${duration(m.buffer)} before departure.`;
  }
  return { title, number: leg.number || '', main, sub, aria: `${KIND_LABEL[leg.kind] || 'Travel'} ${title}. ${main}. ${sub}` };
}

// The leg sheet's one line on how the time was worked out
export function explain(m, tz = 'Asia/Tokyo') {
  const from = shortName(m.leg.from), at = clock(m.atBy, tz);
  if (m.leave == null) return `Be at ${from} by ${at}, ${duration(m.buffer)} before it leaves. Add where you're staying to get a leave-by time.`;
  let s = `Leave ${m.stay.name} by ${clock(m.leave, tz)}: ${m.estimated ? 'about ' : ''}${duration(m.travelMin)} to ${from}, then ${duration(m.buffer)} there before it leaves.`;
  if (m.checkout != null && m.checkout < m.leave) s += ` Checkout is at ${clock(m.checkout, tz)}, so you'll be out before that.`;
  if (m.estimated) s += ' The travel time is a guess from the distance: edit this to set it.';
  return s;
}
