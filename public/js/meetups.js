// Meet-up pin (TA-38): "meet at the Hachiko exit at 18:00" as one thing everyone can see and answer.
// The banner at the top of Map, the meet-up sheet, the "Meet here" sheet, and the card in the chat.
// The pin itself is drawn by map.js (it's never clustered). The words come from meetup-text.js.
import { state, on, op, emit, wsSend, userById, groupById } from './store.js';
import { esc, icon, avatar, openSheet, toast, confirmSheet, uid } from './ui.js';
import { clock, zonedMs, zonedDay, addDay, distanceKm } from './leaveby.js';
import { myPosition } from './location.js';
import { STATE_LABEL, LATE_PICKS, FRESH_MS, countdownText, distanceText, bannerLine, answerText, tally, quickTime, pickedTime, directionsUrl } from './meetup-text.js';

const tz = () => state.trip?.timezone || 'Asia/Tokyo';
const meId = () => state.me?.id;
export const meetupById = (id) => (state.meetups || []).find((m) => m.id === id);
const myAnswer = (m) => m.answers?.[meId()] || null;
const canEdit = (m) => m.by === meId() || !!state.me?.isAdmin;
const whoText = (m) => (m.groupId ? groupById(m.groupId)?.name || 'Subgroup' : 'Everyone');
// Where I am: this phone's position, or my last shared one
function myLoc() {
  const p = myPosition();
  if (p && Number.isFinite(p.lat)) return p;
  const l = state.locations?.[meId()];
  return l && Date.now() - (l.ts || 0) < FRESH_MS ? l : null;
}
const flag = (cls = '') => icon('flag', cls);

// ---------- the banner ----------
const MIN_KEY = 'tabi.meetCard.min'; // the meet-up whose banner was made small on this phone
const getMin = () => { try { return localStorage.getItem(MIN_KEY); } catch { return null; } };
const setMin = (id) => { try { if (id) localStorage.setItem(MIN_KEY, id); else localStorage.removeItem(MIN_KEY); } catch { /* private mode */ } };
let cardEl = null;
let latePick = null; // the meet-up whose banner shows the +5 / +10 / +15 choices

export function initMeetCard() {
  const screen = document.getElementById('screen-map');
  cardEl = document.getElementById('meet-card');
  if (!cardEl && screen) {
    cardEl = Object.assign(document.createElement('div'), { id: 'meet-card', className: 'meet-card', hidden: true });
    screen.insertBefore(cardEl, document.getElementById('leave-card'));
  }
  for (const e of ['state', 'meetups', 'users', 'subgroups', 'trip', 'mypos', 'locations']) on(e, renderMeetCard);
  on('tab', () => setTimeout(syncView, 0));
  setInterval(() => { if (!document.hidden) renderMeetCard(); }, 30e3); // the countdown
  document.addEventListener('visibilitychange', () => { if (!document.hidden) renderMeetCard(); syncView(); });
  on('state', () => { lastView = undefined; syncView(); });
  renderMeetCard();
}

