// Client state, WebSocket sync and the offline outbox.
// Sign-in uses an HttpOnly cookie, so nothing secret is kept in localStorage.
import { todayIn, addDays, daysBetween } from './ui.js';

const LS = { signedIn: 'tabi.signedIn', state: 'tabi.state', outbox: 'tabi.outbox', legacyToken: 'tabi.token' };

const listeners = new Map();
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt).delete(fn);
}
export function emit(evt, data) {
  listeners.get(evt)?.forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } });
}

// A location on the globe. One that isn't must never reach the map, where it would stop every friend drawing (TA-43).
export const validLoc = (l) => !!l && Number.isFinite(l.lat) && Number.isFinite(l.lng) && Math.abs(l.lat) <= 90 && Math.abs(l.lng) <= 180;
const onlyValid = (locs) => Object.fromEntries(Object.entries(locs || {}).filter(([, l]) => validLoc(l)));

export const state = {
  signedIn: localStorage.getItem(LS.signedIn) === '1' || !!localStorage.getItem(LS.legacyToken),
  me: null,
  trip: { name: 'Japan trip', timezone: 'Asia/Tokyo', currency: 'JPY' },
  users: [],
  formerUsers: [],
  places: new Map(),
  subgroups: [],
  expenses: new Map(),
  locations: {},
  online: [],
  activity: [],
  notifications: [],
  unread: 0,
  reactions: [], // recent emoji reactions to or from me, newest first
  customEmojis: [], // { name, url, by, at }
  photos: { list: [], bytes: 0, limit: 0 }, // picture a day
  stays: [], // where the group sleeps
  legs: [], // flights, trains, buses and ferries between stays (TA-37)
  meetups: [], // meet-up pins I'm in (TA-38)
  solo: {}, // one-player games' trip leaderboards (1.10): { temari: [{ userId, best, level, at, plays }], golf (2.1.0): best is strokes against par, level the holes }
  chats: [], // [{ id, name, members, readId, unread, last }]
  chatMsgs: {}, // chat id -> { list: [messages, oldest first], more }
  chatViewing: null, // the chat open on screen (set by chat.js)
  games: new Map(), // game id -> game (open ones, and recent results), with `pending` for a move still sending
  config: {},
  conn: 'offline', // online | offline | connecting
  outbox: JSON.parse(localStorage.getItem(LS.outbox) || '[]'),
};

// ---------- persistence ----------
function persist() {
  try {
    localStorage.setItem(LS.state, JSON.stringify({
      me: state.me, trip: state.trip, users: [...state.users, ...(state.formerUsers || [])], places: [...state.places.values()], subgroups: state.subgroups,
      expenses: [...state.expenses.values()], locations: state.locations, activity: state.activity.slice(0, 30), config: state.config,
      notifications: state.notifications.slice(0, 60), unread: state.unread, reactions: state.reactions.slice(0, 60), customEmojis: state.customEmojis, photos: state.photos, stays: state.stays, legs: state.legs, meetups: state.meetups, solo: state.solo,
      games: [...state.games.values()].slice(0, 40),
      chats: state.chats, chatMsgs: Object.fromEntries(Object.entries(state.chatMsgs).map(([k, b]) => [k, { list: b.list.filter((x) => x.id).slice(-40), more: true }])),
    }));
  } catch { /* quota: ignore */ }
}
const persistSoon = (() => { let t; return () => { clearTimeout(t); t = setTimeout(persist, 400); }; })();
function saveOutbox() { localStorage.setItem(LS.outbox, JSON.stringify(state.outbox)); }

