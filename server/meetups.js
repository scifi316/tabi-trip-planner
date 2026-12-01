// Meet-up pin (TA-38): one place and time for the group (or a subgroup) to regroup, with everyone's
// answer (on my way, running late, can't make it, here). The server keeps the answers, marks people
// as here from their live location, sends the 15-minute reminder, and ends the meet-up on its own.

export const MEET_STATES = ['coming', 'late', 'cant', 'here'];
export const ARRIVE_M = 50;          // "here" when within about this many metres
export const AUTO_FROM_MIN = 30;     // live locations only count as arriving from this long before the time
export const REMIND_MIN = 15;        // the reminder, this long before
export const END_AFTER_MIN = 60;     // the pin clears this long after its time
export const FRESH_MS = 10 * 60e3;   // a live location older than this doesn't mark anyone as here
export const LATE_MAX_MIN = 180;
const MIN = 60e3;

export function distanceM(a, b) {
  if (![a?.lat, a?.lng, b?.lat, b?.lng].every(Number.isFinite)) return null;
  const R = 6371e3, r = Math.PI / 180;
  const x = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
// Close enough to count as arrived: within 50 m, giving a little benefit of the doubt for a rough fix
export function arrived(loc, spot) {
  const d = distanceM(loc, spot);
  if (d == null) return false;
  const slack = Math.min(Math.max(+loc.acc || 0, 0), ARRIVE_M);
  return d - slack <= ARRIVE_M;
}
// 18:00 in the trip's time zone (the app shows 24-hour times)
export function clockIn(ms, tz = 'Asia/Tokyo') {
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(ms)).replace(/^0(\d)/, '$1');
  } catch { return new Date(ms).toISOString().slice(11, 16); }
}