// The banner shows the next meet-up (and says if there's another one)
export function renderMeetCard() {
  if (!cardEl) return;
  const screen = document.getElementById('screen-map');
  const list = (state.meetups || []).filter((x) => x.at > Date.now() - 3600e3).sort((a, b) => a.at - b.at); // gone an hour after, even offline
  const m = list[0];
  if (!m) {
    cardEl.hidden = true; cardEl.innerHTML = '';
    screen?.classList.remove('has-meet');
    syncView();
    return;
  }
  const now = Date.now(), line = bannerLine(m, { now, tz: tz(), from: myLoc() });
  const mine = myAnswer(m);
  const small = getMin() === m.id && m.at - now > 15 * 60e3;
  cardEl.hidden = false;
  cardEl.dataset.id = m.id;
  cardEl.dataset.when = m.at - now <= 0 ? 'now' : m.at - now <= 15 * 60e3 ? 'soon' : 'later';
  cardEl.classList.toggle('small', small);
  cardEl.setAttribute('role', 'region');
  cardEl.setAttribute('aria-label', 'Meet-up');
  if (small) {
    cardEl.innerHTML = `<button class="meet-pill" data-grow aria-label="Meet at ${esc(m.name)}, ${esc(line)}. Show more">${flag('small')}<span>Meet ${esc(clock(m.at, tz()))} · ${esc(countdownText(m.at, now))}</span>${icon('chevron-down', 'small')}</button>`;
  } else {
    const people = (m.people || []).map((id) => ({ u: userById(id), a: m.answers?.[id] })).filter((x) => x.u);
    const shown = people.slice(0, 7);
    const t = tally(m);
    const choosingLate = latePick === m.id;
    const answerRow = mine?.state === 'here'
      ? `<span class="meet-you-here">${icon('check', 'small')}You’re here</span>`
      : choosingLate
        ? `<div class="meet-late" role="group" aria-label="Running late by">${LATE_PICKS.map((k) => `<button class="btn small" data-late="${k}">+${k}</button>`).join('')}<button class="btn small" data-late-time>Time</button><button class="icon-btn small" data-late-x aria-label="Back">${icon('x', 'small')}</button></div>`
        : `<div class="meet-answer seg" role="group" aria-label="Your answer">
            <button data-ans="coming" aria-pressed="${mine?.state === 'coming'}">On my way</button>
            <button data-ans="late" aria-pressed="${mine?.state === 'late'}">${mine?.state === 'late' && mine.lateUntil ? `Late · ${esc(clock(mine.lateUntil, tz()))}` : 'Late'}</button>
            <button data-ans="cant" aria-pressed="${mine?.state === 'cant'}">Can’t</button>
          </div>`;
    cardEl.innerHTML = `
      <div class="meet-top">
        <span class="meet-ico" aria-hidden="true">${flag()}</span>
        <button class="meet-body" data-open aria-label="Meet at ${esc(m.name)}, ${esc(line)}. ${esc(t.text)}. Open the meet-up">
          <span class="meet-title">Meet at ${esc(m.name)}</span>
          <span class="meet-main num">${esc(line)}</span>
        </button>
        <span class="meet-side">
          ${m.at - now > 15 * 60e3 ? `<button class="icon-btn small" data-shrink aria-label="Make this smaller">${icon('chevron-up', 'small')}</button>` : ''}
          <a class="btn small primary" href="${directionsUrl(m)}" target="_blank" rel="noopener" aria-label="Directions to ${esc(m.name)}">${icon('route', 'small')}Go</a>
        </span>
      </div>
      <button class="meet-people" data-open aria-label="${esc(t.text)}">
        <span class="meet-avs">${shown.map(({ u, a }) => `<span class="meet-av st-${a?.state || 'none'}">${avatar(u)}</span>`).join('')}${people.length > shown.length ? `<span class="meet-more num">+${people.length - shown.length}</span>` : ''}</span>
        <span class="meet-tally">${esc(t.text)}</span>
      </button>
      <div class="meet-row">${answerRow}</div>
      ${list.length > 1 ? `<button class="linklike meet-next" data-other="${esc(list[1].id)}">And ${list.length - 1} more: ${esc(list[1].name)} at ${esc(clock(list[1].at, tz()))}</button>` : ''}`;
  }
  bindCard(m);
  screen?.classList.add('has-meet');
  const h = cardEl.offsetHeight; // 0 while Map is hidden: keep the last height
  if (h) screen?.style.setProperty('--meet-h', `${h}px`);
  syncView();
}
function bindCard(m) {
  const q = (s) => cardEl.querySelector(s);
  cardEl.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => { emit('focus-meetup', m.id); openMeetup(m.id); }));
  q('[data-shrink]')?.addEventListener('click', () => { setMin(m.id); renderMeetCard(); });
  q('[data-grow]')?.addEventListener('click', () => { setMin(null); renderMeetCard(); });
  q('[data-other]')?.addEventListener('click', (e) => { const id = e.currentTarget.dataset.other; emit('focus-meetup', id); openMeetup(id); });
  cardEl.querySelectorAll('[data-ans]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.ans === 'late') { latePick = m.id; return renderMeetCard(); }
    answer(m, b.dataset.ans);
  }));
  cardEl.querySelectorAll('[data-late]').forEach((b) => b.addEventListener('click', () => { latePick = null; answer(m, 'late', { lateMin: +b.dataset.late }); }));
  q('[data-late-time]')?.addEventListener('click', () => { latePick = null; renderMeetCard(); openMeetup(m.id, { late: true }); });
  q('[data-late-x]')?.addEventListener('click', () => { latePick = null; renderMeetCard(); });
}

