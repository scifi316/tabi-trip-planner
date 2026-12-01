// Stays: where the group sleeps. Each is a house on the map, with the nights it covers, so
// "Home" always means tonight's place, and anyone can get directions back to it.
import { state, on, op, emit, today, api } from './store.js';
import { esc, icon, openSheet, toast, confirmSheet, fmtDay, distanceM, uid } from './ui.js';
import { myPosition } from './location.js';
import { legsListHtml, bindLegsList } from './legs.js';

export const stayById = (id) => (state.stays || []).find((s) => s.id === id);
const covers = (s, d) => (!s.startDay || s.startDay <= d) && (!s.endDay || s.endDay >= d);
// Tonight's stay; otherwise the next one coming up; otherwise the last one.
export function stayFor(day = today()) {
  const list = state.stays || [];
  return list.find((s) => covers(s, day)) || list.filter((s) => s.startDay && s.startDay > day).sort((a, b) => (a.startDay < b.startDay ? -1 : 1))[0] || list.at(-1) || null;
}
// The stay covering tonight, if any (the only one called "Home")
export const stayTonight = (day = today()) => (state.stays || []).find((s) => covers(s, day)) || null;
const nights = (s) => (s.startDay && s.endDay ? Math.round((Date.parse(s.endDay) - Date.parse(s.startDay)) / 864e5) + 1 : 0);
export function whenText(s) {
  if (!s.startDay) return 'Whole trip';
  const f = (d) => fmtDay(d, { weekday: 'short', day: 'numeric', month: 'short' });
  const n = nights(s);
  return s.startDay === s.endDay ? `Night of ${f(s.startDay)}` : `${n} nights, ${f(s.startDay)} to ${f(s.endDay)}`;
}
// Check-in and checkout (TA-39): the stay's own times, or the usual 15:00 and 10:00
export const CHECKIN_DEFAULT = '15:00', CHECKOUT_DEFAULT = '10:00';
const okTime = (t) => /^\d{2}:\d{2}$/.test(t || '');
export const checkinOf = (s) => (okTime(s?.checkinFrom) ? s.checkinFrom : CHECKIN_DEFAULT);
export const checkoutOf = (s) => (okTime(s?.checkoutBy) ? s.checkoutBy : CHECKOUT_DEFAULT);
const addDay = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
// "3:00 PM" or "15:00", the way this phone shows times
export const clockText = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
// A Japanese address for large type: lines may break after each part (prefecture, city, ward, town), never
// inside a number like 2-1 or 160-0023, so the building number can't be split or misread.
export function jaAddressHtml(text) {
  return esc(text)
    .replace(/(〒?[0-9０-９]+(?:[-‐－ー−][0-9０-９]+)*)/gu, '<span class="nb">$1</span>')
    .replace(/([都道府県市区郡町村])(?=[^\s<])/gu, '$1<wbr>');
}
const telHref = (p) => `tel:${String(p).replace(/[^\d+]/g, '')}`;
const directions = (s, mode = 'transit') => `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}&travelmode=${mode}`;

