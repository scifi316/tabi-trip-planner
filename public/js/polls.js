// Polls in a chat (2.10): the card, voting, and the form for a new one. The server is in server/polls.js.
import { state, op, userById, livePlaces } from './store.js';
import { esc, icon, avatar, openSheet, toast, confirmSheet, uid } from './ui.js';

const me = () => state.me?.id;
export function leftText(at, now = Date.now()) {
  const m = Math.ceil((at - now) / 60e3);
  if (m <= 0) return 'Closing…';
  if (m < 60) return `Closes in ${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `Closes in ${h} h${m % 60 && h < 6 ? ` ${m % 60} min` : ''}` : `Closes in ${Math.round(h / 24)} day${Math.round(h / 24) === 1 ? '' : 's'}`;
}
const count = (p) => new Set(p.options.flatMap((o) => o.votes)).size;
export function resultText(p) {
  const top = Math.max(0, ...p.options.map((o) => o.votes.length)), w = top ? p.options.filter((o) => o.votes.length === top) : [];
  return !w.length ? 'Closed. Nobody voted' : w.length > 1 ? `A tie: ${w.map((o) => o.text).join(' and ')}` : `${w[0].text} won`;
}

export function pollHtml(m) {
  const p = m.poll, open = !p.closedAt, total = count(p);
  const best = Math.max(0, ...p.options.map((o) => o.votes.length));
  const names = (o) => o.votes.map((id) => (id === me() ? 'you' : userById(id)?.name || 'someone')).join(', ');
  return `<div class="poll" data-poll="${p.id}">
    <b class="poll-q">${icon('poll', 'small')}<span>${esc(p.question)}</span></b>
    ${open && p.multi ? '<span class="poll-note">Pick as many as you like</span>' : ''}
    <div class="poll-options">${p.options.map((o) => {
      const mine = o.votes.includes(me()), won = !open && best > 0 && o.votes.length === best, place = o.placeId && state.places.has(o.placeId);
      return `<div class="poll-row"><button type="button" class="poll-opt${mine ? ' mine' : ''}${won ? ' won' : ''}" data-poll-opt="${o.id}" ${open ? '' : 'disabled'} aria-pressed="${mine}" aria-label="${esc(o.text)}, ${o.votes.length} vote${o.votes.length === 1 ? '' : 's'}${o.votes.length ? `: ${esc(names(o))}` : ''}">
        <span class="poll-bar" style="width:${(o.votes.length / Math.max(1, total)) * 100}%"></span>
        <span class="poll-check">${mine || won ? icon('check', 'small') : ''}</span><span class="poll-text">${esc(o.text)}</span>
        <span class="poll-who" aria-hidden="true">${o.votes.slice(0, 3).map((id) => avatar(userById(id))).join('')}</span><span class="poll-n num">${o.votes.length || ''}</span></button>
        ${place ? `<button type="button" class="icon-btn small" data-poll-place="${esc(o.placeId)}" aria-label="Open ${esc(o.text)}">${icon('pin', 'small')}</button>` : ''}</div>`;
    }).join('')}</div>
    <div class="poll-foot">${open ? `<span class="grow">${p.closesAt ? `<span data-poll-closes="${p.closesAt}">${leftText(p.closesAt)}</span> · ` : ''}${total} voted</span>
        ${p.options.length < 10 ? '<button type="button" class="linklike" data-poll-add>Add option</button>' : ''}${p.by === me() || state.me?.isAdmin ? '<button type="button" class="linklike" data-poll-close>Close</button>' : ''}`
      : `<span class="grow"><b>${esc(resultText(p))}</b> · ${total} voted</span>`}</div></div>`;
}
// Countdowns tick without redrawing the chat
setInterval(() => { if (!document.hidden) document.querySelectorAll('[data-poll-closes]').forEach((e) => { e.textContent = leftText(+e.dataset.pollCloses); }); }, 15e3);

// A tap somewhere in a chat message. True if it was for a poll.
export function onPollClick(e, m) {
  const p = m?.poll;
  if (!p || !e.target.closest('.poll')) return false;
  const opt = e.target.closest('[data-poll-opt]'), place = e.target.closest('[data-poll-place]');
  if (place) import('./place.js').then((x) => x.openPlace(place.dataset.pollPlace, { peek: false }));
  else if (opt && !p.closedAt) {
    const id = +opt.dataset.pollOpt, now = p.options.filter((o) => o.votes.includes(me())).map((o) => o.id);
    op('poll.vote', { id: p.id, options: now.includes(id) ? now.filter((x) => x !== id) : p.multi ? [...now, id] : [id] }); // a refused vote says why (store.js)
  } else if (e.target.closest('[data-poll-add]')) addOption(p);
  else if (e.target.closest('[data-poll-close]')) {
    confirmSheet({ title: 'Close this poll?', body: 'Everyone sees the result, and nobody can vote any more.', confirm: 'Close poll' }).then((y) => y && op('poll.close', { id: p.id }));
  }
  return true;
}

// ---------- the form ----------
// Options can be typed, or picked from the trip's places as you type
const placesList = () => `<datalist id="poll-places">${livePlaces().filter((p) => p.status !== 'vetoed').map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>`;
const toOption = (text) => { const t = text.trim(), p = livePlaces().find((x) => x.name.toLowerCase() === t.toLowerCase()); return { text: t, ...(p ? { placeId: p.id } : {}) }; };
const DEADLINES = [[30, '30 min'], [60, '1 hour'], [180, '3 hours'], [1440, '1 day'], [0, 'No deadline']];

export function newPoll(chat) {
  let mins = 60;
  const field = () => '<input class="input" data-opt list="poll-places" maxlength="80" autocomplete="off" aria-label="Option" placeholder="An option, or one of our places">';
  const s = openSheet({
    title: 'New poll', className: 'poll-form',
    body: `<label class="field"><span>Question</span><input class="input" data-q maxlength="140" placeholder="Where should we eat tonight?" autofocus></label>
      <div class="field"><span>Options</span><div class="poll-fields" data-opts>${field()}${field()}</div><button type="button" class="btn small" data-more>${icon('plus')}Add another</button></div>
      <div class="field"><span>Closes in</span><div class="chips flush wrap" role="group" aria-label="Closes in">${DEADLINES.map(([m, l]) => `<button type="button" class="chip" data-mins="${m}" aria-pressed="${m === mins}">${l}</button>`).join('')}</div></div>
      <label class="row" style="padding:4px 0"><span class="grow label">Allow more than one answer</span><span class="switch"><input type="checkbox" data-multi aria-label="Allow more than one answer"><span></span></span></label>
      ${placesList()}<p class="err" data-err role="alert" hidden></p>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" data-start>Start poll</button>',
  });
  const $ = (q) => s.el.querySelector(q), clientId = uid();
  s.body.addEventListener('input', () => { $('[data-err]').hidden = true; });
  $('[data-more]').onclick = (e) => {
    $('[data-opts]').insertAdjacentHTML('beforeend', field());
    const all = s.el.querySelectorAll('[data-opt]');
    all[all.length - 1].focus();
    if (all.length >= 10) e.currentTarget.hidden = true;
  };
  s.el.querySelectorAll('[data-mins]').forEach((b) => b.onclick = () => { mins = +b.dataset.mins; s.el.querySelectorAll('[data-mins]').forEach((x) => x.setAttribute('aria-pressed', x === b)); });
  $('[data-start]').onclick = async (e) => {
    const b = e.currentTarget, options = [...s.el.querySelectorAll('[data-opt]')].map((i) => i.value).filter((v) => v.trim()).map(toOption);
    const err = (t) => { $('[data-err]').hidden = false; $('[data-err]').textContent = t; };
    if (!$('[data-q]').value.trim()) return err('What do you want to ask?');
    if (options.length < 2) return err('Give people at least two options.');
    b.disabled = true;
    const r = await op('poll.create', { chat, clientId, question: $('[data-q]').value, options, multi: $('[data-multi]').checked, closesAt: mins ? Date.now() + mins * 60e3 : null });
    b.disabled = false;
    if (r.ok === false) return err(r.error);
    s.close();
  };
}
function addOption(p) {
  const s = openSheet({
    title: 'Add an option', sub: p.question,
    body: `<input class="input" data-opt list="poll-places" maxlength="80" autocomplete="off" aria-label="Option" placeholder="An option, or one of our places" autofocus>${placesList()}`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" data-save>Add</button>',
  });
  const save = async () => {
    const i = s.el.querySelector('[data-opt]');
    if (!i.value.trim()) return i.focus();
    const r = await op('poll.add', { id: p.id, ...toOption(i.value) });
    if (r.ok === false) return toast(r.error);
    s.close();
  };
  s.el.querySelector('[data-save]').onclick = save;
  s.el.querySelector('[data-opt]').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
}