export function loadCached() {
  try {
    const c = JSON.parse(localStorage.getItem(LS.state) || 'null');
    if (!c || !c.me) return false;
    setUsers(c.users);
    Object.assign(state, { me: c.me, trip: c.trip, subgroups: c.subgroups || [], locations: onlyValid(c.locations), activity: c.activity || [], config: c.config || {},
      notifications: c.notifications || [], unread: c.unread || 0, reactions: c.reactions || [], customEmojis: c.customEmojis || [], photos: c.photos || { list: [], bytes: 0, limit: 0 }, stays: c.stays || [], legs: c.legs || [], meetups: (c.meetups || []).filter((x) => x.at > Date.now() - 3600e3),
      chats: c.chats || [], chatMsgs: c.chatMsgs || {}, solo: c.solo || {} });
    state.games = new Map((c.games || []).map((g) => [g.id, g]));
    state.places = new Map((c.places || []).map((p) => [p.id, p]));
    state.expenses = new Map((c.expenses || []).map((e) => [e.id, e]));
    for (const o of state.outbox) applyLocal(o.op, o.data);
    return true;
  } catch { return false; }
}

export function markSignedIn() {
  state.signedIn = true;
  localStorage.setItem(LS.signedIn, '1');
}
export function signOutLocal() {
  state.signedIn = false;
  for (const k of Object.values(LS)) localStorage.removeItem(k);
  state.outbox = [];
  state.me = null;
  ws?.close();
  caches?.delete('tabi-receipts').catch(() => {});
}

// ---------- REST ----------
export async function api(path, { method = 'GET', body, raw, headers = {} } = {}) {
  const legacy = localStorage.getItem(LS.legacyToken); // older builds kept a bearer token; the server swaps it for a cookie
  const isJson = body && !(body instanceof Blob) && !(body instanceof ArrayBuffer);
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { ...(isJson ? { 'Content-Type': 'application/json' } : {}), ...(legacy ? { Authorization: `Bearer ${legacy}` } : {}), ...headers },
    body: isJson ? JSON.stringify(body) : body,
  });
  if (legacy && res.ok) localStorage.removeItem(LS.legacyToken);
  if (raw) {
    if (!res.ok) { let m; try { m = (await res.json()).error; } catch { /* */ } throw new Error(m || `Request failed (${res.status})`); }
    return res;
  }
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    if (res.status === 401 && state.signedIn && !/\/api\/(login|password)/.test(path)) emit('unauthorized');
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

// ---------- WebSocket ----------
let ws = null;
let retry = 0;
let retryTimer = null;
const pendingAcks = new Map();

export function connect() {
  if (!state.signedIn) return;
  clearTimeout(retryTimer);
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  setConn('connecting');
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const build = document.querySelector('meta[name=tabi-build]')?.content || '';
  const sock = new WebSocket(`${proto}://${location.host}/ws${/^\d/.test(build) ? `?build=${encodeURIComponent(build)}` : ''}`);
  ws = sock;
  let opened = false;
  sock.onopen = () => { opened = true; retry = 0; if (document.hidden) sock.send('{"t":"vis","v":false}'); };
  sock.onmessage = (e) => handle(JSON.parse(e.data));
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    setConn('offline');
    // A refused socket might mean the session ended: ask over HTTP (401 signs us out).
    if (!opened && navigator.onLine) api('/api/status').then((s) => { if (s && s.signedIn === false) emit('unauthorized'); }).catch(() => {});
    if (!state.signedIn) return;
    retry = Math.min(retry + 1, 6);
    retryTimer = setTimeout(connect, 600 * 2 ** retry);
  };
}
export function reconnectNow() { retry = 0; connect(); }
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.signedIn && !ws) reconnectNow(); });
addEventListener('online', () => state.signedIn && reconnectNow());

function setConn(c) { state.conn = c; emit('conn', c); }

