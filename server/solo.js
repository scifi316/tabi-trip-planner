// One-player games (1.10): Temari, and from 2.1.0 mini golf on your own. Phones play the game themselves
// and send the result; the server keeps everyone's scores, the trip leaderboard (each person's best),
// and posts a card in the trip chat when someone sets a new trip record.
//
// Temari scores aren't checked against a replay: it's a game among friends, so they're only kept to
// sensible numbers. A mini golf round comes with its holes and every putt, and the server replays it
// with the shared rules to work out the score itself: strokes against par, lower is better.
import { MAX_SCORE } from '../public/js/games/temari.js';
import * as golf from '../public/js/games/golf.js';

// low: the lower score is the better one. `level` is Temari's level reached, or how many holes a round had.
export const SOLO_GAMES = { temari: { name: 'Temari' }, golf: { name: 'Mini golf', low: true } };
const RECORD_MIN = 500;        // a Temari "record" smaller than this isn't worth a card in the chat
const PER_HOUR = 40;
// How a round of mini golf reads: "2 under par", "level par", "3 over par"
export const parWords = (d) => (d < 0 ? `${-d} under par` : d > 0 ? `${d} over par` : 'level par');

export function createSolo({ db, now = Date.now, chat, sendToUsers, activeIds, nameOf }) {
  const fail = (msg) => { throw Object.assign(new Error(msg), { expose: true }); };

  // Each person's best (and how many games they've played), best first
  function board(game) {
    const active = new Set(activeIds());
    const low = !!SOLO_GAMES[game]?.low;
    const rows = db.prepare(`SELECT user_id, ${low ? 'MIN' : 'MAX'}(score) best, COUNT(*) plays FROM solo_scores WHERE game = ? GROUP BY user_id`).all(game);
    return rows.filter((r) => active.has(r.user_id)).map((r) => {
      const top = db.prepare('SELECT level, created_at FROM solo_scores WHERE game = ? AND user_id = ? AND score = ? ORDER BY created_at LIMIT 1').get(game, r.user_id, r.best);
      return { userId: r.user_id, best: r.best, level: top.level, at: top.created_at, plays: r.plays };
    }).sort((a, b) => (low ? a.best - b.best : b.best - a.best) || a.at - b.at);
  }
  const boards = () => Object.fromEntries(Object.keys(SOLO_GAMES).map((k) => [k, board(k)]));

  // What a finished game scored: Temari's as sent, mini golf's from replaying the round
  function scoreOf(game, d) {
    if (game === 'golf') {
      const round = golf.checkRound(d.course, d.moves);
      if (!round) fail('That round can’t be right.');
      return { score: round.score, level: d.course.length };
    }
    const score = d.score, level = d.level;
    if (!Number.isInteger(score) || score < 0 || score > MAX_SCORE || !Number.isInteger(level) || level < 1 || level > 200 || score > level * 250000) fail('That score can’t be right.');
    return { score, level };
  }

  function submit(user, d = {}) {
    const game = String(d.game || '');
    if (!SOLO_GAMES[game]) fail('That game isn’t available.');
    const { score, level } = scoreOf(game, d);
    const clientId = d.clientId ? String(d.clientId).slice(0, 64) : null;
    if (clientId) { // sent twice (offline, a lost reply): counted once
      const dup = db.prepare('SELECT id FROM solo_scores WHERE user_id = ? AND client_id = ?').get(user.id, clientId);
      if (dup) return { ok: true, resent: true, board: board(game) };
    }
    if (db.prepare('SELECT COUNT(*) n FROM solo_scores WHERE user_id = ? AND created_at > ?').get(user.id, now() - 3600e3).n >= PER_HOUR) fail('That’s a lot of games. Take a break and try again later.');
    const low = !!SOLO_GAMES[game].low;
    const before = board(game);
    const better = (a, b) => (b == null ? true : low ? a < b : a > b);
    const tripTop = before[0]?.best, mine = before.find((r) => r.userId === user.id)?.best;
    db.prepare('INSERT INTO solo_scores(user_id, game, score, level, client_id, created_at) VALUES(?, ?, ?, ?, ?, ?)').run(user.id, game, score, level, clientId, now());
    // A record worth a card: Temari's best over 500 points; mini golf's best round under par
    const record = better(score, tripTop) && (low ? score < 0 : score >= RECORD_MIN);
    if (record) {
      const prev = before[0] && before[0].userId !== user.id ? `, beating ${nameOf(before[0].userId)?.split(' ')[0] || 'the old record'}` : '';
      chat.postSolo(user, 'trip', game === 'golf'
        ? `New Mini golf record: ${parWords(score)} over ${level} holes${prev}`
        : `New ${SOLO_GAMES[game].name} record: ${score.toLocaleString('en-US')} points, level ${level}${prev}`);
    }
    const b = board(game);
    sendToUsers(activeIds(), { t: 'solo', game, board: b });
    return { ok: true, best: better(score, mine), record, score, level, board: b };
  }

  return { board, boards, submit };
}