// Tell the server which meet-ups are on screen, so it doesn't notify about what you're looking at
let lastView;
function syncView() {
  const onMap = !document.getElementById('screen-map')?.hidden;
  const ids = onMap && !document.hidden && cardEl && !cardEl.hidden ? [cardEl.dataset.id].filter(Boolean) : [];
  if (sheet && !sheet.closed && sheetId && !document.hidden && !ids.includes(sheetId)) ids.push(sheetId);
  const key = ids.join(',');
  if (key !== lastView) { lastView = key; wsSend({ t: 'meetview', ids }); }
}

// ---------- answering ----------
async function answer(m, st, extra = {}) {
  const before = m.answers?.[meId()];
  // Show it at once; the server's list replaces this a moment later
  m.answers = { ...m.answers, [meId()]: { state: st, lateUntil: st === 'late' && extra.lateMin ? Math.max(m.at, Date.now()) + extra.lateMin * 60e3 : extra.lateUntil || null, at: Date.now() } };
  emit('meetups');
  navigator.vibrate?.(10);
  const r = await op('meetup.answer', { id: m.id, state: st, ...extra });
  if (!r.ok) {
    m.answers = { ...m.answers, [meId()]: before };
    if (!before) delete m.answers[meId()];
    emit('meetups');
    toast(r.error || 'That didn’t save. Try again.');
  }
}

