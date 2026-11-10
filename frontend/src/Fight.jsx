import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { mascotBus } from './mascotBus.js';
import { iceServers } from './p2p.jsx';

// Jogo de luta 1x1 entre amigos, em tempo real.
//  • Mundo lógico FIXO de 1280x720 (16:9). Toda coordenada trafegada está nesse mundo; o canvas só é ampliado/reduzido
//    pelo CSS (aspect-ratio 16/9), então telas diferentes veem exatamente a mesma cena.
//  • Cada navegador simula só o PRÓPRIO lutador (60 passos/s) e manda o estado dele. O dano é decidido por quem leva o
//    golpe: ele confere o golpe do outro (hitbox do atacante x corpo dele) e informa a própria vida.
//  • Rede: WebRTC DataChannel (sem ordem e sem retransmissão: dado velho não vale a pena, evita atraso por reenvio).
//    A sinalização usa /api/p2p. Enquanto o canal direto não abre (ou se a rede não permitir), o estado segue pelo
//    WebSocket do servidor, que só repassa. O servidor guarda apenas o convite e o resultado.

const W = 1280, H = 720, GROUND = 640, HALF = 34, BODY_H = 170, WALL = 50;
const GRAV = 2600, JUMP_V = 1050, WALK = 400, AIR = 320, DT = 1 / 60;
const MAX_HP = 100, ROUND_TIME = 60, WINS = 2, MARGIN = 6;
// quadros (a 60/s): su = início do golpe, act = ativo, rec = recuperação; reach = alcance à frente; y0..y1 = faixa de altura
// do golpe acima do chão (o corpo vai de y a y+BODY_H); kb = empurrão; stun = quadros de atordoamento
const FRAMES = {
  p: { su: 4, act: 6, rec: 8, reach: 95, y0: 95, y1: 155, dmg: 7, stun: 16, kb: 260 },
  k: { su: 8, act: 8, rec: 14, reach: 135, y0: 15, y1: 90, dmg: 12, stun: 24, kb: 420 },
};
const STATES = 'ipwjkbhx'; // i parado · p soco · w andando · j pulo · k chute · b defesa · h atingido · x nocauteado
const KEYMAP = { ArrowLeft: 'l', KeyA: 'l', ArrowRight: 'r', KeyD: 'r', ArrowUp: 'u', KeyW: 'u', Space: 'u', ArrowDown: 'd', KeyS: 'd', KeyJ: 'p', KeyZ: 'p', KeyK: 'k', KeyX: 'k' };
const COLORS = { left: ['#00d0ff', '#0080a8'], right: ['#ff4a6a', '#a8223c'] };
const FONT = '"Press Start 2P", monospace';
const SKY = [[40, 120, 260], [190, 90, 180], [330, 140, 320], [500, 100, 210], [640, 130, 290], [800, 90, 200], [930, 150, 340], [1110, 110, 240], [1210, 70, 160]];
const cl = (v, a, b) => Math.min(b, Math.max(a, v));
const rid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);

export const fightBus = { // o App entrega aqui o que chega do servidor (reserva pelo WebSocket e sinais do WebRTC)
  fns: new Set(),
  on(fn) { this.fns.add(fn); return () => this.fns.delete(fn); },
  emit(ev) { this.fns.forEach((fn) => fn(ev)); },
};

// ---------- rede ----------
export class FightNet { // também usada pelo Tetris (wsEvery = quantas chamadas de send() por mensagem enviada ao servidor)
  constructor({ gameId, peer, initiator, onMsg, onStatus, wsEvery = 2 }) {
    Object.assign(this, { gameId, peer, initiator, onMsg, onStatus, wsEvery });
    this.dev = rid(); this.n = 0; this.rn = 0; this.tries = 0; this.tick = 0;
    this.pc = null; this.dc = null; this.open = false; this.remoteDev = null; this.early = [];
  }

  start() {
    this.unsub = fightBus.on((ev) => this.onEvent(ev));
    if (this.initiator) { // quem joga de brancas oferece a conexão; repete até abrir (o outro pode abrir a janela depois)
      this.attempt();
      this.timer = setInterval(() => { if (!this.open) this.attempt(); }, 4000);
    }
  }

  stop() {
    clearInterval(this.timer);
    this.unsub?.();
    this.closePc();
  }

  signal(type, data, to) {
    return api.p2pSignal(this.peer, { type, id: this.gameId, dev: this.dev, ...(to && { to }), data }).catch(() => {});
  }

