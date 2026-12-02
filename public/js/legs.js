// Travel days (TA-37): flights, trains, buses and ferries between stays, and the leave-by card at the
// top of Map on a travel day. The times and words come from leaveby.js.
import { state, on, op, emit, api, groupById, groupsOn } from './store.js';
import { esc, icon, openSheet, toast, confirmSheet, fmtDay, uid, googleDirections } from './ui.js';
import { KINDS, KIND_LABEL, KIND_ICON, BUFFER_DEFAULT, leaveBy, nextLeg, cardText, explain, shortName, estimateMinutes, originStay, duration, waitsForMeetup } from './leaveby.js';

const tz = () => state.trip?.timezone || 'Asia/Tokyo';
export const legById = (id) => (state.legs || []).find((l) => l.id === id);
export const legsOn = (day) => (state.legs || []).filter((l) => l.departDay === day);
const legIcon = (l, cls = '') => icon(KIND_ICON[l.kind] || 'route', cls);
const legName = (l) => `${shortName(l.from)} to ${shortName(l.to)}`;

// ---------- the leave-by card ----------
const MIN_KEY = 'tabi.leaveCard.min'; // the leg whose card was made small on this phone
const getMin = () => { try { return localStorage.getItem(MIN_KEY); } catch { return null; } };
const setMin = (id) => { try { if (id) localStorage.setItem(MIN_KEY, id); else localStorage.removeItem(MIN_KEY); } catch { /* private mode */ } };
// A meet-up banner and this card together cover about half of a smaller phone's map. While a meet-up banner
// is open there, a travel card that's hours away waits as its small pill; tapping it open keeps it open (1.9.1).
const OPEN_KEY = 'tabi.leaveCard.open';
const getOpen = () => { try { return localStorage.getItem(OPEN_KEY); } catch { return null; } };
const setOpen = (id) => { try { if (id) localStorage.setItem(OPEN_KEY, id); else localStorage.removeItem(OPEN_KEY); } catch { /* private mode */ } };
const meetBannerOpen = () => { const el = document.getElementById('meet-card'); return !!el && !el.hidden && !el.classList.contains('small'); };
let cardEl = null;

export const leaveModel = (now = Date.now()) => nextLeg(state.legs || [], { userId: state.me?.id, groups: state.subgroups || [], stays: state.stays || [], tz: tz(), now });

export function initLeaveCard() {
  const screen = document.getElementById('screen-map');
  cardEl = document.getElementById('leave-card');
  if (!cardEl && screen) {
    cardEl = Object.assign(document.createElement('div'), { id: 'leave-card', className: 'leave-card', hidden: true });
    screen.appendChild(cardEl);
  }
  for (const e of ['state', 'legs', 'stays', 'subgroups', 'trip', 'users', 'meetups']) on(e, renderLeaveCard);
  // The meet-up banner opening, closing or being made small changes whether this card waits as a pill
  const meet = document.getElementById('meet-card');
  if (meet && typeof MutationObserver !== 'undefined') new MutationObserver(() => renderLeaveCard()).observe(meet, { attributes: true, attributeFilter: ['hidden', 'class'] });
  setInterval(() => { if (!document.hidden) renderLeaveCard(); }, 30e3); // the countdown, and gone after departure
  document.addEventListener('visibilitychange', () => { if (!document.hidden) renderLeaveCard(); });
  renderLeaveCard();
}

