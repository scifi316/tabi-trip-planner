// Polls in a chat (2.10): "Where should we eat tonight?" with a deadline. Everyone in the chat can vote and
// add options until it closes; the card in the chat (kind 'poll') shows the votes live, then the result.
export const MAX_OPTIONS = 10;
export const REMIND_MS = 15 * 60e3;      // people who haven't voted hear about it this long before it closes
const LONGEST_MS = 14 * 864e5;
const RATE = 12;                         // new polls an hour per person
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export function createPolls({ db, now = Date.now, chat, notifier, viewersOf, nameOf, placeName }) {
  const fail = (msg) => { throw Object.assign(new Error(msg), { expose: true }); };
  const get = (id) => db.prepare('SELECT * FROM polls WHERE id = ?').get(+id || 0);
  const optionsOf = (id) => db.prepare('SELECT * FROM poll_options WHERE poll_id = ? ORDER BY id').all(id);
  const live = (p) => !p.closed_at && !!db.prepare('SELECT 1 FROM chat_messages WHERE id = ? AND deleted_at IS NULL').get(p.message_id);

  // The card everyone in the chat sees. While it's open, people who have left the chat don't count.
  function card(id) {
    const p = get(id);
    if (!p) return null;
    const here = p.closed_at ? null : new Set(chat.members(p.chat));
    const votes = db.prepare('SELECT option_id, user_id FROM poll_votes WHERE poll_id = ? ORDER BY at, user_id').all(p.id).filter((v) => !here || here.has(v.user_id));
    return {
      id: p.id, question: p.question, multi: !!p.multi, by: p.created_by, closesAt: p.closes_at || null, closedAt: p.closed_at || null,
      options: optionsOf(p.id).map((o) => ({ id: o.id, text: o.text, placeId: o.place_id || null, votes: votes.filter((v) => v.option_id === o.id).map((v) => v.user_id) })),
    };
  }
  // The options with the most votes: one, several (a tie), or none if nobody voted
  function winners(c) {
    const top = Math.max(0, ...c.options.map((o) => o.votes.length));
    return top ? c.options.filter((o) => o.votes.length === top) : [];
  }

  function addOption(poll, user, o) {
    const placeId = o?.placeId ? String(o.placeId) : null, place = placeId && placeName(placeId);
    const text = place ? clean(place, 80) : clean(o?.text, 80);
    if (!text) fail('An option needs some words.');
    const have = optionsOf(poll);
    if (have.length >= MAX_OPTIONS) fail(`A poll can have up to ${MAX_OPTIONS} options.`);
    if (have.some((x) => x.text.toLowerCase() === text.toLowerCase())) fail(`“${text}” is already in the poll.`);
    return Number(db.prepare('INSERT INTO poll_options(poll_id, text, place_id, added_by) VALUES(?, ?, ?, ?)').run(poll, text, place ? placeId : null, user.id).lastInsertRowid);
  }
  const tell = (p, ids, text, actorId = null) => {
    const watching = viewersOf(p.chat), to = ids.filter((id) => id !== actorId && !watching.has(id));
    if (to.length) notifier.notify(to.map((userId) => ({ userId, kinds: ['polls'], text })), { actorId, ref: { type: 'chat', id: p.chat } });
  };

  function create(user, d = {}) {
    const chatId = String(d.chat || '');
    if (!chat.canSee(user.id, chatId)) fail('You’re not in that chat.');
    const clientId = d.clientId ? String(d.clientId).slice(0, 64) : null;
    const dup = clientId && db.prepare('SELECT id FROM polls WHERE created_by = ? AND client_id = ?').get(user.id, clientId);
    if (dup) return { ok: true, poll: dup.id }; // not `id`: that's the reply's own
    const question = clean(d.question, 140);
    if (!question) fail('What do you want to ask?');
    const list = (Array.isArray(d.options) ? d.options : []).filter((o) => clean(o?.text, 80) || o?.placeId);
    if (list.length < 2) fail('Give people at least two options.');
    if (list.length > MAX_OPTIONS) fail(`A poll can have up to ${MAX_OPTIONS} options.`);
    const closes = d.closesAt ? Math.round(+d.closesAt) : null;
    if (closes !== null && !(closes > now() + 60e3 - 5e3)) fail('Pick a deadline that’s still to come.');
    if (closes !== null && closes > now() + LONGEST_MS) fail('Pick a deadline in the next two weeks.');
    if (db.prepare('SELECT COUNT(*) n FROM polls WHERE created_by = ? AND created_at > ?').get(user.id, now() - 3600e3).n >= RATE) fail('That’s a lot of polls. Wait a while before starting another.');
    db.exec('BEGIN');
    let id;
    try {
      id = Number(db.prepare('INSERT INTO polls(chat, question, multi, closes_at, created_by, created_at, client_id, reminded_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
        .run(chatId, question, d.multi ? 1 : 0, closes, user.id, now(), clientId, closes !== null && closes - now() < 2 * REMIND_MS ? now() : null).lastInsertRowid); // a short poll is its own reminder
      for (const o of list) addOption(id, user, o);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const msg = chat.postPoll(user, chatId, id, `📊 ${question}`);
    db.prepare('UPDATE polls SET message_id = ? WHERE id = ?').run(msg, id);
    tell(get(id), chat.members(chatId), `${user.name} asks: ${question}`, user.id);
    return { ok: true, poll: id };
  }

  function open(user, id) {
    const p = get(id);
    if (!p || !chat.canSee(user.id, p.chat)) fail('That poll is gone.');
    if (p.closes_at && p.closes_at <= now()) close(p); // the deadline passed since the last check
    if (!live(get(p.id))) fail('That poll has closed.');
    return p;
  }
  // `options`: everything I'm voting for now (so the same vote sent twice changes nothing)
  function vote(user, d = {}) {
    const p = open(user, d.id);
    const all = new Set(optionsOf(p.id).map((o) => o.id)), want = [...new Set((Array.isArray(d.options) ? d.options : []).map(Number))];
    if (want.some((o) => !all.has(o))) fail('That option isn’t in the poll.');
    if (!p.multi && want.length > 1) fail('Pick just one.');
    db.prepare('DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?').run(p.id, user.id);
    for (const o of want) db.prepare('INSERT INTO poll_votes(poll_id, option_id, user_id, at) VALUES(?, ?, ?, ?)').run(p.id, o, user.id, now());
    chat.refresh(p.message_id);
    return { ok: true };
  }
  function add(user, d = {}) {
    const p = open(user, d.id);
    const option = addOption(p.id, user, d);
    chat.refresh(p.message_id);
    return { ok: true, option };
  }
  function end(user, id) {
    const p = open(user, id);
    if (p.created_by !== user.id && !user.is_admin) fail('Only whoever started the poll, or a trip admin, can close it.');
    close(p, user.id);
    return { ok: true };
  }
  function close(p, actorId = null) {
    const c = card(p.id); // counted before closing, so only people still in the chat count
    db.prepare('UPDATE polls SET closed_at = ? WHERE id = ?').run(now(), p.id);
    const here = new Set(chat.members(p.chat));
    for (const v of db.prepare('SELECT DISTINCT user_id FROM poll_votes WHERE poll_id = ?').all(p.id)) if (!here.has(v.user_id)) db.prepare('DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?').run(p.id, v.user_id);
    if (!db.prepare('SELECT 1 FROM chat_messages WHERE id = ? AND deleted_at IS NULL').get(p.message_id)) return;
    chat.refresh(p.message_id);
    const w = winners(c), n = w[0]?.votes.length;
    tell(p, chat.members(p.chat), !w.length ? `Nobody voted: ${p.question}` : w.length > 1 ? `A tie between ${w.map((o) => o.text).join(' and ')}: ${p.question}`.slice(0, 200) : `${w[0].text} won with ${n} vote${n === 1 ? '' : 's'}: ${p.question}`, actorId);
  }

  // Every so often: close what's due, and remind people who haven't voted
  function tick() {
    for (const p of db.prepare('SELECT * FROM polls WHERE closed_at IS NULL AND closes_at IS NOT NULL AND closes_at <= ?').all(now())) close(p);
    for (const p of db.prepare('SELECT * FROM polls WHERE closed_at IS NULL AND reminded_at IS NULL AND closes_at <= ?').all(now() + REMIND_MS)) {
      db.prepare('UPDATE polls SET reminded_at = ? WHERE id = ?').run(now(), p.id);
      if (!live(p)) continue;
      const voted = new Set(db.prepare('SELECT user_id FROM poll_votes WHERE poll_id = ?').all(p.id).map((v) => v.user_id));
      tell(p, chat.members(p.chat).filter((id) => !voted.has(id)), `Closing soon, and you haven’t voted: ${p.question}`);
    }
  }
  return { create, vote, add, end, card, tick, nameOf };
}