function handle(m) {
  switch (m.t) {
    case 'state':
      state.me = m.me; state.trip = m.trip; setUsers(m.users); state.locations = onlyValid(m.locations);
      state.online = m.online; state.activity = m.activity; state.config = m.config || {};
      state.subgroups = m.subgroups || [];
      state.notifications = m.notifications || []; state.unread = m.unread || 0;
      state.reactions = m.reactions || [];
      state.customEmojis = m.customEmojis || [];
      state.photos = m.photos || { list: [], bytes: 0, limit: 0 };
      state.stays = m.stays || [];
      state.legs = m.legs || [];
      state.meetups = m.meetups || [];
      state.solo = m.solo || {};
      state.chats = m.chats || [];
      state.games = new Map((m.games || []).map((g) => [g.id, g]));
      state.expenseReset = m.expenseReset || null;
      state.ready = m.ready || null; // admins: everyone's Ready for Japan check
      state.places = new Map(m.places.map((p) => [p.id, p]));
      state.expenses = new Map((m.expenses || []).map((e) => [e.id, e]));
      for (const o of state.outbox) applyLocal(o.op, o.data); // keep unsent edits visible
      setConn('online');
      flushOutbox();
      persistSoon();
      ['state', 'places', 'users', 'locations', 'subgroups', 'expenses', 'notifs', 'photos', 'stays', 'legs', 'meetups', 'chats', 'chat', 'games'].forEach((e) => emit(e));
      break;
    case 'ack': {
      const idx = state.outbox.findIndex((o) => o.id === m.id);
      if (idx >= 0) {
        const [o] = state.outbox.splice(idx, 1); saveOutbox(); emit('outbox');
        if (o.op === 'chat.send' && !m.ok) chatFailed(o.data);
      }
      if (m.m?.chat && m.ok) chatIncoming(m.m);
      if (m.g?.id) gameIncoming(m.g); // a game op's reply carries the game as stored, also when it refused the move
      const cb = pendingAcks.get(m.id);
      if (cb) { pendingAcks.delete(m.id); cb(m); }
      if (!m.ok && m.error) emit('error', m.error);
      break;
    }
    case 'place': state.places.set(m.place.id, m.place); emit('places', { changed: [m.place.id] }); persistSoon(); break;
    case 'places': for (const p of m.places) state.places.set(p.id, p); emit('places', { changed: m.places.map((p) => p.id) }); persistSoon(); break;
    case 'place.del': state.places.delete(m.id); emit('places', { removed: [m.id] }); persistSoon(); break;
    case 'subgroups': state.subgroups = m.subgroups; emit('subgroups'); emit('places'); persistSoon(); break;
    case 'expense': state.expenses.set(m.expense.id, m.expense); emit('expenses'); persistSoon(); break;
    case 'expense.del': if (state.expenses.delete(m.id)) { emit('expenses'); persistSoon(); } break;
    case 'loc':
      if (validLoc(m.loc)) state.locations[m.userId] = m.loc; else delete state.locations[m.userId];
      emit('locations'); persistSoon(); break;
    case 'presence': state.online = m.online; emit('users'); break;
    case 'users': {
      setUsers(m.users);
      const mine = m.users.find((u) => u.id === state.me?.id);
      if (mine) state.me = { ...state.me, ...mine };
      emit('users'); persistSoon(); break;
    }
    case 'trip': state.trip = m.trip; emit('trip'); emit('places'); persistSoon(); break;
    case 'activity': state.activity.unshift(m.item); state.activity.length = Math.min(state.activity.length, 100); emit('activity'); break;
    case 'notif': {
      const i = state.notifications.findIndex((n) => n.id === m.item.id);
      if (i >= 0) state.notifications.splice(i, 1);
      state.notifications.unshift(m.item);
      state.notifications.length = Math.min(state.notifications.length, 100);
      state.unread = m.unread;
      emit('notifs', { fresh: m.item }); persistSoon(); break;
    }
    case 'notif.unread': state.unread = m.unread; emit('notifs'); persistSoon(); break;
    case 'reaction': {
      if (state.reactions.some((r) => r.id === m.r.id)) break;
      state.reactions.unshift(m.r);
      state.reactions.length = Math.min(state.reactions.length, 60);
      emit('reaction', { r: m.r, all: !!m.all }); persistSoon(); break;
    }
    case 'app': state.config.androidApp = m.app || null; emit('app'); persistSoon(); break;
    case 'chats': state.chats = m.chats || []; emit('chats'); persistSoon(); break;
    case 'chat': chatIncoming(m.m); break;
    case 'chat.update': chatUpdated(m.m); break;
    case 'game': gameIncoming(m.g); break;
    case 'gameaim': emit('gameaim', m); break; // the other player's aim, live (not kept)
    case 'solo': state.solo = { ...state.solo, [m.game]: m.board || [] }; emit('solo', { game: m.game }); persistSoon(); break;
    case 'stays': state.stays = m.stays || []; emit('stays'); persistSoon(); break;
    case 'legs': state.legs = m.legs || []; emit('legs'); persistSoon(); break;
    case 'meetups': state.meetups = m.list || []; emit('meetups'); persistSoon(); break;
    case 'photos': state.photos = { list: m.list || [], bytes: m.bytes || 0, limit: m.limit || 0 }; emit('photos'); persistSoon(); break;
    case 'emojis': state.customEmojis = m.list || []; emit('emojis'); persistSoon(); break;
    case 'notif.gone': {
      const gone = new Set(m.ids || []);
      state.notifications = state.notifications.filter((n) => !gone.has(n.id));
      emit('notifs'); persistSoon(); break;
    }
    case 'notif.reset': state.notifications = m.notifications || []; state.unread = m.unread || 0; emit('notifs', { reset: true }); persistSoon(); break;
    case 'me.recovery': if (state.me) state.me.recovery = m.recovery; emit('me-recovery'); persistSoon(); break;
    case 'owntracks.status': if (state.me) state.me.owntracks = m.status; emit('owntracks'); persistSoon(); break;
    case 'me.ready': if (state.me) state.me.ready = m.ready; emit('me-ready'); persistSoon(); break;
    case 'ready': state.ready = m.list || null; emit('ready'); break;
    case 'expense.resetInfo': state.expenseReset = m.info; emit('expense-reset'); break;
    case 'notif.prefs': if (state.me) state.me.notifyPrefs = m.prefs; emit('notif-prefs'); persistSoon(); break;
    case 'kicked': emit('unauthorized'); break;
  }
}