// ---------- one meet-up ----------
let sheet = null, sheetId = null;
export function openMeetup(id, { late = false } = {}) {
  if (!meetupById(id)) return toast('That meet-up is over.');
  if (sheet && !sheet.closed) sheet.close();
  sheetId = id;
  sheet = openSheet({ peek: true, className: 'meet-sheet', onClose: () => { sheetId = null; syncView(); } });
  const s = sheet;
  let showLate = late;
  const render = () => {
    if (s.closed) return;
    const m = meetupById(id);
    if (!m) { s.close(); return; }
    const now = Date.now(), mine = myAnswer(m);
    s.setHead(`<div class="meet-head grow"><span class="meet-badge">${flag()}</span>
      <div><h2>Meet at ${esc(m.name)}</h2><div class="sub num">${esc(bannerLine(m, { now, tz: tz(), from: myLoc() }))}</div></div></div>`);
    const people = (m.people || []).map((uid2) => ({ u: userById(uid2), a: m.answers?.[uid2] })).filter((x) => x.u)
      .sort((a, b) => (a.u.id === meId() ? -1 : b.u.id === meId() ? 1 : 0) || a.u.name.localeCompare(b.u.name));
    const lateUntil = mine?.state === 'late' && mine.lateUntil ? clock(mine.lateUntil, tz()) : '';
    s.body.innerHTML = `
      <p class="meet-who">${m.groupId ? `<span class="group-tag" style="--g:${esc(groupById(m.groupId)?.color || 'var(--ink-3)')}">${esc(whoText(m))}</span>` : ''}
        <span class="help">${m.groupId ? '' : 'For everyone on the trip. '}Set by ${esc(m.by === meId() ? 'you' : userById(m.by)?.name || 'someone')}.</span></p>
      <h3 class="meet-h3">You</h3>
      <div class="seg meet-answer" role="group" aria-label="Your answer">
        <button data-ans="coming" aria-pressed="${mine?.state === 'coming'}">On my way</button>
        <button data-ans="late" aria-pressed="${mine?.state === 'late'}">Running late</button>
        <button data-ans="cant" aria-pressed="${mine?.state === 'cant'}">Can’t make it</button>
      </div>
      ${showLate || mine?.state === 'late' ? `<div class="meet-late-row" role="group" aria-label="Running late by">
        ${LATE_PICKS.map((k) => `<button class="btn small" data-late="${k}">+${k} min</button>`).join('')}
        <label class="meet-late-time"><span>There by</span><input class="input" type="time" data-late-at value="${esc(lateUntil)}" aria-label="There by"></label>
      </div>` : ''}
      ${mine?.state === 'here' ? `<p class="meet-here-note">${icon('check', 'small')}${mine.auto ? 'You’re here. Your location put you at the spot.' : 'You’re here.'}</p>`
        : `<button class="btn block" data-here>${icon('check')}I’m here</button>`}
      <h3 class="meet-h3">Everyone</h3>
      <div class="card meet-list">
        ${people.map(({ u, a }) => {
          const loc = state.locations?.[u.id];
          const fresh = loc && now - (loc.ts || 0) < FRESH_MS;
          const km = loc && a?.state !== 'here' && a?.state !== 'cant' ? distanceKm(loc, m) : null;
          return `<div class="row meet-person st-${a?.state || 'none'}">
            <span class="meet-av st-${a?.state || 'none'}">${avatar(u)}</span>
            <span class="grow"><span class="label">${esc(u.id === meId() ? 'You' : u.name)}</span>
              <span class="help">${esc(answerText(a, { tz: tz() }))}${km != null ? `, ${esc(distanceText(km))} away${fresh ? '' : ' a while ago'}` : ''}</span></span>
          </div>`;
        }).join('')}
      </div>
      <div class="links">
        <a class="btn primary" href="${directionsUrl(m, 'transit')}" target="_blank" rel="noopener">${icon('route')}Directions</a>
        <a class="btn" href="${directionsUrl(m, 'walking')}" target="_blank" rel="noopener">${icon('walk')}Walk</a>
        <button class="btn" data-show>${icon('pin')}Show on map</button>
        ${m.messageId ? `<button class="btn" data-chat>${icon('chat')}In chat</button>` : ''}
      </div>
      ${canEdit(m) ? `<div class="meet-edit">
        <h3 class="meet-h3">Change it</h3>
        <div class="links">
          <button class="btn" data-time>${icon('clock')}Change time</button>
          <button class="btn" data-move>${icon('pin')}Move the pin</button>
          <button class="btn danger" data-cancel>${icon('x')}Cancel meet-up</button>
        </div>
        <p class="help">It clears by itself an hour after ${esc(clock(m.at, tz()))}, or once everyone is there.</p>
      </div>` : `<p class="help">It clears by itself an hour after ${esc(clock(m.at, tz()))}, or once everyone is there.</p>`}`;
    const b = s.body;
    b.querySelectorAll('[data-ans]').forEach((x) => x.addEventListener('click', () => {
      if (x.dataset.ans === 'late') { showLate = true; render(); return; }
      showLate = false; answer(m, x.dataset.ans);
    }));
    b.querySelectorAll('[data-late]').forEach((x) => x.addEventListener('click', () => answer(m, 'late', { lateMin: +x.dataset.late })));
    b.querySelector('[data-late-at]')?.addEventListener('change', (e) => {
      const t = pickedTime(e.target.value, { tz: tz(), zonedMs, zonedDay, addDay, now: Math.min(Date.now(), m.at) });
      if (t) answer(m, 'late', { lateUntil: t });
    });
    b.querySelector('[data-here]')?.addEventListener('click', () => answer(m, 'here'));
    b.querySelector('[data-show]').onclick = () => { emit('go', 'map'); emit('focus-meetup', m.id); };
    b.querySelector('[data-chat]')?.addEventListener('click', async () => { s.close(); emit('go', 'chat'); (await import('./chat.js')).openChat(m.chat); });
    b.querySelector('[data-time]')?.addEventListener('click', () => openTimePicker(m));
    b.querySelector('[data-move]')?.addEventListener('click', () => {
      s.close();
      emit('go', 'map');
      emit('pick-location', { at: m, label: `Move the meet-up pin for ${m.name}`, done: async (p) => {
        if (!p) return openMeetup(m.id);
        const r = await op('meetup.save', { meetup: { id: m.id, name: m.name, lat: p.lat, lng: p.lng, at: m.at } });
        if (!r.ok) return toast(r.error || 'That didn’t save. Try again.');
        toast('Meet-up moved. Everyone has been told.');
        openMeetup(m.id);
      } });
    });
    b.querySelector('[data-cancel]')?.addEventListener('click', async () => {
      const yes = await confirmSheet({ title: 'Cancel this meet-up?', body: `Everyone in it is told, and the pin at <b>${esc(m.name)}</b> goes away.`, confirm: 'Cancel meet-up', cancel: 'Keep it', danger: true });
      if (!yes) return;
      const r = await op('meetup.cancel', { id: m.id });
      if (!r.ok) return toast(r.error || 'That didn’t save. Try again.');
      s.close();
      toast('Meet-up cancelled');
    });
  };
  render();
  const offs = ['meetups', 'locations', 'users', 'mypos'].map((e) => on(e, render));
  const tick = setInterval(render, 30e3);
  const close0 = s.close;
  s.close = () => { offs.forEach((off) => off?.()); clearInterval(tick); close0(); };
  syncView();
  return s;
}

