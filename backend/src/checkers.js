// Damas brasileiras (tabuleiro 8x8, 12 peças cada): peça comum anda 1 casa na diagonal para a frente e captura para
// a frente e para trás; a dama anda e captura a qualquer distância ("voadora"). Captura é obrigatória e vale a
// sequência que captura mais peças. As peças capturadas só saem no fim da sequência (não dá para saltar a mesma
// duas vezes). Uma peça comum só vira dama se TERMINAR a jogada na última fileira.
// Casas escuras como no xadrez (a1 escura); brancas embaixo (fileiras 1-3) e jogam primeiro.
// Uma jogada é o caminho inteiro em casas colado: "c3d4" (simples) ou "c3e5g7" (captura em sequência).

const FILES = 'abcdefgh';
const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
export const sqName = (i) => FILES[i & 7] + (8 - (i >> 3));
const sqIndex = (n) => (8 - Number(n[1])) * 8 + FILES.indexOf(n[0]);
const onBoard = (r, f) => r >= 0 && r < 8 && f >= 0 && f < 8;
const dark = (i) => (((i >> 3) + (i & 7)) & 1) === 1;
const mine = (p, c) => p !== '.' && p.toLowerCase() === c;
const enemy = (p, c) => p !== '.' && p.toLowerCase() !== c;
const other = (c) => (c === 'w' ? 'b' : 'w');

// board: string de 64 letras (fileira 8 primeiro): '.' vazio, w/b peça comum, W/B dama
export const START_BOARD = (() => {
  let s = '';
  for (let i = 0; i < 64; i++) s += !dark(i) ? '.' : i < 24 ? 'b' : i >= 40 ? 'w' : '.';
  return s;
})();
export const initial = () => ({ board: START_BOARD, turn: 'w', quiet: 0 });

// sequências de captura a partir de `from` (a peça já saiu da casa de origem em `b`)
function captureSeqs(b, from, king, color, caps, path) {
  const out = [];
  const r0 = from >> 3, f0 = from & 7;
  for (const [dr, df] of DIRS) {
    let r = r0 + dr, f = f0 + df;
    if (king) while (onBoard(r, f) && b[r * 8 + f] === '.') { r += dr; f += df; }
    if (!onBoard(r, f)) continue;
    const victim = r * 8 + f;
    if (!enemy(b[victim], color) || caps.includes(victim)) continue;
    const lands = [];
    let lr = r + dr, lf = f + df;
    while (onBoard(lr, lf) && b[lr * 8 + lf] === '.') { lands.push(lr * 8 + lf); if (!king) break; lr += dr; lf += df; }
    for (const land of lands) {
      const nc = [...caps, victim], np = [...path, land], sub = captureSeqs(b, land, king, color, nc, np);
      if (sub.length) out.push(...sub); else out.push({ path: np, caps: nc });
    }
  }
  return out;
}

// jogadas legais: [{ path: [idx...], caps: [idx...] }]
export function legalMoves(s) {
  const { board, turn } = s, caps = [], simple = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!mine(p, turn)) continue;
    const king = p === p.toUpperCase();
    const b = board.slice(0, i) + '.' + board.slice(i + 1);
    caps.push(...captureSeqs(b, i, king, turn, [], [i]));
    const r0 = i >> 3, f0 = i & 7;
    for (const [dr, df] of DIRS) {
      if (!king && dr !== (turn === 'w' ? -1 : 1)) continue;
      let r = r0 + dr, f = f0 + df;
      while (onBoard(r, f) && board[r * 8 + f] === '.') {
        simple.push({ path: [i, r * 8 + f], caps: [] });
        if (!king) break;
        r += dr; f += df;
      }
    }
  }
  if (!caps.length) return simple;
  const most = Math.max(...caps.map((m) => m.caps.length)); // lei da maioria
  return caps.filter((m) => m.caps.length === most);
}

export const moveStr = (m) => m.path.map(sqName).join('');
export function findMove(s, str, legals = legalMoves(s)) {
  return typeof str === 'string' ? legals.find((m) => moveStr(m) === str) ?? null : null;
}
export const san = (m) => m.path.map(sqName).join(m.caps.length ? 'x' : '-');

export function applyMove(s, m) {
  const a = [...s.board], from = m.path[0], to = m.path.at(-1), p = a[from];
  a[from] = '.';
  for (const c of m.caps) a[c] = '.';
  const lastRow = s.turn === 'w' ? 0 : 7;
  a[to] = p === p.toLowerCase() && (to >> 3) === lastRow ? p.toUpperCase() : p;
  const quiet = !m.caps.length && p === p.toUpperCase() ? s.quiet + 1 : 0; // só dama andando, sem captura
  return { board: a.join(''), turn: other(s.turn), quiet };
}

// fim de partida: { result, reason } ou null. Sem peças ou sem jogada = derrota de quem deveria jogar.
export function outcome(s, keys = []) {
  if (!legalMoves(s).length) return { result: s.turn === 'w' ? '0-1' : '1-0', reason: 'nomoves' };
  if (s.quiet >= 40) return { result: '1/2-1/2', reason: 'twenty' }; // 20 lances de cada lado só com damas e sem captura
  const k = keys.at(-1);
  if (k && keys.filter((x) => x === k).length >= 3) return { result: '1/2-1/2', reason: 'repetition' };
  return null;
}

const key = (s) => `${s.board}${s.turn}`;
// reconstrói a partida a partir das jogadas ("c3d4 f6e5 ...")
export function replay(moves) {
  let state = initial(), last = null;
  const sans = [], keys = [key(state)];
  for (const str of moves ? moves.split(' ') : []) {
    const m = findMove(state, str);
    if (!m) throw new Error(`jogada inválida no histórico: ${str}`);
    sans.push(san(m));
    state = applyMove(state, m);
    keys.push(key(state));
    last = m;
  }
  return { state, sans, keys, last };
}

export const validMoveText = (t) => typeof t === 'string' && /^([a-h][1-8]){2,}$/.test(t) && t.length <= 64;
export { sqIndex };
