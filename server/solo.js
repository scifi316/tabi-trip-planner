// One-player games (1.10): Temari. Phones play the game themselves and send the final score; the server
// keeps everyone's scores, the trip leaderboard (each person's best), and posts a card in the trip
// chat when someone sets a new trip record. Scores aren't checked against a replay: it's a game among
// friends, so they're only kept to sensible numbers.
import { MAX_SCORE } from '../public/js/games/temari.js';

export const SOLO_GAMES = { temari: 'Temari' };
const RECORD_MIN = 500;        // a "record" smaller than this isn't worth a card in the chat
const PER_HOUR = 40;

export function createSolo({ db, now = Date.now, chat, sendToUsers, activeIds, nameOf }) {
  const fail = (msg) => { throw Object.assign(new Error(msg), { expose: true }); };

  // Each person's best (and how many games they've played), best first
  function board(game) {
    const active = new Set(activeIds());
    const rows = db.prepare(`SELECT user_id, MAX(score) best, COUNT(*) plays FROM solo_scores WHERE game = ? GROUP BY user_id`).all(game);
    return rows.filter((r) => active.has(r.user_id)).map((r) => {
      const top = db.prepare('SELECT level, created_at FROM solo_scores WHERE game = ? AND user_id = ? AND score = ? ORDER BY created_at LIMIT 1').get(game, r.user_id, r.best);
      return { userId: r.user_id, best: r.best, level: top.level, at: top.created_at, plays: r.plays };
    }).sort((a, b) => b.best - a.best || a.at - b.at);
  }
  const boards = () => Object.fromEntries(Object.keys(SOLO_GAMES).map((k) => [k, board(k)]));

  function submit(user, d = {}) {
    const game = String(d.game || '');
    if (!SOLO_GAMES[game]) fail('That game isn’t available.');
    const score = d.score, level = d.level;
    if (!Number.isInteger(score) || score < 0 || score > MAX_SCORE || !Number.isInteger(level) || level < 1 || level > 200 || score > level * 250000) fail('That score can’t be right.');
    const clientId = d.clientId ? String(d.clientId).slice(0, 64) : null;
    if (clientId) { // sent twice (offline, a lost reply): counted once
      const dup = db.prepare('SELECT id FROM solo_scores WHERE user_id = ? AND client_id = ?').get(user.id, clientId);
      if (dup) return { ok: true, resent: true, board: board(game) };
    }
    if (db.prepare('SELECT COUNT(*) n FROM solo_scores WHERE user_id = ? AND created_at > ?').get(user.id, now() - 3600e3).n >= PER_HOUR) fail('That’s a lot of games. Take a break and try again later.');
    const before = board(game);
    const tripTop = before[0]?.best || 0;
    const mine = before.find((r) => r.userId === user.id)?.best || 0;
    db.prepare('INSERT INTO solo_scores(user_id, game, score, level, client_id, created_at) VALUES(?, ?, ?, ?, ?, ?)').run(user.id, game, score, level, clientId, now());
    const record = score > tripTop && score >= RECORD_MIN;
    if (record) {
      const prev = before[0] && before[0].userId !== user.id ? `, beating ${nameOf(before[0].userId)?.split(' ')[0] || 'the old record'}` : '';
      chat.postSolo(user, 'trip', `New ${SOLO_GAMES[game]} record: ${score.toLocaleString('en-US')} points, level ${level}${prev}`);
    }
    const b = board(game);
    sendToUsers(activeIds(), { t: 'solo', game, board: b });
    return { ok: true, best: score > mine, record, board: b };
  }

  return { board, boards, submit };
}
