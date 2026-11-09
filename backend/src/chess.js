// Motor de xadrez (sem dependências): regras completas, notação SAN e fim de partida.
// Tabuleiro: 64 casas, índice = linha*8 + coluna, com a linha 0 sendo a 8ª (a8 = 0, h1 = 63).
// Peças: maiúscula = brancas (KQRBNP), minúscula = pretas. Jogadas viajam como texto UCI ("e2e4", "e7e8q").

const FILES = 'abcdefgh';
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const sqName = (i) => FILES[i & 7] + (8 - (i >> 3));
export const sqIndex = (n) => (8 - Number(n[1])) * 8 + FILES.indexOf(n[0]);
const colorOf = (p) => (p === p.toUpperCase() ? 'w' : 'b');
const other = (c) => (c === 'w' ? 'b' : 'w');

export function parseFen(fen) {
  const [placement, turn, castle, ep, half, full] = fen.split(' ');
  const board = [];
  for (const row of placement.split('/')) {
    for (const c of row) {
      if (/\d/.test(c)) for (let k = 0; k < +c; k++) board.push(null);
      else board.push(c);
    }
  }
  return {
    board, turn,
    castle: { K: castle.includes('K'), Q: castle.includes('Q'), k: castle.includes('k'), q: castle.includes('q') },
    ep: ep === '-' ? -1 : sqIndex(ep), half: Number(half) || 0, full: Number(full) || 1,
  };
}

export function toFen(s) {
  const rows = [];
  for (let r = 0; r < 8; r++) {
    let row = '', empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = s.board[r * 8 + f];
      if (!p) empty++;
      else { if (empty) { row += empty; empty = 0; } row += p; }
    }
    rows.push(row + (empty || ''));
  }
  const c = (s.castle.K ? 'K' : '') + (s.castle.Q ? 'Q' : '') + (s.castle.k ? 'k' : '') + (s.castle.q ? 'q' : '') || '-';
  return `${rows.join('/')} ${s.turn} ${c} ${s.ep < 0 ? '-' : sqName(s.ep)} ${s.half} ${s.full}`;
}

const KN = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KG = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ORTH = [[-1, 0], [1, 0], [0, -1], [0, 1]];

// a casa `idx` está atacada por alguma peça da cor `by`?
function attacked(board, idx, by) {
  const r = idx >> 3, f = idx & 7, w = by === 'w';
  const P = w ? 'P' : 'p', N = w ? 'N' : 'n', K = w ? 'K' : 'k', B = w ? 'B' : 'b', R = w ? 'R' : 'r', Q = w ? 'Q' : 'q';
  const pr = w ? r + 1 : r - 1;
  if (pr >= 0 && pr < 8) for (const df of [-1, 1]) { const ff = f + df; if (ff >= 0 && ff < 8 && board[pr * 8 + ff] === P) return true; }
  for (const [dr, df] of KN) { const rr = r + dr, ff = f + df; if (rr >= 0 && rr < 8 && ff >= 0 && ff < 8 && board[rr * 8 + ff] === N) return true; }
  for (const [dr, df] of KG) { const rr = r + dr, ff = f + df; if (rr >= 0 && rr < 8 && ff >= 0 && ff < 8 && board[rr * 8 + ff] === K) return true; }
  for (const [dirs, a, b] of [[DIAG, B, Q], [ORTH, R, Q]]) {
    for (const [dr, df] of dirs) {
      let rr = r + dr, ff = f + df;
      while (rr >= 0 && rr < 8 && ff >= 0 && ff < 8) {
        const p = board[rr * 8 + ff];
        if (p) { if (p === a || p === b) return true; break; }
        rr += dr; ff += df;
      }
    }
  }
  return false;
}

export function inCheck(s, color = s.turn) {
  const king = color === 'w' ? 'K' : 'k';
  const i = s.board.indexOf(king);
  return i >= 0 && attacked(s.board, i, other(color));
}