function flushOutbox() {
  if (!ws || ws.readyState !== 1) return;
  for (const o of state.outbox) ws.send(JSON.stringify({ t: 'op', id: o.id, op: o.op, data: o.data }));
}

// Ops that change shared data go through the outbox so they survive being offline.
const QUEUED = new Set(['place.add', 'place.bulk', 'place.update', 'place.delete', 'place.vote', 'place.reorder',
  'expense.save', 'expense.delete', 'group.save', 'group.member', 'group.delete', 'chat.send', 'game.move', 'solo.score', 'poll.vote']);

export function op(name, data = {}) {
  const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
  applyLocal(name, data);
  return new Promise((resolve) => {
    if (QUEUED.has(name)) {
      state.outbox.push({ id, op: name, data });
      saveOutbox();
      emit('outbox');
      pendingAcks.set(id, resolve);
      if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'op', id, op: name, data }));
      else resolve({ ok: true, queued: true });
    } else if (ws?.readyState === 1) {
      pendingAcks.set(id, resolve);
      ws.send(JSON.stringify({ t: 'op', id, op: name, data }));
    } else {
      resolve({ ok: false, error: 'You are offline. Try again when you are connected.' });
    }
  });
}
// Fire-and-forget (location pings) — not queued, no optimistic state.
export function send(name, data) {
  if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'op', op: name, data }));
}
// A plain message to the server (not an op), e.g. which chat is on screen.
export function wsSend(obj) {
  if (ws?.readyState === 1) ws.send(JSON.stringify(obj));
}

// ---------- games ----------
// The server's game replaces ours. A move of mine still in the outbox stays on the board as "sending",
// as long as it's still the next move; if the game moved on, the server will refuse it and say why.
function gameIncoming(g) {
  const queued = state.outbox.find((o) => o.op === 'game.move' && o.data.id === g.id && (o.data.seq === g.moves.length || o.data.move?.f)); // Battleship's ships (f) can land after the other player's
  state.games.set(g.id, queued && g.status === 'active' ? { ...g, pending: { m: queued.data.move, by: state.me?.id, clientId: queued.data.clientId } } : g);
  emit('games', { id: g.id });
  persistSoon();
}

