// Games (1.9): Connect 4 and pool, played inside a chat. Everyone in that chat can watch; only the
// two players can move. Each move is checked here with the same rules module the app uses
// (public/js/games/), stored in order, and sent to the players and everyone watching, who replay it.
//
// Moves carry an id from the phone (clientId), like chat messages, so a move resent after a dropped
// connection is stored once. Each move also says which move number it is (seq): one made against an
// out-of-date board is refused, and the reply carries the game as the server has it so the phone resyncs.
//
// Battleship (2.6) has secrets: where each player's ships are. So a game is written out for one person at
// a time (out(g, userId)), and a kind with `hide` leaves out what that person mustn't see until it's over.
//
// Pool (TA-30): the server runs each shot through the shared physics and stores the result with it
// (every ball's position and a hash). That result is final: a phone whose own replay ends differently
// snaps to it and reports the difference to the developer console.
import * as connect4 from '../public/js/games/connect4.js';
import * as pool from '../public/js/games/pool.js';
import * as golf from '../public/js/games/golf.js';
import * as battleship from '../public/js/games/battleship.js';

// What each kind of game needs: read a move from a phone, the game so far, whose turn it is, why a move
// isn't allowed, the game after a move, what to store, and how it ends. Players are 1 (who moves first)
// and 2.
export const GAME_KINDS = {
  c4: {
    name: 'Connect 4', rules: connect4,
    parse: (m) => (Number.isInteger(m) ? m : Number.isInteger(m?.col) ? m.col : NaN),
    state: (moves) => connect4.replay(moves.map((x) => x.m)),
    next: (s) => s.next,
    illegal: (s, col) => (connect4.legal(s, col) ? '' : Number.isInteger(col) && col >= 0 && col < connect4.COLS ? 'That column is full.' : 'That move isn’t allowed.'),
    play: (s, col) => connect4.play(s, col),
    store: (col) => col,
    over: (s) => connect4.over(s),
    winner: (s) => s.winner,
  },
  pool: {
    name: 'Pool', rules: pool,
    parse: (m) => pool.parse(m),
    state: (moves, g) => pool.current(moves.map((x) => x.m), g.id, g.rules || 1),
    next: (s) => s.next,
    illegal: (s, shot) => (shot ? pool.illegal(s, shot) : 'That shot isn’t allowed.'),
    play: (s, shot) => pool.play(s, shot),
    store: (shot, after) => pool.stored(shot, after),
    over: (s) => pool.over(s),
    winner: (s) => s.winner,
    // Phones need the result of the last two shots (the table before and after the newest one); older
    // shots go without theirs, so a long game stays small
    wire: (moves) => moves.map((x, i) => {
      if (i >= moves.length - 2 || !x.m?.r) return x;
      const { r, ...shot } = x.m;
      return { ...x, m: shot };
    }),
    // Why the game ended, from the side of the player who took the last shot
    ending: (s) => ({ eight: 'potted the 8', 'eight-early': 'potted the 8 too early', 'eight-foul': 'fouled on the 8' })[s.why] || '',
  },
  // Mini golf (2.1): turns by putt, fewest strokes wins. From 2.1.0 each game plays its own 3 or 4
  // holes, picked at random when it's created (games from before play the 2.0 course's six).
  golf: {
    name: 'Mini golf', rules: golf,
    parse: (m) => golf.parse(m),
    state: (moves, g) => golf.current(moves.map((x) => x.m), courseOf(g)),
    next: (s) => s.next,
    illegal: (s, shot) => (shot ? golf.illegal(s, shot) : 'That putt isn’t allowed.'),
    play: (s, shot) => golf.play(s, shot),
    store: (shot) => golf.stored(shot),
    over: (s) => golf.over(s),
    winner: (s) => s.winner,
  },
  // Battleship (2.6): both place their ships, in either order, then take turns firing
  bs: {
    name: 'Battleship', rules: battleship,
    parse: (m) => battleship.parse(m),
    state: (moves) => battleship.replay(moves.map((x) => x.m)),
    next: (s) => s.next,
    can: (s, no) => battleship.canMove(s, no),
    // Placing ships doesn't wait for the other player's, so it doesn't matter if theirs arrived first
    anySeq: (mv) => !!mv?.f,
    illegal: (s, mv, no) => battleship.illegal(s, mv, no),
    play: (s, mv, no) => battleship.play(s, mv, no),
    store: (mv, after) => after.move,
    over: (s) => battleship.over(s),
    winner: (s) => s.winner,
    hide: (m, no) => battleship.hide(m, no),
    accepted: 'Place your ships',
    // Nobody's turn yet: the other player still has ships to place
    nudge: (s, name) => (battleship.placing(s) ? `${name} is ready for Battleship. Place your ships` : ''),
  },
};
// A mini golf game's holes, as stored (a JSON list); none, or anything odd: the 2.0 course
export function courseOf(g) {
  try { const c = JSON.parse(g?.course || 'null'); return golf.validCourse(c) ? c : golf.CLASSIC; } catch { return golf.CLASSIC; }
}
const OPEN = ['invited', 'active'];
const KEEP_ENDED_MS = 14 * 864e5;   // finished games stay in everyone's list this long (recent results)
const CREATE_RATE = 20;             // new games an hour per person

