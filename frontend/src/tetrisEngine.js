// Motor do Tetris (sem tela): tabuleiro 10x20, peças com 7-bag, rotação com pequenos "chutes" na parede, linhas e placar.
// Os dois jogadores usam a MESMA sequência de peças (semente = id da partida), então ninguém tem sorte a mais.
export const COLS = 10, ROWS = 20;
export const TYPES = 'IOTSZJL'; // o número da peça no tabuleiro é o índice + 1 (0 = vazio)

const BASE = {
  I: { n: 4, c: [[0, 1], [1, 1], [2, 1], [3, 1]] },
  O: { n: 2, c: [[0, 0], [1, 0], [0, 1], [1, 1]] },
  T: { n: 3, c: [[1, 0], [0, 1], [1, 1], [2, 1]] },
  S: { n: 3, c: [[1, 0], [2, 0], [0, 1], [1, 1]] },
  Z: { n: 3, c: [[0, 0], [1, 0], [1, 1], [2, 1]] },
  J: { n: 3, c: [[0, 0], [0, 1], [1, 1], [2, 1]] },
  L: { n: 3, c: [[2, 0], [0, 1], [1, 1], [2, 1]] },
};
export const ROT = {}; // ROT[tipo][giro] = células [x, y]
for (const t of TYPES) {
  const n = BASE[t].n;
  let cells = BASE[t].c;
  ROT[t] = [];
  for (let r = 0; r < 4; r++) { ROT[t].push(cells); cells = cells.map(([x, y]) => [n - 1 - y, x]); }
}
export const sizeOf = (t) => BASE[t].n;
const KICKS = [[0, 0], [-1, 0], [1, 0], [-2, 0], [2, 0], [0, -1]];
const LINE_SCORE = [0, 100, 300, 500, 800];

export const hashSeed = (str) => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
export function makeBag(seed) {
  let a = seed | 0, bag = [];
  const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return () => {
    if (!bag.length) { bag = [...TYPES]; for (let i = 6; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; } }
    return bag.pop();
  };
}

export const emptyBoard = () => Array.from({ length: ROWS }, () => new Array(COLS).fill(0));
// células fora do topo do tabuleiro (y < 0) não colidem; paredes e chão sim
export function collides(board, c) {
  for (const [dx, dy] of ROT[c.t][c.r]) {
    const x = c.x + dx, y = c.y + dy;
    if (x < 0 || x >= COLS || y >= ROWS) return true;
    if (y >= 0 && board[y][x]) return true;
  }
  return false;
}

function spawn(g) {
  const t = g.queue.shift();
  g.queue.push(g.next());
  g.cur = { t, r: 0, x: Math.floor((COLS - sizeOf(t)) / 2), y: t === 'I' ? -1 : 0 };
  if (collides(g.board, g.cur)) g.over = true; // não coube: tabuleiro lotado
}

export function newGame(seed) {
  const g = { board: emptyBoard(), next: makeBag(seed), queue: [], cur: null, score: 0, lines: 0, over: false };
  g.queue.push(g.next(), g.next());
  spawn(g);
  return g;
}

export function tryMove(g, dx, dy) {
  const c = { ...g.cur, x: g.cur.x + dx, y: g.cur.y + dy };
  if (collides(g.board, c)) return false;
  g.cur = c;
  return true;
}
export function tryRotate(g, dir) {
  const r = (g.cur.r + dir + 4) % 4;
  for (const [kx, ky] of KICKS) {
    const c = { ...g.cur, r, x: g.cur.x + kx, y: g.cur.y + ky };
    if (!collides(g.board, c)) { g.cur = c; return true; }
  }
  return false;
}
export const resting = (g) => collides(g.board, { ...g.cur, y: g.cur.y + 1 });
export function ghostY(g) { let y = g.cur.y; while (!collides(g.board, { ...g.cur, y: y + 1 })) y++; return y; }

// fixa a peça, limpa linhas cheias e traz a próxima; devolve quantas linhas saíram
export function lockPiece(g) {
  const v = TYPES.indexOf(g.cur.t) + 1;
  let above = false;
  for (const [dx, dy] of ROT[g.cur.t][g.cur.r]) {
    const x = g.cur.x + dx, y = g.cur.y + dy;
    if (y < 0) above = true; else g.board[y][x] = v;
  }
  const keep = g.board.filter((row) => row.some((c) => !c));
  const n = ROWS - keep.length;
  if (n) { g.board = [...Array.from({ length: n }, () => new Array(COLS).fill(0)), ...keep]; g.lines += n; g.score += LINE_SCORE[n]; }
  g.cur = null;
  if (above) { g.over = true; return n; }
  spawn(g);
  return n;
}
export function hardDrop(g) {
  let d = 0;
  while (tryMove(g, 0, 1)) d++;
  g.score += 2 * d;
  return lockPiece(g);
}

// queda automática: acelera a cada 20 s de jogo (assim a partida sempre acaba)
export const dropMs = (playMs) => Math.max(70, 800 * 0.84 ** Math.floor(playMs / 20000));

// o tabuleiro vai ao outro lado em 20 números (uma linha = 10 células de 3 bits, base 8)
export const packBoard = (board) => board.map((row) => row.reduce((a, v, i) => a + v * 8 ** i, 0));
export function unpackBoard(rows) {
  const b = emptyBoard();
  for (let y = 0; y < ROWS; y++) { let v = Math.floor(Number(rows[y]) || 0); for (let x = 0; x < COLS; x++) { b[y][x] = v % 8 > 7 ? 0 : v % 8; v = Math.floor(v / 8); } }
  return b;
}
