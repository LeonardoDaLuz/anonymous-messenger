import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { FightNet } from './Fight.jsx';
import * as T from './tetrisEngine.js';

// Tetris 1x1: cada um joga no seu tabuleiro (as peças vêm na mesma sequência para os dois) e quem resistir mais tempo
// sem lotar o tabuleiro vence. A queda acelera a cada 20 s, então a partida sempre acaba.
//  • Quadro 16:9 fixo (1280x720), escalado pelo CSS; player 1 (quem joga de brancas) fica sempre à esquerda e o
//    player 2 à direita, igual nas duas telas.
//  • Cada navegador roda só o próprio tabuleiro e manda o estado dele 10x/s (WebRTC, ou pelo servidor se o canal direto
//    não abrir; mesma rede do jogo de luta). O outro lado só desenha o que recebe.
//  • Quem lotar primeiro perde; o derrotado informa o resultado ao servidor (o vencedor informa se ele sumir).

const W = 1280, H = 720, CELL = 30, BX = [240, 740], BY = 70; // BX: x dos tabuleiros (esquerdo, direito)
const COLORS = ['', '#00d0ff', '#ffd23f', '#b04aff', '#00d060', '#e4002b', '#3a6bff', '#ff8a1f']; // I O T S Z J L
const FONT = '"Press Start 2P", monospace';
const SEND_MS = 100, GRACE_MS = 1200, COUNT_MS = 3000, LOCK_MS = 450, MAX_RESETS = 12;
const KEYMAP = { ArrowLeft: 'l', KeyA: 'l', ArrowRight: 'r', KeyD: 'r', ArrowDown: 's', KeyS: 's', ArrowUp: 'cw', KeyW: 'cw', KeyX: 'cw', KeyZ: 'ccw', Space: 'hd' };

// A partida fica guardada aqui (fora da janela): fechar e reabrir a janela continua de onde parou.
const sessions = new Map();
const fmt = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

function cell(ctx, x, y, v, alpha = 1) {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = COLORS[v];
  ctx.fillRect(x, y, CELL, CELL);
  ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.fillRect(x, y, CELL, 4); ctx.fillRect(x, y, 4, CELL);
  ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(x, y + CELL - 4, CELL, 4); ctx.fillRect(x + CELL - 4, y, 4, CELL);
  ctx.globalAlpha = 1;
}

function drawBoard(ctx, bx, board, cur, ghost, dead) {
  ctx.fillStyle = '#000'; ctx.fillRect(bx - 6, BY - 6, T.COLS * CELL + 12, T.ROWS * CELL + 12);
  ctx.fillStyle = '#0a0a24'; ctx.fillRect(bx, BY, T.COLS * CELL, T.ROWS * CELL);
  ctx.strokeStyle = 'rgba(255,255,255,.05)'; ctx.lineWidth = 1;
  for (let i = 1; i < T.COLS; i++) { ctx.beginPath(); ctx.moveTo(bx + i * CELL, BY); ctx.lineTo(bx + i * CELL, BY + T.ROWS * CELL); ctx.stroke(); }
  for (let i = 1; i < T.ROWS; i++) { ctx.beginPath(); ctx.moveTo(bx, BY + i * CELL); ctx.lineTo(bx + T.COLS * CELL, BY + i * CELL); ctx.stroke(); }
  for (let y = 0; y < T.ROWS; y++) for (let x = 0; x < T.COLS; x++) if (board[y][x]) cell(ctx, bx + x * CELL, BY + y * CELL, board[y][x], dead ? 0.45 : 1);
  if (cur && !dead) {
    const v = T.TYPES.indexOf(cur.t) + 1;
    if (ghost !== undefined) { // sombra de onde a peça vai cair
      ctx.strokeStyle = COLORS[v]; ctx.lineWidth = 2;
      for (const [dx, dy] of T.ROT[cur.t][cur.r]) { const y = ghost + dy; if (y >= 0) ctx.strokeRect(bx + (cur.x + dx) * CELL + 2, BY + y * CELL + 2, CELL - 4, CELL - 4); }
    }
    for (const [dx, dy] of T.ROT[cur.t][cur.r]) { const y = cur.y + dy; if (y >= 0) cell(ctx, bx + (cur.x + dx) * CELL, BY + y * CELL, v); }
  }
}

function drawNext(ctx, x, y, type) {
  ctx.fillStyle = '#000'; ctx.fillRect(x - 6, y - 6, 132, 108);
  ctx.fillStyle = '#0a0a24'; ctx.fillRect(x, y, 120, 96);
  ctx.font = `10px ${FONT}`; ctx.fillStyle = '#c0c4cc'; ctx.textAlign = 'center'; ctx.fillText('PRÓXIMA', x + 60, y - 12);
  if (!type) return;
  const v = T.TYPES.indexOf(type) + 1, n = T.sizeOf(type), c = 22, ox = x + 60 - (n * c) / 2, oy = y + 48 - (n * c) / 2;
  for (const [dx, dy] of T.ROT[type][0]) {
    ctx.fillStyle = COLORS[v]; ctx.fillRect(ox + dx * c, oy + dy * c, c - 1, c - 1);
  }
}