export function createGames({ db, now = Date.now, chat, nameOf, isActive, sendToUsers, notifier, viewersOf, random = Math.random }) {
  const fail = (msg) => { throw Object.assign(new Error(msg), { expose: true }); };
  const get = (id) => db.prepare('SELECT * FROM games WHERE id = ?').get(+id || 0);
  const movesOf = (id) => db.prepare('SELECT seq, user_id, move, created_at FROM game_moves WHERE game_id = ? ORDER BY seq').all(id)
    .map((m) => ({ by: m.user_id, m: JSON.parse(m.move), at: m.created_at }));
  const kindOf = (g) => GAME_KINDS[g.kind];
  const noOf = (g, id) => (id === g.first ? 1 : id === g.p1 || id === g.p2 ? 2 : 0); // who → rules' player 1 or 2, 0 for anyone else
  const wire = (g, viewer) => {
    const moves = movesOf(g.id), k = kindOf(g);
    if (k?.hide && g.status !== 'over') return moves.map((x) => ({ ...x, m: k.hide(x.m, noOf(g, viewer)) }));
    return k?.wire ? k.wire(moves) : moves;
  };
  const other = (g, id) => (g.p1 === id ? g.p2 : g.p1);
  const second = (g) => other(g, g.first);
  const playerId = (g, no) => (no === 1 ? g.first : no === 2 ? second(g) : null); // rules' player 1 or 2 → who
  const where = (c) => (c === 'trip' ? 'the trip chat' : chat.chatName(c));
  const isPlayer = (g, id) => g.p1 === id || g.p2 === id;
  const canWatch = (userId, g) => isPlayer(g, userId) || chat.canSee(userId, g.chat);

  // The game as one person may see it (no viewer: as someone watching)
  function out(g, viewer = null) {
    return {
      id: g.id, kind: g.kind, chat: g.chat, players: [g.p1, g.p2], first: g.first, status: g.status, result: g.result || null,
      winner: g.winner || null, rematchOf: g.rematch_of || null, rematchId: g.rematch_id || null, messageId: g.message_id || null,
      createdAt: g.created_at, updatedAt: g.updated_at, endedAt: g.ended_at || null, moves: wire(g, viewer),
      ...(g.kind === 'pool' ? { rules: g.rules || 1 } : {}),
      ...(g.kind === 'golf' ? { course: courseOf(g) } : {}),
    };
  }
  // Players and everyone who can see the chat get every change. Returns the game as `viewer` sees it.
  function publish(g, viewer) {
    const who = new Set(chat.members(g.chat));
    for (const id of [g.p1, g.p2]) if (isActive(id)) who.add(id);
    if (kindOf(g)?.hide && g.status !== 'over') { // each player gets their own version
      for (const id of [g.p1, g.p2]) if (who.delete(id)) sendToUsers([id], { t: 'game', g: out(g, id) });
    }
    sendToUsers([...who], { t: 'game', g: out(g) });
    return out(g, viewer);
  }
  // Tell a player, unless they have this game on screen (TA-25)
  function tellAbout(g, userId, text, actorId = null) {
    if (!isActive(userId) || viewersOf(g.id).has(userId)) return;
    notifier.notify([{ userId, kinds: ['games'], text }], { actorId, ref: { type: 'game', id: g.id } });
  }
  const touch = (g, fields) => {
    const keys = Object.keys(fields);
    db.prepare(`UPDATE games SET ${[...keys.map((k) => `${k} = ?`), 'updated_at = ?'].join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), now(), g.id);
    return get(g.id);
  };

  function insert(user, { kind, chatId, opponent, first, rematchOf = null, clientId = null }) {
    const ts = now();
    // A new pool game uses the newest physics; games already going keep theirs to the end
    const rules = kind === 'pool' ? pool.VERSION : null;
    // A new mini golf game (or rematch) gets 3 or 4 holes picked at random (2.1.0)
    const course = kind === 'golf' ? golf.pickCourse(random) : null;
    const id = Number(db.prepare(`INSERT INTO games(kind, chat, p1, p2, first, status, rematch_of, client_id, rules, course, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?, 'invited', ?, ?, ?, ?, ?, ?)`).run(kind, chatId, user.id, opponent, first, rematchOf, clientId, rules, course && JSON.stringify(course), ts, ts).lastInsertRowid);
    const name = GAME_KINDS[kind].name + (course ? ` (${course.length} holes)` : '');
    const card = chat.postCard(user, chatId, id, rematchOf ? `${user.name} wants a ${name} rematch with ${nameOf(opponent)}` : `${user.name} challenged ${nameOf(opponent)} to ${name}`);
    db.prepare('UPDATE games SET message_id = ? WHERE id = ?').run(card.id, id);
    return get(id);
  }

  // ---- starting ----
  function create(user, { kind = 'c4', chat: chatId = 'trip', opponent, clientId } = {}) {
    if (!GAME_KINDS[kind]) fail('That game isn’t available.');
    chatId = String(chatId || '');
    if (!chat.canSee(user.id, chatId)) fail('You’re not in that chat.');
    const opp = +opponent;
    if (!opp || opp === user.id) fail('Pick someone to play against.');
    if (!isActive(opp) || !chat.canSee(opp, chatId)) fail(`${nameOf(opp) || 'They'} can’t see this chat, so they can’t play here.`);
    const cid = clientId ? String(clientId).slice(0, 64) : null;
    if (cid) { // the same challenge sent twice
      const dup = db.prepare('SELECT * FROM games WHERE p1 = ? AND client_id = ?').get(user.id, cid);
      if (dup) return out(dup, user.id);
    }
    // One open game per pair and kind: a second challenge opens the one already going
    const open = db.prepare(`SELECT * FROM games WHERE kind = ? AND status IN ('invited', 'active') AND ((p1 = ? AND p2 = ?) OR (p1 = ? AND p2 = ?)) ORDER BY id DESC LIMIT 1`)
      .get(kind, user.id, opp, opp, user.id);
    if (open) return { ...out(open, user.id), existing: true };
    const recent = db.prepare('SELECT COUNT(*) n FROM games WHERE p1 = ? AND created_at > ?').get(user.id, now() - 3600e3).n;
    if (recent >= CREATE_RATE) fail('That’s a lot of games. Wait a while before starting another.');
    const g = insert(user, { kind, chatId, opponent: opp, first: user.id, clientId: cid });
    tellAbout(g, opp, `${user.name} challenged you to ${GAME_KINDS[kind].name}${chat.dmOther(chatId, opp) ? '' : ` in ${where(chatId)}`}`, user.id);
    return publish(g, user.id);
  }

  function accept(user, id) {
    const g = get(id);
    if (!g) fail('That game is gone.');
    if (g.status === 'active' && g.p2 === user.id) return out(g, user.id); // tapped twice
    if (g.status !== 'invited') fail(g.status === 'cancelled' ? `${nameOf(g.p1)} took the challenge back.` : 'That challenge is over.');
    if (g.p2 !== user.id) fail('Only the person challenged can accept.');
    const a = touch(g, { status: 'active' });
    if (kindOf(a).accepted) tellAbout(a, a.p1, `${user.name} accepted your ${kindOf(a).name} challenge. ${kindOf(a).accepted}`, user.id);
    else if (a.first !== user.id) tellAbout(a, a.first, `${user.name} accepted your ${kindOf(a).name} challenge. Your move`, user.id);
    return publish(a, user.id);
  }
  function decline(user, id) {
    const g = get(id);
    if (!g) fail('That game is gone.');
    if (g.status !== 'invited') fail('That challenge is already over.');
    if (g.p2 !== user.id) fail('Only the person challenged can decline.');
    const d = touch(g, { status: 'declined', ended_at: now() });
    tellAbout(d, d.p1, `${user.name} said no to ${kindOf(d).name} this time`, user.id);
    return publish(d, user.id);
  }
  function cancel(user, id) {
    const g = get(id);
    if (!g) fail('That game is gone.');
    if (g.status !== 'invited') fail('It’s already started. Resign instead.');
    if (g.p1 !== user.id) fail('Only the person who challenged can take it back.');
    return publish(touch(g, { status: 'cancelled', ended_at: now() }), user.id);
  }

  // ---- playing ----
  // A conflict (out of turn, out of date, game over) isn't an exception: the reply carries the game as
  // it is, so the phone can redraw the right board.
  function move(user, { id, seq, move: m, clientId } = {}) {
    const g = get(id);
    if (!g) fail('That game is gone.');
    if (!isPlayer(g, user.id)) fail('You’re watching this game. Only the players can move.');
    const cid = clientId ? String(clientId).slice(0, 64) : null;
    if (cid && db.prepare('SELECT 1 FROM game_moves WHERE game_id = ? AND user_id = ? AND client_id = ?').get(g.id, user.id, cid)) {
      return { ok: true, g: out(g, user.id), resent: true }; // already stored: the reply just got lost
    }
    const conflict = (error) => ({ ok: false, error, g: out(g, user.id) });
    if (g.status === 'invited') return conflict(g.p2 === user.id ? 'Accept the challenge first.' : `Waiting for ${nameOf(g.p2)} to accept.`);
    if (g.status !== 'active') return conflict('This game is over.');
    const k = kindOf(g);
    const moves = movesOf(g.id);
    const n = moves.length;
    const mv = k.parse(m);
    if (seq != null && +seq !== n && !k.anySeq?.(mv)) return conflict('The game moved on. Here’s the board as it is now.');
    const s = k.state(moves, g), no = noOf(g, user.id);
    if (!(k.can ? k.can(s, no) : k.next(s) === no)) return conflict(k.nudge?.(s, '') ? `Waiting for ${nameOf(other(g, user.id))} to place ships.` : `It’s ${nameOf(other(g, user.id))}’s turn.`);
    const why = k.illegal(s, mv, no);
    if (why) return conflict(why);
    const after = k.play(s, mv, no);
    db.prepare('INSERT INTO game_moves(game_id, seq, user_id, move, client_id, created_at) VALUES(?, ?, ?, ?, ?, ?)').run(g.id, n, user.id, JSON.stringify(k.store(mv, after)), cid, now());
    const opp = other(g, user.id);
    let fresh;
    if (k.over(after)) {
      const winner = playerId(g, k.winner(after));
      fresh = touch(g, { status: 'over', result: winner ? 'win' : 'draw', winner, ended_at: now() });
      const how = k.ending?.(after);
      tellAbout(fresh, opp, !winner ? `Your game of ${k.name} with ${user.name} ended in a draw`
        : winner === user.id ? `${user.name} ${how ? `${how} and ` : ''}won your game of ${k.name}`
          : `You won ${k.name}: ${user.name} ${how || 'lost'}`, user.id);
    } else {
      fresh = touch(g, {});
      // Only when the turn passes (in pool, potting one of yours means you go again)
      if (playerId(g, k.next(after)) === opp) tellAbout(fresh, opp, `Your turn in ${k.name} against ${user.name}`, user.id); // repeats merge: one unread "your turn" per game
      else { const nudge = k.nudge?.(after, user.name); if (nudge) tellAbout(fresh, opp, nudge, user.id); }
    }
    return { ok: true, g: publish(fresh, user.id) };
  }

  function resign(user, id) {
    const g = get(id);
    if (!g) fail('That game is gone.');
    if (!isPlayer(g, user.id)) fail('Only the players can resign.');
    if (g.status === 'invited') return g.p1 === user.id ? cancel(user, id) : decline(user, id);
    if (g.status !== 'active') return out(g, user.id);
    const opp = other(g, user.id);
    const r = touch(g, { status: 'over', result: 'resign', winner: opp, ended_at: now() });
    tellAbout(r, opp, `${user.name} resigned. You won ${kindOf(r).name}`, user.id);
    return publish(r, user.id);
  }

  // A new game between the same two, in the same chat. The other player moves first this time.
  function rematch(user, id) {
    const g = get(id);
    if (!g) fail('That game is gone.');
    if (!isPlayer(g, user.id)) fail('Only the players can ask for a rematch.');
    if (g.status !== 'over') fail('Finish this game first.');
    if (g.rematch_id) return out(get(g.rematch_id), user.id); // the other player asked first
    const opp = other(g, user.id);
    if (!isActive(opp) || !chat.canSee(opp, g.chat) || !chat.canSee(user.id, g.chat)) fail('You can’t both see that chat any more.');
    const open = db.prepare(`SELECT * FROM games WHERE kind = ? AND status IN ('invited', 'active') AND ((p1 = ? AND p2 = ?) OR (p1 = ? AND p2 = ?))`).get(g.kind, user.id, opp, opp, user.id);
    if (open) { publish(touch(g, { rematch_id: open.id })); return out(open, user.id); } // already playing again
    const n = insert(user, { kind: g.kind, chatId: g.chat, opponent: opp, first: second(g), rematchOf: g.id });
    const fresh = publish(n, user.id); // the new game first, so phones have it when the old one points to it
    publish(touch(g, { rematch_id: n.id }));
    tellAbout(n, opp, `${user.name} wants a ${kindOf(n).name} rematch`, user.id);
    return fresh;
  }

  // 1.10: live aiming. A player's aim between shots goes to everyone with the game open who can watch
  // it. Not stored, and nothing else in it: only numbers, clamped to the table.
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v || 0)));
  function aim(user, msg) {
    const g = get(msg?.id);
    if (!g || !['pool', 'golf'].includes(g.kind) || g.status !== 'active' || !isPlayer(g, user.id)) return null; // golf too (2.1)
    if (msg.gone) return { g, out: { t: 'gameaim', id: g.id, by: user.id, gone: true } };
    const a = +msg.a;
    if (!Number.isFinite(a) || !Number.isInteger(msg.n) || msg.n < 0 || msg.n > 400) return null;
    const out = { t: 'gameaim', id: g.id, by: user.id, n: msg.n, a: Math.round(Math.max(-Math.PI, Math.min(Math.PI, a)) * 1e4) / 1e4,
      p: clamp(msg.p, 0, pool.MAX_POWER), s: Array.isArray(msg.s) ? [clamp(msg.s[0], -pool.SPIN_MAX, pool.SPIN_MAX), clamp(msg.s[1], -pool.SPIN_MAX, pool.SPIN_MAX)] : [0, 0],
      c: g.kind === 'pool' && Array.isArray(msg.c) ? [clamp(msg.c[0], 0, pool.L), clamp(msg.c[1], 0, pool.W)] : null };
    return { g, out };
  }
  const canWatchGame = (userId, g) => canWatch(userId, g);

  function view(userId, id) {
    const g = get(id);
    if (!g || !canWatch(userId, g)) fail('That game isn’t in any of your chats.');
    return out(g, userId);
  }

  // Open games and recent results someone can see, for the app's start-up state and the games list
  function listFor(userId) {
    const rows = db.prepare(`SELECT * FROM games WHERE status IN ('invited', 'active') OR updated_at > ? ORDER BY updated_at DESC LIMIT 200`).all(now() - KEEP_ENDED_MS);
    return rows.filter((g) => canWatch(userId, g)).slice(0, 80).map((g) => out(g, userId));
  }

  // 2.1.0 (TA-61): the games leaderboard for a chat. Every game finished there, all time: each person's
  // wins, losses and draws, in all and for each game. A resignation is a win for the other player;
  // challenges declined or taken back weren't played. People who have left the trip aren't listed.
  // The phone sorts it (most wins first) for whichever game is picked.
  function standings(userId, chatId) {
    chatId = String(chatId || '');
    if (!chat.canSee(userId, chatId)) fail('You’re not in that chat.');
    const rows = db.prepare(`SELECT kind, p1, p2, winner, result FROM games WHERE chat = ? AND status = 'over'`).all(chatId);
    const by = new Map();
    const rec = (id) => { if (!by.has(id)) by.set(id, { userId: id, won: 0, lost: 0, drawn: 0, kinds: {} }); return by.get(id); };
    for (const g of rows) {
      if (!GAME_KINDS[g.kind]) continue;
      for (const id of [g.p1, g.p2]) {
        const r = rec(id), k = (r.kinds[g.kind] ||= { won: 0, lost: 0, drawn: 0 });
        const how = g.result === 'draw' || !g.winner ? 'drawn' : g.winner === id ? 'won' : 'lost';
        r[how]++; k[how]++;
      }
    }
    return [...by.values()].filter((r) => isActive(r.userId));
  }

  const stats = () => db.prepare(`SELECT COUNT(*) n, SUM(status = 'active') active, SUM(status = 'invited') invited, SUM(status = 'over') over FROM games`).get();
  return { create, accept, decline, cancel, move, resign, rematch, view, listFor, standings, stats, aim, canWatchGame, OPEN };
}
