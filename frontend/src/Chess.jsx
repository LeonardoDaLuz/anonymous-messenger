import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';
import { FightWindow } from './Fight.jsx';
import { TetrisWindow } from './Tetris.jsx';

// Xadrez online entre amigos. O servidor guarda a partida e valida cada jogada; aqui só desenhamos o tabuleiro
// e mandamos o que a pessoa quer jogar. O servidor devolve o estado completo (posição, jogadas legais, fim de
// partida) e o repassa ao outro jogador pelo WebSocket.

// ---------- estado compartilhado (o App, o chat e a camada de xadrez leem o mesmo) ----------
const startedAt = Date.now();
let snap = { games: [], openId: null, dismissed: new Set() };
const subs = new Set();
const set = (patch) => { snap = { ...snap, ...patch }; subs.forEach((f) => f()); };
const isOpen = (g) => g.status === 'invited' || g.status === 'active';
const peerOf = (g, me) => (g.white === me ? g.black : g.white);

export const chessStore = {
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  get: () => snap,
  reset() { snap = { games: [], openId: null, dismissed: new Set() }; subs.forEach((f) => f()); },
  async reload() { try { set({ games: await api.chessGames() }); } catch {} },
  merge(g) { // chegou (ou voltou da API) o estado novo de uma partida
    if (!g?.id) return;
    const prev = snap.games.find((x) => x.id === g.id);
    if (g.status === 'gone') return set({ games: snap.games.filter((x) => x.id !== g.id), openId: snap.openId === g.id ? null : snap.openId });
    const games = [g, ...snap.games.filter((x) => x.id !== g.id)];
    // convite aceito: a partida abre para os dois
    set({ games, ...(g.status === 'active' && prev?.status === 'invited' && { openId: g.id }) });
  },
  open: (id) => set({ openId: id }),
  // fechar a janela some com os avisos dessa partida (chip "sua vez" e "terminou"); o 🕹️ do chat reabre a partida
  close: () => set({ openId: null, ...(snap.openId && { dismissed: new Set([...snap.dismissed, snap.openId]) }) }),
  dismiss: (id) => set({ dismissed: new Set([...snap.dismissed, id]) }),
  // convida (ou, se já existe partida com a pessoa, só abre)
  async invite(login, game = 'chess') { // game: 'chess' | 'checkers' (damas)
    const cur = chessWith(snap.games, login);
    if (cur) { if (cur.status === 'active') set({ openId: cur.id }); return cur; }
    const g = await api.chessInvite(login, game);
    chessStore.merge(g);
    return g;
  },
};
export const useChess = () => useSyncExternalStore(chessStore.subscribe, chessStore.get);
// partida em aberto (convite ou em andamento) com esta pessoa
export const chessWith = (games, login) => games.find((g) => isOpen(g) && (g.white === login || g.black === login)) ?? null;

