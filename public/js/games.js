// Games (1.9): Connect 4, played inside a chat. Each game has a card in the chat it started in, a list of
// games per chat (challenge someone, your turn, live games to watch, recent results), and a board.
// Moves go through the outbox like chat messages, show straight away as "sending", and the server checks
// them with the same rules module (games/connect4.js). Anyone in the chat can watch; only players move.
import { state, on, op, emit, wsSend, userById } from './store.js';
import { $, esc, icon, avatar, toast, openSheet, confirmSheet, ago } from './ui.js';
import * as c4 from './games/connect4.js';

const NAMES = { c4: 'Connect 4' };
const meId = () => state.me?.id;
const first = (id) => (userById(id)?.name || 'Someone').split(' ')[0];
const who = (id) => (id === meId() ? 'You' : first(id));
const other = (g, id) => (g.players[0] === id ? g.players[1] : g.players[0]);
const isPlayer = (g, id = meId()) => g.players.includes(id);
const second = (g) => other(g, g.first);
// 'You vs Sam' for my games, 'Kenny and Sam' for games I'm watching
const pairing = (g) => (isPlayer(g) ? `You vs ${first(other(g, meId()))}` : `${first(g.players[0])} and ${first(g.players[1])}`);
const toMove = (g) => (g.moves.length % 2 === 0 ? g.first : second(g));
const newId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const chatName = (id) => (id === 'trip' ? 'Everyone' : state.chats.find((c) => c.id === id)?.name || 'a subgroup');
export const gameName = (g) => NAMES[g?.kind] || 'Game';

// The board as it stands, my unsent move included
export function boardOf(g) {
  const cols = g.moves.map((m) => m.m);
  if (g.pending && g.status === 'active') cols.push(g.pending.m);
  return c4.replay(cols);
}
// Player 1 in the rules is whoever moves first: red. The other: yellow.
const pieceOf = (g, userId) => (userId === g.first ? 'a' : 'b');
const myTurn = (g) => g.status === 'active' && toMove(g) === meId() && !g.pending;

// One line saying where the game is, from my side of it
export function statusText(g) {
  const [p1, p2] = g.players;
  if (g.status === 'invited') return p2 === meId() ? `${first(p1)} challenged you` : p1 === meId() ? `Waiting for ${first(p2)} to say yes` : `${first(p1)} challenged ${first(p2)}`;
  if (g.status === 'declined') return p1 === meId() ? `${first(p2)} said no this time` : 'Not played';
  if (g.status === 'cancelled') return 'Challenge taken back';
  if (g.status === 'active') {
    if (g.pending) return 'Sending your move…';
    const t = toMove(g);
    return t === meId() ? 'Your turn' : `${first(t)}’s turn`;
  }
  if (g.result === 'draw') return 'A draw';
  if (g.result === 'resign') { const loser = other(g, g.winner); return loser === meId() ? `You resigned. ${first(g.winner)} won` : `${first(loser)} resigned. ${who(g.winner)} won`; }
  return g.winner === meId() ? 'You won' : `${first(g.winner)} won`;
}
const tone = (g) => (myTurn(g) || (g.status === 'invited' && g.players[1] === meId()) ? 'go' : g.status === 'over' ? (g.winner === meId() ? 'won' : 'done') : '');

// ---------- the board ----------
function boardHtml(g, { mini = false, drop = -1 } = {}) {
  const s = boardOf(g);
  const win = new Set(s.line);
  const can = !mini && myTurn(g) && !c4.over(s);
  const mine = pieceOf(g, meId());
  const cols = [];
  for (let c = 0; c < c4.COLS; c++) {
    const land = c4.landingRow(s, c);
    const cells = [];
    for (let r = 0; r < c4.ROWS; r++) {
      const i = r * c4.COLS + c, v = s.board[i];
      const piece = v ? (v === 1 ? 'a' : 'b') : '';
      const isPending = g.pending && i === s.last;
      cells.push(`<span class="c4-cell${win.has(i) ? ' win' : ''}${r === land && can ? ' next' : ''}"${i === drop ? ` style="--fall:${c4.ROWS - r}"` : ''}>${piece ? `<span class="disc ${piece}${i === drop ? ' drop' : ''}${isPending ? ' sending' : ''}${i === s.last && !mini ? ' last' : ''}"></span>` : ''}</span>`);
    }
    const free = c4.ROWS - s.heights[c];
    cols.push(mini ? `<span class="c4-col">${cells.join('')}</span>`
      : `<button class="c4-col" data-col="${c}" ${can && land >= 0 ? '' : 'disabled'} aria-label="Column ${c + 1}, ${free ? `${free} space${free === 1 ? '' : 's'} left` : 'full'}">${cells.join('')}</button>`);
  }
  return `<div class="c4-board${mini ? ' mini' : ''}" style="--mine:var(--c4-${mine})" ${mini ? 'aria-hidden="true"' : 'role="group" aria-label="Board: drop a piece in a column"'}>${cols.join('')}</div>`;
}