export function renderLeaveCard() {
  if (!cardEl) return;
  const screen = document.getElementById('screen-map');
  const m = leaveModel();
  if (!m) {
    cardEl.hidden = true;
    cardEl.innerHTML = '';
    screen?.classList.remove('has-leave');
    return;
  }
  const t = cardText(m, tz());
  // Made small, it stays small until the last hour before it's time to go
  const waits = waitsForMeetup({ state: m.state, legId: m.leg.id, meetOpen: meetBannerOpen(), height: window.innerHeight, openedLeg: getOpen() });
  const small = (getMin() === m.leg.id || waits) && m.state === 'later';
  cardEl.hidden = false;
  cardEl.dataset.state = m.state;
  cardEl.classList.toggle('small', small);
  cardEl.setAttribute('role', 'region');
  cardEl.setAttribute('aria-label', 'Travel today');
  cardEl.innerHTML = small
    ? `<button class="leave-pill" data-grow aria-label="${esc(t.aria)} Show more">${legIcon(m.leg, 'small')}<span>${esc(t.main)}</span>${icon('chevron-down', 'small')}</button>`
    : `<span class="leave-ico" aria-hidden="true">${legIcon(m.leg)}</span>
      <button class="leave-body" data-open aria-label="${esc(t.aria)}">
        <span class="leave-title">${esc(t.title)}${t.number ? ` <span class="leave-num">${esc(t.number)}</span>` : ''}</span>
        <span class="leave-main">${esc(t.main)}</span>
        <span class="leave-sub">${esc(t.sub)}</span>
      </button>
      <span class="leave-side">
        ${m.state === 'later' ? `<button class="icon-btn small" data-shrink aria-label="Make this smaller">${icon('chevron-up', 'small')}</button>` : ''}
        <a class="btn small primary" href="${googleDirections(m.leg.from)}" target="_blank" rel="noopener" aria-label="Directions to ${esc(m.leg.from.name)}">${icon('route', 'small')}Go</a>
      </span>`;
  cardEl.querySelector('[data-open]')?.addEventListener('click', () => openLeg(m.leg.id));
  cardEl.querySelector('[data-shrink]')?.addEventListener('click', () => { setMin(m.leg.id); setOpen(null); renderLeaveCard(); });
  cardEl.querySelector('[data-grow]')?.addEventListener('click', () => { setMin(null); if (waits) setOpen(m.leg.id); renderLeaveCard(); });
  screen?.classList.add('has-leave');
  const h = cardEl.offsetHeight; // 0 while Map is hidden: keep the last height, or the stylesheet's guess
  if (h) screen?.style.setProperty('--leave-h', `${h}px`); // what sits under it moves down
}

// ---------- one leg ----------
let sheet = null;
export function openLeg(id) {
  if (!legById(id)) return;
  if (sheet && !sheet.closed) sheet.close();
  sheet = openSheet({ peek: true, className: 'leg-sheet' });
  const s = sheet;
  const render = () => {
    const l = legById(id);
    if (!l) return s.close();
    const m = leaveBy(l, { stays: state.stays || [], tz: tz() });
    const g = l.groupId ? groupById(l.groupId) : null;
    s.setHead(`<div style="display:flex;gap:12px;align-items:center" class="grow"><span class="stay-badge leg-badge">${legIcon(l)}</span>
      <div><h2>${esc(legName(l))}</h2><div class="sub">${esc(KIND_LABEL[l.kind])}${l.number ? ` ${esc(l.number)}` : ''} · ${esc(fmtDay(l.departDay))}</div></div></div>`);
    s.body.innerHTML = `
      <div class="leg-times">
        <div><b class="num">${esc(l.departTime)}</b><span>${esc(l.from.name)}</span></div>
        ${icon('chevron-right')}
        <div><b class="num">${esc(l.arriveTime || '')}</b><span>${esc(l.to.name)}</span>${l.arriveDay && l.arriveDay !== l.departDay ? `<span class="help">${esc(fmtDay(l.arriveDay))}</span>` : ''}</div>
      </div>
      ${m ? `<p class="leg-why">${esc(explain(m, tz()))}</p>` : ''}
      <p class="help">${g ? `Only for ${esc(g.name)} (${g.memberIds.length}).` : 'Everyone is on this one.'}</p>
      ${l.notes ? `<p class="stay-notes">${esc(l.notes)}</p>` : ''}
      <div class="links">
        <a class="btn primary" href="${googleDirections(l.from)}" target="_blank" rel="noopener">${icon('route')}Directions to ${esc(shortName(l.from))}</a>
        <button class="btn" data-edit>${icon('settings')}Edit</button>
      </div>`;
    s.body.querySelector('[data-edit]').onclick = () => openLegEditor(l.id);
  };
  render();
  const off = on('legs', () => (s.closed ? off() : render()));
}