// jogadas pseudo-legais (ainda podem deixar o próprio rei em xeque)
function pseudo(s) {
  const out = [], { board, turn } = s;
  const add = (from, to, p, extra) => out.push({ from, to, p, ...extra });
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (!p || colorOf(p) !== turn) continue;
    const r = i >> 3, f = i & 7, t = p.toUpperCase();
    if (t === 'P') {
      const dir = turn === 'w' ? -1 : 1, start = turn === 'w' ? 6 : 1, last = turn === 'w' ? 0 : 7, r1 = r + dir;
      const push = (to, extra) => {
        if (to >> 3 === last) for (const promo of ['q', 'r', 'b', 'n']) add(i, to, p, { ...extra, promo });
        else add(i, to, p, extra);
      };
      if (r1 >= 0 && r1 < 8 && !board[r1 * 8 + f]) {
        push(r1 * 8 + f);
        if (r === start && !board[(r + 2 * dir) * 8 + f]) add(i, (r + 2 * dir) * 8 + f, p, { double: true });
      }
      for (const df of [-1, 1]) {
        const ff = f + df;
        if (r1 < 0 || r1 > 7 || ff < 0 || ff > 7) continue;
        const to = r1 * 8 + ff, tp = board[to];
        if (tp && colorOf(tp) !== turn) push(to, { capture: true });
        else if (!tp && to === s.ep) add(i, to, p, { ep: true, capture: true });
      }
    } else if (t === 'N' || t === 'K') {
      for (const [dr, df] of t === 'N' ? KN : KG) {
        const rr = r + dr, ff = f + df;
        if (rr < 0 || rr > 7 || ff < 0 || ff > 7) continue;
        const to = rr * 8 + ff, tp = board[to];
        if (!tp) add(i, to, p);
        else if (colorOf(tp) !== turn) add(i, to, p, { capture: true });
      }
      if (t === 'K') { // roque: rei e torre sem ter se mexido, casas livres e rei sem passar por casa atacada
        const home = turn === 'w' ? 60 : 4, rook = turn === 'w' ? 'R' : 'r', foe = other(turn);
        if (i === home && !attacked(board, home, foe)) {
          if (s.castle[turn === 'w' ? 'K' : 'k'] && board[home + 3] === rook && !board[home + 1] && !board[home + 2]
            && !attacked(board, home + 1, foe) && !attacked(board, home + 2, foe)) add(i, home + 2, p, { castle: 'K' });
          if (s.castle[turn === 'w' ? 'Q' : 'q'] && board[home - 4] === rook && !board[home - 1] && !board[home - 2] && !board[home - 3]
            && !attacked(board, home - 1, foe) && !attacked(board, home - 2, foe)) add(i, home - 2, p, { castle: 'Q' });
        }
      }
    } else {
      for (const [dr, df] of t === 'B' ? DIAG : t === 'R' ? ORTH : [...DIAG, ...ORTH]) {
        let rr = r + dr, ff = f + df;
        while (rr >= 0 && rr < 8 && ff >= 0 && ff < 8) {
          const to = rr * 8 + ff, tp = board[to];
          if (!tp) add(i, to, p);
          else { if (colorOf(tp) !== turn) add(i, to, p, { capture: true }); break; }
          rr += dr; ff += df;
        }
      }
    }
  }
  return out;
}

export function applyMove(s, m) {
  const board = s.board.slice(), castle = { ...s.castle };
  const white = s.turn === 'w';
  board[m.from] = null;
  if (m.ep) board[(m.from >> 3) * 8 + (m.to & 7)] = null; // o peão capturado fica na linha de onde o outro saiu
  board[m.to] = m.promo ? (white ? m.promo.toUpperCase() : m.promo) : m.p;
  if (m.castle) { // leva a torre junto
    const rank = m.to & ~7;
    if (m.castle === 'K') { board[rank + 5] = board[rank + 7]; board[rank + 7] = null; }
    else { board[rank + 3] = board[rank]; board[rank] = null; }
  }
  if (m.p === 'K') { castle.K = false; castle.Q = false; }
  if (m.p === 'k') { castle.k = false; castle.q = false; }
  for (const sq of [m.from, m.to]) {
    if (sq === 63) castle.K = false;
    if (sq === 56) castle.Q = false;
    if (sq === 7) castle.k = false;
    if (sq === 0) castle.q = false;
  }
  return {
    board, castle, turn: other(s.turn),
    ep: m.double ? (m.from + m.to) / 2 : -1,
    half: m.capture || m.p.toUpperCase() === 'P' ? 0 : s.half + 1,
    full: s.full + (white ? 0 : 1),
  };
}

export function legalMoves(s) {
  const king = s.turn === 'w' ? 'K' : 'k', foe = other(s.turn);
  return pseudo(s).filter((m) => {
    const n = applyMove(s, m);
    const k = n.board.indexOf(king);
    return k >= 0 && !attacked(n.board, k, foe);
  });
}

