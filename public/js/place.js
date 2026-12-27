// The place details sheet, shared by the map and the itinerary.
import { state, on, op, userById, groupById, groupsOn, tripDays, today, effectiveStatus, voteCounts, dayStops, emit, byPlan } from './store.js';
import { parseHours, hoursOn, hoursText, hoursWarning, weekHours, newYearUnsure, hoursToForm, formToHours } from './hours.js';
import { openSheet, esc, icon, avatar, STATUS, fmtDay, ago, googleDirections, googlePlace, toast, confirmSheet } from './ui.js';

let current = null; // { id, sheet }

export function openPlace(id, { peek = true } = {}) {
  const p = state.places.get(id);
  if (!p) return;
  if (current?.sheet && !current.sheet.closed) current.sheet.close();
  const sheet = openSheet({ peek, body: '', onClose: () => { if (current?.sheet === sheet) { current = null; emit('select', null); } } });
  current = { id, sheet };
  render();
  emit('select', id);
}
export const selectedPlaceId = () => current?.id || null;

on('places', () => {
  if (!current) return;
  if (!state.places.has(current.id)) { current.sheet.close(); return; }
  // Don't clobber a note mid-edit
  if (current.sheet.el.contains(document.activeElement) && document.activeElement.matches('textarea, input[type=text]')) return;
  render();
});
on('users', () => current && render());
on('subgroups', () => current && render());

function stationLabel(p) {
  if (!p.day) return '';
  const stops = dayStops(p.day, p.groupId);
  const i = stops.findIndex((s) => s.place.id === p.id);
  return i >= 0 ? String(i + 1) : '';
}

// Setting a time moves the stop to the right spot among the day's other timed stops.
function timePatch(p, time) {
  const patch = { time };
  if (!time || !p.day) return patch;
  const others = [...state.places.values()]
    .filter((o) => o.id !== p.id && !o.removedAt && o.day === p.day && ['confirmed', 'visited', 'skipped'].includes(o.status))
    .sort(byPlan);
  const iAfter = others.findIndex((o) => o.time && o.time > time);
  if (iAfter >= 0) {
    const prev = others[iAfter - 1];
    patch.sort = prev ? (prev.sort + others[iAfter].sort) / 2 : others[iAfter].sort - 1;
  } else {
    const timed = others.filter((o) => o.time && o.time <= time);
    const last = timed[timed.length - 1];
    if (last) {
      const next = others[others.indexOf(last) + 1];
      patch.sort = next ? (last.sort + next.sort) / 2 : last.sort + 1;
    }
  }
  return patch;
}

