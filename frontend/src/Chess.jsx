import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';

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
  close: () => set({ openId: null }),
  dismiss: (id) => set({ dismissed: new Set([...snap.dismissed, id]) }),
  // convida (ou, se já existe partida com a pessoa, só abre)
  async invite(login) {
    const cur = chessWith(snap.games, login);
    if (cur) { if (cur.status === 'active') set({ openId: cur.id }); return cur; }
    const g = await api.chessInvite(login);
    chessStore.merge(g);
    return g;
  },
};
export const useChess = () => useSyncExternalStore(chessStore.subscribe, chessStore.get);
// partida em aberto (convite ou em andamento) com esta pessoa
export const chessWith = (games, login) => games.find((g) => isOpen(g) && (g.white === login || g.black === login)) ?? null;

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
};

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
function GameWindow({ game, me, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef(null);
  const peer = peerOf(game, me), iAmWhite = game.white === me;
  const active = game.status === 'active', myTurn = active && game.turn === (iAmWhite ? 'w' : 'b');
  const board = useMemo(() => (game.fen ? parsePlacement(game.fen) : null), [game.fen]);
  const mat = useMemo(() => (board ? material(board) : { lost: { w: [], b: [] }, score: 0 }), [board]);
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
          <strong><span className="glyph">{'♟\uFE0E'}</span> Xadrez · {me} × {peer}</strong>
          <button type="button" className="link note-close" title="Fechar (a partida continua)" onClick={onClose}>✕</button>
        </header>
        <div className="chess-body">
          <div className="chess-main">
            <div className="chess-player"><span><i className={`dot ${iAmWhite ? 'b' : 'w'}`} />{peer}</span>
              <Captured pieces={mat.lost[iAmWhite ? 'w' : 'b']} color={iAmWhite ? 'w' : 'b'} diff={-myScore} />
            </div>
            {game.fen ? <Board game={game} me={me} busy={busy} onMove={(m) => run(() => api.chessMove(game.id, m))} /> : <div className="chess-board empty">Aguardando…</div>}
            <div className="chess-player"><span><i className={`dot ${iAmWhite ? 'w' : 'b'}`} />{me} (você)</span>
              <Captured pieces={mat.lost[iAmWhite ? 'b' : 'w']} color={iAmWhite ? 'b' : 'w'} diff={myScore} />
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

// ---------- camada global: convites, partidas em andamento e a janela do jogo ----------
export function ChessLayer({ me }) {
  const { games, openId, dismissed } = useChess();
  const [err, setErr] = useState('');
  const act = async (fn) => { setErr(''); try { chessStore.merge(await fn()); } catch (e) { setErr(e.message); setTimeout(() => setErr(''), 4000); } };
  const open = games.find((g) => g.id === openId);

  const incoming = games.filter((g) => g.status === 'invited' && g.inviter !== me);
  const outgoing = games.filter((g) => g.status === 'invited' && g.inviter === me);
  const playing = games.filter((g) => g.status === 'active' && g.id !== openId);
  const notices = games.filter((g) => g.id !== openId && !dismissed.has(g.id) && g.ts > startedAt
    && (g.status === 'finished' || (g.status === 'declined' && g.inviter === me)));

  return (
    <>
      <div className="chess-dock">
        {err && <div className="chess-card error">{err}</div>}
        {incoming.map((g) => (
          <div key={g.id} className="chess-card invite">
            <span>♟ <b>{peerOf(g, me)}</b> te convidou para uma partida de xadrez</span>
            <div>
              <button type="button" onClick={() => act(async () => { const r = await api.chessAnswer(g.id, 'accept'); chessStore.open(g.id); return r; })}>Aceitar</button>
              <button type="button" className="secondary" onClick={() => act(() => api.chessAnswer(g.id, 'decline'))}>Recusar</button>
            </div>
          </div>
        ))}
        {outgoing.map((g) => (
          <div key={g.id} className="chess-card">
            <span>♟ Convite enviado para <b>{peerOf(g, me)}</b>… aguardando</span>
            <button type="button" className="secondary" onClick={() => act(() => api.chessAnswer(g.id, 'cancel'))}>Cancelar</button>
          </div>
        ))}
        {playing.map((g) => {
          const mine = g.turn === (g.white === me ? 'w' : 'b');
          return (
            <button type="button" key={g.id} className={`chess-card chip${mine ? ' mine' : ''}`} onClick={() => chessStore.open(g.id)}>
              ♟ {peerOf(g, me)} · {mine ? 'sua vez!' : 'aguardando o lance'}
            </button>
          );
        })}
        {notices.map((g) => (
          <div key={g.id} className="chess-card">
            <button type="button" className="link" onClick={() => { chessStore.dismiss(g.id); chessStore.open(g.id); }}>
              ♟ {g.status === 'declined' ? `${peerOf(g, me)} recusou o convite` : `Partida com ${peerOf(g, me)} terminou · ver resultado`}
            </button>
            <button type="button" className="link" title="Dispensar" onClick={() => chessStore.dismiss(g.id)}>✕</button>
          </div>
        ))}
      </div>
      {open && open.status !== 'invited' && <GameWindow key={open.id} game={open} me={me} onClose={chessStore.close} />}
    </>
  );
}