// ---------- the card ----------
let card = null;
export function openStay(id) {
  const s = stayById(id);
  if (!s) return;
  if (card && !card.closed) card.close();
  card = openSheet({ peek: true, className: 'stay-sheet' });
  const render = () => {
    const st = stayById(id);
    if (!st) return card.close();
    const me = myPosition();
    const away = me ? distanceM(me, st) : null;
    const isTonight = st === stayTonight();
    card.setHead(`<div style="display:flex;gap:12px;align-items:center" class="grow"><span class="stay-badge">${icon('home')}</span>
      <div><h2>${esc(st.name)}</h2><div class="sub">${isTonight ? 'Home tonight. ' : ''}${esc(whenText(st))}</div></div></div>`);
    const d = today();
    const inToday = st.startDay === d, outToday = st.endDay && addDay(st.endDay, 1) === d;
    card.body.innerHTML = `
      <button class="btn primary block driver-btn" data-driver>${icon('taxi')}Show the driver</button>
      ${st.address ? `<p class="stay-address">${esc(st.address)}</p>` : ''}
      ${st.addressJa ? `<p class="stay-address ja" lang="ja">${esc(st.addressJa)}</p>` : ''}
      <p class="stay-times">${st.startDay || st.endDay ? `<span class="${inToday ? 'today' : ''}">Check in from ${esc(clockText(checkinOf(st)))}${inToday ? ' today' : ''}</span><span class="${outToday ? 'today' : ''}">Checkout by ${esc(clockText(checkoutOf(st)))}${outToday ? ' today' : ''}</span>` : `<span>Check in from ${esc(clockText(checkinOf(st)))}</span><span>Checkout by ${esc(clockText(checkoutOf(st)))}</span>`}</p>
      ${st.accessNotes ? `<div class="stay-access"><b>${icon('lock', 'small')}Door and Wi-Fi</b><p>${esc(st.accessNotes)}</p></div>` : ''}
      ${away != null ? `<p class="help">${away < 1000 ? `${Math.round(away / 10) * 10} m` : `${(away / 1000).toFixed(away < 10000 ? 1 : 0)} km`} from you</p>` : ''}
      ${st.notes ? `<p class="stay-notes">${esc(st.notes)}</p>` : ''}
      <div class="links">
        <a class="btn primary" href="${directions(st)}" target="_blank" rel="noopener">${icon('route')}Directions home</a>
        <a class="btn" href="${directions(st, 'walking')}" target="_blank" rel="noopener">${icon('walk')}Walk</a>
      </div>
      <div class="links" style="margin-top:-6px">
        ${st.phone ? `<a class="btn" href="${esc(telHref(st.phone))}">${icon('phone')}Call ${esc(st.phone)}</a>` : ''}
        ${st.address || st.addressJa ? `<button class="btn" data-copy>${icon('copy')}Copy address</button>` : ''}
        <button class="btn" data-meet>${icon('flag')}Meet here</button>
        <button class="btn" data-edit>${icon('settings')}Edit</button>
      </div>
      ${(state.stays || []).length > 1 ? `<p class="help">The group has ${state.stays.length} stays. <button class="linklike" data-all-stays>See them all</button></p>` : ''}`;
    const copyText = st.addressJa || st.address; // the Japanese one pastes into a taxi app or Japanese maps
    card.body.querySelector('[data-copy]')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(copyText); toast('Address copied'); } catch { toast(copyText); } });
    card.body.querySelector('[data-driver]').onclick = () => openDriverCard(st.id);
    card.body.querySelector('[data-edit]').onclick = () => openStayEditor(st.id);
    card.body.querySelector('[data-meet]').onclick = () => { card.close(); emit('meet-here', { name: st.name, lat: st.lat, lng: st.lng }); }; // TA-38
    card.body.querySelector('[data-all-stays]')?.addEventListener('click', () => openStays());
  };
  render();
  const off = on('stays', () => (card.closed ? off() : render()));
  emit('focus-stay', id);
}

// ---------- all of them ----------
export function openStays() {
  const s = openSheet({ title: 'Stays and travel', sub: 'Stays show on the map as houses. “Home” is tonight’s.', body: '<div data-list></div>' });
  const render = () => {
    const list = state.stays || [];
    s.body.innerHTML = `${list.length ? `<div class="card" style="margin:0 0 12px;border:1px solid var(--line)">${list.map((x) => `
        <button class="row friend-row-item" data-open="${esc(x.id)}"><span class="stay-badge small">${icon('home', 'small')}</span>
          <span class="grow"><span class="label">${esc(x.name)}${x === stayTonight() ? ' <span class="tag new">Tonight</span>' : ''}</span><span class="help">${esc(whenText(x))}</span></span>${icon('chevron-right')}</button>`).join('')}</div>`
      : '<p class="hint">Add your hotel, Airbnb or ryokan so everyone can find their way back.</p>'}
      <button class="btn primary block" data-new>${icon('plus')}Add a stay</button>
      ${legsListHtml()}`;
    s.body.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => { s.close(); emit('go', 'map'); openStay(b.dataset.open); });
    s.body.querySelector('[data-new]').onclick = () => openStayEditor();
    bindLegsList(s.body, () => s.close());
  };
  render();
  const off = on('stays', () => (s.closed ? off() : render()));
  const offLegs = on('legs', () => (s.closed ? offLegs() : render()));
}