  closePc() {
    const pc = this.pc;
    this.pc = null;
    if (this.dc) { this.dc.onopen = this.dc.onclose = this.dc.onmessage = null; }
    this.dc = null;
    try { pc?.close(); } catch {}
    this.setOpen(false);
  }

  setOpen(v) {
    if (this.open === v) return;
    this.open = v;
    if (v) this.tries = 0;
    this.onStatus(v ? 'p2p' : 'ws');
  }

  makePc(n) {
    const pc = new RTCPeerConnection({ iceServers: iceServers() });
    pc.onicecandidate = (e) => { if (e.candidate && pc === this.pc) this.signal('fice', { n, c: e.candidate.toJSON() }, this.remoteDev || undefined); };
    pc.onconnectionstatechange = () => { if (pc === this.pc && ['failed', 'disconnected', 'closed'].includes(pc.connectionState)) this.setOpen(false); };
    return pc;
  }

  bindDc(dc) {
    this.dc = dc;
    dc.onopen = () => this.setOpen(true);
    dc.onclose = () => this.setOpen(false);
    dc.onmessage = (e) => { try { this.onMsg(JSON.parse(e.data)); } catch {} };
  }

  attempt() {
    if (this.tries++ >= 10 || typeof RTCPeerConnection === 'undefined') return;
    this.closePc();
    const n = ++this.n, pc = (this.pc = this.makePc(n));
    this.bindDc(pc.createDataChannel('fight', { ordered: false, maxRetransmits: 0 }));
    pc.createOffer().then((o) => pc.setLocalDescription(o))
      .then(() => this.signal('fsdp', { n, sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } }))
      .catch(() => {});
  }

  async onEvent(ev) {
    if (ev.type === 'fight') { // reserva pelo servidor
      if (ev.game === this.gameId && ev.from === this.peer) this.onMsg(ev.d);
      return;
    }
    const s = ev.signal;
    if (ev.type !== 'p2p' || !s || ev.from !== this.peer || s.id !== this.gameId || s.dev === this.dev || (s.to && s.to !== this.dev)) return;
    const d = s.data || {};
    try {
      if (s.type === 'fsdp' && d.sdp?.type === 'offer' && !this.initiator) {
        if (!(d.n > this.rn)) return;
        this.rn = d.n; this.remoteDev = s.dev;
        this.closePc();
        const pc = (this.pc = this.makePc(d.n));
        pc.ondatachannel = (e) => this.bindDc(e.channel);
        await pc.setRemoteDescription(d.sdp);
        for (const x of this.early.filter((e) => e.n === d.n)) await pc.addIceCandidate(x.c).catch(() => {});
        this.early = [];
        await pc.setLocalDescription(await pc.createAnswer());
        this.signal('fsdp', { n: d.n, sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } }, s.dev);
      } else if (s.type === 'fsdp' && d.sdp?.type === 'answer' && this.initiator && d.n === this.n && this.pc && !this.pc.remoteDescription) {
        this.remoteDev = s.dev;
        await this.pc.setRemoteDescription(d.sdp);
        for (const x of this.early.filter((e) => e.n === d.n)) await this.pc.addIceCandidate(x.c).catch(() => {});
        this.early = [];
      } else if (s.type === 'fice' && d.c) {
        if (this.pc?.remoteDescription && d.n === (this.initiator ? this.n : this.rn)) await this.pc.addIceCandidate(d.c).catch(() => {});
        else if (this.early.length < 40) this.early.push({ n: d.n, c: d.c });
      }
    } catch {}
  }

  send(d) {
    if (this.open && this.dc?.readyState === 'open') { try { this.dc.send(JSON.stringify(d)); return; } catch {} }
    if (this.tick++ % this.wsEvery === 0) mascotBus.send?.({ type: 'fight', game: this.gameId, d }); // pelo servidor: luta 30/s
  }
}

// ---------- lutador ----------
const makeFighter = (x, f) => ({ x, y: 0, vx: 0, vy: 0, f, s: 'i', t: 0, a: Math.floor(Math.random() * 1e6), hp: MAX_HP, stun: 0, applied: [] });