// ---------- chat messages ----------
// Kept per chat, oldest first. A message you send shows straight away as "pending" (also offline:
// it waits in the outbox) and is swapped for the real one when the server has it.
export const chatBox = (chat) => (state.chatMsgs[chat] ||= { list: [], more: true });
const chatOrder = (a, b) => (a.id && b.id ? a.id - b.id : a.id ? -1 : b.id ? 1 : a.at - b.at);
function chatIncoming(msg) {
  if (!msg?.chat) return;
  const box = chatBox(msg.chat);
  const mine = msg.by === state.me?.id;
  const known = box.list.findIndex((x) => x.id === msg.id);
  const pend = mine && msg.clientId ? box.list.findIndex((x) => !x.id && x.clientId === msg.clientId) : -1;
  if (known >= 0) box.list[known] = msg;
  else if (pend >= 0) box.list[pend] = msg;
  else box.list.push(msg);
  if (pend >= 0 && known >= 0) box.list.splice(pend, 1);
  box.list.sort(chatOrder);
  const c = state.chats.find((x) => x.id === msg.chat);
  if (c && known < 0) {
    if (!c.last || msg.id >= c.last.id) c.last = msg;
    const looking = state.chatViewing === msg.chat && !document.hidden;
    if (mine) { c.unread = 0; c.readId = Math.max(c.readId || 0, msg.id); } else if (!looking && msg.id > (c.readId || 0) && msg.kind !== 'deleted') c.unread = (c.unread || 0) + 1;
  }
  emit('chat', { m: msg, fresh: known < 0 && pend < 0 }); emit('chats'); persistSoon();
}
function chatUpdated(msg) {
  const box = state.chatMsgs[msg.chat];
  const i = box ? box.list.findIndex((x) => x.id === msg.id) : -1;
  if (i >= 0) box.list[i] = msg;
  const c = state.chats.find((x) => x.id === msg.chat);
  if (c?.last?.id === msg.id) c.last = msg;
  emit('chat', { m: msg }); emit('chats'); persistSoon();
}
function chatFailed(d) {
  const p = state.chatMsgs[d.chat]?.list.find((x) => !x.id && x.clientId === d.clientId);
  if (p) { p.failed = true; emit('chat', {}); }
}
// Messages fetched from the server (history): merged into what we have.
export function chatMerge(chat, messages, { more, older } = {}) {
  const box = chatBox(chat);
  const have = new Map(box.list.filter((x) => x.id).map((x) => [x.id, x]));
  // A gap between what we had cached and the newest page: drop the cache, it would show out of order
  if (!older && more && messages.length && box.list.some((x) => x.id) && Math.max(...have.keys()) < messages[0].id) {
    box.list = box.list.filter((x) => !x.id);
    have.clear();
  }
  for (const m of messages) have.set(m.id, m);
  box.list = [...have.values(), ...box.list.filter((x) => !x.id)].sort(chatOrder);
  if (older || !box.loaded) box.more = !!more;
  box.loaded = true;
  persistSoon();
}

