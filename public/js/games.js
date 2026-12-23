// Games (1.9): Connect 4, pool, mini golf (2.0) and Battleship (2.6), played inside a chat. Each game has a card in the chat it started in,
// a list of games per chat (challenge someone, your turn, live games to watch, recent results), and a
// board. Moves go through the outbox like chat messages, show straight away as "sending", and the server
// checks them with the same rules modules (games/connect4.js, games/pool.js). Anyone in the chat can
// watch; only players move. Pool's table and aiming are in poolview.js.
import { state, on, op, emit, wsSend, userById } from './store.js';
import { $, esc, icon, avatar, toast, openSheet, confirmSheet, ago } from './ui.js';
import * as c4 from './games/connect4.js';
import * as pool from './games/pool.js';
import { createPoolView, miniTable, groupName } from './poolview.js';
import * as golf from './games/golf.js';
import { createGolfView, miniCourse, BALL_COLOURS } from './golfview.js';
import * as bs from './games/battleship.js';
import * as bsv from './battleshipview.js';
import { openTemari, boardHtml as temariBoard } from './temariview.js';

const NAMES = { c4: 'Connect 4', pool: 'Pool', golf: 'Mini golf', bs: 'Battleship' };
const PLAY_WITH = { c4: 'Connect 4', pool: 'pool', golf: 'mini golf', bs: 'Battleship' }; // “Who do you want to play … with?”
const meId = () => state.me?.id;
const first = (id) => (userById(id)?.name || 'Someone').split(' ')[0];
const who = (id) => (id === meId() ? 'You' : first(id));
const other = (g, id) => (g.players[0] === id ? g.players[1] : g.players[0]);
const isPlayer = (g, id = meId()) => g.players.includes(id);
const second = (g) => other(g, g.first);
// 'You vs Sam' for my games, 'Kenny and Sam' for games I'm watching
const pairing = (g) => (isPlayer(g) ? `You vs ${first(other(g, meId()))}` : `${first(g.players[0])} and ${first(g.players[1])}`);
// The rules' player 1 is whoever moves first in this game; player 2 the other
const playerId = (g, no) => (no === 1 ? g.first : second(g));
const playerNo = (g, id) => (id === g.first ? 1 : isPlayer(g, id) ? 2 : 0);
const toMove = (g) => (g.kind === 'pool' ? playerId(g, poolNow(g).next) : g.kind === 'golf' ? playerId(g, golfNow(g).next) : g.kind === 'bs' ? bsToMove(g) : g.moves.length % 2 === 0 ? g.first : second(g));
const newId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const isDm = (id) => /^dm:/.test(id || '');
const chatName = (id) => (id === 'trip' ? 'Everyone' : isDm(id) ? 'your messages' : state.chats.find((c) => c.id === id)?.name || 'a subgroup');
// Who can watch, for the games list and the picker
const watchLine = (id) => (isDm(id) ? 'Just the two of you.' : `In ${chatName(id)}. Anyone in this chat can watch.`);
export const gameName = (g) => NAMES[g?.kind] || 'Game';

// Battleship (2.6): the game as this phone may see it. Ships I've just placed count straight away; a shot
// that's still sending doesn't, as only the server knows what it hit.
export function bsNow(g) {
  const s = bs.replay(g.moves.map((m) => m.m)), no = playerNo(g, meId());
  return g.pending?.m.f && no && !s.fleets[no - 1] ? bs.play(s, g.pending.m, no) : s;
}
// While ships are being placed: me if mine aren't yet, else whoever we're waiting for
function bsToMove(g) {
  const s = bsNow(g), me = playerNo(g, meId());
  if (!bs.placing(s)) return playerId(g, s.next);
  return me && !s.fleets[me - 1] ? meId() : playerId(g, s.fleets[0] ? 2 : 1);
}