// ---------- desenho ----------
function drawStage(ctx) {
  ctx.fillStyle = '#05051a'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#0b0b30';
  for (let y = 0; y < H; y += 64) for (let x = (y / 64 % 2) * 64; x < W; x += 128) ctx.fillRect(x, y, 64, 64);
  ctx.fillStyle = '#0a0a42';
  for (const [x, w, h] of SKY) {
    ctx.fillRect(x, GROUND - h, w, h);
    ctx.fillStyle = '#1a1a70';
    for (let wy = GROUND - h + 20; wy < GROUND - 20; wy += 36) for (let wx = x + 14; wx < x + w - 14; wx += 28) ctx.fillRect(wx, wy, 10, 14);
    ctx.fillStyle = '#0a0a42';
  }
  ctx.fillStyle = '#10104a'; ctx.fillRect(0, GROUND, W, H - GROUND);
  ctx.fillStyle = '#00b4ff'; ctx.fillRect(0, GROUND, W, 6);
  ctx.fillStyle = '#1a1a78';
  for (let x = 0; x < W; x += 96) ctx.fillRect(x, GROUND + 34, 56, 6);
}

function drawFighter(ctx, p, colors, label, mine, now) {
  const [main, dark] = colors, { s, t } = p, f = p.f;
  // sombra no chão
  ctx.fillStyle = 'rgba(0,0,0,.4)';
  ctx.beginPath(); ctx.ellipse(p.x, GROUND + 4, Math.max(14, 40 - p.y * 0.08), 8, 0, 0, Math.PI * 2); ctx.fill();
  ctx.save();
  ctx.translate(p.x, GROUND - p.y);
  ctx.scale(f, 1);
  if (s === 'x') { ctx.translate(0, -8); ctx.rotate(-Math.PI / 2); }
  const bob = s === 'i' ? Math.sin(now / 220) * 3 : 0;
  let hipY = -78 + bob, lean = 0;
  let handF = [36, -128 + bob], handB = [20, -120 + bob], footF = [22, 0], footB = [-22, 0];
  if (s === 'w') {
    const ph = now / 90;
    footF = [Math.sin(ph) * 30, -Math.max(0, Math.cos(ph)) * 16];
    footB = [-Math.sin(ph) * 30, -Math.max(0, -Math.cos(ph)) * 16];
  } else if (s === 'j') { footF = [28, -34]; footB = [-14, -22]; handF = [30, -150]; handB = [10, -140]; }
  else if (s === 'p' || s === 'k') {
    const fd = FRAMES[s], a = t < fd.su ? t / fd.su : t < fd.su + fd.act ? 1 : Math.max(0, 1 - (t - fd.su - fd.act) / fd.rec);
    if (s === 'p') { handF = [22 + (fd.reach - 22) * a, -126 + bob]; lean = 8 * a; }
    else { footF = [22 + (fd.reach - 26) * a, -(10 + 52 * a)]; lean = -6 * a; handF = [30, -134]; }
  } else if (s === 'b') { handF = [32, -152]; handB = [24, -138]; lean = -4; hipY += 8; footF = [28, 0]; footB = [-24, 0]; }
  else if (s === 'h') { lean = -14; handF = [6, -104]; handB = [-8, -100]; }
  const shY = hipY - 64, headY = shY - 28;
  const seg = (ax, ay, bx, by, col, wd) => { ctx.strokeStyle = col; ctx.lineWidth = wd; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); };
  const limb = (ax, ay, bx, by, bend, col, wd) => { const mx = (ax + bx) / 2 + bend, my = (ay + by) / 2; ctx.strokeStyle = col; ctx.lineWidth = wd; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(mx, my); ctx.lineTo(bx, by); ctx.stroke(); };
  const glove = (x, y, col) => { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.fill(); };
  const flash = s === 'h' && Math.floor(now / 60) % 2 === 0;
  const body = flash ? '#fff' : main, bodyD = flash ? '#ddd' : dark;
  limb(0, hipY, footB[0], footB[1], 10, bodyD, 15); // pé de trás e braço de trás
  limb(lean, shY + 6, handB[0], handB[1], 6, bodyD, 13); glove(handB[0], handB[1], '#a8223c');
  seg(0, hipY, lean, shY, body, 28); // tronco
  limb(0, hipY, footF[0], footF[1], 12, body, 15); // perna da frente
  ctx.fillStyle = body; ctx.beginPath(); ctx.arc(lean + 4, headY, 21, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#000'; ctx.fillRect(lean + 8, headY - 12, 14, 7); // faixa
  ctx.fillStyle = '#fff'; ctx.fillRect(lean + 16, headY - 3, 6, 6);
  limb(lean, shY + 6, handF[0], handF[1], 6, body, 13); glove(handF[0], handF[1], '#e4002b'); // braço da frente
  if (s === 'b') { ctx.strokeStyle = 'rgba(0,208,255,.55)'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(34, hipY - 40, 70, -1.1, 1.1); ctx.stroke(); }
  ctx.restore();
  if (s !== 'x') {
    ctx.font = `12px ${FONT}`; ctx.textAlign = 'center'; ctx.lineWidth = 4; ctx.strokeStyle = '#000';
    const ly = GROUND - p.y - BODY_H - 18, txt = mine ? '▼ VOCÊ' : label;
    ctx.strokeText(txt, p.x, ly); ctx.fillStyle = mine ? '#ffd23f' : '#c0c4cc'; ctx.fillText(txt, p.x, ly);
  }
}