export function createMeetups({
  db, now = Date.now, tz = () => 'Asia/Tokyo', activeUsers, membersOf, groupName, sendToUsers, notifier, viewersOf = () => new Set(),
  locations = () => ({}), chat, nameOf = () => 'Someone', log = () => {},
}) {
  const fail = (msg) => { throw Object.assign(new Error(msg), { expose: true }); };
  const get = (id) => db.prepare('SELECT * FROM meetups WHERE id = ?').get(String(id || ''));
  const isActive = (m) => m && !m.cancelled_at && !m.ended_at;
  const activeIds = () => new Set(activeUsers().map((u) => u.id));
  // Who a meet-up is for: everyone on the trip, or the people in its subgroup
  function audience(m) {
    const active = activeIds();
    if (!m.group_id) return [...active];
    if (!groupName(m.group_id)) return [];
    return membersOf(m.group_id).filter((id) => active.has(id));
  }
  const chatOf = (m) => (m.group_id ? `g:${m.group_id}` : 'trip');
  const answersOf = (id) => db.prepare('SELECT * FROM meetup_answers WHERE meetup_id = ?').all(id);
  const statusOf = (m) => (m.cancelled_at ? (m.end_reason === 'replaced' ? 'replaced' : 'cancelled') : m.ended_at ? 'ended' : 'active');

  function out(m) {
    const answers = {};
    for (const a of answersOf(m.id)) answers[a.user_id] = { state: a.state, lateUntil: a.late_until || null, at: a.updated_at, auto: !!a.auto };
    return {
      id: m.id, name: m.name, lat: m.lat, lng: m.lng, at: m.at, groupId: m.group_id || null, by: m.created_by, createdAt: m.created_at,
      updatedAt: m.updated_at || m.created_at, people: audience(m), answers, chat: chatOf(m), messageId: m.chat_msg || null,
    };
  }
  // The meet-ups someone can see right now
  function listFor(userId) {
    return db.prepare('SELECT * FROM meetups WHERE cancelled_at IS NULL AND ended_at IS NULL ORDER BY at').all()
      .filter((m) => audience(m).includes(userId)).map(out);
  }
  // What a chat message about a meet-up shows, even after it's over
  function card(id) {
    const m = get(id);
    return m ? { id: m.id, name: m.name, lat: m.lat, lng: m.lng, at: m.at, groupId: m.group_id || null, status: statusOf(m) } : null;
  }
  // Everyone gets their own list (a subgroup's meet-up only goes to its members)
  function sendAll() { for (const u of activeUsers()) sendToUsers([u.id], { t: 'meetups', list: listFor(u.id) }); }
  const refreshCard = (m) => { if (m.chat_msg) chat.refresh(m.chat_msg); };

  // Notify people in the meet-up, but not whoever caused it, nobody with the banner on screen, and
  // (for reminders) nobody already there or not coming.
  function tell(m, text, { actorId = null, skip = [], merge } = {}) {
    const watching = viewersOf(m.id);
    const skipSet = new Set(skip);
    const ids = audience(m).filter((id) => id !== actorId && !watching.has(id) && !skipSet.has(id));
    if (!ids.length) return;
    notifier.notify(ids.map((id) => ({ userId: id, kinds: ['meetups'], text, ...(merge ? { merge } : {}) })), { actorId: merge ? null : actorId, ref: { type: 'meetup', id: m.id } });
  }
  const where = (m) => (m.group_id ? ` (${groupName(m.group_id) || 'subgroup'})` : '');

  function setAnswer(meetupId, userId, state, { lateUntil = null, auto = false } = {}) {
    db.prepare(`INSERT INTO meetup_answers(meetup_id, user_id, state, late_until, auto, updated_at) VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(meetup_id, user_id) DO UPDATE SET state = excluded.state, late_until = excluded.late_until, auto = excluded.auto, updated_at = excluded.updated_at`)
      .run(meetupId, userId, state, lateUntil, auto ? 1 : 0, now());
  }

  function end(m, reason) {
    if (!isActive(m)) return;
    if (reason === 'cancelled' || reason === 'replaced') db.prepare('UPDATE meetups SET cancelled_at = ?, end_reason = ? WHERE id = ?').run(now(), reason, m.id);
    else db.prepare('UPDATE meetups SET ended_at = ?, end_reason = ? WHERE id = ?').run(now(), reason, m.id);
    refreshCard(m);
    log('meetup.end', { id: m.id, reason });
  }

  // ---- making and changing one ----
  // d: { id, name, lat, lng, at (ms), groupId, replace }
  function save(user, d) {
    const id = String(d.id || '');
    if (!/^[\w-]{6,64}$/.test(id)) fail('Bad meet-up id');
    const prev = get(id);
    if (prev && !isActive(prev)) fail('That meet-up is over. Make a new one.');
    if (prev && prev.created_by !== user.id && !user.is_admin) fail('Only whoever made the meet-up, or a trip admin, can change it.');
    const name = String(d.name ?? prev?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Meet-up spot';
    const lat = d.lat == null || d.lat === '' ? NaN : +d.lat, lng = d.lng == null || d.lng === '' ? NaN : +d.lng;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) fail('Pick where to meet on the map first.');
    const at = Math.round(+d.at);
    if (!Number.isFinite(at)) fail('Pick a time to meet.');
    if (at < now() - 5 * MIN) fail('That time has already passed. Pick a later one.');
    if (at > now() + 7 * 24 * 60 * MIN) fail('Meet-ups are for the next few days. Pick an earlier time.');

    if (prev) {
      const moved = prev.lat !== lat || prev.lng !== lng, retimed = prev.at !== at, renamed = prev.name !== name;
      if (!moved && !retimed && !renamed) return { ok: true, meetup: out(prev) };
      // A new time gets its own reminder; a new place means nobody has arrived there yet
      const remindedAt = retimed && at - REMIND_MIN * MIN > now() ? null : prev.reminded_at;
      db.prepare('UPDATE meetups SET name = ?, lat = ?, lng = ?, at = ?, reminded_at = ?, updated_at = ? WHERE id = ?').run(name, lat, lng, at, remindedAt, now(), id);
      if (moved) db.prepare("UPDATE meetup_answers SET state = 'coming', auto = 0, updated_at = ? WHERE meetup_id = ? AND state = 'here'").run(now(), id);
      const m = get(id);
      refreshCard(m);
      sendAll();
      if (moved || retimed) {
        const t = clockIn(at, tz());
        tell(m, moved && retimed ? `${user.name} moved the meet-up to ${name} at ${t}` : moved ? `${user.name} moved the meet-up to ${name} (still ${t})` : `${user.name} changed the meet-up at ${name} to ${t}`, { actorId: user.id });
      }
      return { ok: true, meetup: out(m) };
    }

    const groupId = d.groupId ? String(d.groupId) : null;
    if (groupId) {
      if (!groupName(groupId)) fail('That subgroup is gone. Pick another, or everyone.');
      if (!membersOf(groupId).includes(user.id) && !user.is_admin) fail('You can only make a meet-up for a subgroup you’re in.');
    }
    // One at a time for the same people: a new one replaces the old after they say so
    const old = db.prepare('SELECT * FROM meetups WHERE cancelled_at IS NULL AND ended_at IS NULL AND COALESCE(group_id, \'\') = ?').get(groupId || '');
    if (old && !d.replace) return { ok: false, replace: { id: old.id, name: old.name, at: old.at, by: old.created_by } };
    if (old) end(old, 'replaced');
    if (db.prepare('SELECT 1 FROM meetups WHERE id = ?').get(id)) fail('That meet-up is over. Make a new one.');
    // Under 15 minutes away: the "new meet-up" notice is the reminder
    const remindedAt = at - REMIND_MIN * MIN <= now() ? now() : null;
    db.prepare('INSERT INTO meetups(id, name, lat, lng, at, group_id, created_by, created_at, reminded_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, lat, lng, at, groupId, user.id, now(), remindedAt);
    setAnswer(id, user.id, 'coming');
    const t = clockIn(at, tz());
    const msgId = chat.postMeetup(user, groupId ? `g:${groupId}` : 'trip', id, `📍 Meet at ${name} at ${t}`);
    if (msgId) db.prepare('UPDATE meetups SET chat_msg = ? WHERE id = ?').run(msgId, id);
    const m = get(id);
    sendAll();
    tell(m, `${user.name}: meet at ${name} at ${t}${where(m)}`, { actorId: user.id });
    if (old) log('meetup.replace', { old: old.id, by: user.id });
    checkArrivals(m);
    return { ok: true, meetup: out(get(id)) };
  }

  function cancel(user, id) {
    const m = get(id);
    if (!m || !isActive(m)) fail('That meet-up is already over.');
    if (m.created_by !== user.id && !user.is_admin) fail('Only whoever made the meet-up, or a trip admin, can cancel it.');
    end(m, 'cancelled');
    sendAll();
    tell(m, `${user.name} cancelled the meet-up at ${m.name}`, { actorId: user.id });
    return { ok: true };
  }

  // ---- answers ----
  // d: { id, state: coming|late|cant|here, lateMin, lateUntil }
  function answer(user, d) {
    const m = get(d.id);
    if (!m || !isActive(m)) fail('That meet-up is over.');
    if (!audience(m).includes(user.id)) fail('That meet-up is for a subgroup you’re not in.');
    const state = MEET_STATES.includes(d.state) ? d.state : fail('Pick on my way, running late, can’t make it or here.');
    let lateUntil = null;
    if (state === 'late') {
      if (d.lateUntil != null && d.lateUntil !== '') {
        lateUntil = Math.round(+d.lateUntil);
        if (!Number.isFinite(lateUntil) || lateUntil <= Math.max(m.at, now()) - MIN) fail('Pick a time after the meet-up time.');
        if (lateUntil > m.at + LATE_MAX_MIN * MIN) fail('That’s more than 3 hours late. Maybe say you can’t make it?');
      } else {
        const mins = Math.round(+d.lateMin);
        if (!Number.isFinite(mins) || mins < 1 || mins > LATE_MAX_MIN) fail('Running late by how long? Pick +5, +10 or +15.');
        lateUntil = Math.max(m.at, now()) + mins * MIN;
      }
    }
    const before = db.prepare('SELECT state, late_until FROM meetup_answers WHERE meetup_id = ? AND user_id = ?').get(m.id, user.id);
    setAnswer(m.id, user.id, state, { lateUntil });
    sendAll();
    if (state === 'late' && (before?.state !== 'late' || before.late_until !== lateUntil)) {
      const t = clockIn(lateUntil, tz());
      tell(m, (k) => (k > 1 ? `${k} people are running late for ${m.name}` : `${user.name} is running late for ${m.name}, there by ${t}`), { actorId: user.id, merge: 'count' });
    }
    maybeEnd(m);
    return { ok: true };
  }

  // ---- on its own ----
  // Everyone there or not coming (and someone there): done
  function maybeEnd(m) {
    if (!isActive(m)) return false;
    const people = audience(m);
    if (!people.length) { end(m, 'empty'); sendAll(); return true; }
    const by = new Map(answersOf(m.id).map((a) => [a.user_id, a.state]));
    const states = people.map((id) => by.get(id));
    if (states.some((s) => s === 'here') && states.every((s) => s === 'here' || s === 'cant')) { end(m, 'arrived'); sendAll(); return true; }
    return false;
  }
  // Mark people as here from live locations, from half an hour before the time
  function checkArrivals(m, onlyUser = null) {
    if (!isActive(m) || now() < m.at - AUTO_FROM_MIN * MIN) return false;
    const locs = locations();
    const by = new Map(answersOf(m.id).map((a) => [a.user_id, a.state]));
    let changed = false;
    for (const id of audience(m)) {
      if (onlyUser != null && id !== onlyUser) continue;
      const s = by.get(id);
      if (s === 'here' || s === 'cant') continue;
      const loc = locs[id];
      if (!loc || now() - (+loc.ts || 0) > FRESH_MS || +loc.ts < m.at - AUTO_FROM_MIN * MIN) continue;
      if (arrived(loc, m)) { setAnswer(m.id, id, 'here', { auto: true }); changed = true; log('meetup.here', { id: m.id, user: nameOf(id) }); }
    }
    if (changed) { if (!maybeEnd(get(m.id))) sendAll(); }
    return changed;
  }
  const activeRows = () => db.prepare('SELECT * FROM meetups WHERE cancelled_at IS NULL AND ended_at IS NULL').all();
  // A live location arrived: did that person just reach a meet-up?
  function onLocation(userId) { for (const m of activeRows()) checkArrivals(m, userId); }

  function tick() {
    for (const row of activeRows()) {
      const m = get(row.id);
      if (now() >= m.at + END_AFTER_MIN * MIN) { end(m, 'time'); sendAll(); continue; }
      if (maybeEnd(m)) continue;
      if (checkArrivals(m) && !isActive(get(m.id))) continue;
      if (!m.reminded_at && now() >= m.at - REMIND_MIN * MIN && now() < m.at) {
        db.prepare('UPDATE meetups SET reminded_at = ? WHERE id = ?').run(now(), m.id);
        const skip = answersOf(m.id).filter((a) => a.state === 'here' || a.state === 'cant').map((a) => a.user_id);
        const mins = Math.max(1, Math.round((m.at - now()) / MIN));
        tell(m, `Meet-up at ${m.name} in ${mins} min (${clockIn(m.at, tz())})`, { skip });
        log('meetup.remind', { id: m.id });
      }
    }
  }

  // A subgroup changed or someone left: whoever can see what may have changed
  function audienceChanged() { for (const m of activeRows()) maybeEnd(m); sendAll(); }

  return { listFor, card, save, cancel, answer, tick, onLocation, audienceChanged, sendAll, get, audience };
}