function playerHtml(g, id) {
  const u = userById(id);
  const turn = g.status === 'active' && toMove(g) === id;
  const won = g.status === 'over' && g.winner === id;
  return `<div class="g-player${turn ? ' turn' : ''}${won ? ' won' : ''}"><span class="disc ${pieceOf(g, id)}"></span>${avatar(u)}<b>${esc(who(id))}</b>${turn ? '<span class="g-tag">To play</span>' : won ? '<span class="g-tag">Won</span>' : ''}</div>`;
}

function actionsHtml(g) {
  const me = meId();
  const p = isPlayer(g);
  if (g.status === 'invited' && g.players[1] === me) return '<button class="btn" data-decline>No thanks</button><button class="btn primary" data-accept>Play</button>';
  if (g.status === 'invited' && g.players[0] === me) return '<button class="btn" data-cancel>Take back challenge</button>';
  if (g.status === 'active' && p) return '<button class="btn" data-resign>Resign</button>';
  if (g.status === 'over' && p) {
    const re = g.rematchId && state.games.get(g.rematchId);
    if (re && re.status === 'invited' && re.players[1] === me) {
      return `<p class="g-re">${esc(first(re.players[0]))} wants a rematch</p><button class="btn" data-re-decline="${re.id}">No thanks</button><button class="btn primary" data-re-accept="${re.id}">${icon('game')}Play again</button>`;
    }
    return re ? `<button class="btn primary" data-open="${re.id}">${icon('game')}Open the rematch</button>` : `<button class="btn primary" data-rematch>${icon('restore')}Rematch</button>`;
  }
  return '';
}

// ---------- the game sheet ----------
let sheet = null, sheetId = null, shownMoves = -1;
export function openGame(id) {
  const g = state.games.get(+id);
  if (!g) { // older than the list the app keeps: ask for it
    op('game.get', { id: +id }).then((r) => { if (r.ok && r.g) openGame(r.g.id); else toast(r.error || 'That game is gone.'); });
    return;
  }
  if (sheet && !sheet.closed) sheet.close();
  sheetId = g.id; shownMoves = -1;
  sheet = openSheet({ className: 'game-sheet', onClose: () => { sheet = null; sheetId = null; syncView(); } });
  sheet.body.addEventListener('click', onSheetClick);
  sheet.body.addEventListener('keydown', onBoardKey);
  renderSheet();
  syncView();
  const focus = sheet.body.querySelector('.c4-col:not([disabled])');
  if (focus && matchMedia('(pointer: fine)').matches) focus.focus({ preventScroll: true });
}

function renderSheet() {
  const g = state.games.get(sheetId);
  if (!sheet || !g) return;
  const n = g.moves.length + (g.pending ? 1 : 0);
  const s = boardOf(g);
  const drop = shownMoves >= 0 && n === shownMoves + 1 ? s.last : -1; // animate only the newest piece, not a whole resync
  shownMoves = n;
  const watching = !isPlayer(g);
  sheet.setHead(`<div class="grow"><h2>${esc(gameName(g))}</h2><div class="sub">${esc(first(g.players[0]))} and ${esc(first(g.players[1]))}, in ${esc(chatName(g.chat))}${watching ? ' · watching' : ''}</div></div>`);
  sheet.body.innerHTML = `<div class="game-wrap">
      <div class="game-side">
        <div class="g-players">${playerHtml(g, g.first)}${playerHtml(g, second(g))}</div>
        <p class="g-status ${tone(g)}" role="status" aria-live="polite">${esc(statusText(g))}${watching && g.status === 'active' ? ' <span class="g-live">Live</span>' : ''}</p>
        ${watching ? '<p class="help">You’re watching. Only the two players can move.</p>' : g.status === 'active' && !myTurn(g) && !g.pending ? '<p class="help">You’ll get a notification when it’s your turn, if you leave this screen.</p>' : ''}
        <div class="g-actions">${actionsHtml(g)}</div>
      </div>
      <div class="game-board">${boardHtml(g, { drop })}</div>
    </div>`;
}