function stat(ctx, x, y, label, value, align = 'left') {
  ctx.textAlign = align; ctx.font = `10px ${FONT}`; ctx.fillStyle = '#c0c4cc'; ctx.fillText(label, x, y);
  ctx.font = `16px ${FONT}`; ctx.fillStyle = '#fff'; ctx.fillText(String(value), x, y + 24);
}

export function TetrisWindow({ game, me, onClose, icon }) {
  const canvas = useRef(null), ctl = useRef(null);
  const [net, setNet] = useState('ws');
  const [error, setError] = useState('');
  const iAmWhite = game.white === me, peer = iAmWhite ? game.black : game.white;
  const finished = game.status !== 'active';
  const finishedRef = useRef(finished);
  finishedRef.current = finished;

  useEffect(() => {
    const cv = canvas.current, ctx = cv.getContext('2d');
    let S = sessions.get(game.id);
    if (!S) {
      S = { g: T.newGame(T.hashSeed(game.id)), opp: null, phase: 'wait', phaseAt: 0, playMs: 0, acc: 0, lockT: 0, resets: 0, deadMs: 0, deadAt: 0, loser: null, reported: false, lastRecv: 0 };
      sessions.set(game.id, S);
    }
    let soft = false, sendAt = 0, last = performance.now(), raf;
    const mine = iAmWhite ? 0 : 1;
    document.activeElement?.blur?.();
    document.fonts?.load?.(`16px ${FONT}`);

    const receive = (d) => {
      if (!d || !Array.isArray(d.b) || d.b.length !== T.ROWS || !Array.isArray(d.p)) return;
      const p = d.p.map(Number);
      S.opp = {
        board: T.unpackBoard(d.b),
        cur: Number.isInteger(p[0]) && p[0] >= 0 && p[0] < 7 ? { t: T.TYPES[p[0]], r: ((p[1] | 0) + 4) % 4, x: p[2] | 0, y: p[3] | 0 } : null,
        next: T.TYPES[d.n | 0] ?? null, score: Number(d.s) || 0, lines: Number(d.l) || 0, over: Number(d.o) || 0,
      };
      S.lastRecv = performance.now();
    };
    const fnet = new FightNet({ gameId: game.id, peer, initiator: iAmWhite, onStatus: setNet, onMsg: receive, wsEvery: 1 });
    fnet.start();

    const lock = () => {
      T.lockPiece(S.g);
      S.acc = 0; S.lockT = 0; S.resets = 0;
      if (S.g.over && !S.deadAt) { S.deadMs = Math.max(1, Math.round(S.playMs)); S.deadAt = performance.now(); }
    };
    const moved = () => { if (T.resting(S.g) && S.resets < MAX_RESETS) { S.lockT = 0; S.resets++; } };
    const act = (k) => {
      if (S.phase !== 'play' || S.g.over) return;
      if (k === 'l') { if (T.tryMove(S.g, -1, 0)) moved(); }
      else if (k === 'r') { if (T.tryMove(S.g, 1, 0)) moved(); }
      else if (k === 'cw') { if (T.tryRotate(S.g, 1)) moved(); }
      else if (k === 'ccw') { if (T.tryRotate(S.g, -1)) moved(); }
      else if (k === 'hd') {
        T.hardDrop(S.g); S.acc = 0; S.lockT = 0; S.resets = 0;
        if (S.g.over && !S.deadAt) { S.deadMs = Math.max(1, Math.round(S.playMs)); S.deadAt = performance.now(); }
      }
    };
    const press = (k, on) => {
      if (k === 'l' || k === 'r') {
        if (on) { S.rep = { k, t: 0, first: true }; act(k); } // segurar repete o movimento depois de uma pausa curta
        else if (S.rep?.k === k) S.rep = null;
      } else if (k === 's') soft = on;
      else if (on) act(k);
    };
    ctl.current = press;
    const kd = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') { onClose(); return; }
      const k = KEYMAP[e.code];
      if (!k) return;
      const t = e.target;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      e.preventDefault(); e.stopImmediatePropagation(); // o mascote do chat não anda junto
      if (!e.repeat) press(k, true);
    };
    const ku = (e) => { const k = KEYMAP[e.code]; if (k) { e.stopImmediatePropagation(); press(k, false); } };
    const blur = () => { S.rep = null; soft = false; };
    window.addEventListener('keydown', kd, true);
    window.addEventListener('keyup', ku, true);
    window.addEventListener('blur', blur);

    const decide = (now) => { // quem lotou primeiro perde; empate de tempo: o de maior login
      const o = S.opp;
      if (S.loser) return;
      if (S.g.over) {
        if (o && o.over > 0) S.loser = o.over < S.deadMs ? peer : o.over > S.deadMs ? me : (me > peer ? me : peer);
        else if (now - S.deadAt > GRACE_MS) S.loser = me; // dá um tempo para chegar a mensagem de quem lotou quase junto
      } else if (o && o.over > 0) S.loser = peer;
      if (S.loser) { S.phase = 'over'; S.phaseAt = now; }
    };

    const step = (dt, now) => {
      const fresh = S.opp && now - S.lastRecv < 3000;
      if (S.phase === 'wait' && fresh) { S.phase = 'count'; S.phaseAt = now; }
      else if (S.phase === 'count' && now - S.phaseAt >= COUNT_MS) { S.phase = 'play'; S.phaseAt = now; }
      if (S.phase === 'play' && !S.g.over) {
        if (fresh || !S.opp) S.playMs += dt; // sem sinal do outro lado o relógio espera
        // repetição do movimento lateral segurado
        if (S.rep) { S.rep.t += dt; const need = S.rep.first ? 170 : 45; if (S.rep.t >= need) { S.rep.t -= need; S.rep.first = false; act(S.rep.k); } }
        S.acc += dt;
        const every = soft ? 45 : T.dropMs(S.playMs);
        while (S.acc >= every && !S.g.over) {
          S.acc -= every;
          if (T.tryMove(S.g, 0, 1)) { if (soft) S.g.score += 1; S.lockT = 0; } else break;
        }
        if (!S.g.over && T.resting(S.g)) { S.lockT += dt; if (S.lockT >= LOCK_MS) lock(); } else S.lockT = 0;
      }
      decide(now);
      if (S.phase === 'over' && !S.reported && !finishedRef.current) {
        // o derrotado informa; se ele sumiu, o vencedor informa depois de alguns segundos
        if (S.loser === me || now - S.phaseAt > 4000) { S.reported = true; api.chessKo(game.id, S.loser).catch((err) => setError(err.message)); }
      }
      // estado para o outro lado (10x/s)
      if (now - sendAt >= SEND_MS) {
        sendAt = now;
        const c = S.g.cur;
        fnet.send({ b: T.packBoard(S.g.board), p: c ? [T.TYPES.indexOf(c.t), c.r, c.x, c.y] : [-1, 0, 0, 0], n: T.TYPES.indexOf(S.g.queue[0]), s: S.g.score, l: S.g.lines, o: S.g.over ? S.deadMs : 0 });
      }
    };

    const draw = (now) => {
      ctx.fillStyle = '#05051a'; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#0b0b30';
      for (let y = 0; y < H; y += 64) for (let x = (y / 64 % 2) * 64; x < W; x += 128) ctx.fillRect(x, y, 64, 64);
      const names = [game.white, game.black], o = S.opp;
      for (let i = 0; i < 2; i++) {
        const isMe = i === mine, bx = BX[i], pl = isMe ? S.g : o;
        drawBoard(ctx, bx, pl?.board ?? T.emptyBoard(), isMe ? S.g.cur : o?.cur, isMe && S.g.cur ? T.ghostY(S.g) : undefined, isMe ? S.g.over : !!(o && o.over));
        ctx.font = `14px ${FONT}`; ctx.textAlign = 'center'; ctx.fillStyle = isMe ? '#ffd23f' : '#fff';
        ctx.fillText(`${isMe ? '▼ ' : ''}${names[i]}`, bx + (T.COLS * CELL) / 2, 38);
        const px = i === 0 ? 40 : 1060;
        drawNext(ctx, px, 130, isMe ? S.g.queue[0] : o?.next);
        stat(ctx, px, 280, 'PONTOS', isMe ? S.g.score : o?.score ?? 0);
        stat(ctx, px, 350, 'LINHAS', isMe ? S.g.lines : o?.lines ?? 0);
      }
      // centro: tempo resistido
      ctx.textAlign = 'center'; ctx.font = `10px ${FONT}`; ctx.fillStyle = '#c0c4cc'; ctx.fillText('TEMPO', W / 2, 150);
      ctx.font = `26px ${FONT}`; ctx.fillStyle = '#ffd23f'; ctx.fillText(fmt(S.phase === 'over' || S.g.over ? (S.deadMs || S.playMs) : S.playMs), W / 2, 196);
      ctx.font = `10px ${FONT}`; ctx.fillStyle = '#c0c4cc'; ctx.fillText(`NÍVEL ${Math.floor(S.playMs / 20000) + 1}`, W / 2, 232);
      ctx.font = `16px ${FONT}`; ctx.fillStyle = '#e4002b'; ctx.fillText('VS', W / 2, 400);
      // mensagens
      const big = (str, y, size, color) => { ctx.font = `${size}px ${FONT}`; ctx.textAlign = 'center'; ctx.lineWidth = Math.max(4, size / 6); ctx.strokeStyle = '#000'; ctx.lineJoin = 'round'; ctx.strokeText(str, W / 2, y); ctx.fillStyle = color; ctx.fillText(str, W / 2, y); };
      if (S.phase === 'wait') big(`Aguardando ${peer}…`, 360, 24, '#ffd23f');
      else if (S.phase === 'count') big(String(Math.max(1, Math.ceil((COUNT_MS - (now - S.phaseAt)) / 1000))), 380, 96, '#fff');
      else if (S.phase === 'play' && now - S.phaseAt < 700) big('JOGUE!', 380, 48, '#ffd23f');
      else if (S.g.over && S.phase !== 'over') big('LOTOU!', 380, 40, '#ff4a6a');
      else if (S.phase === 'over' && !finishedRef.current) big(S.loser === me ? 'Você lotou…' : `${peer} lotou!`, 380, 26, '#ffd23f');
      if (S.phase !== 'wait' && S.phase !== 'over' && S.lastRecv && now - S.lastRecv > 4000) big(`Sem sinal de ${peer}…`, 700, 16, '#ff4a6a');
    };

    const frame = (now) => {
      const dt = Math.min(100, now - last); last = now;
      step(dt, now);
      draw(now);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      fnet.stop();
      window.removeEventListener('keydown', kd, true);
      window.removeEventListener('keyup', ku, true);
      window.removeEventListener('blur', blur);
      ctl.current = null;
    };
  }, [game.id]);

  useEffect(() => { if (finished) sessions.delete(game.id); }, [finished, game.id]);

  const resign = async () => {
    if (!window.confirm(`Desistir da partida contra ${peer}?`)) return;
    try { await api.chessAnswer(game.id, 'resign'); } catch (err) { setError(err.message); }
  };
  const result = (() => {
    if (game.status !== 'finished') return null;
    const draw = game.result === '1/2-1/2', iWon = (game.result === '1-0') === iAmWhite;
    return { head: draw ? 'Empate' : iWon ? 'Você venceu!' : `${peer} venceu`, why: game.reason === 'resign' ? (iWon ? `${peer} desistiu` : 'Você desistiu') : iWon ? `${peer} lotou o tabuleiro primeiro` : 'Você lotou o tabuleiro primeiro', cls: draw ? 'draw' : iWon ? 'won' : 'lost' };
  })();
  const btn = (k, label, cls = '') => (
    <button
      type="button" className={`fight-btn ${cls}`} aria-label={label}
      onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); ctl.current?.(k, true); }}
      onPointerUp={() => ctl.current?.(k, false)} onPointerCancel={() => ctl.current?.(k, false)} onContextMenu={(e) => e.preventDefault()}
    >{label}</button>
  );

  return (
    <div className="chess-modal">
      <div className="chess-box fight-box">
        <header>
          <strong><span className="glyph">{icon}</span> Tetris · {me} × {peer}</strong>
          <span className={`fight-net ${net}`} title={net === 'p2p' ? 'Os tabuleiros vão direto de um navegador ao outro (WebRTC)' : 'Conexão direta indisponível: usando o servidor como ponte'}>{net === 'p2p' ? 'conexão direta' : 'via servidor'}</span>
          {!finished && <button type="button" className="secondary danger" onClick={resign}>Desistir</button>}
          <button type="button" className="link note-close" title="Fechar (a partida fica parada até você voltar)" onClick={onClose}>✕</button>
        </header>
        <div className="fight-frame">
          <canvas ref={canvas} width={W} height={H} />
          {result && (
            <div className="fight-over">
              <div className={`chess-result ${result.cls}`}><b>{result.head}</b><span>{result.why}</span></div>
              <button type="button" onClick={onClose}>Fechar</button>
            </div>
          )}
        </div>
        {error && <p className="error">{error}</p>}
        <div className="fight-pad">
          <div>{btn('l', '◀')}{btn('r', '▶')}{btn('s', '▼')}</div>
          <div>{btn('ccw', '↶')}{btn('cw', '↷')}{btn('hd', 'Cair', 'act')}</div>
        </div>
        <small className="fight-help">← → mover · ↑ girar · Z girar ao contrário · ↓ descer · Espaço cair direto · a queda acelera a cada 20 s</small>
      </div>
    </div>
  );
}