// ---------- the list, in Where we're staying ----------
export function legsListHtml() {
  const list = state.legs || [];
  return `<h3 class="leg-list-head">Flights and trains</h3>
    ${list.length ? `<div class="card" style="margin:0 0 12px;border:1px solid var(--line)">${list.map((l) => `
      <button class="row friend-row-item" data-open-leg="${esc(l.id)}"><span class="stay-badge small">${legIcon(l, 'small')}</span>
        <span class="grow"><span class="label">${esc(legName(l))}${l.number ? ` <span class="help" style="display:inline">${esc(l.number)}</span>` : ''}</span>
        <span class="help">${esc(fmtDay(l.departDay))}, ${esc(l.departTime)}</span></span>${icon('chevron-right')}</button>`).join('')}</div>`
      : '<p class="hint">Add the flights and trains between stays, and on travel days the map shows when to leave.</p>'}
    <button class="btn block" data-new-leg>${icon('plus')}Add a flight or train</button>`;
}
export function bindLegsList(root, before = () => {}) {
  root.querySelectorAll('[data-open-leg]').forEach((b) => b.onclick = () => { before(); emit('go', 'map'); openLeg(b.dataset.openLeg); });
  root.querySelector('[data-new-leg]')?.addEventListener('click', () => openLegEditor());
}
// The itinerary's day: one line for each leg leaving that day
export const legLinesHtml = (day) => legsOn(day).map((l) => `<button class="itin-stay itin-leg" data-open-leg="${esc(l.id)}">${legIcon(l, 'small')}
  <span><b>${esc(legName(l))}</b> at ${esc(l.departTime)}${l.number ? `, ${esc(l.number)}` : ''}</span>${icon('chevron-right', 'small')}</button>`).join('');