// Pool: the table as it stands (the server's result for the newest shot), my unsent shot included
const poolCache = new Map();
// Mini golf (2.1): the game so far, with my putt that's still sending
const golfCache = new Map();
export function golfNow(g) {
  const key = `${g.moves.length}:${g.pending ? 1 : 0}`;
  const hit = golfCache.get(g.id);
  if (hit?.key === key) return hit.s;
  const s = golf.current(g.moves.map((m) => m.m).concat(g.pending ? [g.pending.m] : []), g.course || golf.CLASSIC);
  golfCache.set(g.id, { key, s });
  return s;
}
export function poolNow(g) {
  const key = `${g.moves.length}:${g.moves[g.moves.length - 1]?.m?.r?.h || ''}:${g.pending?.clientId || ''}`;
  const hit = poolCache.get(g.id);
  if (hit?.key === key) return hit.s;
  let s = pool.current(g.moves.map((m) => m.m), g.id, g.rules || 1);
  if (g.pending && g.status === 'active') {
    const shot = pool.parse(g.pending.m);
    if (shot && pool.legal(s, shot)) s = pool.play(s, shot);
  }
  poolCache.set(g.id, { key, s });
  return s;
}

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
    if (g.pending) return g.kind === 'pool' ? 'Sending your shot…' : g.kind === 'golf' ? 'Sending your putt…' : g.kind === 'bs' ? (g.pending.m.f ? 'Sending your ships…' : 'Sending your shot…') : 'Sending your move…';
    const t = toMove(g);
    if (g.kind === 'pool' && t === meId() && poolNow(g).hand) return 'Your turn: ball in hand';
    if (g.kind === 'golf') { const gs = golfNow(g), h = `hole ${gs.hole + 1} of ${gs.course.length}`; return t === meId() ? `Your putt, ${h}` : `${first(t)}’s putt, ${h}`; }
    if (g.kind === 'bs') {
      const s = bsNow(g), l = s.last;
      if (bs.placing(s)) return t === meId() ? 'Place your ships' : !isPlayer(g) && !s.fleets[0] && !s.fleets[1] ? 'Both are placing their ships' : `Waiting for ${first(t)} to place ships`;
      if (l?.r) { // a hit: the same player shoots again
        const what = l.k === undefined ? 'hit' : `sank the ${bsv.shipName(l.k)}`;
        return t === meId() ? `You ${what}! Shoot again` : `${first(t)} ${what} and shoots again`;
      }
    }
    return t === meId() ? 'Your turn' : `${first(t)}’s turn`;
  }
  if (g.kind === 'golf' && g.result !== 'resign') { // the scores
    const s = golfNow(g), a = golf.total(s, 1), b = golf.total(s, 2);
    if (g.result === 'draw' || s.draw) return `A draw, ${a} each`;
    const [w, l] = g.winner === g.first ? [a, b] : [b, a];
    return g.winner === meId() ? `You won, ${w} to ${l}` : `${first(g.winner)} won, ${w} to ${l}`;
  }
  if (g.result === 'draw') return 'A draw';
  if (g.result === 'resign') { const loser = other(g, g.winner); return loser === meId() ? `You resigned. ${first(g.winner)} won` : `${first(loser)} resigned. ${who(g.winner)} won`; }
  if (g.kind === 'pool') {
    const why = poolNow(g).why, loser = other(g, g.winner);
    if (why === 'eight') return g.winner === meId() ? 'You potted the 8 and won' : `${first(g.winner)} potted the 8 and won`;
    if (why === 'eight-early' || why === 'eight-foul') {
      const what = why === 'eight-early' ? 'potted the 8 too early' : 'fouled on the 8';
      return loser === meId() ? `You ${what}. ${first(g.winner)} won` : `${first(loser)} ${what}. ${who(g.winner)} won`;
    }
  }
  return g.winner === meId() ? 'You won' : `${first(g.winner)} won`;
}
const tone = (g) => (myTurn(g) || (g.status === 'invited' && g.players[1] === meId()) ? 'go' : g.status === 'over' ? (g.winner === meId() ? 'won' : 'done') : '');