// ---------- opening hours (2.9) ----------
let weekOpen = null; // the place whose week is unfolded, across redraws
function hoursHtml(p, rules) {
  if (!rules) return `<div class="hours none">${icon('clock', 'small')}<span class="grow">Opening hours not known</span><button class="btn small" data-hours-edit>Add</button></div>`;
  const day = p.day || today(), warn = p.day ? hoursWarning(rules, p.day, p.time) : '';
  const text = hoursText(hoursOn(rules, day)), when = p.day ? fmtDay(p.day) : 'Today';
  return `<details class="hours${warn ? ' warn' : ''}"><summary>${icon('clock', 'small')}<span class="grow"><b>${esc(warn || text)}</b><span class="help">${esc(when)}${warn && text !== 'Closed' ? `: ${esc(text)}` : ''}</span></span>${icon('chevron-down', 'small')}</summary>
    <table>${weekHours(rules, day).map((w) => `<tr class="${w.day === day ? 'on' : ''}"><th scope="row">${esc(fmtDay(w.day, { weekday: 'short', day: 'numeric' }))}${w.holiday ? ' <span class="help">holiday</span>' : ''}</th><td>${esc(w.text)}</td></tr>`).join('')}</table>
    ${newYearUnsure(rules, day) ? '<p class="help">Many places change their hours around New Year. Check before you go.</p>' : ''}
    <div class="hours-foot"><span class="help grow">${p.hoursSrc === 'user' ? 'Added by the group' : 'From OpenStreetMap, so check for anything important'}</span><button type="button" class="btn small" data-hours-edit>Change</button></div></details>`;
}
function editHours(p) {
  const f = hoursToForm(parseHours(p.hours)) || { always: false, from: '', to: '', off: [] };
  const off = new Set(f.off);
  const s = openSheet({
    title: 'Opening hours', sub: p.name,
    body: `<div class="inline-fields" data-times><label class="field"><span>Opens</span><input class="input num" type="time" data-from value="${f.from}"></label>
        <label class="field"><span>Closes</span><input class="input num" type="time" data-to value="${f.to}"></label></div>
      <label class="row" style="padding:4px 0 14px"><span class="grow label">Open 24 hours</span><span class="switch"><input type="checkbox" data-always ${f.always ? 'checked' : ''} aria-label="Open 24 hours"><span></span></span></label>
      <div class="field"><span>Closed every</span><div class="chips flush wrap" role="group" aria-label="Closed every">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<button type="button" class="chip" data-off="${d}" aria-pressed="${off.has(d)}">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]}</button>`).join('')}</div></div>
      ${p.hours && !hoursToForm(parseHours(p.hours)) ? '<p class="help">The hours now are more detailed than this form. Saving replaces them.</p>' : ''}
      ${p.hoursSrc === 'user' ? '<button type="button" class="linklike" data-forget>Remove these, and use OpenStreetMap’s if it has any</button>' : ''}
      <p class="err" data-err hidden></p>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" data-save>Save</button>',
  });
  const $ = (q) => s.el.querySelector(q);
  const fold = () => { $('[data-times]').hidden = $('[data-always]').checked; };
  $('[data-always]').onchange = fold; fold();
  s.el.querySelectorAll('[data-off]').forEach((b) => b.onclick = () => { const d = +b.dataset.off; off.has(d) ? off.delete(d) : off.add(d); b.setAttribute('aria-pressed', off.has(d)); });
  const save = async (hours) => { s.close(); const r = await op('place.update', { id: p.id, patch: { hours, hoursSrc: hours ? 'user' : null } }); if (r.ok === false) toast(r.error); };
  $('[data-forget]')?.addEventListener('click', () => save(null));
  $('[data-save]').onclick = () => {
    const h = formToHours({ always: $('[data-always]').checked, from: $('[data-from]').value, to: $('[data-to]').value, off: [...off] });
    if (!h) { $('[data-err]').hidden = false; $('[data-err]').textContent = off.size === 7 ? 'It has to be open at least one day.' : 'Fill in when it opens and closes.'; return; }
    save(h);
  };
}