// ---------- adding or changing one ----------
const end = (p) => (p ? { name: p.name || '', lat: p.lat ?? null, lng: p.lng ?? null } : { name: '', lat: null, lng: null });
export function openLegEditor(id = null, draft = null) {
  const prev = id ? legById(id) : null;
  const v = draft || (prev ? { ...prev, from: end(prev.from), to: end(prev.to) }
    : { id: `l_${uid()}`, kind: 'flight', from: end(), to: end(), departDay: '', departTime: '', arriveDay: '', arriveTime: '', number: '', bufferMin: null, travelMin: null, groupId: null, notes: '' });
  const tr = state.trip || {};
  const dayInput = (attr, val) => `<input class="input" type="date" ${attr} value="${esc(val || '')}" ${tr.start ? `min="${tr.start}"` : ''} ${tr.end ? `max="${tr.end}"` : ''}>`;
  const endField = (which, label, ph) => `
    <label class="field"><span>${label}</span>
      <div class="stay-find"><input class="input" data-${which} placeholder="${ph}" value="${esc(v[which].name)}" autocomplete="off">
      <button class="btn" data-find="${which}">Find</button></div></label>
    <div data-results="${which}"></div>
    <p class="help stay-spot" data-spot="${which}"></p>`;
  const s = openSheet({
    title: prev ? 'Edit travel' : 'Add a flight or train', className: 'stay-editor leg-editor',
    body: `
      <div class="inline-fields">
        <label class="field" style="flex:0 0 120px"><span>Kind</span>
          <select class="input" data-kind>${KINDS.map((k) => `<option value="${k}" ${k === v.kind ? 'selected' : ''}>${KIND_LABEL[k]}</option>`).join('')}</select></label>
        <label class="field"><span>Number and details</span><input class="input" data-number maxlength="60" placeholder="MM111, Terminal 1" value="${esc(v.number)}"></label>
      </div>
      ${endField('from', 'From', 'Airport or station, like Kansai Airport')}
      ${endField('to', 'To', 'Where it arrives')}
      <div class="inline-fields">
        <label class="field"><span>Leaves</span>${dayInput('data-dday', v.departDay)}</label>
        <label class="field" style="flex:0 0 120px"><span>at</span><input class="input num" type="time" data-dtime value="${esc(v.departTime || '')}"></label>
      </div>
      <div class="inline-fields">
        <label class="field"><span>Arrives</span>${dayInput('data-aday', v.arriveDay || v.departDay)}</label>
        <label class="field" style="flex:0 0 120px"><span>at</span><input class="input num" type="time" data-atime value="${esc(v.arriveTime || '')}"></label>
      </div>
      <div class="inline-fields">
        <label class="field"><span>Be there before (min)</span><input class="input num" type="number" inputmode="numeric" min="0" max="600" data-buffer value="${v.bufferMin ?? ''}"></label>
        <label class="field"><span>Getting there (min)</span><input class="input num" type="number" inputmode="numeric" min="0" max="600" data-travel value="${v.travelMin ?? ''}"></label>
      </div>
      <p class="help" data-travel-help style="margin-top:-6px"></p>
      <label class="field" data-who-field><span>Who’s going</span><select class="input" data-who></select></label>
      <label class="field"><span>Notes (optional)</span><textarea class="input" data-notes maxlength="400" rows="2" placeholder="Meet at the Peach counter">${esc(v.notes)}</textarea></label>
      <p class="help">Everyone on the trip can see this. Don’t put booking references here yet.</p>
      <p class="err" data-err hidden></p>`,
    foot: `${prev ? '<button class="btn danger" data-del>Remove</button>' : '<button class="btn" data-cancel>Cancel</button>'}<button class="btn primary" data-save>Save</button>`,
  });
  const $ = (q) => s.el.querySelector(q);
  const err = (m) => { const e = $('[data-err]'); e.hidden = !m; e.textContent = m || ''; };
  const collect = () => Object.assign(v, {
    kind: $('[data-kind]').value, number: $('[data-number]').value.trim(),
    departDay: $('[data-dday]').value, departTime: $('[data-dtime]').value, arriveDay: $('[data-aday]').value, arriveTime: $('[data-atime]').value,
    bufferMin: $('[data-buffer]').value === '' ? null : +$('[data-buffer]').value, travelMin: $('[data-travel]').value === '' ? null : +$('[data-travel]').value,
    groupId: $('[data-who]').value || null, notes: $('[data-notes]').value.trim(),
  });
  const spot = (which) => {
    const p = v[which];
    $(`[data-spot="${which}"]`).innerHTML = `${p.lat != null ? `${icon('check', 'small')} On the map at ${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}.` : 'Not on the map yet.'} <button class="linklike" data-on-map="${which}">Set it on the map</button>`;
    $(`[data-on-map="${which}"]`).onclick = () => {
      collect();
      s.close();
      emit('go', 'map');
      emit('pick-location', {
        at: p.lat != null ? p : null,
        label: which === 'from' ? 'Move the map so the cross is where it leaves from' : 'Move the map so the cross is where it arrives',
        done: (pt) => openLegEditor(id, pt ? { ...v, [which]: { ...v[which], ...pt } } : v),
      });
    };
  };
  // The default buffer for the kind, and the time to get there from the stay you leave that morning
  const hints = () => {
    collect();
    $('[data-buffer]').placeholder = String(BUFFER_DEFAULT[v.kind] ?? 20);
    const stay = v.departDay ? originStay(state.stays || [], v.departDay) : null;
    const est = stay && v.from.lat != null ? estimateMinutes(stay, v.from) : null;
    $('[data-travel]').placeholder = est != null ? `About ${est}` : '';
    $('[data-travel-help]').textContent = stay
      ? `From ${stay.name}${est != null ? `, about ${duration(est)} going by the distance` : ''}. Leave “Getting there” empty to use that guess.`
      : 'Add where you’re staying that night, and the map can say when to leave.';
    const groups = groupsOn(v.departDay || null).slice();
    const cur = v.groupId ? groupById(v.groupId) : null;
    if (cur && !groups.includes(cur)) groups.push(cur);
    $('[data-who-field]').hidden = !groups.length;
    $('[data-who]').innerHTML = `<option value="">Everyone</option>${groups.map((g) => `<option value="${esc(g.id)}" ${g.id === v.groupId ? 'selected' : ''}>${esc(g.name)} (${g.memberIds.length})</option>`).join('')}`;
  };
  async function find(which) {
    const q = $(`[data-${which}]`).value.trim();
    if (!q) return;
    const box = $(`[data-results="${which}"]`);
    box.innerHTML = '<p class="help">Looking…</p>';
    try {
      const { results } = await api(`/api/search?q=${encodeURIComponent(q)}&lang=en`);
      if (!results.length) { box.innerHTML = '<p class="help">Couldn’t find that. Try the airport or station’s full name, or set it on the map.</p>'; return; }
      box.innerHTML = `<div class="stay-results">${results.slice(0, 6).map((x, i) => `<button class="result" data-r="${i}">${icon('pin')}<span class="result-body"><span class="result-name">${esc(x.name)}</span><span class="result-sub">${esc(x.address || x.kind || '')}</span></span></button>`).join('')}</div>`;
      box.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => {
        const x = results[+b.dataset.r];
        v[which] = { name: x.name, lat: x.lat, lng: x.lng };
        $(`[data-${which}]`).value = x.name;
        box.innerHTML = '';
        spot(which); hints(); err('');
      });
    } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  }
  for (const which of ['from', 'to']) {
    spot(which);
    $(`[data-find="${which}"]`).onclick = () => find(which);
    const input = $(`[data-${which}]`);
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); find(which); } };
    input.oninput = () => { v[which].name = input.value.trim(); };
  }
  $('[data-cancel]')?.addEventListener('click', () => s.close());
  for (const q of ['[data-kind]', '[data-dday]', '[data-travel]']) $(q).addEventListener('change', hints);
  $('[data-dday]').addEventListener('change', () => { if (!$('[data-atime]').value) $('[data-aday]').value = $('[data-dday]').value; });
  hints();
  $('[data-save]').onclick = async () => {
    collect();
    if (!v.from.name || v.from.lat == null) return err('Find where it leaves from, or set it on the map.');
    if (!v.to.name || v.to.lat == null) return err('Find where it arrives, or set it on the map.');
    if (!v.departDay || !v.departTime) return err('Pick the day and the time it leaves.');
    const leg = { ...v, arriveDay: v.arriveTime ? (v.arriveDay || v.departDay) : null, arriveTime: v.arriveTime || null };
    const r = await op('leg.save', { leg });
    if (r.ok === false) return err(r.error);
    s.close();
    toast(prev ? 'Travel updated' : `${KIND_LABEL[v.kind]} added for ${v.groupId ? groupById(v.groupId)?.name || 'the subgroup' : 'everyone'}`);
  };
  $('[data-del]')?.addEventListener('click', async () => {
    if (!(await confirmSheet({ title: `Remove ${legName(prev)}?`, body: 'It’s removed for everyone, with its leave-by card.', confirm: 'Remove', danger: true }))) return;
    const r = await op('leg.delete', { id: prev.id });
    if (r.ok === false) return err(r.error);
    s.close(); sheet?.close(); toast('Removed');
  });
  if (!prev) setTimeout(() => $('[data-from]').focus(), 60);
}