// ---------- the board ----------
function boardHtml(g, { mini = false, drop = -1 } = {}) {
  if (g.kind === 'pool') return miniTable(poolNow(g)); // the full table is a canvas (poolview.js)
  if (g.kind === 'golf') return miniCourse(golfNow(g)); // and the course (golfview.js)
  if (g.kind === 'bs') return bsv.miniSea(bsNow(g), isPlayer(g) ? 3 - playerNo(g, meId()) : 1); // my shots, or the first player's sea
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
  if (g.kind === 'pool') { // their group (solids or stripes) and how many they have left
    const s = poolNow(g), no = playerNo(g, id), grp = pool.groupOf(s, no);
    const left = grp ? pool.left(s, grp).length : 0;
    const tag = won ? 'Won' : !grp ? 'Open table' : left ? `${left} left` : 'On the 8';
    return `<div class="g-player${turn ? ' turn' : ''}${won ? ' won' : ''}"><span class="pool-chip ${grp ? groupName(grp) : 'open'}" title="${grp ? groupName(grp) : 'Open table'}"></span>${avatar(u)}<span class="g-who"><b>${esc(who(id))}</b><span class="g-tag">${tag}</span></span></div>`;
  }
  if (g.kind === 'golf') { // their ball's colour, strokes on this hole and in all
    const s = golfNow(g), no = playerNo(g, id), k = golf.onHole(s, no);
    const tag = won ? `Won with ${golf.total(s, no)}` : g.status === 'over' ? `${golf.total(s, no)} in all` : s.done[no - 1] ? (s.strokes[no - 1][s.hole] >= golf.limitOf(golf.holeOf(s)) && s.last?.picked && s.last.p === no ? 'Picked up' : 'Holed out') : `${k ? `${k} on this hole · ` : ''}${golf.total(s, no)} in all`;
    return `<div class="g-player${turn ? ' turn' : ''}${won ? ' won' : ''}"><span class="golf-chip" style="--c:${BALL_COLOURS[no - 1]}"></span>${avatar(u)}<span class="g-who"><b>${esc(who(id))}</b><span class="g-tag">${tag}</span></span></div>`;
  }
  if (g.kind === 'bs') {
    const s = bsNow(g), no = playerNo(g, id), n = bs.afloat(s, no);
    const tag = won ? 'Won' : g.status === 'active' && bs.placing(s) ? (s.fleets[no - 1] ? 'Ready' : 'Placing ships') : `${n} ship${n === 1 ? '' : 's'} left`;
    return `<div class="g-player${turn ? ' turn' : ''}${won ? ' won' : ''}">${avatar(u)}<span class="g-who"><b>${esc(who(id))}</b><span class="g-tag">${tag}</span></span></div>`;
  }
  return `<div class="g-player${turn ? ' turn' : ''}${won ? ' won' : ''}"><span class="disc ${pieceOf(g, id)}"></span>${avatar(u)}<span class="g-who"><b>${esc(who(id))}</b>${turn ? '<span class="g-tag">To play</span>' : won ? '<span class="g-tag">Won</span>' : ''}</span></div>`;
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
let sheet = null, sheetId = null, shownMoves = -1, poolView = null, golfView = null, bsBoard = null;
export function openGame(id) {
  const g = state.games.get(+id);
  if (!g) { // older than the list the app keeps: ask for it
    op('game.get', { id: +id }).then((r) => { if (r.ok && r.g) openGame(r.g.id); else toast(r.error || 'That game is gone.'); });
    return;
  }
  if (sheet && !sheet.closed) sheet.close();
  sheetId = g.id; shownMoves = -1;
  sheet = openSheet({ className: `game-sheet${g.kind === 'pool' ? ' pool' : g.kind === 'golf' ? ' golf' : g.kind === 'bs' ? ' bs' : ''}`, onClose: () => { stopAim(); poolView?.destroy(); poolView = null; golfView?.destroy(); golfView = null; bsBoard = null; sheet = null; sheetId = null; syncView(); } });
  sheet.body.addEventListener('click', onSheetClick);
  sheet.body.addEventListener('keydown', onBoardKey);
  renderSheet();
  syncView();
  const focus = sheet.body.querySelector('.c4-col:not([disabled])');
  if (focus && matchMedia('(pointer: fine)').matches) focus.focus({ preventScroll: true });
}

function sideHtml(g) {
  const watching = !isPlayer(g);
  return `<div class="g-players">${playerHtml(g, g.first)}${playerHtml(g, second(g))}</div>
        <p class="g-status ${tone(g)}" role="status" aria-live="polite">${esc(statusText(g))}${watching && g.status === 'active' ? ' <span class="g-live">Live</span>' : ''}</p>
        ${watching ? '<p class="help">You’re watching. Only the two players can move.</p>' : g.status === 'active' && !myTurn(g) && !g.pending ? '<p class="help">You’ll get a notification when it’s your turn, if you leave this screen.</p>' : ''}
        <div class="g-actions">${actionsHtml(g)}</div>`;
}

// Mini golf's scorecard: each of the game's holes, its par and strokes, the hole being played marked.
// rows: [{ no, label }], the rules' player number and who it is.
function scorecard(s, rows) {
  const holes = s.course.map((i) => golf.HOLES[i]), now = (i) => (i === s.hole && !golf.over(s) ? 'now' : '');
  const cell = (no, i) => (s.strokes[no - 1][i] == null ? '' : s.strokes[no - 1][i]);
  const row = ({ no, label }) => `<tr><th scope="row"><span class="golf-chip" style="--c:${BALL_COLOURS[no - 1]}"></span>${esc(label)}</th>${holes.map((_, i) => `<td class="${now(i)}">${cell(no, i)}</td>`).join('')}<td class="sum">${golf.total(s, no)}</td></tr>`;
  return `<table class="golf-card"><caption class="sr-only">Scorecard</caption>
    <thead><tr><th scope="col">Hole</th>${holes.map((h, i) => `<th scope="col" class="${now(i)}" title="${esc(h.name)}">${i + 1}</th>`).join('')}<th scope="col" class="sum">All</th></tr>
    <tr class="par"><th scope="row">Par</th>${holes.map((h) => `<td>${h.par}</td>`).join('')}<td class="sum">${golf.parOf(s.course)}</td></tr></thead>
    <tbody>${rows.map(row).join('')}</tbody></table>`;
}
const scorecardHtml = (g) => scorecard(golfNow(g), [g.first, second(g)].map((id) => ({ no: playerNo(g, id), label: who(id) })));

// Mini golf keeps its canvas between updates too (a putt may be playing back)
function renderGolf(g) {
  const watching = !isPlayer(g);
  sheet.setHead(`<div class="grow"><h2>${esc(gameName(g))}</h2><div class="sub">${esc(first(g.players[0]))} and ${esc(first(g.players[1]))}, in ${esc(chatName(g.chat))} · ${golfNow(g).course.length} holes${watching ? ' · watching' : ''}</div></div>`);
  if (!golfView || golfView.gameId !== g.id) {
    golfView?.destroy();
    sheet.body.innerHTML = `<div class="game-wrap golf"><div class="game-side"></div><div class="game-board golf-board"></div><div class="golf-score"></div></div>`;
    golfView = createGolfView(sheet.body.querySelector('.golf-board'), {
      onShoot: (shot) => {
        aimLast = null; clearTimeout(aimTimer); clearTimeout(aimAlive);
        const cur = state.games.get(g.id);
        if (cur) op('game.move', { id: cur.id, seq: cur.moves.length, move: shot, clientId: newId() });
      },
      onAim: (v) => sendAim(g.id, v),
      name: (no) => who(playerId(g, no)),
      mine: (no) => playerId(g, no) === meId(),
    });
    golfView.gameId = g.id;
  }
  sheet.body.querySelector('.game-side').innerHTML = sideHtml(g);
  sheet.body.querySelector('.golf-score').innerHTML = g.status === 'invited' ? '' : scorecardHtml(g); // under the course, so the course comes first on a phone
  golfView.update(g, { me: playerNo(g, meId()), myTurn: myTurn(g) });
}

// Battleship: my ships before I've said I'm ready (kept while the app is open, so closing the game doesn't
// lose them), the square I'm aiming at, and the board around them. A redraw waits while a ship is being dragged.
const bsDrafts = new Map();
const draftOf = (g) => { if (!bsDrafts.has(g.id)) bsDrafts.set(g.id, bs.randomFleet()); return bsDrafts.get(g.id); };
function renderBattle(g) {
  const watching = !isPlayer(g), s = bsNow(g), me = playerNo(g, meId());
  sheet.setHead(`<div class="grow"><h2>${esc(gameName(g))}</h2><div class="sub">${esc(first(g.players[0]))} and ${esc(first(g.players[1]))}, in ${esc(chatName(g.chat))}${watching ? ' · watching' : ''}</div></div>`);
  if (!bsBoard) {
    sheet.body.innerHTML = '<div class="game-wrap bs"><div class="game-side"></div><div class="game-board bs-board"></div></div>';
    const el = sheet.body.querySelector('.bs-board');
    bsBoard = { el, aim: -1, drag: bsv.wirePlacing(el, { get: () => bsDrafts.get(sheetId), set: (f) => { bsDrafts.set(sheetId, f); renderSheet(); } }) };
  }
  const { el } = bsBoard;
  sheet.body.querySelector('.game-side').innerHTML = sideHtml(g);
  if (bsBoard.drag.busy() && !s.fleets[me - 1] && g.status === 'active') return;
  if (me && bsBoard.aim in s.shots[me - 1]) bsBoard.aim = -1;
  el.hidden = g.status !== 'active' && g.status !== 'over';
  const key = ['ship', 'cell'].map((k) => (document.activeElement?.dataset?.[k] && el.contains(document.activeElement) ? `[data-${k}="${document.activeElement.dataset[k]}"]` : '')).join('');
  el.innerHTML = bsv.boardHtml({ s, me, nameOf: (no) => first(playerId(g, no)), live: g.status === 'active', myTurn: myTurn(g), aim: bsBoard.aim, pending: g.pending?.m, draft: me && g.status === 'active' && !s.fleets[me - 1] ? draftOf(g) : null });
  if (key) el.querySelector(key)?.focus({ preventScroll: true });
}
function onBattleClick(e, g) {
  const s = bsNow(g), sq = e.target.closest('[data-cell]'), ship = e.target.closest('[data-ship]');
  const send = (m) => op('game.move', { id: g.id, seq: g.moves.length, move: m, clientId: newId() });
  if (!myTurn(g)) return;
  if (ship) { if (!bsBoard.drag.dragged()) { bsDrafts.set(g.id, bsv.turnShip(draftOf(g), +ship.dataset.ship)); renderSheet(); } return; }
  if (e.target.closest('[data-shuffle]')) { bsDrafts.set(g.id, bs.randomFleet()); return renderSheet(); }
  if (e.target.closest('[data-ready]')) return send({ f: draftOf(g) });
  const c = sq ? +sq.dataset.cell : e.target.closest('[data-fire]') ? bsBoard.aim : -1;
  if (c < 0 || c in s.shots[playerNo(g, meId()) - 1]) return;
  if (sq && c !== bsBoard.aim) { bsBoard.aim = c; return renderSheet(); } // the first tap aims, a second on the same square fires
  bsBoard.aim = -1;
  send({ c });
}
function onBattleKey(e, g) {
  const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  const sq = e.target.closest?.('[data-cell]'), ship = e.target.closest?.('[data-ship]');
  if (!by || !(sq || ship)) return;
  e.preventDefault();
  if (ship) { bsDrafts.set(g.id, bsv.moveShip(draftOf(g), +ship.dataset.ship, ...by)); return renderSheet(); }
  const x = (+sq.dataset.cell % bs.SIZE) + by[0], y = Math.floor(+sq.dataset.cell / bs.SIZE) + by[1];
  if (x < 0 || y < 0 || x >= bs.SIZE || y >= bs.SIZE) return;
  const to = sheet.body.querySelector(`[data-cell="${y * bs.SIZE + x}"]`);
  sq.tabIndex = -1; to.tabIndex = 0; to.focus({ preventScroll: true });
}

// Pool keeps its canvas between updates (a shot may be playing back); only the words around it change
function renderPool(g) {
  const watching = !isPlayer(g);
  sheet.setHead(`<div class="grow"><h2>${esc(gameName(g))}</h2><div class="sub">${esc(first(g.players[0]))} and ${esc(first(g.players[1]))}, in ${esc(chatName(g.chat))}${watching ? ' · watching' : ''}</div></div>`);
  if (!poolView || poolView.gameId !== g.id) {
    poolView?.destroy();
    sheet.body.innerHTML = `<div class="game-wrap pool"><div class="game-side"></div><div class="game-board pool-board"></div></div>`;
    poolView = createPoolView(sheet.body.querySelector('.pool-board'), {
      onShoot: (shot) => {
        aimLast = null; clearTimeout(aimTimer); clearTimeout(aimAlive); // the shot itself shows them the rest
        const cur = state.games.get(g.id);
        if (cur) op('game.move', { id: cur.id, seq: cur.moves.length, move: shot, clientId: newId() });
      },
      onAim: (v) => sendAim(g.id, v),
      onMismatch: reportMismatch,
      name: (no) => who(playerId(g, no)),
      mine: (no) => playerId(g, no) === meId(),
    });
    poolView.gameId = g.id;
  }
  sheet.body.querySelector('.game-side').innerHTML = sideHtml(g);
  poolView.update(g, { me: playerNo(g, meId()), myTurn: myTurn(g) });
}

// ---------- live aiming (1.10) ----------
// While it's my shot, where I'm aiming goes to everyone with the game open, about 12 times a second at
// most, and again every few seconds while I hold still (so they know I'm still there). Nothing is
// stored: it's only for watching. Closing the game tells them I've gone.
const AIM_MS = 80, AIM_ALIVE_MS = 4000;
let aimLast = null, aimSentAt = 0, aimTimer = 0, aimAlive = 0, aimGame = null;
function sendAim(id, v) {
  aimGame = id; aimLast = v;
  const wait = AIM_MS - (Date.now() - aimSentAt);
  if (wait <= 0) flushAim();
  else if (!aimTimer) aimTimer = setTimeout(flushAim, wait);
}
function flushAim() {
  clearTimeout(aimTimer); aimTimer = 0;
  if (!aimLast || aimGame == null || document.hidden) return;
  aimSentAt = Date.now();
  wsSend({ t: 'gameaim', id: aimGame, ...aimLast });
  clearTimeout(aimAlive);
  aimAlive = setTimeout(() => { const v = poolView || golfView; if (v && sheetId === aimGame && !v.busy) flushAim(); }, AIM_ALIVE_MS);
}
function stopAim() {
  clearTimeout(aimTimer); clearTimeout(aimAlive); aimTimer = aimAlive = 0;
  if (aimLast && aimGame != null) wsSend({ t: 'gameaim', id: aimGame, gone: true });
  aimLast = null; aimGame = null;
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (aimLast && aimGame != null) wsSend({ t: 'gameaim', id: aimGame, gone: true }); } else flushAim(); });
on('gameaim', (m) => {
  const g = state.games.get(m.id);
  const v = poolView || golfView;
  if (!v || sheetId !== m.id || !g || m.by === meId() || g.status !== 'active') return;
  if (!m.gone && toMove(g) !== m.by) return; // only the player whose shot it is
  v.remote(m);
});