function render() {
  const p = state.places.get(current.id);
  if (!p) return;
  const { sheet } = current;
  const eff = effectiveStatus(p);
  const st = STATUS[eff];
  const counts = voteCounts(p);
  const mine = p.votes?.[state.me?.id];
  const days = tripDays();
  const n = p.removedAt ? '' : stationLabel(p);
  const grp = p.groupId ? groupById(p.groupId) : null;
  const groupChoices = groupsOn(p.day);
  if (grp && !groupChoices.includes(grp)) groupChoices.push(grp);
  const remover = userById(p.removedBy);

  sheet.setHead(`
    ${n ? `<span class="station" data-state="${p.status === 'visited' ? 'visited' : eff === 'missed' ? 'missed' : 'todo'}" style="flex:none;margin-top:2px">${n}</span>` : ''}
    <div class="grow">
      <h2>${esc(p.name)}</h2>
      <div class="sub">${p.address ? esc(p.address) : `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`}</div>
      <div style="margin-top:8px"><span class="status-pill" style="--sw:${st.color}">${st.label}</span>${grp ? ` <span class="group-tag" style="--g:${esc(grp.color)}">${esc(grp.name)}</span>` : ''}
      ${p.day ? `<span class="muted" style="font-size:13px;margin-left:8px">${esc(fmtDay(p.day))}${p.time ? ` at ${esc(p.time)}` : ''}</span>` : ''}</div>
    </div>`);

  const voters = (val) => Object.entries(p.votes || {}).filter(([, v]) => v === val).map(([uid]) => userById(uid)).filter(Boolean);
  const voterLine = [['up', 'Want to go'], ['down', 'Not keen'], ['veto', 'Vetoed']]
    .map(([k, label]) => { const us = voters(k); return us.length ? `<span>${label}: ${us.map((u) => `${avatar(u)}${esc(u.name)}`).join(', ')}</span>` : ''; })
    .join('');

  const creator = userById(p.createdBy);
  const rules = parseHours(p.hours);
  sheet.body.innerHTML = `
    ${p.removedAt ? `<div class="banner">
        <div><b>Previously interested.</b> ${esc(remover?.name || 'Someone')} removed this ${ago(p.removedAt)}. Only admins can see it.</div>
        <div style="display:flex;gap:8px;margin-top:10px">
          <button class="btn small primary" data-unremove>${icon('restore')}Bring back to the trip</button>
          <button class="btn small danger" data-purge>${icon('trash')}Delete for good</button>
        </div></div>` : ''}
    <div class="inline-fields" style="margin-top:2px">
      <label class="field"><span>Day</span>
        <select class="input" data-f="day">
          <option value="">Unscheduled</option>
          ${days.map((d) => `<option value="${d}" ${d === p.day ? 'selected' : ''}>${esc(fmtDay(d))}${rules && hoursOn(rules, d).state === 'closed' ? ' (closed)' : ''}</option>`).join('')}
          ${p.day && !days.includes(p.day) ? `<option value="${p.day}" selected>${esc(fmtDay(p.day))}</option>` : ''}
        </select></label>
      <label class="field" style="flex:0 0 140px"><span>Time</span>
        <input class="input num" type="time" data-f="time" value="${esc(p.time || '')}"></label>
    </div>
    ${p.removedAt ? '' : hoursHtml(p, rules)}
    ${groupChoices.length ? `<label class="field"><span>Who’s going</span>
      <select class="input" data-f="group">
        <option value="">Everyone</option>
        ${groupChoices.map((g) => `<option value="${g.id}" ${g.id === p.groupId ? 'selected' : ''}>${esc(g.name)} (${g.memberIds.length})</option>`).join('')}
      </select></label>` : ''}

    <div class="status-seg" role="group" aria-label="Plan status">
      ${['suggested', 'maybe', 'confirmed'].map((s) => `<button data-status="${s}" style="--sw:${STATUS[s].color}" aria-pressed="${p.status === s}">${STATUS[s].label}</button>`).join('')}
    </div>
    <div class="status-more">
      <button class="btn small" data-status="visited" aria-pressed="${p.status === 'visited'}">${icon('check')}${p.status === 'visited' ? 'Visited' : 'Mark visited'}</button>
      <button class="btn small" data-status="skipped">${p.status === 'skipped' ? 'Skipped' : 'Skip'}</button>
      ${p.status === 'vetoed' ? `<button class="btn small" data-restore>Bring back</button>` : ''}
    </div>

    <div class="votes" role="group" aria-label="Your vote">
      <button class="vote-btn up ${mine === 'up' ? 'on' : ''}" data-vote="up" aria-pressed="${mine === 'up'}">${icon('up')}<b>${counts.up}</b>Want to go</button>
      <button class="vote-btn down ${mine === 'down' ? 'on' : ''}" data-vote="down" aria-pressed="${mine === 'down'}">${icon('down')}<b>${counts.down}</b>Not keen</button>
      <button class="vote-btn veto ${mine === 'veto' ? 'on' : ''}" data-vote="veto" aria-pressed="${mine === 'veto'}">${icon('veto')}<b>${counts.veto}</b>Veto</button>
    </div>
    <div class="voters">${voterLine || '<span class="faint">No votes yet</span>'}</div>

    <div class="links">
      <a class="btn primary" href="${googleDirections(p, 'transit')}" target="_blank" rel="noopener">${icon('route')}Directions</a>
      <a class="btn" href="${googleDirections(p, 'walking')}" target="_blank" rel="noopener">${icon('walk')}Walk there</a>
    </div>
    <div class="links three">
      <a class="btn" href="${googlePlace(p)}" target="_blank" rel="noopener">${icon('external')}Google Maps</a>
      <button class="btn" data-show>${icon('pin')}On map</button>
      <button class="btn" data-meet>${icon('flag')}Meet here</button>
    </div>

    <label class="field"><span>Notes</span>
      <textarea class="input" data-f="notes" rows="3" placeholder="Tickets, what to order…">${esc(p.notes || '')}</textarea></label>
    <label class="field"><span>Name</span>
      <input class="input" type="text" data-f="name" value="${esc(p.name)}"></label>

    <div class="meta-foot">
      <span>Added by ${esc(creator?.name || 'someone')}${p.createdAt ? `, ${ago(p.createdAt)}` : ''}${p.layer ? ` from “${esc(p.layer)}”` : ''}</span>
      ${p.removedAt ? '' : `<button class="btn small danger" data-delete>${icon('trash')}Remove</button>`}
    </div>`;

  const b = sheet.body;
  b.querySelector('[data-meet]')?.addEventListener('click', () => { sheet.close(); emit('meet-here', { name: p.name, lat: p.lat, lng: p.lng }); }); // TA-38
  const update = (patch) => op('place.update', { id: p.id, patch });

  b.querySelector('[data-hours-edit]')?.addEventListener('click', () => editHours(p));
  const more = b.querySelector('details.hours');
  if (more) { more.open = weekOpen === p.id; more.ontoggle = () => { weekOpen = more.open ? p.id : null; }; }
  // Moving to another day appends it to the end of that day's line
  b.querySelector('[data-f=day]').onchange = (e) => update({ day: e.target.value || null, sort: Date.now() });
  b.querySelector('[data-f=time]').onchange = (e) => update(timePatch(p, e.target.value || null));
  b.querySelector('[data-f=notes]').onchange = (e) => update({ notes: e.target.value });
  b.querySelector('[data-f=name]').onchange = (e) => e.target.value.trim() && update({ name: e.target.value.trim() });
  b.querySelector('[data-f=group]')?.addEventListener('change', (e) => update({ groupId: e.target.value || null }));
  b.querySelector('[data-unremove]')?.addEventListener('click', async () => {
    const r = await op('place.restore', { id: p.id });
    if (r.ok === false) toast(r.error); else toast(`${p.name} is back in the trip`);
  });
  b.querySelector('[data-purge]')?.addEventListener('click', async () => {
    if (!(await confirmSheet({ title: `Delete ${p.name} for good?`, body: 'It disappears for everyone, including its votes. This can’t be undone.', confirm: 'Delete for good', danger: true }))) return;
    const r = await op('place.purge', { id: p.id });
    if (r.ok === false) toast(r.error);
  });

  b.querySelectorAll('[data-status]').forEach((btn) => btn.onclick = () => {
    const s = btn.dataset.status;
    if (s === p.status && s !== 'suggested') return update({ status: s === 'visited' || s === 'skipped' ? 'confirmed' : 'suggested' });
    const patch = { status: s };
    if (s === 'confirmed' && !p.day && days.length) {
      toast('Confirmed. Pick a day so it shows on that day’s line.');
    }
    update(patch);
  });
  b.querySelector('[data-restore]')?.addEventListener('click', () => update({ status: 'suggested' }));
  b.querySelectorAll('[data-vote]').forEach((btn) => btn.onclick = async () => {
    const v = btn.dataset.vote;
    const r = await op('place.vote', { id: p.id, value: mine === v ? null : v });
    if (v === 'veto' && mine !== v && r?.ok !== false) {
      const rule = state.trip.vetoRule;
      toast(rule === 'single' ? `${p.name} is vetoed` : rule === 'majority' ? 'Veto counted. Over half the group must veto to remove it.' : 'Veto counted as a no vote.');
    }
  });
  b.querySelector('[data-show]').onclick = () => { emit('focus-place', p.id); emit('go', 'map'); };
  b.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmSheet({
      title: `Remove ${p.name}?`,
      body: 'It leaves the map and the itinerary for everyone. The trip admin can bring it back from “Previously interested”.',
      confirm: 'Remove', danger: true,
    });
    if (!ok) return;
    op('place.delete', { id: p.id });
    toast(`Removed ${p.name}`);
  });
}