function bigText(ctx, str, y, size, color) {
  ctx.font = `${size}px ${FONT}`; ctx.textAlign = 'center'; ctx.lineWidth = Math.max(4, size / 6); ctx.strokeStyle = '#000'; ctx.lineJoin = 'round';
  ctx.strokeText(str, W / 2, y); ctx.fillStyle = color; ctx.fillText(str, W / 2, y);
}

function drawBar(ctx, x, w, hp, rtl, color, name, wins) {
  ctx.fillStyle = '#000'; ctx.fillRect(x - 5, 31, w + 10, 38);
  ctx.fillStyle = '#3a0a14'; ctx.fillRect(x, 36, w, 28);
  const hw = (w * cl(hp, 0, MAX_HP)) / MAX_HP;
  ctx.fillStyle = hp > 30 ? color : '#ffd23f';
  ctx.fillRect(rtl ? x + w - hw : x, 36, hw, 28);
  ctx.font = `14px ${FONT}`; ctx.textAlign = rtl ? 'right' : 'left'; ctx.lineWidth = 4; ctx.strokeStyle = '#000';
  const tx = rtl ? x + w : x;
  ctx.strokeText(name, tx, 24); ctx.fillStyle = '#fff'; ctx.fillText(name, tx, 24);
  for (let i = 0; i < WINS; i++) { // rounds vencidos
    const cx = rtl ? x + w - 12 - i * 28 : x + 12 + i * 28;
    ctx.beginPath(); ctx.arc(cx, 88, 9, 0, Math.PI * 2);
    ctx.fillStyle = i < wins ? '#ffd23f' : '#1a1a50'; ctx.fill(); ctx.lineWidth = 3; ctx.strokeStyle = '#000'; ctx.stroke();
  }
}