// ---------- adding or changing one ----------
export function openStayEditor(id = null, draft = null) {
  const prev = id ? stayById(id) : null;
  const v = draft || (prev ? { ...prev } : { id: `s_${uid()}`, name: '', address: '', lat: null, lng: null, startDay: '', endDay: '', notes: '' });
  const tr = state.trip;
  const s = openSheet({
    title: prev ? 'Edit stay' : 'Add where we’re staying', className: 'stay-editor',
    body: `
      <label class="field"><span>Address, or a Google Maps link</span>
        <div class="stay-find"><input class="input" data-addr placeholder="Hotel name, address, or paste a link" value="${esc(v.address)}" autocomplete="street-address">
        <button class="btn" data-find>Find</button></div></label>
      <div data-results></div>
      <p class="help stay-spot" data-spot>${v.lat != null ? `Pinned at ${v.lat.toFixed(5)}, ${v.lng.toFixed(5)}.` : 'Not on the map yet.'} <button class="linklike" data-on-map>Set it on the map</button></p>
      <label class="field"><span>Name</span><input class="input" data-name maxlength="80" placeholder="Hotel Gracery Shinjuku" value="${esc(v.name)}"></label>
      <div class="inline-fields">
        <label class="field"><span>First night</span><input class="input" type="date" data-start value="${esc(v.startDay || '')}" ${tr.start ? `min="${tr.start}"` : ''} ${tr.end ? `max="${tr.end}"` : ''}></label>
        <label class="field"><span>Last night</span><input class="input" type="date" data-end value="${esc(v.endDay || '')}" ${tr.start ? `min="${tr.start}"` : ''} ${tr.end ? `max="${tr.end}"` : ''}></label>
      </div>
      <p class="help" style="margin-top:-6px">Leave the dates empty if it’s the same place the whole trip.</p>
      <label class="field"><span>Notes (optional)</span><textarea class="input" data-notes maxlength="400" rows="2" placeholder="The entrance is round the back">${esc(v.notes)}</textarea></label>
      <details class="stay-more" ${v.addressJa || v.nameJa || v.phone || v.checkinFrom || v.checkoutBy || v.accessNotes ? 'open' : ''}>
        <summary>For taxis and check-in</summary>
        <label class="field"><span>Address in Japanese</span><textarea class="input" data-addr-ja lang="ja" maxlength="200" rows="2" placeholder="〒160-0021 東京都新宿区歌舞伎町1-19-1">${esc(v.addressJa || '')}</textarea></label>
        <p class="help" data-ja-help>Shown large for a taxi driver. <button class="linklike" data-ja-fill ${v.lat == null ? 'hidden' : ''}>Fill it from the map</button></p>
        <label class="field"><span>Name in Japanese (if it has one)</span><input class="input" data-name-ja lang="ja" maxlength="80" placeholder="ホテルグレイスリー新宿" value="${esc(v.nameJa || '')}"></label>
        <label class="field"><span>Phone (front desk or host)</span><input class="input" type="tel" data-phone maxlength="30" placeholder="+81 3-6833-1111" value="${esc(v.phone || '')}" autocomplete="off"></label>
        <div class="inline-fields">
          <label class="field"><span>Check in from</span><input class="input" type="time" data-checkin value="${esc(v.checkinFrom || '')}" placeholder="${CHECKIN_DEFAULT}"></label>
          <label class="field"><span>Checkout by</span><input class="input" type="time" data-checkout value="${esc(v.checkoutBy || '')}" placeholder="${CHECKOUT_DEFAULT}"></label>
        </div>
        <p class="help" style="margin-top:-6px">Empty means ${clockText(CHECKIN_DEFAULT)} and ${clockText(CHECKOUT_DEFAULT)}. The leave-by card uses the checkout time.</p>
        <label class="field"><span>Door and Wi-Fi</span><textarea class="input" data-access maxlength="400" rows="2" placeholder="Door code 4821#, Wi-Fi: Gracery-Guest / password">${esc(v.accessNotes || '')}</textarea></label>
      </details>
      <p class="help">Only people on this trip can see any of this.</p>
      <p class="err" data-err hidden></p>`,
    foot: `${prev ? '<button class="btn danger" data-del>Remove</button>' : '<button class="btn" data-cancel>Cancel</button>'}<button class="btn primary" data-save>Save</button>`,
  });
  const $ = (q) => s.el.querySelector(q);
  const spot = () => { $('[data-spot]').firstChild.textContent = v.lat != null ? `Pinned at ${v.lat.toFixed(5)}, ${v.lng.toFixed(5)}. ` : 'Not on the map yet. '; };
  const err = (m) => { const e = $('[data-err]'); e.hidden = !m; e.textContent = m || ''; };
  $('[data-cancel]')?.addEventListener('click', () => s.close());
  async function find() {
    const q = $('[data-addr]').value.trim();
    if (!q) return;
    const box = $('[data-results]');
    box.innerHTML = '<p class="help">Looking…</p>';
    try {
      const r = await api(`/api/address?q=${encodeURIComponent(q)}`);
      if (!r.results.length) { box.innerHTML = '<p class="help">Couldn’t find that. Try the hotel’s name, paste its Google Maps link, or set it on the map.</p>'; return; }
      box.innerHTML = `${r.approximate ? `<p class="help">The exact address isn’t on the map, so these are near it (“${esc(r.used)}”). Pick one, then adjust it on the map if you like.</p>` : ''}
        <div class="stay-results">${r.results.map((x, i) => `<button class="result" data-r="${i}">${icon('pin')}<span class="result-body"><span class="result-name">${esc(x.name)}</span><span class="result-sub">${esc(x.address || '')}</span></span></button>`).join('')}</div>`;
      box.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => {
        const x = r.results[+b.dataset.r];
        Object.assign(v, { lat: x.lat, lng: x.lng });
        if (!$('[data-name]').value.trim() && !r.approximate) $('[data-name]').value = x.name;
        if (!/^https?:/i.test(q)) v.address = q; else if (x.address) { v.address = x.address; $('[data-addr]').value = x.address; }
        box.innerHTML = `<p class="help ok-msg">${icon('check', 'small')} Found: ${esc(x.name)}${x.address ? `, ${esc(x.address)}` : ''}</p>`;
        spot(); err('');
        $('[data-ja-fill]').hidden = false;
        fillJa();
      });
    } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  }
  $('[data-find]').onclick = find;
  $('[data-addr]').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } };
  $('[data-addr]').oninput = () => { v.address = $('[data-addr]').value.trim(); };
  const extras = () => ({ addressJa: $('[data-addr-ja]').value.trim(), nameJa: $('[data-name-ja]').value.trim(), phone: $('[data-phone]').value.trim(),
    checkinFrom: $('[data-checkin]').value || '', checkoutBy: $('[data-checkout]').value || '', accessNotes: $('[data-access]').value.trim() });
  const collect = () => Object.assign(v, { name: $('[data-name]').value.trim(), address: $('[data-addr]').value.trim(), startDay: $('[data-start]').value || '', endDay: $('[data-end]').value || '', notes: $('[data-notes]').value.trim(), ...extras() });
  // The Japanese address from the map, as a suggestion: only fills an empty box, unless asked
  async function fillJa(force = false) {
    if (v.lat == null) return;
    const box = $('[data-addr-ja]'), help = $('[data-ja-help]');
    if (box.value.trim() && !force) return;
    try {
      const r = await api(`/api/address-ja?lat=${v.lat}&lng=${v.lng}`);
      if (!r.address) { if (force) toast('The map doesn’t know the Japanese address here. Copy it from the booking.'); return; }
      if (box.value.trim() && !force) return;
      box.value = r.address;
      if (!$('[data-name-ja]').value.trim() && r.name && /[\u3040-\u30ff\u4e00-\u9fff]/.test(r.name)) $('[data-name-ja]').value = r.name;
      $('details.stay-more').open = true;
      help.firstChild.textContent = 'From the map: check it against the booking, as the building number is sometimes missing. ';
    } catch { if (force) toast('Couldn’t reach the map just now.'); }
  }
  $('[data-ja-fill]').onclick = () => fillJa(true);
  if (draft && v.lat != null) fillJa();
  $('[data-on-map]').onclick = () => {
    collect();
    s.close();
    emit('go', 'map');
    emit('pick-location', {
      at: v.lat != null ? { lat: v.lat, lng: v.lng } : null,
      label: 'Move the map so the cross is on your stay',
      done: (p) => openStayEditor(id, p ? { ...v, ...p } : v), // back to the form, with what was typed
    });
  };
  $('[data-save]').onclick = async () => {
    const out = { ...v, name: $('[data-name]').value.trim(), address: $('[data-addr]').value.trim(), startDay: $('[data-start]').value || null, endDay: $('[data-end]').value || $('[data-start]').value || null, notes: $('[data-notes]').value.trim(), ...extras() };
    if (!out.name) return err('Give it a name, like the hotel’s.');
    if (out.lat == null) return err('Find the address, or set it on the map, so it can show there.');
    const r = await op('stay.save', { stay: out });
    if (r.ok === false) return err(r.error);
    s.close();
    toast(prev ? 'Stay updated' : 'Stay added. It’s on the map.');
    emit('go', 'map');
    setTimeout(() => openStay(out.id), 300);
  };
  $('[data-del]')?.addEventListener('click', async () => {
    if (!(await confirmSheet({ title: `Remove ${prev.name}?`, body: 'It disappears from everyone’s map.', confirm: 'Remove', danger: true }))) return;
    const r = await op('stay.delete', { id: prev.id });
    if (r.ok === false) return err(r.error);
    s.close(); card?.close(); toast('Stay removed');
  });
  if (!prev) setTimeout(() => $('[data-addr]').focus(), 60);
}