// ---------- jogos disponíveis (o xadrez e as damas usam as mesmas partidas, convites e janela) ----------
export const GAMES = [
  { id: 'chess', name: 'Xadrez' },
  { id: 'checkers', name: 'Damas' },
  { id: 'fight', name: 'Luta' },
  { id: 'tetris', name: 'Tetris' },
];
// Ícones em SVG (não dependem de fonte/emoji do aparelho); pintam com a cor do texto.
const SVG = { className: 'game-ico', viewBox: '0 0 24 24', 'aria-hidden': true, focusable: 'false' };
export const GameIcon = ({ id }) => (id === 'tetris' ? (
  <svg {...SVG}><rect x="3" y="3" width="6" height="6" /><rect x="9" y="3" width="6" height="6" /><rect x="15" y="3" width="6" height="6" /><rect x="9" y="9" width="6" height="6" /><rect x="3" y="15" width="6" height="6" /><rect x="15" y="15" width="6" height="6" /></svg>
) : id === 'fight' ? (
  <svg {...SVG}><path d="M6 10.5c0-1.4 1-2.5 2.4-2.5h.4c.3-1 1.1-1.6 2.2-1.6 1 0 1.8.5 2.1 1.3.3-.2.6-.3 1-.3 1.2 0 2.1.9 2.1 2.1v.2c1.2.1 2 1.1 2 2.3V16c0 2.6-2 4.6-4.6 4.6h-3C8 20.6 6 18.6 6 16z" /><rect x="3" y="12" width="3" height="7" rx="1" /></svg>
) : id === 'checkers' ? (
  <svg {...SVG}><circle cx="12" cy="12" r="9.5" /><circle cx="12" cy="12" r="5.8" fill="none" stroke="#000" strokeOpacity=".35" strokeWidth="1.6" /></svg>
) : (
  <svg {...SVG}><circle cx="12" cy="6.6" r="3.4" /><path d="M9.4 10.6h5.2l-.9 3.4c1.7 1 2.7 2.7 2.7 5H7.6c0-2.3 1-4 2.7-5z" /><rect x="6" y="19" width="12" height="2.4" rx="1" /></svg>
));
export const JoystickIcon = () => (
  <svg {...SVG}><circle cx="12" cy="5.8" r="3.6" /><rect x="10.9" y="8.5" width="2.2" height="7" /><path d="M3 18.2c0-1.6 1.4-2.8 3.2-2.8h11.6c1.8 0 3.2 1.2 3.2 2.8v1.2c0 1.1-.9 2-2 2H5c-1.1 0-2-.9-2-2z" /><circle cx="17.6" cy="18.3" r="1.2" fill="#000" fillOpacity=".4" /></svg>
);
const CrownIcon = () => (
  <svg viewBox="0 0 24 24" className="ck-crown" aria-hidden="true" focusable="false"><path d="M3 18 2 7l5.3 4.4L12 4l4.7 7.4L22 7l-1 11z" /><rect x="3" y="19" width="18" height="2.4" rx="1" /></svg>
);

const gameOf = (g) => GAMES.find((x) => x.id === g.game) ?? GAMES[0];

// ---------- tabuleiro ----------
const FILES = 'abcdefgh';
const GLYPH = { K: '♚', Q: '♛', R: '♜', B: '♝', N: '♞', P: '♟' };
const VALUE = { P: 1, N: 3, B: 3, R: 5, Q: 9 };
const FULL = { P: 8, N: 2, B: 2, R: 2, Q: 1 };
const glyph = (p) => `${GLYPH[p.toUpperCase()]}︎`; // o seletor de texto impede o ♟ de virar emoji
const isWhite = (p) => p === p.toUpperCase();

function parsePlacement(fen) {
  return fen.split(' ')[0].split('/').map((row) => {
    const out = [];
    for (const c of row) { if (/\d/.test(c)) for (let k = 0; k < +c; k++) out.push(null); else out.push(c); }
    return out;
  });
}
// peças que cada lado já perdeu (pela diferença para o jogo completo) e a vantagem de material
function material(board) {
  const have = { w: {}, b: {} };
  for (const row of board) for (const p of row) if (p && p.toUpperCase() !== 'K') { const s = isWhite(p) ? 'w' : 'b', t = p.toUpperCase(); have[s][t] = (have[s][t] || 0) + 1; }
  const lost = { w: [], b: [] };
  let score = 0;
  for (const s of ['w', 'b']) for (const t of 'QRBNP') {
    const n = Math.max(0, FULL[t] - (have[s][t] || 0));
    for (let k = 0; k < n; k++) lost[s].push(t);
    score += (s === 'w' ? 1 : -1) * ((have[s][t] || 0) * VALUE[t]);
  }
  return { lost, score };
}

const REASON = {
  checkmate: 'Xeque-mate', stalemate: 'Afogamento (empate)', resign: 'Desistência', agreement: 'Empate por acordo',
  repetition: 'Empate por repetição de posição', fifty: 'Empate pela regra dos 50 lances', insufficient: 'Empate por material insuficiente',
  ko: 'Nocaute', topout: 'Tabuleiro lotado', nomoves: 'Sem peças ou sem jogadas', twenty: 'Empate: 20 lances só com damas, sem captura',
};

