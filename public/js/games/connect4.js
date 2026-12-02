// Connect 4 rules, shared by the server (which checks every move) and the app (which draws the board and
// replays moves as they arrive). Whole numbers only and no page access, so both always agree.
//
// The board is 7 columns by 6 rows. Cell index = row * 7 + col, row 0 at the bottom. A move is a column
// number, 0 to 6. Player 1 moves first in a game's own terms; who that is in Tabi is the game's `first`.

export const COLS = 7;
export const ROWS = 6;
export const CELLS = COLS * ROWS;
const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]]; // across, up, diagonal up-right, diagonal down-right

export function newGame() {
  return { board: new Array(CELLS).fill(0), heights: new Array(COLS).fill(0), moves: 0, next: 1, winner: 0, line: [], draw: false, last: -1 };
}

export const over = (s) => s.winner !== 0 || s.draw;

// Can the player whose turn it is drop in this column?
export function legal(s, col) {
  return !over(s) && Number.isInteger(col) && col >= 0 && col < COLS && s.heights[col] < ROWS;
}

// Four in a row through this cell for its owner: the cells, or [] if none
function fourThrough(board, cell) {
  const who = board[cell];
  const c0 = cell % COLS, r0 = (cell - c0) / COLS;
  for (const [dc, dr] of DIRS) {
    const line = [cell];
    for (const sign of [1, -1]) {
      let c = c0 + dc * sign, r = r0 + dr * sign;
      while (c >= 0 && c < COLS && r >= 0 && r < ROWS && board[r * COLS + c] === who) {
        line.push(r * COLS + c);
        c += dc * sign; r += dr * sign;
      }
    }
    if (line.length >= 4) return line.sort((a, b) => a - b);
  }
  return [];
}

// The game after the player to move drops in `col`. Throws on an illegal move, so check legal() first.
export function play(s, col) {
  if (!legal(s, col)) throw new Error('illegal move');
  const board = s.board.slice(), heights = s.heights.slice();
  const cell = heights[col] * COLS + col;
  board[cell] = s.next;
  heights[col]++;
  const line = fourThrough(board, cell);
  const moves = s.moves + 1;
  return {
    board, heights, moves, last: cell, line,
    winner: line.length ? s.next : 0,
    draw: !line.length && moves === CELLS,
    next: s.next === 1 ? 2 : 1,
  };
}

// Replay a list of columns from an empty board. Stops at the first illegal move (`bad` = its index).
export function replay(cols) {
  let s = newGame();
  for (let i = 0; i < cols.length; i++) {
    if (!legal(s, cols[i])) return { ...s, bad: i };
    s = play(s, cols[i]);
  }
  return s;
}

// The row a piece dropped in this column would land in, or -1 if the column is full
export const landingRow = (s, col) => (s.heights[col] < ROWS ? s.heights[col] : -1);