// A line in the developer console's App errors, like the app's own error reports (up to 10 a session)
let logged = 0;
export function clientLog(msg, where) {
  if (logged++ >= 10 || !navigator.onLine) return;
  fetch('/api/clientlog', {
    method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ msg: String(msg).slice(0, 400), where, build: document.querySelector('meta[name=tabi-build]')?.content, screen: `${innerWidth}×${innerHeight} ${location.hash || '#map'}` }),
  }).catch(() => {});
}
// TA-30: this phone's replay of a shot ended differently from the server's. The table already shows the
// server's result; this puts the difference in the developer console.
const reportMismatch = ({ game, shot, phone, server }) => clientLog(`Pool shot replay mismatch: game ${game} shot ${shot}: phone ${phone}, server ${server}`, 'poolview.js');

function renderSheet() {
  const g = state.games.get(sheetId);
  if (!sheet || !g) return;
  if (g.kind === 'pool') return renderPool(g);
  if (g.kind === 'golf') return renderGolf(g);
  if (g.kind === 'bs') return renderBattle(g);
  const n = g.moves.length + (g.pending ? 1 : 0);
  const s = boardOf(g);
  const drop = shownMoves >= 0 && n === shownMoves + 1 ? s.last : -1; // animate only the newest piece, not a whole resync
  shownMoves = n;
  const watching = !isPlayer(g);
  sheet.setHead(`<div class="grow"><h2>${esc(gameName(g))}</h2><div class="sub">${esc(first(g.players[0]))} and ${esc(first(g.players[1]))}, in ${esc(chatName(g.chat))}${watching ? ' · watching' : ''}</div></div>`);
  sheet.body.innerHTML = `<div class="game-wrap">
      <div class="game-side">${sideHtml(g)}</div>
      <div class="game-board">${boardHtml(g, { drop })}</div>
    </div>`;
}