function move(col) {
  const g = state.games.get(sheetId);
  if (!g || !myTurn(g)) return;
  if (!c4.legal(boardOf(g), col)) return;
  op('game.move', { id: g.id, seq: g.moves.length, move: col, clientId: newId() });
}
function onBoardKey(e) {
  const b = e.target.closest?.('.c4-col');
  if (!b || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  const cols = [...sheet.body.querySelectorAll('.c4-col')];
  const i = cols.indexOf(b) + (e.key === 'ArrowLeft' ? -1 : 1);
  cols[Math.max(0, Math.min(cols.length - 1, i))]?.focus();
  e.preventDefault();
}
async function onSheetClick(e) {
  const g = state.games.get(sheetId);
  if (!g) return;
  const col = e.target.closest('[data-col]');
  if (col && !col.disabled) return move(+col.dataset.col);
  if (e.target.closest('[data-accept]')) return run('game.accept', g);
  if (e.target.closest('[data-decline]')) return run('game.decline', g);
  if (e.target.closest('[data-cancel]')) return run('game.cancel', g);
  if (e.target.closest('[data-rematch]')) { const r = await run('game.rematch', g); if (r?.g) openGame(r.g.id); return; }
  const o = e.target.closest('[data-open]');
  if (o) return openGame(+o.dataset.open);
  const ra = e.target.closest('[data-re-accept]'), rd = e.target.closest('[data-re-decline]');
  const re = (ra || rd) && state.games.get(+(ra || rd).dataset[ra ? 'reAccept' : 'reDecline']);
  if (re) { const r = await run(ra ? 'game.accept' : 'game.decline', re); if (ra && r?.ok) openGame(re.id); return; }
  if (e.target.closest('[data-resign]')) {
    if (await confirmSheet({ title: 'Resign this game?', body: `${esc(first(other(g, meId())))} wins. You can ask for a rematch straight after.`, confirm: 'Resign', danger: true })) run('game.resign', g);
  }
}
async function run(name, g) {
  const r = await op(name, { id: g.id });
  if (!r.ok) toast(r.error || 'That didn’t work. Try again.');
  return r;
}

// Tell the server which game is on screen, so nobody is notified about a game they're looking at
let lastView;
function syncView() {
  const v = sheetId && !document.hidden ? sheetId : null;
  if (v !== lastView) { lastView = v; wsSend({ t: 'gameview', id: v }); }
}
document.addEventListener('visibilitychange', syncView);
on('state', () => { lastView = undefined; syncView(); });

on('games', (d) => {
  const shown = sheetId && state.games.get(sheetId);
  if (sheet && shown && (!d?.id || d.id === sheetId || d.id === shown.rematchId || d.id === shown.rematchOf)) renderSheet();
  if (lobby && !lobby.closed) renderLobby();
});

// ---------- starting a game ----------
export async function challenge(userId, chat = 'trip', kind = 'c4') {
  const r = await op('game.create', { kind, chat, opponent: userId, clientId: newId() });
  if (!r.ok) { toast(r.error || 'Couldn’t start the game. Try again.'); return null; }
  if (r.g?.existing) toast(`You already have a game going with ${first(userId)}.`);
  openGame(r.g.id);
  return r.g;
}

// ---------- the games list for a chat ----------
let lobby = null, lobbyChat = null, picking = false;
export function openLobby(chat = 'trip') {
  if (lobby && !lobby.closed) lobby.close();
  lobbyChat = chat; picking = false;
  lobby = openSheet({ title: 'Games', sub: `In ${chatName(chat)}. Anyone in this chat can watch.`, className: 'games-sheet', onClose: () => { lobby = null; } });
  lobby.body.addEventListener('click', onLobbyClick);
  renderLobby();
}
export const gamesIn = (chat) => [...state.games.values()].filter((g) => !chat || g.chat === chat);

function rowHtml(g) {
  const btn = g.status === 'invited' && g.players[1] === meId() ? 'Answer' : myTurn(g) ? 'Play' : g.status === 'active' && !isPlayer(g) ? 'Watch' : 'Open';
  return `<button class="g-row ${tone(g)}" data-open="${g.id}">${boardHtml(g, { mini: true })}
    <span class="grow"><b>${esc(pairing(g))}</b><span class="g-row-status">${esc(statusText(g))}</span></span>
    <span class="g-row-btn">${btn}</span></button>`;
}

function renderLobby() {
  const chat = lobbyChat;
  const c = state.chats.find((x) => x.id === chat);
  const list = gamesIn(chat).sort((a, b) => b.updatedAt - a.updatedAt);
  const mine = (g) => isPlayer(g);
  const groups = [
    ['Your turn', list.filter((g) => myTurn(g) || (g.status === 'invited' && g.players[1] === meId()))],
    ['Being played', list.filter((g) => g.status === 'active' && !mine(g))],
    ['Waiting', list.filter((g) => mine(g) && ((g.status === 'active' && !myTurn(g)) || (g.status === 'invited' && g.players[0] === meId())))],
  ];
  const results = list.filter((g) => g.status === 'over').slice(0, 12);
  const others = (c?.members || []).filter((id) => id !== meId()).map(userById).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  const online = new Set(state.online || []);
  lobby.body.innerHTML = `
    <section class="g-new">
      ${picking ? `<h3>Who do you want to play?</h3>
        ${others.length ? `<div class="g-pick">${others.map((u) => `<button class="g-pick-btn" data-vs="${u.id}">${avatar(u)}<span class="grow">${esc(u.name)}</span>${online.has(u.id) ? '<span class="tag">Online</span>' : ''}</button>`).join('')}</div>` : '<p class="help">Nobody else is in this chat yet.</p>'}
        <button class="btn" data-pick-cancel>Cancel</button>`
      : `<button class="btn primary block" data-pick ${others.length ? '' : 'disabled'}>${icon('game')}Challenge someone to Connect 4</button>`}
    </section>
    ${groups.filter(([, gs]) => gs.length).map(([title, gs]) => `<section class="g-sec"><h3>${title}</h3>${gs.map(rowHtml).join('')}</section>`).join('')}
    ${results.length ? `<section class="g-sec"><h3>Recent results</h3><ul class="g-results">${results.map((g) => `<li><button data-open="${g.id}"><span class="grow">${esc(resultLine(g))}</span><time>${esc(ago(g.endedAt || g.updatedAt))}</time></button></li>`).join('')}</ul></section>` : ''}
    ${!list.length && !picking ? '<p class="help g-empty">No games here yet. Challenge someone, and everyone in this chat can watch.</p>' : ''}`;
}
function resultLine(g) {
  const [a, b] = g.players;
  if (g.result === 'draw') return `${who(a)} and ${who(b).toLowerCase() === 'you' ? 'you' : first(b)} drew`;
  const loser = other(g, g.winner);
  return `${who(g.winner)} beat ${loser === meId() ? 'you' : first(loser)}${g.result === 'resign' ? ' (resigned)' : ''}`;
}
async function onLobbyClick(e) {
  if (e.target.closest('[data-pick]')) { picking = true; return renderLobby(); }
  if (e.target.closest('[data-pick-cancel]')) { picking = false; return renderLobby(); }
  const vs = e.target.closest('[data-vs]');
  if (vs) { lobby.close(); return challenge(+vs.dataset.vs, lobbyChat); }
  const o = e.target.closest('[data-open]');
  if (o) openGame(+o.dataset.open);
}

// Games waiting on me (your turn, or a challenge to answer), for badges
export const waitingOnMe = (chat) => gamesIn(chat).filter((g) => myTurn(g) || (g.status === 'invited' && g.players[1] === meId())).length;

// ---------- the card in the chat ----------
export function cardHtml(m) {
  const g = state.games.get(m.game);
  if (!g) {
    return `<div class="game-card gone" data-game="${m.game || ''}"><span class="g-card-icon">${icon('game')}</span>
      <span class="grow"><b>${esc(m.text || 'A game')}</b><span class="g-row-status">Tap to see how it ended</span></span></div>`;
  }
  const answer = g.status === 'invited' && g.players[1] === meId();
  const btn = answer ? '' : myTurn(g) ? 'Play' : g.status === 'active' && !isPlayer(g) ? 'Watch' : g.status === 'active' ? 'Open' : g.status === 'over' ? 'See the board' : '';
  return `<div class="game-card ${tone(g)}" data-game="${g.id}">
      ${boardHtml(g, { mini: true })}
      <span class="grow"><b>${esc(gameName(g))}</b><span class="g-card-vs">${esc(pairing(g))}</span>
        <span class="g-row-status">${esc(statusText(g))}</span>
        ${answer ? '<span class="g-card-btns"><button class="btn small" data-g-decline>No thanks</button><button class="btn small primary" data-g-accept>Play</button></span>'
          : btn ? `<span class="g-card-btns"><button class="btn small${myTurn(g) ? ' primary' : ''}" data-g-open>${btn}</button></span>` : ''}
      </span></div>`;
}
// Clicks on a card in the chat. Returns true if it was one.
export function onCardClick(e) {
  const card = e.target.closest('.game-card');
  if (!card) return false;
  const id = +card.dataset.game;
  const g = state.games.get(id);
  if (g && e.target.closest('[data-g-accept]')) { run('game.accept', g).then((r) => r?.ok && openGame(id)); return true; }
  if (g && e.target.closest('[data-g-decline]')) { run('game.decline', g); return true; }
  if (id) openGame(id);
  return true;
}

export const previewText = (m) => `🎮 ${m.text || 'A game'}`;