// Damas: o servidor manda o tabuleiro em 64 letras (fileira 8 primeiro; w/b peça, W/B dama) e a lista de jogadas
// legais como caminhos completos ("c3e5g7"). Clicar na peça e depois em cada casa do caminho; a jogada vai ao
// completar um caminho legal (captura em sequência = vários cliques).
function CheckersBoard({ game, me, busy, onMove }) {
  const flip = game.black === me && game.white !== me;
  const myColor = game.white === me ? 'w' : 'b';
  const myTurn = game.status === 'active' && game.turn === myColor && !busy;
  const legal = useMemo(() => (myTurn ? game.legal ?? [] : []), [myTurn, game.legal]);
  const [path, setPath] = useState([]);
  useEffect(() => setPath([]), [game.board]);

  const origins = useMemo(() => new Set(legal.map((m) => m.slice(0, 2))), [legal]);
  const prefix = path.join('');
  const next = useMemo(() => new Set(path.length ? legal.filter((m) => m.startsWith(prefix) && m.length > prefix.length).map((m) => m.slice(prefix.length, prefix.length + 2)) : []), [legal, prefix, path.length]);

  const click = (sq) => {
    if (!myTurn) return;
    if (next.has(sq)) {
      const np = [...path, sq], full = np.join('');
      if (legal.includes(full)) { setPath([]); onMove(full); } else setPath(np);
      return;
    }
    setPath(origins.has(sq) && sq !== path[0] ? [sq] : []);
  };

  const rows = [...Array(8).keys()];
  return (
    <div className={`chess-board checkers${myTurn ? ' my-turn' : ''}${flip ? ' flipped' : ''}`}>
      {rows.map((vr) => rows.map((vf) => {
        const r = flip ? 7 - vr : vr, f = flip ? 7 - vf : vf, sq = FILES[f] + (8 - r), p = game.board[r * 8 + f];
        const dark = (r + f) % 2 === 1, can = myTurn && origins.has(sq) && path.length === 0;
        const cls = ['sq', dark ? 'dark' : 'light', path.includes(sq) && 'sel', game.last?.includes(sq) && 'last', next.has(sq) && 'dot'].filter(Boolean).join(' ');
        return (
          <div
            key={sq} className={cls} data-sq={sq} onClick={() => click(sq)}
            onDragOver={(e) => { if (next.has(sq)) e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); click(sq); }}
          >
            {p !== '.' && (
              <span
                className={`cpiece ${p.toLowerCase()}${p !== p.toLowerCase() ? ' king' : ''}${origins.has(sq) ? ' movable' : ''}`}
                draggable={!!can}
                onDragStart={(e) => { setPath([sq]); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', sq); }}
              >{p !== p.toLowerCase() && <CrownIcon />}</span>
            )}
            {vf === 0 && <i className="coord rank">{8 - r}</i>}
            {vr === 7 && <i className="coord file">{FILES[f]}</i>}
          </div>
        );
      }))}
    </div>
  );
}
const countPieces = (board, c) => [...board].filter((p) => p.toLowerCase() === c).length;

function Board({ game, me, busy, onMove }) {
  const board = useMemo(() => parsePlacement(game.fen), [game.fen]);
  const flip = game.black === me && game.white !== me; // quem joga de pretas vê o tabuleiro de cabeça para baixo
  const myColor = game.white === me ? 'w' : 'b';
  const active = game.status === 'active', myTurn = active && game.turn === myColor && !busy;
  const [sel, setSel] = useState(null);
  const [promo, setPromo] = useState(null); // { from, to } esperando a escolha da peça
  useEffect(() => { setSel(null); setPromo(null); }, [game.fen]);

  const targets = sel && myTurn ? game.legal?.[sel] ?? [] : [];
  const at = (sq) => board[8 - Number(sq[1])][FILES.indexOf(sq[0])];
  const kingSq = game.check ? (() => { const k = game.turn === 'w' ? 'K' : 'k'; for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) if (board[r][f] === k) return FILES[f] + (8 - r); return null; })() : null;

  const tryMove = (from, to) => {
    const p = at(from);
    if (p && p.toUpperCase() === 'P' && (to[1] === '8' || to[1] === '1')) return setPromo({ from, to });
    setSel(null);
    onMove(from + to);
  };
  const click = (sq) => {
    if (!myTurn) return;
    if (sel && targets.includes(sq)) return tryMove(sel, sq);
    const p = at(sq);
    setSel(p && colorMatch(p, myColor) && game.legal?.[sq]?.length && sq !== sel ? sq : null);
  };
  const colorMatch = (p, c) => (c === 'w') === isWhite(p);

  const rows = [...Array(8).keys()];
  return (
    <div className={`chess-board${myTurn ? ' my-turn' : ''}${flip ? ' flipped' : ''}`}>
      {rows.map((vr) => rows.map((vf) => {
        const r = flip ? 7 - vr : vr, f = flip ? 7 - vf : vf, sq = FILES[f] + (8 - r), p = board[r][f];
        const dark = (r + f) % 2 === 1, can = myTurn && p && colorMatch(p, myColor) && game.legal?.[sq]?.length;
        const cls = ['sq', dark ? 'dark' : 'light', sel === sq && 'sel', game.last?.includes(sq) && 'last', kingSq === sq && 'check', targets.includes(sq) && (p ? 'cap' : 'dot')].filter(Boolean).join(' ');
        return (
          <div
            key={sq} className={cls} data-sq={sq} onClick={() => click(sq)}
            onDragOver={(e) => { if (targets.includes(sq)) e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); if (sel && targets.includes(sq)) tryMove(sel, sq); }}
          >
            {p && (
              <span
                className={`piece ${isWhite(p) ? 'w' : 'b'}${can ? ' movable' : ''}`}
                draggable={!!can}
                onDragStart={(e) => { setSel(sq); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', sq); }}
              >{glyph(p)}</span>
            )}
            {vf === 0 && <i className="coord rank">{8 - r}</i>}
            {vr === 7 && <i className="coord file">{FILES[f]}</i>}
          </div>
        );
      }))}
      {promo && (
        <div className="chess-promo" onClick={() => setPromo(null)}>
          <div onClick={(e) => e.stopPropagation()}>
            <b>Promover para</b>
            <div>
              {['q', 'r', 'b', 'n'].map((t) => (
                <button type="button" key={t} className={`piece ${myColor}`} title={{ q: 'Dama', r: 'Torre', b: 'Bispo', n: 'Cavalo' }[t]} onClick={() => { const m = promo; setPromo(null); setSel(null); onMove(m.from + m.to + t); }}>{glyph(t)}</button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Captured({ pieces, color, diff }) {
  return (
    <span className="chess-captured">
      {pieces.map((t, i) => <span key={i} className={`piece ${color}`}>{glyph(t)}</span>)}
      {diff > 0 && <small>+{diff}</small>}
    </span>
  );
}

// ---------- janela da partida ----------
const GameWindow = (p) => (p.game.game === 'fight' ? <FightWindow {...p} icon={<GameIcon id="fight" />} />
  : p.game.game === 'tetris' ? <TetrisWindow {...p} icon={<GameIcon id="tetris" />} />
    : <BoardGameWindow {...p} />);

function BoardGameWindow({ game, me, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef(null);
  const peer = peerOf(game, me), iAmWhite = game.white === me;
  const active = game.status === 'active', myTurn = active && game.turn === (iAmWhite ? 'w' : 'b');
  const board = useMemo(() => (game.fen ? parsePlacement(game.fen) : null), [game.fen]);
  const mat = useMemo(() => (board ? material(board) : { lost: { w: [], b: [] }, score: 0 }), [board]);
  const isCk = game.game === 'checkers', gm = gameOf(game);
  const left = isCk && game.board ? { w: countPieces(game.board, 'w'), b: countPieces(game.board, 'b') } : { w: 12, b: 12 }; // peças que ainda restam
  useEffect(() => { listRef.current?.scrollTo({ top: 1e6 }); }, [game.moves.length]);
  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const run = async (fn) => {
    setBusy(true); setError('');
    try { chessStore.merge(await fn()); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const resign = () => window.confirm(`Desistir da partida contra ${peer}?`) && run(() => api.chessAnswer(game.id, 'resign'));

  // quem fica em cima é o adversário; a vantagem de material aparece junto de quem está na frente
  const myScore = iAmWhite ? mat.score : -mat.score;
  const result = (() => {
    if (game.status !== 'finished') return null;
    const draw = game.result === '1/2-1/2', iWon = (game.result === '1-0') === iAmWhite;
    const head = draw ? 'Empate' : iWon ? 'Você venceu! 🎉' : `${peer} venceu`;
    const why = game.reason === 'resign' ? (iWon ? `${peer} desistiu` : 'Você desistiu') : REASON[game.reason] ?? '';
    return { head, why, cls: draw ? 'draw' : iWon ? 'won' : 'lost' };
  })();
  const pairs = [];
  for (let i = 0; i < game.moves.length; i += 2) pairs.push([game.moves[i], game.moves[i + 1]]);

  return (
    <div className="chess-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="chess-box">
        <header>
          <strong><span className="glyph"><GameIcon id={gm.id} /></span> {gm.name} · {me} × {peer}</strong>
          <button type="button" className="link note-close" title="Fechar (a partida continua)" onClick={onClose}>✕</button>
        </header>
        <div className="chess-body">
          <div className="chess-main">
            <div className="chess-player"><span><i className={`dot ${iAmWhite ? 'b' : 'w'}`} />{peer}</span>
              {isCk ? <span className="chess-captured"><i className={`ck-disc ${iAmWhite ? 'b' : 'w'}`} /><small>{left[iAmWhite ? 'b' : 'w']} peças</small></span> : <Captured pieces={mat.lost[iAmWhite ? 'w' : 'b']} color={iAmWhite ? 'w' : 'b'} diff={-myScore} />}
            </div>
            {isCk && game.board ? <CheckersBoard game={game} me={me} busy={busy} onMove={(m) => run(() => api.chessMove(game.id, m))} />
              : game.fen ? <Board game={game} me={me} busy={busy} onMove={(m) => run(() => api.chessMove(game.id, m))} /> : <div className="chess-board empty">Aguardando…</div>}
            <div className="chess-player"><span><i className={`dot ${iAmWhite ? 'w' : 'b'}`} />{me} (você)</span>
              {isCk ? <span className="chess-captured"><i className={`ck-disc ${iAmWhite ? 'w' : 'b'}`} /><small>{left[iAmWhite ? 'w' : 'b']} peças</small></span> : <Captured pieces={mat.lost[iAmWhite ? 'b' : 'w']} color={iAmWhite ? 'b' : 'w'} diff={myScore} />}
            </div>
          </div>
          <aside className="chess-side">
            {result ? (
              <div className={`chess-result ${result.cls}`}><b>{result.head}</b><span>{result.why}</span></div>
            ) : (
              <div className={`chess-turn${myTurn ? ' mine' : ''}`}>
                {game.status === 'invited' ? 'Aguardando resposta ao convite…' : myTurn ? 'Sua vez' : `Vez de ${peer}`}
                {active && game.check && <b> · Xeque!</b>}
              </div>
            )}
            <div className="chess-moves" ref={listRef}>
              {pairs.length === 0 && <small>Nenhum lance ainda. {iAmWhite ? 'Você joga de brancas.' : 'Você joga de pretas.'}</small>}
              {pairs.map(([a, b], i) => (
                <div key={i}><span className="n">{i + 1}.</span><span className={i * 2 === game.moves.length - 1 ? 'cur' : ''}>{a}</span><span className={i * 2 + 1 === game.moves.length - 1 ? 'cur' : ''}>{b ?? ''}</span></div>
              ))}
            </div>
            {error && <p className="error">{error}</p>}
            {active && (
              <div className="chess-actions">
                {game.drawOffer && game.drawOffer !== me ? (
                  <>
                    <span>{peer} propõe empate</span>
                    <button type="button" disabled={busy} onClick={() => run(() => api.chessDraw(game.id, 'accept'))}>Aceitar</button>
                    <button type="button" className="secondary" disabled={busy} onClick={() => run(() => api.chessDraw(game.id, 'decline'))}>Recusar</button>
                  </>
                ) : (
                  <button type="button" className="secondary" disabled={busy || game.drawOffer === me} onClick={() => run(() => api.chessDraw(game.id, 'offer'))}>{game.drawOffer === me ? 'Empate proposto…' : 'Propor empate'}</button>
                )}
                <button type="button" className="secondary danger" disabled={busy} onClick={resign}>Desistir</button>
              </div>
            )}
            {!active && <button type="button" onClick={onClose}>Fechar</button>}
          </aside>
        </div>
      </div>
    </div>
  );
}

// ---------- botão 🕹️ do cabeçalho do chat: escolhe o jogo para convidar (ou abre a partida em aberto) ----------
export function GameInviteButton({ friend, onError }) {
  const { games } = useChess();
  const [menu, setMenu] = useState(false);
  const cur = chessWith(games, friend), curGame = cur && gameOf(cur);
  const invite = (id) => { setMenu(false); chessStore.invite(friend, id).catch((err) => onError(err.message)); };
  return (
    <div className="more-menu">
      <button
        type="button" className={`link chess-btn${cur ? ' on' : ''}`} aria-label="Jogos"
        title={cur ? (cur.status === 'active' ? `Abrir a partida de ${curGame.name.toLowerCase()}` : `Convite de ${curGame.name.toLowerCase()} enviado`) : 'Convidar para um jogo'}
        onClick={() => (cur ? invite(cur.game) : setMenu((o) => !o))}
      ><JoystickIcon /></button>
      {menu && (
        <>
          <div className="more-backdrop" onClick={() => setMenu(false)} />
          <div className="more-list" onClick={() => setMenu(false)}>
            {GAMES.map((g) => <button type="button" key={g.id} title={`Convida para uma partida de ${g.name.toLowerCase()} online`} onClick={() => invite(g.id)}><GameIcon id={g.id} /> Convidar para {g.name.toLowerCase()}</button>)}
          </div>
        </>
      )}
    </div>
  );
}

// ---------- camada global: convites, partidas em andamento e a janela do jogo ----------
export function ChessLayer({ me }) {
  const { games, openId, dismissed } = useChess();
  const [err, setErr] = useState('');
  const act = async (fn) => { setErr(''); try { chessStore.merge(await fn()); } catch (e) { setErr(e.message); setTimeout(() => setErr(''), 4000); } };
  const open = games.find((g) => g.id === openId);

  const incoming = games.filter((g) => g.status === 'invited' && g.inviter !== me);
  const outgoing = games.filter((g) => g.status === 'invited' && g.inviter === me);
  const playing = games.filter((g) => g.status === 'active' && g.id !== openId && !dismissed.has(g.id));
  const notices = games.filter((g) => g.id !== openId && !dismissed.has(g.id) && g.ts > startedAt
    && (g.status === 'finished' || (g.status === 'declined' && g.inviter === me)));

  return (
    <>
      <div className="chess-dock">
        {err && <div className="chess-card error">{err}</div>}
        {incoming.map((g) => (
          <div key={g.id} className="chess-card invite">
            <span><GameIcon id={gameOf(g).id} /> <b>{peerOf(g, me)}</b> te convidou para uma partida de {gameOf(g).name.toLowerCase()}</span>
            <div>
              <button type="button" onClick={() => act(async () => { const r = await api.chessAnswer(g.id, 'accept'); chessStore.open(g.id); return r; })}>Aceitar</button>
              <button type="button" className="secondary" onClick={() => act(() => api.chessAnswer(g.id, 'decline'))}>Recusar</button>
            </div>
          </div>
        ))}
        {outgoing.map((g) => (
          <div key={g.id} className="chess-card">
            <span><GameIcon id={gameOf(g).id} /> Convite de {gameOf(g).name.toLowerCase()} enviado para <b>{peerOf(g, me)}</b>… aguardando</span>
            <button type="button" className="secondary" onClick={() => act(() => api.chessAnswer(g.id, 'cancel'))}>Cancelar</button>
          </div>
        ))}
        {playing.map((g) => {
          const mine = g.turn === (g.white === me ? 'w' : 'b');
          return (
            <button type="button" key={g.id} className={`chess-card chip${mine ? ' mine' : ''}`} onClick={() => chessStore.open(g.id)}>
              <GameIcon id={gameOf(g).id} /> {peerOf(g, me)} · {g.game === 'fight' || g.game === 'tetris' ? 'partida em andamento' : mine ? 'sua vez!' : 'aguardando o lance'}
            </button>
          );
        })}
        {notices.map((g) => (
          <div key={g.id} className="chess-card">
            <button type="button" className="link" onClick={() => { chessStore.dismiss(g.id); chessStore.open(g.id); }}>
              <GameIcon id={gameOf(g).id} /> {g.status === 'declined' ?`${peerOf(g, me)} recusou o convite` : `Partida com ${peerOf(g, me)} terminou · ver resultado`}
            </button>
            <button type="button" className="link" title="Dispensar" onClick={() => chessStore.dismiss(g.id)}>✕</button>
          </div>
        ))}
      </div>
      {open && open.status !== 'invited' && <GameWindow key={open.id} game={open} me={me} onClose={chessStore.close} />}
    </>
  );
}