// ---------- janela do jogo ----------
export function FightWindow({ game, me, onClose, icon }) {
  const canvas = useRef(null), ctl = useRef(null);
  const [net, setNet] = useState('ws');
  const [error, setError] = useState('');
  const iAmWhite = game.white === me, peer = iAmWhite ? game.black : game.white;
  const finished = game.status !== 'active';
  const finishedRef = useRef(finished);
  finishedRef.current = finished;

  useEffect(() => {
    const cv = canvas.current, ctx = cv.getContext('2d');
    const left = iAmWhite;
    const spawn = () => makeFighter(left ? 330 : 950, left ? 1 : -1);
    const G = {
      me: spawn(), opp: null, ox: 0, oy: 0, rd: 1, wins: [0, 0], phase: 'wait', phaseT: performance.now(), roundTime: ROUND_TIME,
      fx: [], shake: 0, lastRecv: 0, contact: false, decided: {}, buf: { p: 0, k: 0 }, keys: new Set(), tick: 0, reported: false, over: null,
    };
    document.activeElement?.blur?.();
    document.fonts?.load?.(`16px ${FONT}`);

    const fnet = new FightNet({ gameId: game.id, peer, initiator: left, onStatus: setNet, onMsg: (d) => receive(d) });
    fnet.start();

    function receive(d) {
      if (!d || typeof d !== 'object' || typeof d.x !== 'number' || typeof d.h !== 'number') return;
      const now = performance.now();
      const o = {
        x: cl(d.x, 0, W), y: cl(Number(d.y) || 0, 0, 800), f: d.f === -1 ? -1 : 1,
        s: typeof d.s === 'string' && d.s.length === 1 && STATES.includes(d.s) ? d.s : 'i', t: cl(Math.floor(Number(d.t) || 0), 0, 300),
        a: Number(d.a) || 0, h: cl(Number(d.h), 0, MAX_HP), rd: Math.floor(Number(d.rd) || 1), w: Array.isArray(d.w) ? d.w.map((v) => cl(Math.floor(Number(v) || 0), 0, WINS)) : [0, 0],
      };
      if (!G.opp) { G.ox = o.x; G.oy = o.y; }
      if (G.opp && o.h < G.opp.h && o.rd === G.opp.rd) { G.fx.push({ x: o.x, y: GROUND - o.y - 110, t0: now, blocked: false }); G.shake = 10; }
      if (!G.contact) { // primeiro contato: quem reabriu a janela adota o placar da luta em andamento
        G.contact = true;
        if (o.rd > G.rd) { G.rd = o.rd; G.wins = [o.w[1] ?? 0, o.w[0] ?? 0]; G.me = spawn(); }
      }
      G.opp = o; G.lastRecv = now;
    }

    const setPhase = (p) => { G.phase = p; G.phaseT = performance.now(); };
    const endRound = (iWon, tie = false) => {
      if (G.decided[G.rd]) return;
      G.decided[G.rd] = true;
      if (!tie) G.wins[iWon ? 0 : 1]++;
      G.last = tie ? 'TEMPO!' : 'K.O.!';
      setPhase('ko');
    };
    const takeHit = (o, fd) => {
      const m = G.me, dir = m.x >= o.x ? 1 : -1; // lado para onde o golpe empurra
      m.applied.push(o.a); if (m.applied.length > 8) m.applied.shift();
      const blocked = m.s === 'b' && m.f === -dir;
      let dmg = fd.dmg;
      if (blocked) { dmg = Math.max(1, Math.round(fd.dmg * 0.15)); m.vx = dir * fd.kb * 0.6; }
      else { m.s = 'h'; m.t = 0; m.stun = fd.stun; m.vx = dir * fd.kb; if (m.y > 0) m.vy = Math.max(m.vy, 300); }
      m.hp = Math.max(0, m.hp - dmg);
      G.fx.push({ x: m.x - dir * 20, y: GROUND - m.y - 110, t0: performance.now(), blocked });
      G.shake = blocked ? 5 : 12;
      if (m.hp <= 0) { m.s = 'x'; m.t = 0; m.vx = dir * 500; m.vy = 650; }
    };

    const step = () => {
      const now = performance.now(), m = G.me, o = G.opp;
      const fresh = o && now - G.lastRecv < 3000;
      G.tick++;
      // fases da luta
      if (G.phase === 'wait' && fresh) setPhase('count');
      else if (G.phase === 'count' && now - G.phaseT >= 3000) { setPhase('fight'); G.roundTime = ROUND_TIME; }
      else if (G.phase === 'fight') {
        if (!fresh) G.phaseT += DT * 1000; // sem sinal do outro lado: o relógio do round espera
        G.roundTime = ROUND_TIME - (now - G.phaseT) / 1000;
        if (m.hp <= 0 && o && o.h <= 0) endRound(false, true);
        else if (m.hp <= 0) endRound(false);
        else if (fresh && o.rd === G.rd && o.h <= 0) endRound(true);
        else if (G.roundTime <= 0) endRound(m.hp > (o?.h ?? MAX_HP), m.hp === (o?.h ?? MAX_HP));
      } else if (G.phase === 'ko' && now - G.phaseT >= 2600) {
        if (G.wins[0] >= WINS || G.wins[1] >= WINS) { G.over = G.wins[0] >= WINS ? peer : me; setPhase('over'); }
        else { G.rd++; G.me = spawn(); G.roundTime = ROUND_TIME; setPhase('count'); }
      } else if (G.phase === 'over' && !G.reported && !finishedRef.current) {
        // o derrotado informa o nocaute; se ele sumiu, o vencedor informa depois de alguns segundos
        if (G.over === me || now - G.phaseT > 5000) {
          G.reported = true;
          api.chessKo(game.id, G.over).catch((err) => setError(err.message));
        }
      }

      // controles (só durante o round)
      const active = G.phase === 'fight';
      const k = G.keys, inp = { l: k.has('l'), r: k.has('r'), u: k.has('u'), d: k.has('d') };
      if (G.buf.p > 0) G.buf.p--;
      if (G.buf.k > 0) G.buf.k--;
      const mm = G.me;
      const air = mm.y > 0 || mm.vy > 0;
      if (fresh && !air && ['i', 'w', 'b'].includes(mm.s)) mm.f = o.x >= mm.x ? 1 : -1; // sempre de frente para o outro
      if (mm.s === 'x') { mm.vx *= 0.94; }
      else if (mm.s === 'h') { mm.t++; mm.vx *= 0.88; if (mm.t >= mm.stun) { mm.s = 'i'; mm.t = 0; } }
      else if (mm.s === 'p' || mm.s === 'k') { mm.t++; mm.vx = 0; const fd = FRAMES[mm.s]; if (mm.t >= fd.su + fd.act + fd.rec) { mm.s = 'i'; mm.t = 0; } }
      else if (active) {
        const move = (inp.r ? 1 : 0) - (inp.l ? 1 : 0);
        if (!air) {
          const begin = (a) => { mm.s = a; mm.t = 0; mm.a = (mm.a + 1) % 1000000; G.buf[a] = 0; mm.vx = 0; };
          if (G.buf.p > 0) begin('p');
          else if (G.buf.k > 0) begin('k');
          else if (inp.d) { mm.s = 'b'; mm.vx = 0; }
          else { mm.vx = move * WALK; mm.s = move ? 'w' : 'i'; if (inp.u) { mm.vy = JUMP_V; mm.s = 'j'; } }
        } else { mm.vx = move * AIR; mm.s = 'j'; }
      } else if (!air) { mm.vx = 0; mm.s = 'i'; }

      // golpe do outro em mim? (eu decido o dano do que me atinge)
      if (G.phase === 'fight' && fresh && o.rd === G.rd && (o.s === 'p' || o.s === 'k') && mm.s !== 'x' && !mm.applied.includes(o.a)) {
        const fd = FRAMES[o.s];
        if (o.t >= fd.su && o.t < fd.su + fd.act + MARGIN) {
          const hx1 = o.x + o.f * 10, hx2 = o.x + o.f * fd.reach;
          if (Math.max(hx1, hx2) >= mm.x - HALF && Math.min(hx1, hx2) <= mm.x + HALF && fd.y1 >= mm.y && fd.y0 <= mm.y + BODY_H) takeHit(o, fd);
        }
      }

      // física
      mm.x += mm.vx * DT;
      if (mm.y > 0 || mm.vy > 0) {
        mm.vy -= GRAV * DT; mm.y += mm.vy * DT;
        if (mm.y <= 0) { mm.y = 0; mm.vy = 0; if (mm.s === 'j') { mm.s = 'i'; mm.t = 0; } }
      }
      mm.x = cl(mm.x, WALL, W - WALL);
      if (fresh && mm.s !== 'x') { // um não atravessa o outro
        const dx = mm.x - o.x;
        if (Math.abs(dx) < 56 && Math.abs(mm.y - o.y) < 130) mm.x = cl(o.x + (dx >= 0 ? 56 : -56), WALL, W - WALL);
      }

      // estado para o outro lado
      fnet.send({ x: Math.round(mm.x), y: Math.round(mm.y), f: mm.f, s: mm.s, t: mm.t, a: mm.a, h: mm.hp, rd: G.rd, w: G.wins });
    };

    const press = (k, on) => {
      if (on) { G.keys.add(k); if (k === 'p' || k === 'k') G.buf[k] = 8; } else G.keys.delete(k);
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
    const blur = () => G.keys.clear();
    window.addEventListener('keydown', kd, true);
    window.addEventListener('keyup', ku, true);
    window.addEventListener('blur', blur);

    const draw = (now) => {
      ctx.save();
      if (G.shake > 0) { ctx.translate((Math.random() - 0.5) * G.shake, (Math.random() - 0.5) * G.shake); G.shake = G.shake < 0.6 ? 0 : G.shake * 0.85; }
      drawStage(ctx);
      const o = G.opp;
      if (o) {
        G.ox += (o.x - G.ox) * 0.5; G.oy += (o.y - G.oy) * 0.5; // suaviza a posição que chega
        drawFighter(ctx, { x: G.ox, y: G.oy, f: o.f, s: o.s, t: o.t }, left ? COLORS.right : COLORS.left, peer, false, now);
      }
      drawFighter(ctx, G.me, left ? COLORS.left : COLORS.right, me, true, now);
      G.fx = G.fx.filter((p) => now - p.t0 < 320);
      for (const p of G.fx) { // faíscas do golpe
        const k = (now - p.t0) / 320, r = 14 + k * 46;
        ctx.strokeStyle = p.blocked ? `rgba(0,208,255,${1 - k})` : `rgba(255,${210 - k * 120 | 0},60,${1 - k})`; ctx.lineWidth = 6;
        for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(p.x + Math.cos(a) * r * 0.4, p.y + Math.sin(a) * r * 0.4); ctx.lineTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r); ctx.stroke(); }
      }
      ctx.restore();

      // placar
      const lhp = left ? G.me.hp : (o?.h ?? MAX_HP), rhp = left ? (o?.h ?? MAX_HP) : G.me.hp;
      const lw = left ? G.wins[0] : G.wins[1], rw = left ? G.wins[1] : G.wins[0];
      drawBar(ctx, 40, 520, lhp, false, COLORS.left[0], game.white, lw);
      drawBar(ctx, 720, 520, rhp, true, COLORS.right[0], game.black, rw);
      ctx.fillStyle = '#000'; ctx.fillRect(W / 2 - 50, 31, 100, 52);
      ctx.font = `28px ${FONT}`; ctx.textAlign = 'center'; ctx.fillStyle = G.roundTime < 10 && G.phase === 'fight' ? '#ff4a6a' : '#ffd23f';
      ctx.fillText(String(Math.max(0, Math.ceil(G.phase === 'fight' ? G.roundTime : ROUND_TIME))), W / 2, 72);

      // mensagens grandes
      const since = now - G.phaseT;
      if (G.phase === 'wait') bigText(ctx, `Aguardando ${peer}…`, 360, 28, '#ffd23f');
      else if (G.phase === 'count') {
        bigText(ctx, `ROUND ${G.rd}`, 300, 34, '#00d0ff');
        bigText(ctx, String(Math.max(1, Math.ceil((3000 - since) / 1000))), 420, 80, '#fff');
      } else if (G.phase === 'fight' && since < 800) bigText(ctx, 'LUTE!', 380, 64, '#ffd23f');
      else if (G.phase === 'ko') bigText(ctx, G.last || 'K.O.!', 380, 64, '#ff4a6a');
      else if (G.phase === 'over') bigText(ctx, finishedRef.current ? '' : 'Fim da luta…', 380, 30, '#ffd23f');
      if (G.phase !== 'wait' && G.phase !== 'over' && G.contact && now - G.lastRecv > 4000) bigText(ctx, `Sem sinal de ${peer}…`, 690, 18, '#ff4a6a');
    };

    let raf, last = performance.now(), acc = 0;
    const frame = (now) => {
      acc += Math.min(0.1, (now - last) / 1000); last = now;
      while (acc >= DT) { step(); acc -= DT; }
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

  const resign = async () => {
    if (!window.confirm(`Desistir da luta contra ${peer}?`)) return;
    try { await api.chessAnswer(game.id, 'resign'); } catch (err) { setError(err.message); }
  };
  const result = (() => {
    if (game.status !== 'finished') return null;
    const draw = game.result === '1/2-1/2', iWon = (game.result === '1-0') === iAmWhite;
    return { head: draw ? 'Empate' : iWon ? 'Você venceu!' : `${peer} venceu`, why: game.reason === 'resign' ? (iWon ? `${peer} desistiu` : 'Você desistiu') : 'Nocaute', cls: draw ? 'draw' : iWon ? 'won' : 'lost' };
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
          <strong><span className="glyph">{icon}</span> Luta · {me} × {peer}</strong>
          <span className={`fight-net ${net}`} title={net === 'p2p' ? 'Os golpes vão direto de um navegador ao outro (WebRTC)' : 'Conexão direta indisponível: usando o servidor como ponte'}>{net === 'p2p' ? 'conexão direta' : 'via servidor'}</span>
          {!finished && <button type="button" className="secondary danger" onClick={resign}>Desistir</button>}
          <button type="button" className="link note-close" title="Fechar (a luta continua)" onClick={onClose}>✕</button>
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
          <div>{btn('l', '◀')}{btn('u', '▲')}{btn('d', 'Defesa', 'wide')}{btn('r', '▶')}</div>
          <div>{btn('p', 'Soco', 'act')}{btn('k', 'Chute', 'act')}</div>
        </div>
        <small className="fight-help">← → andar · ↑ pular · ↓ defender · J soco · K chute (ou A/D/W/S/Z/X)</small>
      </div>
    </div>
  );
}