// notação algébrica (Nf3, exd5, O-O, e8=Q+, Qh4#)
export function san(s, m, legals = legalMoves(s)) {
  if (m.castle) return (m.castle === 'K' ? 'O-O' : 'O-O-O') + suffix(s, m);
  const t = m.p.toUpperCase();
  let out = '';
  if (t === 'P') {
    if (m.capture) out += `${FILES[m.from & 7]}x`;
    out += sqName(m.to);
    if (m.promo) out += `=${m.promo.toUpperCase()}`;
  } else {
    out += t;
    const rivals = legals.filter((x) => x.p === m.p && x.to === m.to && x.from !== m.from);
    if (rivals.length) {
      const sameFile = rivals.some((x) => (x.from & 7) === (m.from & 7)), sameRank = rivals.some((x) => (x.from >> 3) === (m.from >> 3));
      out += !sameFile ? FILES[m.from & 7] : !sameRank ? 8 - (m.from >> 3) : sqName(m.from);
    }
    if (m.capture) out += 'x';
    out += sqName(m.to);
  }
  return out + suffix(s, m);
}
function suffix(s, m) {
  const n = applyMove(s, m);
  return inCheck(n, n.turn) ? (legalMoves(n).length ? '+' : '#') : '';
}

const uciOf = (m) => sqName(m.from) + sqName(m.to) + (m.promo ?? '');
export const toUci = uciOf;
export function findMove(s, uci, legals = legalMoves(s)) {
  return typeof uci === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci) ? legals.find((m) => uciOf(m) === uci) ?? null : null;
}

// identifica a posição para a regra das três repetições (a casa de en passant só conta se a captura for possível)
function key(s) {
  const ep = s.ep >= 0 && pseudo(s).some((m) => m.ep) ? sqName(s.ep) : '-';
  return `${toFen(s).split(' ').slice(0, 3).join(' ')} ${ep}`;
}

function insufficient(s) {
  const rest = s.board.map((p, i) => [p, i]).filter(([p]) => p && p.toUpperCase() !== 'K');
  if (!rest.length) return true;
  if (rest.length === 1) return 'BN'.includes(rest[0][0].toUpperCase());
  if (rest.every(([p]) => p.toUpperCase() === 'B')) { // só bispos, todos em casas da mesma cor
    const shade = (i) => ((i >> 3) + (i & 7)) % 2;
    return rest.every(([, i]) => shade(i) === shade(rest[0][1]));
  }
  return false;
}

// fim de partida automático: { result: '1-0' | '0-1' | '1/2-1/2', reason } ou null
export function outcome(s, keys = []) {
  if (!legalMoves(s).length) {
    return inCheck(s) ? { result: s.turn === 'w' ? '0-1' : '1-0', reason: 'checkmate' } : { result: '1/2-1/2', reason: 'stalemate' };
  }
  if (insufficient(s)) return { result: '1/2-1/2', reason: 'insufficient' };
  if (s.half >= 100) return { result: '1/2-1/2', reason: 'fifty' };
  const k = keys.at(-1);
  if (k && keys.filter((x) => x === k).length >= 3) return { result: '1/2-1/2', reason: 'repetition' };
  return null;
}

// reconstrói a partida a partir da lista de jogadas UCI ("e2e4 e7e5 ...")
export function replay(moves) {
  let state = parseFen(START_FEN), last = null;
  const sans = [], keys = [key(state)];
  for (const uci of moves ? moves.split(' ') : []) {
    const legals = legalMoves(state), m = findMove(state, uci, legals);
    if (!m) throw new Error(`jogada inválida no histórico: ${uci}`);
    sans.push(san(state, m, legals));
    state = applyMove(state, m);
    keys.push(key(state));
    last = m;
  }
  return { state, sans, keys, last };
}

// jogadas legais agrupadas por casa de origem: { e2: ['e3', 'e4'], ... }
export function legalMap(s) {
  const out = {};
  for (const m of legalMoves(s)) {
    const a = sqName(m.from), b = sqName(m.to);
    (out[a] ||= []);
    if (!out[a].includes(b)) out[a].push(b);
  }
  return out;
}

export function perft(s, depth) {
  if (depth === 0) return 1;
  const ms = legalMoves(s);
  if (depth === 1) return ms.length;
  let n = 0;
  for (const m of ms) n += perft(applyMove(s, m), depth - 1);
  return n;
}