function openTimePicker(m) {
  const t = openSheet({
    title: 'Change the time',
    sub: `Now ${clock(m.at, tz())}. Everyone in the meet-up is told.`,
    body: `<div class="meet-when">${timePicksHtml(m.at)}</div>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" data-save>Save</button>',
  });
  const read = bindTimePicks(t.el, m.at);
  t.el.querySelector('[data-save]').onclick = async () => {
    const at = read();
    if (!at) return toast('Pick a time.');
    const r = await op('meetup.save', { meetup: { id: m.id, name: m.name, lat: m.lat, lng: m.lng, at } });
    if (!r.ok) return toast(r.error || 'That didn’t save. Try again.');
    t.close();
    toast(`Meet-up moved to ${clock(at, tz())}`);
  };
}

// ---------- the time picks, shared by "Meet here" and "Change time" ----------
const QUICK = [[15, 'In 15 min'], [30, 'In 30 min'], [60, 'In 1 hour']];
function timePicksHtml(current) {
  const hhmm = current ? clock(current, tz()).padStart(5, '0') : clock(quickTime(60), tz()).padStart(5, '0');
  return `<div class="seg meet-quick" role="group" aria-label="When">
      ${QUICK.map(([k, label], i) => `<button type="button" data-q="${k}" aria-pressed="${!current && i === 0}">${label}</button>`).join('')}
      <button type="button" data-q="time" aria-pressed="${!!current}">Pick a time</button>
    </div>
    <label class="field meet-time" ${current ? '' : 'hidden'}><span>Time</span><input class="input" type="time" data-at value="${esc(hhmm)}"></label>`;
}
function bindTimePicks(root, current) {
  let pick = current ? 'time' : 15;
  const field = root.querySelector('.meet-time'), input = root.querySelector('[data-at]');
  root.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => {
    pick = b.dataset.q === 'time' ? 'time' : +b.dataset.q;
    root.querySelectorAll('[data-q]').forEach((x) => x.setAttribute('aria-pressed', x === b));
    field.hidden = pick !== 'time';
    if (pick === 'time') input.focus();
  }));
  return () => (pick === 'time' ? pickedTime(input.value, { tz: tz(), zonedMs, zonedDay, addDay }) : quickTime(pick));
}

// ---------- "Meet here" ----------
// From press-and-hold on the map, a place, a stay or a friend's position.
export function openMeetHere({ name = '', lat, lng } = {}) {
  if (!Number.isFinite(+lat) || !Number.isFinite(+lng)) return;
  const mine = (state.subgroups || []).filter((g) => g.memberIds.includes(meId()) || state.me?.isAdmin);
  const s = openSheet({
    title: 'Meet here',
    sub: 'Everyone in it sees the pin and can say if they’re on the way.',
    body: `
      <label class="field"><span>Where</span><input class="input" data-name value="${esc(name)}" placeholder="Hachiko exit, the hotel lobby…" maxlength="80"></label>
      <div class="field"><span>When</span>${timePicksHtml(null)}</div>
      ${mine.length ? `<label class="field"><span>Who</span><select class="input" data-who>
        <option value="">Everyone</option>${mine.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')}</select></label>` : ''}
      <p class="help">A card goes in the ${mine.length ? 'chat for whoever it’s for' : 'trip chat'}, and they’re notified.</p>`,
    foot: `<button class="btn" data-close>Cancel</button><button class="btn primary" data-set>${flag()}Set meet-up</button>`,
  });
  const read = bindTimePicks(s.el, null);
  const go = async (replace = false) => {
    const at = read();
    if (!at) return toast('Pick a time.');
    const meetup = { id: uid(), name: s.el.querySelector('[data-name]').value.trim() || name || 'Meet-up spot', lat: +lat, lng: +lng, at, groupId: s.el.querySelector('[data-who]')?.value || null, replace };
    const btn = s.el.querySelector('[data-set]');
    btn.disabled = true;
    const r = await op('meetup.save', { meetup });
    btn.disabled = false;
    if (r.replace) {
      const who = meetup.groupId ? groupById(meetup.groupId)?.name || 'that subgroup' : 'everyone';
      const yes = await confirmSheet({ title: 'Replace the meet-up?', body: `There’s already one for ${esc(who)}: <b>${esc(r.replace.name)}</b> at ${esc(clock(r.replace.at, tz()))}. Set this one instead? Everyone in it is told.`, confirm: 'Replace it', cancel: 'Keep the old one' });
      if (yes) return go(true);
      return;
    }
    if (!r.ok) return toast(r.error || 'That didn’t save. Try again.');
    s.close();
    toast('Meet-up set. Everyone in it has been told.');
    emit('go', 'map');
    setTimeout(() => emit('focus-meetup', meetup.id), 150);
  };
  s.el.querySelector('[data-set]').onclick = () => go(false);
  return s;
}
on('meet-here', openMeetHere);

// ---------- the card in the chat ----------
export function meetupChatHtml(msg) {
  const c = msg.meetup;
  if (!c) return '';
  const live = c.status === 'active' && meetupById(c.id);
  const status = c.status === 'cancelled' ? 'Cancelled' : c.status === 'replaced' ? 'Replaced by a newer meet-up' : c.status === 'ended' ? 'Over' : '';
  return `<button class="meet-msg${live ? '' : ' over'}" data-meetup="${esc(c.id)}" ${live ? '' : 'aria-disabled="true"'}>
    <span class="meet-badge small">${flag('small')}</span>
    <span class="grow"><b>Meet at ${esc(c.name)}</b><span class="num">${esc(clock(c.at, tz()))}${live ? ` · ${esc(countdownText(c.at))}` : ''}</span>
    ${status ? `<span class="meet-msg-status">${esc(status)}</span>` : live ? '<span class="meet-msg-status">Tap to answer</span>' : ''}</span></button>`;
}
export function openFromChat(id) {
  if (!meetupById(id)) return toast('That meet-up is over.');
  emit('go', 'map');
  setTimeout(() => { emit('focus-meetup', id); openMeetup(id); }, 150);
}

export { STATE_LABEL };