function move(col) {
  const g = state.games.get(sheetId);
  if (!g || g.kind !== 'c4' || !myTurn(g)) return;
  if (!c4.legal(boardOf(g), col)) return;
  op('game.move', { id: g.id, seq: g.moves.length, move: col, clientId: newId() });
}
function onBoardKey(e) {
  const g = state.games.get(sheetId);
  if (g?.kind === 'bs') return onBattleKey(e, g);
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
  if (g.kind === 'bs' && e.target.closest('.bs-board')) return onBattleClick(e, g);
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

on('solo', () => {
  if (lobby && !lobby.closed) renderLobby();
  if (picker && !picker.closed) renderPicker();
  if (soloGolf?.view && golf.over(soloGolf.view.state)) renderSoloGolf(); // the leaderboard on the end card
});
const endedSeen = new Set();
on('games', (d) => {
  // A game in the open games list's chat just ended: the leaderboard has changed (2.1.0)
  const g = d?.id && state.games.get(d.id);
  if (g && g.status === 'over' && !endedSeen.has(g.id)) {
    endedSeen.add(g.id);
    if (lobby && !lobby.closed && g.chat === lobbyChat && !d.local) loadStandings(lobbyChat);
  }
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
  lobby = openSheet({ title: 'Games', sub: watchLine(chat), className: 'games-sheet', onClose: () => { lobby = null; } });
  lobby.body.addEventListener('click', onLobbyClick);
  renderLobby();
  loadStandings(chat);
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
      ${picking ? `<h3>Who do you want to play ${PLAY_WITH[picking] || 'this'} with?</h3>
        ${pickList(picking, others, online)}
        <button class="btn" data-pick-cancel>Cancel</button>`
      : `<h3>Challenge someone to</h3><div class="g-kinds">${Object.entries(NAMES).map(([k, n]) => `<button class="btn primary" data-pick="${k}" ${others.length ? '' : 'disabled'}>${icon('game')}${n}</button>`).join('')}</div>`}
    </section>
    ${groups.filter(([, gs]) => gs.length).map(([title, gs]) => `<section class="g-sec"><h3>${title}</h3>${gs.map(rowHtml).join('')}</section>`).join('')}
    ${picking ? '' : standingsHtml(chat)}
    ${picking ? '' : soloHtml()}
    ${results.length ? `<section class="g-sec"><h3>Recent results</h3><ul class="g-results">${results.map((g) => `<li><button data-open="${g.id}"><span class="grow">${esc(resultLine(g))}</span><time>${esc(ago(g.endedAt || g.updatedAt))}</time></button></li>`).join('')}</ul></section>` : ''}
    ${!list.length && !picking ? '<p class="help g-empty">No games here yet. Challenge someone, and everyone in this chat can watch.</p>' : ''}
    ${picking ? '' : '<p class="g-check"><button class="btn ghost small" data-pool-check>Check pool on this phone</button></p>'}`;
}
function resultLine(g) {
  const [a, b] = g.players;
  if (g.result === 'draw') return `${who(a)} and ${who(b).toLowerCase() === 'you' ? 'you' : first(b)} drew`;
  const loser = other(g, g.winner);
  return `${who(g.winner)} beat ${loser === meId() ? 'you' : first(loser)}${g.result === 'resign' ? ' (resigned)' : ''}`;
}
// Who to play: everyone else in the chat, and for mini golf, on your own first (2.1.0)
function pickList(kind, others, online) {
  const solo = kind === 'golf' ? `<button class="g-pick-btn g-pick-solo" data-golf-solo><span class="golf-icon" aria-hidden="true"></span><span class="grow">On your own<small>3 or 4 holes. Your best goes on the trip leaderboard.</small></span></button>` : '';
  const people = others.map((u) => `<button class="g-pick-btn" data-vs="${u.id}">${avatar(u)}<span class="grow">${esc(u.name)}</span>${online.has(u.id) ? '<span class="tag">Online</span>' : ''}</button>`).join('');
  return `${solo || people ? `<div class="g-pick">${solo}${people}</div>` : ''}${others.length ? '' : `<p class="help">${solo ? 'Nobody else is in this chat yet, so it’s just you for now.' : 'Nobody else is in this chat yet.'}</p>`}`;
}
async function onLobbyClick(e) {
  if (e.target.closest('[data-golf-solo]')) { lobby.close(); return openGolfSolo(); }
  const st = e.target.closest('[data-st-kind]');
  if (st) { standingsKind = st.dataset.stKind; return renderLobby(); }
  if (e.target.closest('[data-st-more]')) { standingsAll = !standingsAll; return renderLobby(); }
  const pick = e.target.closest('[data-pick]');
  if (pick) { picking = pick.dataset.pick || 'c4'; return renderLobby(); }
  if (e.target.closest('[data-pick-cancel]')) { picking = false; return renderLobby(); }
  if (e.target.closest('[data-pool-check]')) return (await import('./poolcheck.js')).openPoolCheck();
  if (e.target.closest('[data-temari]')) { lobby.close(); return openTemari(); }
  const vs = e.target.closest('[data-vs]');
  if (vs) { const kind = picking || 'c4'; lobby.close(); return challenge(+vs.dataset.vs, lobbyChat, kind); }
  const o = e.target.closest('[data-open]');
  if (o) openGame(+o.dataset.open);
}

// ---------- the games leaderboard (2.1.0, TA-61) ----------
// Who has won the most games in this chat, all time: from the server (the app only keeps two weeks of
// finished games), fetched when the list opens and again when a game in this chat ends. All games
// together, or one at a time.
const standings = new Map(); // chat → [{ userId, won, lost, drawn, kinds: { c4: { won, lost, drawn }, … } }]
let standingsKind = 'all', standingsAll = false;
async function loadStandings(chat) {
  const r = await op('game.standings', { chat });
  if (!r.ok || !Array.isArray(r.list)) return; // offline: keep what we had
  standings.set(chat, r.list);
  if (lobby && !lobby.closed && lobbyChat === chat) renderLobby();
}
const played = (x) => x.won + x.lost + x.drawn;
const winRate = (x) => (played(x) ? (x.won + x.drawn / 2) / played(x) : 0);
export function rankStandings(list, kind = 'all') {
  const of = (r) => (kind === 'all' ? r : r.kinds?.[kind] || { won: 0, lost: 0, drawn: 0 });
  const rows = list.map((r) => ({ userId: r.userId, ...of(r) })).filter((x) => played(x) > 0)
    .sort((a, b) => b.won - a.won || winRate(b) - winRate(a) || a.lost - b.lost || who(a.userId).localeCompare(who(b.userId)));
  // The same record shares a place
  rows.forEach((x, i) => { const p = rows[i - 1]; x.rank = p && p.won === x.won && p.lost === x.lost && p.drawn === x.drawn ? p.rank : i + 1; });
  return rows;
}
function standingsHtml(chat) {
  const list = standings.get(chat);
  if (!list?.length) return '';
  const kinds = Object.keys(NAMES).filter((k) => list.some((r) => r.kinds?.[k]));
  const kind = kinds.includes(standingsKind) ? standingsKind : 'all';
  const rows = rankStandings(list, kind);
  const shown = standingsAll || rows.length <= 6 ? rows : rows.slice(0, 5);
  const line = (x) => `${played(x)} played · ${x.lost} lost${x.drawn ? ` · ${x.drawn} drawn` : ''}`;
  return `<section class="g-sec g-standings"><h3>Leaderboard</h3>
    ${kinds.length > 1 ? `<div class="seg g-st-kinds" role="group" aria-label="Which game">${['all', ...kinds].map((k) => `<button type="button" data-st-kind="${k}" aria-pressed="${k === kind}">${k === 'all' ? 'All' : NAMES[k]}</button>`).join('')}</div>` : `<p class="help">${NAMES[kinds[0]]} games played in this chat.</p>`}
    <ol class="tm-board g-st-list">${shown.map((x) => `<li class="${x.userId === meId() ? 'me' : ''}"><span class="tm-rank num">${x.rank}</span>${avatar(userById(x.userId))}<span class="grow">${esc(who(x.userId))}<small>${line(x)}</small></span><b class="num">${x.won}</b><small class="g-st-w">${x.won === 1 ? 'win' : 'wins'}</small></li>`).join('')}</ol>
    ${rows.length > shown.length || standingsAll && rows.length > 6 ? `<button type="button" class="btn ghost small g-st-more" data-st-more>${standingsAll ? 'Show the top 5' : `Show all ${rows.length}`}</button>` : ''}
  </section>`;
}

// One-player games: Temari and mini golf, each with my best and the top of its trip leaderboard
function soloHtml() {
  const list = state.solo?.temari || [], golfs = state.solo?.golf || [];
  const mine = list.find((r) => r.userId === meId()), myGolf = golfs.find((r) => r.userId === meId());
  return `<section class="g-sec g-solo"><h3>On your own</h3>
    <div class="g-solo-row"><span class="tm-icon" aria-hidden="true"></span>
      <span class="grow"><b>Temari</b><span class="g-row-status">${mine ? `Your best: ${mine.best.toLocaleString('en-US')}${list[0]?.userId === meId() ? ', the trip record' : ''}` : 'Clear the chain of thread balls before it reaches the torii.'}</span></span>
      <button class="btn primary small" data-temari>${icon('play')}Play</button></div>
    ${list.length ? `<details class="g-solo-board"><summary>Temari leaderboard</summary>${temariBoard(10)}</details>` : ''}
    <div class="g-solo-row"><span class="golf-icon" aria-hidden="true"></span>
      <span class="grow"><b>Mini golf</b><span class="g-row-status">${myGolf ? `Your best: ${parWords(myGolf.best)} over ${myGolf.level} holes${golfs[0]?.userId === meId() ? ', the trip record' : ''}` : '3 or 4 holes picked at random, scored against par.'}</span></span>
      <button class="btn primary small" data-golf-solo>${icon('play')}Play</button></div>
    ${golfs.length ? `<details class="g-solo-board"><summary>Mini golf leaderboard</summary>${golfBoardHtml(10)}</details>` : ''}
  </section>`;
}

// ---------- mini golf on your own (2.1.0) ----------
// A round of 3 or 4 holes picked at random, played on this phone with the same view as a game for two.
// When it's done, the holes and every putt go to the server, which replays them for the score (strokes
// against par, lower is better) and puts my best on the trip leaderboard. Offline, it's sent later.
export const parWords = (d) => (d < 0 ? `${-d} under par` : d > 0 ? `${d} over par` : 'level par');
const parShort = (d) => (d < 0 ? `−${-d}` : d > 0 ? `+${d}` : 'Par');
export function golfBoardHtml(n = 10) {
  const list = (state.solo?.golf || []).slice(0, n);
  if (!list.length) return '<p class="help">No rounds yet. Be the first on the trip leaderboard.</p>';
  return `<ol class="tm-board">${list.map((r, i) => `<li class="${r.userId === meId() ? 'me' : ''}"><span class="tm-rank num">${i + 1}</span>${avatar(userById(r.userId))}<span class="grow">${esc(who(r.userId))}<small>${r.level} holes</small></span><b class="num" title="${esc(parWords(r.best))}">${parShort(r.best)}</b></li>`).join('')}</ol>`;
}
let soloGolf = null; // { sheet, view, g, sent }
export function openGolfSolo() {
  if (soloGolf?.sheet && !soloGolf.sheet.closed) soloGolf.sheet.close();
  const sh = openSheet({ title: 'Mini golf', sub: 'On your own: 3 or 4 holes picked at random. Your best goes on the trip leaderboard.', className: 'game-sheet golf golf-solo', onClose: () => { soloGolf?.view?.destroy(); soloGolf = null; } });
  soloGolf = { sheet: sh, view: null, g: null, sent: false };
  sh.body.addEventListener('click', (e) => { if (e.target.closest('[data-solo-again]')) newSoloRound(); });
  newSoloRound();
  return soloGolf;
}
function newSoloRound() {
  const me = meId(), sg = soloGolf;
  sg.g = { id: 'solo', kind: 'golf', status: 'active', players: [me], first: me, course: golf.pickCourse(), moves: [], pending: null };
  sg.sent = false; sg.result = null;
  sg.view?.destroy();
  sg.sheet.body.innerHTML = '<div class="game-wrap golf"><div class="game-side"></div><div class="game-board golf-board"></div><div class="golf-score"></div></div>';
  sg.view = createGolfView(sg.sheet.body.querySelector('.golf-board'), {
    onShoot: (shot) => { sg.g.moves.push({ m: shot }); sg.view.update(sg.g, { me: 1, myTurn: true }); },
    onSettle: () => { if (soloGolf === sg) renderSoloGolf(); },
    name: () => 'You', mine: () => true,
  });
  sg.view.update(sg.g, { me: 1, myTurn: true });
  renderSoloGolf();
}
function renderSoloGolf() {
  const sg = soloGolf, s = sg.view.state, body = sg.sheet.body;
  const d = golf.toPar(s), u = userById(meId());
  if (golf.over(s) && !sg.sent) sendSoloRound(s);
  const done = golf.over(s), rec = sg.result;
  body.querySelector('.game-side').innerHTML = done
    ? `<div class="golf-done" role="status"><h3>Round over</h3>
        <p class="tm-final"><b class="num">${golf.total(s, 1)}</b> strokes, ${parWords(d)}${sg.best ? '<span class="tag">Your best</span>' : ''}</p>
        <p class="help" data-record>${rec?.record ? 'A new trip record! It’s in the trip chat.' : rec?.queued ? 'Saved. It goes on the leaderboard when you’re back online.' : ''}</p>
        ${golfBoardHtml(5)}
        <div class="g-actions"><button class="btn primary" data-solo-again>${icon('restore')}Play again</button></div></div>`
    : `<div class="g-players"><div class="g-player turn"><span class="golf-chip" style="--c:${BALL_COLOURS[0]}"></span>${avatar(u)}<span class="g-who"><b>You</b><span class="g-tag">${golf.onHole(s, 1) ? `${golf.onHole(s, 1)} on this hole · ` : ''}${golf.total(s, 1)} in all</span></span></div></div>
      <p class="g-status" role="status" aria-live="polite">${s.hole || s.done[0] ? `${parWords(d)} so far` : `${s.course.length} holes, par ${golf.parOf(s.course)}`}</p>`;
  body.querySelector('.golf-score').innerHTML = scorecard(s, [{ no: 1, label: 'You' }]);
}
async function sendSoloRound(s) {
  const sg = soloGolf;
  sg.sent = true;
  const d = golf.toPar(s), prev = (state.solo?.golf || []).find((r) => r.userId === meId())?.best;
  sg.best = prev == null || d < prev;
  const r = await op('solo.score', { game: 'golf', course: s.course, moves: sg.g.moves.map((m) => m.m), score: d, level: s.course.length, clientId: newId() });
  if (!r.ok && !r.queued) toast(r.error || 'Couldn’t save that round.');
  if (soloGolf !== sg) return;
  sg.result = r;
  renderSoloGolf();
}
export const currentGolfSolo = () => soloGolf; // tests

// ---------- the game button by the message box (1.10) ----------
// Like iMessage's apps: pick a game, then who to play, and the challenge goes into this conversation.
let picker = null, pickerChat = null, pickerKind = null;
export function openPicker(chat) {
  if (picker && !picker.closed) picker.close();
  pickerChat = chat; pickerKind = null;
  picker = openSheet({ title: 'Play a game', sub: watchLine(chat), className: 'games-sheet g-picker', onClose: () => { picker = null; } });
  picker.body.addEventListener('click', onPickerClick);
  renderPicker();
}
function renderPicker() {
  const c = state.chats.find((x) => x.id === pickerChat);
  const others = (c?.members || []).filter((id) => id !== meId()).map(userById).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  const online = new Set(state.online || []);
  if (pickerKind) {
    picker.body.innerHTML = `<section class="g-new"><h3>Who do you want to play ${PLAY_WITH[pickerKind] || 'this'} with?</h3>
      ${pickList(pickerKind, others, online)}
      <button class="btn" data-back>Back</button></section>`;
    return;
  }
  const best = (state.solo?.temari || []).find((r) => r.userId === meId())?.best;
  picker.body.innerHTML = `<div class="g-tiles">
      <button class="g-tile" data-kind="c4" ${others.length ? '' : 'disabled'}><span class="g-tile-art c4" aria-hidden="true"><i></i><i></i><i></i><i></i></span><b>Connect 4</b><span>Two players</span></button>
      <button class="g-tile" data-kind="pool" ${others.length ? '' : 'disabled'}><span class="g-tile-art pool" aria-hidden="true"><i></i></span><b>Pool</b><span>Two players</span></button>
      <button class="g-tile" data-kind="golf"><span class="g-tile-art golf" aria-hidden="true"><i></i></span><b>Mini golf</b><span>${others.length ? 'Two players, or on your own' : 'On your own'}</span></button>
      <button class="g-tile" data-kind="bs" ${others.length ? '' : 'disabled'}><span class="g-tile-art bs" aria-hidden="true"><i></i></span><b>Battleship</b><span>Two players</span></button>
      <button class="g-tile" data-temari><span class="g-tile-art temari" aria-hidden="true"></span><b>Temari</b><span>${best ? `Your best ${best.toLocaleString('en-US')}` : 'On your own'}</span></button>
    </div>
    ${others.length ? '' : '<p class="help">Two-player games need someone else in this chat.</p>'}
    <button class="btn ghost g-all" data-all>${icon('game')}All games in this chat${waitingOnMe(pickerChat) ? ` <span class="games-badge num">${waitingOnMe(pickerChat)}</span>` : ''}</button>`;
}
function onPickerClick(e) {
  if (e.target.closest('[data-golf-solo]')) { picker.close(); return openGolfSolo(); }
  const k = e.target.closest('[data-kind]');
  if (k && !k.disabled) { pickerKind = k.dataset.kind; return renderPicker(); }
  if (e.target.closest('[data-back]')) { pickerKind = null; return renderPicker(); }
  if (e.target.closest('[data-temari]')) { picker.close(); return openTemari(); }
  if (e.target.closest('[data-all]')) { const ch = pickerChat; picker.close(); return openLobby(ch); }
  const vs = e.target.closest('[data-vs]');
  if (vs) { const ch = pickerChat, kind = pickerKind; picker.close(); return challenge(+vs.dataset.vs, ch, kind); }
}

// ---------- a new trip record in a one-player game: its card in the trip chat ----------
// The server words a mini golf record "New Mini golf record: …" (2.1.0); anything else is Temari's
const soloGameOf = (m) => (/^New Mini golf record/.test(m.text || '') ? 'golf' : 'temari');
export function soloCardHtml(m) {
  const isGolf = soloGameOf(m) === 'golf';
  return `<div class="game-card solo" data-solo="${isGolf ? 'golf' : 'temari'}"><span class="g-card-icon ${isGolf ? 'golf-icon' : 'tm-icon'}" aria-hidden="true"></span>
    <span class="grow"><b>${esc(m.text || 'A new Temari record')}</b><span class="g-card-btns"><button class="btn small primary" data-solo-play>${icon('play')}Play ${isGolf ? 'mini golf' : 'Temari'}</button></span></span></div>`;
}
export function onSoloCardClick(e) {
  const card = e.target.closest('.game-card.solo');
  if (!card) return false;
  if (card.dataset.solo === 'golf') openGolfSolo(); else openTemari();
  return true;
}

export const currentPoolView = () => poolView; // tests and the developer console
export const currentGolfView = () => golfView;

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