function applyLocal(name, d) {
  const meId = state.me?.id;
  const now = Date.now();
  let evt = 'places';
  switch (name) {
    case 'place.add': {
      const p = d.place;
      if (p && !state.places.has(p.id)) state.places.set(p.id, { status: 'suggested', votes: {}, sort: now, createdBy: meId, createdAt: now, ...p });
      break;
    }
    case 'place.bulk':
      for (const p of d.places || []) if (!state.places.has(p.id)) state.places.set(p.id, { status: 'suggested', votes: {}, sort: now, createdBy: meId, createdAt: now, ...p });
      break;
    case 'place.update': {
      const p = state.places.get(d.id);
      if (p) state.places.set(d.id, { ...p, ...d.patch, updatedAt: now, updatedBy: meId });
      break;
    }
    case 'place.delete': {
      const p = state.places.get(d.id);
      if (!p) break;
      if (state.me?.isAdmin) state.places.set(d.id, { ...p, removedAt: now, removedBy: meId });
      else state.places.delete(d.id);
      break;
    }
    case 'place.vote': {
      const p = state.places.get(d.id);
      if (!p) break;
      const votes = { ...p.votes };
      if (d.value == null) delete votes[meId]; else votes[meId] = d.value;
      let status = p.status;
      if (d.value === 'veto' && state.trip.vetoRule === 'single') status = 'vetoed';
      state.places.set(d.id, { ...p, votes, status });
      break;
    }
    case 'place.reorder':
      (d.ids || []).forEach((id, i) => { const p = state.places.get(id); if (p) state.places.set(id, { ...p, sort: i + 1 }); });
      break;
    case 'expense.save': {
      const e = d.expense;
      const prev = state.expenses.get(e.id);
      state.expenses.set(e.id, { createdBy: meId, createdAt: now, ...prev, ...e, attachments: (e.attachmentIds || []).map((id) => prev?.attachments?.find((a) => a.id === id) || { id }), updatedAt: now });
      evt = 'expenses';
      break;
    }
    case 'expense.delete': state.expenses.delete(d.id); evt = 'expenses'; break;
    case 'group.save': {
      const g = d.group;
      const i = state.subgroups.findIndex((x) => x.id === g.id);
      const next = { createdBy: meId, ...(i >= 0 ? state.subgroups[i] : {}), ...g, endDay: g.endDay || g.startDay || null };
      if (i >= 0) state.subgroups[i] = next; else state.subgroups.push(next);
      evt = 'subgroups';
      break;
    }
    case 'group.member': {
      const g = state.subgroups.find((x) => x.id === d.id);
      if (g) g.memberIds = d.on ? [...new Set([...g.memberIds, +d.userId])] : g.memberIds.filter((u) => u !== +d.userId);
      evt = 'subgroups';
      break;
    }
    case 'group.delete':
      state.subgroups = state.subgroups.filter((g) => g.id !== d.id);
      for (const p of state.places.values()) if (p.groupId === d.id) p.groupId = null;
      evt = 'subgroups';
      break;
    case 'chat.send': {
      const box = chatBox(d.chat);
      if (box.list.some((x) => x.clientId === d.clientId)) return;
      box.list.push({ id: 0, clientId: d.clientId, chat: d.chat, by: meId, kind: d.gif ? 'gif' : 'text', text: d.gif ? d.gif.title || '' : String(d.text || '').trim(),
        replyTo: d.replyTo || null, at: now, mentions: [], reactions: {}, media: d.gif ? { url: d.gif.url, mp4: d.gif.mp4, w: d.gif.w, h: d.gif.h } : null, pending: true });
      emit('chat', { local: true });
      persistSoon();
      return;
    }
    case 'poll.vote': { // my vote shows straight away; the server's card replaces it
      for (const box of Object.values(state.chatMsgs)) {
        const i = box.list.findIndex((x) => x.poll?.id === d.id);
        if (i < 0) continue;
        const m = box.list[i];
        box.list[i] = { ...m, poll: { ...m.poll, options: m.poll.options.map((o) => ({ ...o, votes: o.votes.filter((x) => x !== meId).concat(d.options.includes(o.id) ? [meId] : []) })) } };
        emit('chat', {});
      }
      persistSoon();
      return;
    }
    case 'game.move': { // my move shows straight away, marked as sending
      const g = state.games.get(d.id);
      if (!g || g.status !== 'active' || (g.moves.length !== d.seq && !d.move?.f)) return;
      state.games.set(g.id, { ...g, pending: { m: d.move, by: meId, clientId: d.clientId } });
      emit('games', { id: g.id, local: true });
      persistSoon();
      return;
    }
    case 'solo.score': { // my best shows on the leaderboard straight away, even offline
      if (!Number.isInteger(d.score)) return;
      const low = d.game === 'golf'; // mini golf: strokes against par, lower is better (2.1.0)
      const list = (state.solo[d.game] || []).slice();
      const i = list.findIndex((r) => r.userId === meId);
      if (i < 0) list.push({ userId: meId, best: d.score, level: d.level, at: now, plays: 1 });
      else list[i] = { ...list[i], plays: (list[i].plays || 0) + 1, ...((low ? d.score < list[i].best : d.score > list[i].best) ? { best: d.score, level: d.level, at: now } : {}) };
      list.sort((a, b) => (low ? a.best - b.best : b.best - a.best) || a.at - b.at);
      state.solo = { ...state.solo, [d.game]: list };
      emit('solo', { game: d.game, local: true });
      persistSoon();
      return;
    }
    default: return;
  }
  emit(evt);
  if (evt === 'subgroups') emit('places');
  persistSoon();
}

