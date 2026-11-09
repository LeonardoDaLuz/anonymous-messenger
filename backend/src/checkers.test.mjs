// Teste rápido das damas: node backend/src/checkers.test.mjs
import assert from 'node:assert/strict';
import * as c from './checkers.js';

const mk = (rows, turn = 'w') => ({ board: rows.join(''), turn, quiet: 0 });
const strs = (s) => c.legalMoves(s).map(c.moveStr).sort();

// posição inicial: 7 jogadas das brancas, 12 peças de cada lado
const start = c.initial();
assert.equal(c.legalMoves(start).length, 7);
assert.equal(c.START_BOARD.split('w').length - 1, 12);
assert.equal(c.START_BOARD.split('b').length - 1, 12);

// captura é obrigatória: só a captura aparece, mesmo havendo outra jogada (d4c5)
assert.deepEqual(strs(mk([
  '........', '........', '........', '....b...', '...w....', '........', '........', '........',
])), ['d4f6']);

// sequência de dois saltos
assert.deepEqual(strs(mk([
  '........', '........', '........', '....b...', '........', '..b.....', '.w......', '........',
])), ['b2d4f6']);

// dama voadora captura de longe e pode pousar em qualquer casa livre depois
assert.deepEqual(strs(mk([
  '........', '........', '........', '........', '........', '........', '.b......', 'W.......',
])), ['a1c3', 'a1d4', 'a1e5', 'a1f6', 'a1g7', 'a1h8']);

// peça comum captura para trás
assert.deepEqual(strs(mk([
  '........', '........', '........', '........', '........', '..w.....', '...b....', '........',
])), ['c3e1']);

// lei da maioria: entre uma captura de 1 e uma de 2, só vale a de 2
assert.deepEqual(strs(mk([
  '........', '........', '.b......', '........', '.b.b....', '..w.....', '........', '........',
])), ['c3a5c7']);

// promoção ao terminar na última fileira
const pre = mk(['........', 'w.......', '........', '........', '........', '........', '........', '........']);
assert.equal(c.applyMove(pre, c.findMove(pre, 'a7b8')).board[1], 'W');

// partidas aleatórias sempre terminam e o replay reproduz o mesmo tabuleiro
const ends = {};
for (let g = 0; g < 300; g++) {
  let st = c.initial(), n = 0;
  const keys = [st.board + st.turn], moves = [];
  for (;;) {
    const e = c.outcome(st, keys);
    if (e) { ends[e.reason] = (ends[e.reason] || 0) + 1; break; }
    const ls = c.legalMoves(st), m = ls[Math.floor(Math.random() * ls.length)];
    moves.push(c.moveStr(m)); st = c.applyMove(st, m); keys.push(st.board + st.turn);
    assert.ok(++n < 2000, 'partida longa demais');
  }
  assert.equal(c.replay(moves.join(' ')).state.board, st.board);
}
console.log('ok', ends);
