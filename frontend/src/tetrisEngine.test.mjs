// Teste rápido do motor do Tetris: node frontend/src/tetrisEngine.test.mjs
import assert from 'node:assert/strict';
import * as T from './tetrisEngine.js';

// as sete peças têm 4 células em cada giro, e o giro volta ao início depois de 4
for (const t of T.TYPES) for (let r = 0; r < 4; r++) assert.equal(T.ROT[t][r].length, 4);

// mesma semente = mesma sequência (7-bag: cada grupo de 7 tem as 7 peças)
const a = T.makeBag(T.hashSeed('abc')), b = T.makeBag(T.hashSeed('abc'));
const sa = Array.from({ length: 21 }, a), sb = Array.from({ length: 21 }, b);
assert.deepEqual(sa, sb);
for (let i = 0; i < 21; i += 7) assert.equal(new Set(sa.slice(i, i + 7)).size, 7);
assert.notDeepEqual(sa, Array.from({ length: 21 }, T.makeBag(T.hashSeed('outra'))));

// paredes e chão
const g = T.newGame(1);
while (T.tryMove(g, -1, 0));
assert.ok(T.ROT[g.cur.t][g.cur.r].every(([dx]) => g.cur.x + dx >= 0));
assert.equal(T.tryMove(g, -1, 0), false);
while (T.tryMove(g, 0, 1));
assert.ok(T.resting(g));

// linha completa some e pontua
const h = T.newGame(2);
h.cur = { t: 'I', r: 0, x: 0, y: 0 }; // I deitado nas colunas 0..3, na linha 1
for (let x = 4; x < T.COLS; x++) h.board[T.ROWS - 1][x] = 1;
h.cur = { t: 'I', r: 0, x: 0, y: T.ROWS - 2 };
const lockedBefore = h.lines;
assert.equal(T.lockPiece(h), 1);
assert.equal(h.lines, lockedBefore + 1);
assert.ok(h.board[T.ROWS - 1].every((c) => !c));
assert.equal(h.score, 100);

// pacote do tabuleiro
const bd = T.emptyBoard();
bd[19][0] = 7; bd[19][9] = 3; bd[0][5] = 1;
assert.deepEqual(T.unpackBoard(T.packBoard(bd)), bd);
assert.ok(T.packBoard(bd).every((n) => n < 2 ** 30));

// partidas aleatórias sempre terminam (tabuleiro lota) sem erro
let maxPieces = 0;
for (let k = 0; k < 200; k++) {
  const x = T.newGame(k + 10);
  let pieces = 0;
  while (!x.over && pieces < 5000) {
    if (Math.random() < 0.5) T.tryRotate(x, 1);
    const dx = Math.floor(Math.random() * 7) - 3;
    for (let i = 0; i < Math.abs(dx); i++) T.tryMove(x, Math.sign(dx), 0);
    T.hardDrop(x);
    pieces++;
  }
  assert.ok(x.over, 'a partida deveria terminar');
  maxPieces = Math.max(maxPieces, pieces);
}
// queda automática fica mais rápida com o tempo e tem piso
assert.ok(T.dropMs(0) > T.dropMs(60000) && T.dropMs(1e9) === 70);
console.log('ok, maior partida aleatória:', maxPieces, 'peças');
