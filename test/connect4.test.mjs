// Connect 4 rules (public/js/games/connect4.js): every way to win, a full-board draw, and illegal moves.
// Move lists are strings of column numbers; player 1 makes the 1st, 3rd, 5th... move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newGame, play, replay, legal, over, landingRow, COLS, ROWS, CELLS } from '../public/js/games/connect4.js';

const cols = (s) => [...s].map(Number);
const cell = (c, r) => r * COLS + c;
const at = (...pairs) => pairs.map(([c, r]) => cell(c, r)).sort((a, b) => a - b);
function wins(moves, who, line) {
  const s = replay(cols(moves));
  assert.equal(s.bad, undefined, `${moves}: every move legal`);
  assert.equal(s.winner, who, `${moves}: winner`);
  assert.deepEqual(s.line, line, `${moves}: winning line`);
  assert.ok(over(s), `${moves}: game over`);
  assert.equal(s.moves, moves.length);
  return s;
}

test('pieces fall to the lowest free row and players alternate', () => {
  let s = newGame();
  assert.equal(s.next, 1);
  s = play(s, 3);
  assert.equal(s.board[cell(3, 0)], 1); assert.equal(s.next, 2);
  s = play(s, 3);
  assert.equal(s.board[cell(3, 1)], 2); assert.equal(s.last, cell(3, 1));
  assert.equal(landingRow(s, 3), 2); assert.equal(s.moves, 2);
  assert.equal(over(s), false);
});

test('four across wins: both corners, the middle, a gap filled last, and above the bottom row', () => {
  wins('0011223', 1, at([0, 0], [1, 0], [2, 0], [3, 0]));
  wins('6655443', 1, at([3, 0], [4, 0], [5, 0], [6, 0]));
  wins('1122334', 1, at([1, 0], [2, 0], [3, 0], [4, 0]));
  wins('4433221', 1, at([1, 0], [2, 0], [3, 0], [4, 0]));
  wins('3322441', 1, at([1, 0], [2, 0], [3, 0], [4, 0]));
  wins('12341626364', 1, at([1, 1], [2, 1], [3, 1], [4, 1]));
});

test('four up a column wins, for either player, at the bottom or the top', () => {
  wins('0101010', 1, at([0, 0], [0, 1], [0, 2], [0, 3]));
  wins('06161616', 2, at([6, 0], [6, 1], [6, 2], [6, 3]));
  wins('222323232', 1, at([2, 2], [2, 3], [2, 4], [2, 5]));
});

test('four on a rising diagonal wins', () => {
  wins('01123223633', 1, at([0, 0], [1, 1], [2, 2], [3, 3]));
  wins('34455656606', 1, at([3, 0], [4, 1], [5, 2], [6, 3]));
});

test('four on a falling diagonal wins, finished at an end or in the middle', () => {
  wins('3221611060500', 1, at([3, 0], [2, 1], [1, 2], [0, 3]));
  wins('31100002162', 1, at([3, 0], [2, 1], [1, 2], [0, 3])); // the last piece is (2,1), inside the line
});

test('a line longer than four counts, and is shown whole', () => {
  wins('00112255463', 1, at([0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]));
});

test('a full board with no four in a row is a draw', () => {
  const moves = '010003001311211522322526334344464466565565';
  assert.equal(moves.length, CELLS);
  const s = replay(cols(moves));
  assert.equal(s.bad, undefined);
  assert.equal(s.winner, 0);
  assert.equal(s.draw, true);
  assert.ok(over(s));
  assert.ok(Array.from({ length: COLS }, (_, c) => !legal(s, c)).every(Boolean), 'no moves left');
  assert.equal(replay(cols(moves.slice(0, -1))).draw, false, 'not a draw one move before the end');
});

test('illegal moves are refused', () => {
  const full = replay(cols('000000'));
  assert.equal(full.heights[0], ROWS);
  assert.equal(legal(full, 0), false, 'full column');
  assert.equal(landingRow(full, 0), -1);
  assert.throws(() => play(full, 0));
  for (const bad of [-1, 7, 3.5, '3', null, undefined, NaN]) assert.equal(legal(newGame(), bad), false, String(bad));
  assert.equal(legal(replay(cols('0101010')), 3), false, 'no moves after a win');
  assert.equal(replay(cols('0000000')).bad, 6, 'replay stops at the first illegal move');
  assert.equal(replay(cols('01010103')).bad, 7, 'replay stops at a move after the game is won');
});

test('replaying is the same as playing move by move', () => {
  const list = cols('010003001311211522322526334344464466565565'.slice(0, 30));
  let s = newGame();
  for (const c of list) s = play(s, c);
  assert.deepEqual(replay(list), s);
});