// ---------- derived data ----------
// state.users: people on the trip. state.formerUsers: people who were removed or left. They can't sign in,
// but their expenses still count, so money screens and names in old activity still need them.
export function setUsers(all) {
  state.users = (all || []).filter((u) => !u.removed);
  state.formerUsers = (all || []).filter((u) => u.removed);
}
export const userById = (id) => state.users.find((u) => u.id === +id) || state.formerUsers?.find((u) => u.id === +id);
export const isFormer = (id) => !!state.formerUsers?.some((u) => u.id === +id);
export const groupById = (id) => state.subgroups.find((g) => g.id === id);
export const today = () => todayIn(state.trip.timezone || 'Asia/Tokyo');
export const livePlaces = () => [...state.places.values()].filter((p) => !p.removedAt);

export function effectiveStatus(p, t = today()) {
  if (p.removedAt) return 'removed';
  if (p.status === 'confirmed' && p.day && p.day < t) return 'missed';
  return p.status;
}

export function tripDays() {
  const set = new Set();
  const { start, end } = state.trip;
  if (start && end && daysBetween(start, end) <= 90) {
    for (let d = start; d <= end; d = addDays(d, 1)) set.add(d);
  }
  for (const p of livePlaces()) if (p.day) set.add(p.day);
  return [...set].sort();
}

// Plan order is the manual order. Setting a time slots a stop in among the other timed stops (see place.js).
export function byPlan(a, b) {
  return (a.sort ?? 0) - (b.sort ?? 0) || String(a.time || '').localeCompare(String(b.time || ''));
}

// Subgroups active on a day (no dates = the whole trip).
export function groupsOn(day) {
  return state.subgroups.filter((g) => !day || ((!g.startDay || g.startDay <= day) && (!g.endDay || g.endDay >= day)));
}
export function myGroupOn(day) {
  return groupsOn(day).find((g) => g.memberIds.includes(state.me?.id)) || null;
}

// Stops on the "line" for a day: confirmed + visited + skipped, in plan order.
// groupId: null = every stop; an id = that subgroup's stops plus stops for everyone.
export function dayStops(day, groupId = null) {
  const t = today();
  return livePlaces()
    .filter((p) => p.day === day && ['confirmed', 'visited', 'skipped'].includes(p.status) && (!groupId || !p.groupId || p.groupId === groupId))
    .sort(byPlan)
    .map((p) => ({ place: p, state: p.status === 'visited' ? 'visited' : p.status === 'skipped' ? 'skipped' : (day < t ? 'missed' : 'todo') }));
}

// A person's own plan: stops for everyone, plus stops for subgroups they belong to.
export function personSees(place, userId) {
  if (!place.groupId) return true;
  const g = groupById(place.groupId);
  return !g || g.memberIds.includes(+userId);
}
export function personDayStops(day, userId) {
  return dayStops(day).filter((s) => personSees(s.place, userId));
}

export function defaultDay() {
  const days = tripDays();
  if (!days.length) return null;
  const t = today();
  if (days.includes(t)) return t;
  return days.find((d) => d > t) || days[days.length - 1];
}

export function voteCounts(p) {
  const c = { up: 0, down: 0, veto: 0 };
  for (const v of Object.values(p.votes || {})) if (c[v] != null) c[v]++;
  return c;
}

// Tell the server whether the app is on screen: when it isn't, notifications also go out as pushes.
document.addEventListener('visibilitychange', () => { if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'vis', v: !document.hidden })); });