// ---------- Show the driver (TA-39) ----------
// Full screen: "please take me to this address" and the address in Japanese, very large, with the stay's
// name, phone and a small map. Readable at arm's length, upright or sideways, keeps the screen on, and
// works offline (stays are in the saved state; the map shows if its tiles are saved).
let driver = null;
export function openDriverCard(id) {
  const st = stayById(id);
  if (!st) return;
  driver?.close();
  const ja = st.addressJa;
  const el = document.createElement('div');
  el.className = 'driver-card';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', `Show the driver: ${st.name}`);
  el.innerHTML = `
    <button class="driver-close" aria-label="Close">${icon('x')}</button>
    <div class="driver-text">
      ${ja ? '<p class="driver-ask" lang="ja">この住所までお願いします</p>' : '<p class="driver-ask">Please take me to this address</p>'}
      <p class="driver-addr ${ja ? '' : 'en'}" ${ja ? 'lang="ja"' : ''}>${ja ? jaAddressHtml(ja) : esc(st.address || st.name)}</p>
      <p class="driver-name">${st.nameJa ? `<span lang="ja">${esc(st.nameJa)}</span><span class="en">${esc(st.name)}</span>` : esc(st.name)}</p>
      ${st.phone ? `<a class="driver-phone num" href="${esc(telHref(st.phone))}">${icon('phone')}${esc(st.phone)}</a>` : ''}
      ${ja ? '' : `<p class="driver-hint">No Japanese address yet, and drivers read Japanese best. <button class="linklike" data-edit>Add it</button></p>`}
    </div>
    <div class="driver-map" aria-hidden="true"></div>`;
  document.body.append(el);
  let lock = null, mini = null;
  const wake = async () => { try { if (!document.hidden) lock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed: fine */ } };
  const onVis = () => { if (!document.hidden && !lock) wake(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  function close() {
    if (!el.isConnected) return;
    el.remove(); lock?.release?.().catch(() => {}); lock = null; mini?.remove();
    document.removeEventListener('visibilitychange', onVis); document.removeEventListener('keydown', onKey);
    driver = null;
  }
  el.querySelector('.driver-close').onclick = close;
  el.querySelector('[data-edit]')?.addEventListener('click', () => { close(); openStayEditor(st.id); });
  document.addEventListener('visibilitychange', onVis);
  document.addEventListener('keydown', onKey);
  wake();
  el.querySelector('.driver-close').focus();
  // A small map, from the main map's style so it looks the same and uses its saved tiles
  (async () => {
    try {
      const [{ getMap }, maplibregl] = await Promise.all([import('./map.js'), import('/vendor/maplibre-gl/maplibre-gl.mjs')]);
      const style = getMap()?.getStyle?.();
      const box = el.querySelector('.driver-map');
      if (!style || !el.isConnected) { box.hidden = true; return; }
      mini = new maplibregl.Map({ container: box, style, center: [st.lng, st.lat], zoom: 15.5, interactive: false, attributionControl: false });
      const pin = document.createElement('div');
      pin.className = 'stay-marker home';
      pin.innerHTML = `<span class="stay-pin">${icon('home')}</span>`;
      new maplibregl.Marker({ element: pin, anchor: 'bottom' }).setLngLat([st.lng, st.lat]).addTo(mini);
    } catch { el.querySelector('.driver-map').hidden = true; }
  })();
  driver = { close, el };
  return driver;
}
