import { useEffect, useRef, useState } from 'react';
import { mascotBus } from './mascotBus.js';
import { quiet } from './speech.js';
import { shatter } from './shatter.js';

// Spritesheet do mascote (690x1558). Cada frame é um recorte {x, y, w, h} em pixels da sheet.
const SHEET = { src: `${import.meta.env.BASE_URL}sprites/mascot.webp`, w: 690, h: 1558 };
const S = 2; // escala de exibição
const IDLE = { x: 37, y: 255, w: 40, h: 44 };
const JUMP = [ // bola rolando: no ar, carregando e na investida
  { x: 37, y: 621, w: 40, h: 40 },
  { x: 110, y: 621, w: 40, h: 40 },
  { x: 182, y: 621, w: 40, h: 40 },
  { x: 252, y: 621, w: 40, h: 40 },
];
const JUMP_VY = 970, HOP_VY = 560; // velocidade do pulo segurando Espaço (~315px) e ao soltar cedo (~105px)
const DASH_SPEED = 1100, DASH_MIN_CHARGE = 0.25, DASH_MAX_TIME = 1.2; // px/s, s, s
const LOOK_UP = { x: 418, y: 255, w: 40, h: 44 }; // "Looking Up"
const RUN = [ // ciclo de corrida ("Basic Motion"), 6 frames virados para a direita
  { x: 30, y: 343, w: 56, h: 48 },
  { x: 103, y: 343, w: 56, h: 48 },
  { x: 167, y: 343, w: 56, h: 48 },
  { x: 240, y: 343, w: 56, h: 48 },
  { x: 310, y: 343, w: 56, h: 48 },
  { x: 384, y: 343, w: 56, h: 48 },
];
const HURT = { x: 36, y: 806, w: 48, h: 36 }; // "Hurt": braços para cima, de costas para o golpe
const HURT_VY = 620, HURT_VX = 170; // salto do tombo (~130px) e deslize para trás, px/s
const DEAD = { x: 285, y: 796, w: 36, h: 44 }; // "Death": braços para cima
const DEAD_VY = 760, DEAD_TIME = 2.8, INV_TIME = 3000, START_RINGS = 10, NO_PICK = 500; // salto da morte, s até renascer, ms de imunidade, argolas iniciais, ms sem poder pegar argolas após o dano
const W = 40 * S, H = 44 * S;
// Tails (mascote dos outros): sheet 556x32 recortada da ripagem; só o corpo do idle/olhar ganhou o rabo encaixado
const TAILS_SHEET = { src: `${import.meta.env.BASE_URL}sprites/tails.webp`, w: 556, h: 32 };
// `pad`: linhas transparentes na base de cada frame do Sonic; o frame desce esse tanto para o pé encostar no chão
const padded = (fs, ps) => fs.map((f, i) => ({ ...f, pad: ps[i] }));
const SKIN_SONIC = {
  sheet: SHEET,
  IDLE: { ...IDLE, pad: 2 }, LOOK_UP: { ...LOOK_UP, pad: 2 }, HURT: { ...HURT, pad: 3 }, DEAD,
  RUN: padded(RUN, [3, 5, 3, 3, 5, 3]), JUMP: padded(JUMP, [5, 6, 5, 5]),
};
const SKIN_TAILS = {
  sheet: TAILS_SHEET,
  IDLE: { x: 0, y: 0, w: 31, h: 31 },
  LOOK_UP: { x: 33, y: 0, w: 33, h: 31 },
  RUN: [[68, 44], [114, 41], [157, 41], [200, 34], [236, 44], [282, 40], [324, 41], [367, 34]].map(([x, w]) => ({ x, y: 0, w, h: 32 })),
  JUMP: [{ x: 403, w: 26 }, { x: 431, w: 28 }, { x: 461, w: 28 }, { x: 431, w: 28 }].map((f) => ({ ...f, y: 0, h: 28 })),
  HURT: { x: 491, y: 0, w: 32, h: 31 },
  DEAD: { x: 525, y: 0, w: 29, h: 32 },
};
const FLOOR_GAP = 11; // distância dos pés até a base do palco
const FEET_UP = 10; // o ponto de colisão fica 10px acima da base do sprite (o desenho afunda 10px na linha)
// rings que voam quando um mascote pisa na cabeça de outro (sprite "rings": anel girando, 16x16)
const RING_SHEET = { src: `${import.meta.env.BASE_URL}sprites/rings.webp`, w: 193, h: 47 };
const RING_FRAMES = [12, 36, 56, 76].map((x) => ({ x, y: 24 })); // 16x16 cada; o 3º é o anel de lado
const RING_SIZE = 16 * S, RING_COUNT = 14, RING_GRAVITY = 1500;
const HEAD = 64, STOMP_HALF = 36, STOMP_BOUNCE = 700, HIT_BLINK = 1500; // altura da cabeça acima dos pés, folga lateral, quique, ms piscando
const SEND_EVERY = 66, HEARTBEAT = 1000, GHOST_TTL = 5000; // ms: ~15 envios/s, sinal de vida, sumiço sem notícias

// Plataformas = o balão (.msg-main) de cada mensagem visível, nas coordenadas do palco.
function textPlatforms(stage, floor) {
  // uma plataforma por balão de mensagem (.msg-main): o mascote pisa em cima e bate na lateral dele
  const sr = stage.getBoundingClientRect(), out = [];
  stage.querySelectorAll('.msg').forEach((m) => {
    const mb = m.getBoundingClientRect();
    if (!mb.height || mb.bottom < sr.top || mb.top > sr.bottom) return;
    const bub = m.querySelector('.msg-main');
    const b = bub?.getBoundingClientRect();
    if (!b || !b.width || !b.height) return;
    const top = b.top - sr.top;
    if (top >= 0 && top <= floor) out.push({ el: m, off: top - (mb.top - sr.top), top, bot: b.bottom - sr.top, l: b.left - sr.left, r: b.right - sr.left });
  });
  return out;
}

// Rings: saem em todas as direções, quicam no chão (base do palco) e nas paredes e somem depois de ~6s (piscando no fim).
// As rings do próprio mascote ("mine") podem ser recolhidas de volta. Um laço só para todas.
const rings = new Set();
const ringById = new Map(); // `${dono}:${n}:${i}` -> anel, para apagar o que o outro recolheu
const dropRing = (g) => { g.el.remove(); rings.delete(g); ringById.delete(g.key); };
export const clearRings = () => { for (const g of [...rings]) dropRing(g); };
let ringRaf = 0, ringLast = 0;
let ringCollector = null; // { px, py, ok, take } do seu mascote, ou null
const RING_LIFE = 6, RING_BLINK = 4.5, RING_PICKUP_DELAY = 0.5, RING_PICKUP_R = 34;
function ringTick(now) {
  const dt = Math.min(0.05, (now - ringLast) / 1000); ringLast = now;
  for (const g of rings) {
    g.age += dt; g.life += dt; g.vy += RING_GRAVITY * dt; g.x += g.vx * dt; g.y += g.vy * dt;
    const w = g.stage.clientWidth, floorY = g.stage.clientHeight - FLOOR_GAP + FEET_UP - RING_SIZE;
    if (g.y > floorY) { g.y = floorY; g.vy = -g.vy * 0.62; g.vx *= 0.88; if (Math.abs(g.vy) < 90) g.vy = 0; }
    if (g.x < 0) { g.x = 0; g.vx = Math.abs(g.vx) * 0.7; } else if (g.x > w - RING_SIZE) { g.x = w - RING_SIZE; g.vx = -Math.abs(g.vx) * 0.7; }
    const c = ringCollector;
    if (c?.ok && g.life > RING_PICKUP_DELAY && Math.hypot(g.x + RING_SIZE / 2 - c.px, g.y + RING_SIZE / 2 - c.py) < RING_PICKUP_R) { c.take(g); dropRing(g); continue; }
    if (!g.el.isConnected || g.life > RING_LIFE) { dropRing(g); continue; }
    const f = RING_FRAMES[Math.floor(g.age * 14) % RING_FRAMES.length];
    g.el.style.backgroundPosition = `-${f.x * S}px -${f.y * S}px`;
    g.el.style.transform = `translate(${g.x}px, ${g.y}px)`;
    g.el.style.opacity = g.life > RING_BLINK && Math.floor(g.life * 14) % 2 ? '.25' : '';
  }
  ringRaf = rings.size ? requestAnimationFrame(ringTick) : 0;
}
// Todos os clientes geram as mesmas rings a partir do mesmo (n, count, posição, semente): só isso vai pelo WebSocket.
const prng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function scatterRings(stage, owner, n, count, cx, cy, seed, mine) {
  const rand = prng(seed), rnd = (a, z) => a + rand() * (z - a);
  for (let i = 0; i < count; i++) {
    const el = document.createElement('div');
    el.style.cssText = `position:absolute;left:0;top:0;width:${RING_SIZE}px;height:${RING_SIZE}px;pointer-events:none;z-index:3;image-rendering:pixelated;background:url(${RING_SHEET.src}) no-repeat;background-size:${RING_SHEET.w * S}px ${RING_SHEET.h * S}px;`;
    const a = (i / count) * Math.PI * 2 + rnd(-0.2, 0.2), v = rnd(280, 600), key = `${owner}:${n}:${i}`;
    const g = { el, stage, key, owner, n, i, mine, life: 0, x: cx - RING_SIZE / 2, y: cy - RING_SIZE / 2, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 250, age: rnd(0, 0.3) };
    ringById.get(key) && dropRing(ringById.get(key));
    rings.add(g); ringById.set(key, g);
    stage.appendChild(el);
  }
  if (!ringRaf) { ringLast = performance.now(); ringRaf = requestAnimationFrame(ringTick); }
}

// ---- TV (monitor do Sonic 1): cai no palco de tempos em tempos; pular em cima dela a destrói ----
const OBJ = { src: `${import.meta.env.BASE_URL}sprites/objects.png`, w: 712, h: 1014 };
const TV_FRAME = { x: 25, y: 487, w: 30, h: 30 };
const TV_SCREENS = [24, 48, 72, 48, 24, 72, 96, 96].map((x) => ({ x, y: 540 })); // chuvisco e, no fim, o ícone da argola (16x16)
const EXPLOSION = [{ x: 26, y: 706, w: 19, h: 16 }, { x: 59, y: 719, w: 28, h: 30 }, { x: 96, y: 718, w: 32, h: 32 }, { x: 96, y: 678, w: 32, h: 32 }, { x: 137, y: 695, w: 38, h: 38 }, { x: 185, y: 695, w: 38, h: 38 }];
const TV_W = TV_FRAME.w * S, TV_H = TV_FRAME.h * S, TV_GAP = [20000, 45000]; // intervalo entre uma TV e a próxima (ms)
let tv = null, tvNext = 0;
const objBg = (f, extra = '') => `background:url(${OBJ.src}) no-repeat;background-size:${OBJ.w * S}px ${OBJ.h * S}px;background-position:-${f.x * S}px -${f.y * S}px;image-rendering:pixelated;${extra}`;
const tvDelay = (lo, hi) => performance.now() + lo + Math.random() * (hi - lo);
function tvMake(stage, id, fx) {
  if (tv) { if (tv.id <= id) return; tv.el.remove(); } // duas ao mesmo tempo: fica a de menor id em todas as telas
  const el = document.createElement('div');
  el.style.cssText = `position:absolute;left:0;top:0;width:${TV_W}px;height:${TV_H}px;pointer-events:none;z-index:0;${objBg(TV_FRAME)}`;
  const screen = document.createElement('div');
  screen.style.cssText = `position:absolute;left:${7 * S}px;top:${6 * S}px;width:${16 * S}px;height:${16 * S}px;`;
  el.appendChild(screen);
  stage.insertBefore(el, stage.firstChild);
  tv = { id, fx, el, screen, stage, y: -TV_H * 1.5, vy: 0, landed: false };
}
function explodeAt(stage, cx, cy) {
  const el = document.createElement('div');
  el.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;z-index:3;';
  stage.appendChild(el);
  let i = 0;
  const step = () => {
    const f = EXPLOSION[i++];
    if (!f || !el.isConnected) return el.remove();
    el.style.cssText = `position:absolute;left:0;top:0;pointer-events:none;z-index:3;width:${f.w * S}px;height:${f.h * S}px;transform:translate(${cx - (f.w * S) / 2}px,${cy - (f.h * S) / 2}px);${objBg(f)}`;
    setTimeout(step, 80);
  };
  step();
}
function tvRemove(explode) {
  if (!tv) return;
  if (explode) explodeAt(tv.stage, tv.x + TV_W / 2, tv.y + TV_H / 2);
  tv.el.remove(); tv = null; tvNext = tvDelay(...TV_GAP);
}
// cai, quica um pouco e fica no chão; devolve onde está (para a pisada) ou null
function tvUpdate(stage, dt, now, floor) {
  if (!tv) return null;
  if (!tv.el.isConnected || tv.stage !== stage) { tv = null; return null; }
  const restTop = floor - TV_H + FEET_UP;
  tv.vy += 1500 * dt; tv.y += tv.vy * dt;
  if (tv.y >= restTop) { tv.y = restTop; if (tv.vy > 200) tv.vy = -tv.vy * 0.3; else { tv.vy = 0; tv.landed = true; } }
  tv.x = tv.fx * Math.max(0, stage.clientWidth - TV_W);
  tv.el.style.transform = `translate(${tv.x}px, ${tv.y}px)`;
  const sc = TV_SCREENS[Math.floor(now / 110) % TV_SCREENS.length];
  tv.screen.style.cssText = `position:absolute;left:${7 * S}px;top:${6 * S}px;width:${16 * S}px;height:${16 * S}px;${objBg(sc, '')}`;
  return { cx: tv.x + TV_W / 2, topFy: restTop - FEET_UP, landed: tv.landed };
}

// ---- trovoada: de vez em quando um raio cai na base onde o mascote pisa e deixa uma fogueirinha no chão ----
const FIRE_W = 14, FIRE_H = 18, FIRE_SCALE = 3, FIRE_LIFE = 9000, FIRE_FADE = 2500, LIGHTNING_GAP = [25000, 60000]; // px, px, ×, ms, ms, ms
const FIRE_COLORS = ['#e4002b', '#ff6a00', '#ffc800', '#fff3b0'];
const fireFrames = (() => { // 3 quadros de chama em pixel art, gerados com a mesma semente em todas as telas
  const rand = prng(1991);
  return [0, 1, 2].map((f) => {
    const c = document.createElement('canvas'); c.width = FIRE_W; c.height = FIRE_H;
    const g = c.getContext('2d'), mid = (FIRE_W - 1) / 2;
    for (let r = 0; r < FIRE_H; r++) {
      const hw = 6.3 * Math.pow(1 - r / FIRE_H, 0.75) + Math.sin(r * 0.9 + f * 2.1) * 1.1 + (rand() - 0.5) * 0.8;
      for (let x = 0; x < FIRE_W; x++) {
        const dx = Math.abs(x - mid) + (Math.sin(r * 0.6 + f * 2.1) * 0.6);
        if (dx > hw) continue;
        const n = dx / Math.max(hw, 0.5);
        g.fillStyle = FIRE_COLORS[n < 0.3 && r < 11 ? 3 : n < 0.6 ? 2 : n < 0.85 ? 1 : 0];
        g.fillRect(x, FIRE_H - 1 - r, 1, 1);
      }
    }
    return c;
  });
})();
const lightningEls = new Set();
export const clearLightning = () => { lightningEls.forEach((el) => { el.remove(); el._stop?.(); }); lightningEls.clear(); };
function thunder(delay) { // trovão sintetizado: ruído grave que abafa devagar (sem arquivo de áudio)
  if (quiet.on) return;
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)(), sr = ac.sampleRate, dur = 5.5;
    const t0 = ac.currentTime + delay;
    // ruído marrom (grave e encorpado) com envelope de "ondas" de rumor: estalo, estrondo e ecos que vão morrendo
    const len = Math.floor(sr * dur), buf = ac.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch); let last = 0;
      const bumps = Array.from({ length: 5 }, (_, i) => ({ at: 0.35 + i * 0.55 + Math.random() * 0.4, w: 0.25 + Math.random() * 0.3, a: 0.7 * 0.7 ** i }));
      for (let i = 0; i < len; i++) {
        const t = i / sr; last = (last + 0.03 * (Math.random() * 2 - 1)) / 1.03;
        let env = Math.min(1, t / 0.04) * Math.exp(-t * 0.75); // ataque rápido + queda lenta
        for (const b of bumps) env += b.a * Math.exp(-(((t - b.at) / b.w) ** 2)) * Math.exp(-t * 0.5);
        d[i] = last * 6 * env;
      }
    }
    // reverb simples: ruído com decaimento exponencial
    const irLen = Math.floor(sr * 2.5), ir = ac.createBuffer(2, irLen, sr);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < irLen; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / irLen) ** 3; }
    const src = ac.createBufferSource(), lp = ac.createBiquadFilter(), gain = ac.createGain(), conv = ac.createConvolver(), wet = ac.createGain();
    src.buffer = buf; conv.buffer = ir; wet.gain.value = 0.35;
    lp.type = 'lowpass'; lp.frequency.setValueAtTime(1400, t0); lp.frequency.exponentialRampToValueAtTime(120, t0 + dur); // fica mais abafado com a distância
    gain.gain.value = 0.95;
    src.connect(lp); lp.connect(gain); gain.connect(ac.destination); lp.connect(conv); conv.connect(wet); wet.connect(ac.destination);
    // estalo seco no começo (rachadura do raio)
    const cl = Math.floor(sr * 0.25), cb = ac.createBuffer(1, cl, sr), cd = cb.getChannelData(0);
    for (let i = 0; i < cl; i++) cd[i] = (Math.random() * 2 - 1) * Math.exp(-i / sr * 28);
    const crack = ac.createBufferSource(), bp = ac.createBiquadFilter(), cg = ac.createGain();
    crack.buffer = cb; bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.6; cg.gain.value = 0.5;
    crack.connect(bp); bp.connect(cg); cg.connect(ac.destination); cg.connect(conv);
    crack.start(t0); src.start(t0); src.onended = () => ac.close();
  } catch {}
}
function strikeAt(stage, fx, seed) {
  const rand = prng(seed), w = stage.clientWidth, bottom = stage.clientHeight - FLOOR_GAP + FEET_UP, x = fx * w;
  // raio: sai de cima, meio de lado, em zigue-zague até o ponto de impacto
  let px = Math.min(w, Math.max(0, x + (rand() - 0.5) * w * 0.5)), py = 0;
  const pts = [[px, py]], steps = 9;
  for (let i = 1; i <= steps; i++) { px += (x - px) / (steps - i + 1) + (i === steps ? 0 : (rand() - 0.5) * 60); py = (bottom * i) / steps; pts.push([i === steps ? x : px, py]); }
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', w); svg.setAttribute('height', stage.clientHeight);
  svg.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;z-index:4;filter:drop-shadow(0 0 6px #7fc4ff) drop-shadow(0 0 14px #3a8cff);';
  for (const [wd, col] of [[7, '#7fb8ff'], [3, '#ffffff']]) {
    const pl = document.createElementNS(ns, 'polyline');
    pl.setAttribute('points', pts.map((q) => q.join(',')).join(' ')); pl.setAttribute('fill', 'none');
    pl.setAttribute('stroke', col); pl.setAttribute('stroke-width', wd); pl.setAttribute('stroke-linejoin', 'miter');
    svg.appendChild(pl);
  }
  const flash = document.createElement('div');
  flash.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:4;background:#cfe2ff;opacity:0;';
  stage.append(flash, svg);
  flash.animate([{ opacity: 0 }, { opacity: 0.6 }, { opacity: 0.1 }, { opacity: 0.45 }, { opacity: 0 }], { duration: 520 });
  svg.animate([{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], { duration: 420 });
  setTimeout(() => { flash.remove(); svg.remove(); }, 560);
  // fogo no chão onde o raio caiu
  const wrap = document.createElement('div'), cv = document.createElement('canvas');
  cv.width = FIRE_W; cv.height = FIRE_H;
  const fw = FIRE_W * FIRE_SCALE, fh = FIRE_H * FIRE_SCALE;
  cv.style.cssText = `width:${fw}px;height:${fh}px;image-rendering:pixelated;display:block;`;
  wrap.style.cssText = `position:absolute;left:0;top:0;pointer-events:none;z-index:0;transform-origin:50% 100%;transform:translate(${x - fw / 2}px,${bottom - fh}px);`;
  wrap.appendChild(cv); stage.appendChild(wrap);
  const g = cv.getContext('2d'), born = performance.now();
  const iv = setInterval(() => {
    const age = performance.now() - born;
    if (age > FIRE_LIFE || !wrap.isConnected) return stop();
    g.clearRect(0, 0, FIRE_W, FIRE_H);
    g.drawImage(fireFrames[Math.floor(age / 110) % 3], 0, 0);
    const k = age > FIRE_LIFE - FIRE_FADE ? (FIRE_LIFE - age) / FIRE_FADE : 1; // apaga encolhendo
    wrap.style.transform = `translate(${x - fw / 2}px,${bottom - fh}px) scale(${0.4 + 0.6 * k})`;
    wrap.style.opacity = String(Math.min(1, 0.3 + k));
  }, 110);
  function stop() { clearInterval(iv); wrap.remove(); lightningEls.delete(wrap); }
  wrap._stop = stop; lightningEls.add(wrap);
  thunder(0.25 + rand() * 0.4);
}
let lightningNext = 0;

// ---- bolinha (estilo quebra-tijolos): de vez em quando aparece uma e fica quicando para sempre no chão, nas paredes,
// no teto e nos balões das mensagens. Velocidade constante, sem gravidade. ----
const BALL = 12, BALL_SPEED = 330, BALL_MAX = 8, BALL_GAP = LIGHTNING_GAP; // px, px/s, quantas no máximo, ms entre uma e outra
const balls = [];
export const clearBalls = () => { balls.splice(0).forEach((b) => b.el.remove()); };
function ballMake(stage, fx, a) {
  if (balls.length >= BALL_MAX) balls.shift().el.remove(); // a mais antiga dá lugar à nova
  const el = document.createElement('div');
  el.style.cssText = `position:absolute;left:0;top:0;width:${BALL}px;height:${BALL}px;border-radius:50%;pointer-events:none;z-index:3;`
    + 'background:radial-gradient(circle at 35% 30%,#fff 0 22%,#cfe3ff 23% 45%,#6f8fb8 70%,#3c5274 100%);box-shadow:0 0 6px #9cd0ff;';
  stage.appendChild(el);
  balls.push({ el, stage, x: fx * Math.max(0, stage.clientWidth - BALL), y: 4, vx: Math.cos(a) * BALL_SPEED, vy: Math.sin(a) * BALL_SPEED });
}
// mantém a velocidade constante e nunca deixa ficar quase reta (senão fica indo e voltando na mesma linha)
const BALL_MIN = Math.sin(Math.PI / 9); // ~20°
function ballNormalize(b) {
  const v = Math.hypot(b.vx, b.vy) || 1;
  let ux = b.vx / v, uy = b.vy / v;
  if (Math.abs(ux) < BALL_MIN) { ux = Math.sign(ux || 1) * BALL_MIN; uy = Math.sign(uy || 1) * Math.sqrt(1 - BALL_MIN ** 2); }
  else if (Math.abs(uy) < BALL_MIN) { uy = Math.sign(uy || 1) * BALL_MIN; ux = Math.sign(ux || 1) * Math.sqrt(1 - BALL_MIN ** 2); }
  b.vx = ux * BALL_SPEED; b.vy = uy * BALL_SPEED;
}
// rects = balões das mensagens (parados): anda em passos curtos (não atravessa nada) e rebate no eixo em que bateu.
// dyn = coisas que se mexem (TV, mascotes): se encostou, empurra a bola para o lado mais próximo e ela sai dali.
function ballsUpdate(stage, dt, rects, dyn) {
  const w = stage.clientWidth, bottom = stage.clientHeight - FLOOR_GAP + FEET_UP;
  const hits = (b, r) => b.x < r.r && b.x + BALL > r.l && b.y < r.bot && b.y + BALL > r.top;
  for (let i = balls.length - 1; i >= 0; i--) {
    const b = balls[i];
    if (!b.el.isConnected || b.stage !== stage) { b.el.remove(); balls.splice(i, 1); continue; }
    const inside = rects.filter((r) => hits(b, r)); // já estava dentro (a mensagem apareceu/rolou por cima): deixa sair
    const solid = rects.filter((r) => !inside.includes(r));
    const steps = Math.max(1, Math.ceil((BALL_SPEED * dt) / 4));
    for (let k = 0; k < steps; k++) {
      b.x += (b.vx * dt) / steps;
      if (b.x < 0) { b.x = 0; b.vx = Math.abs(b.vx); } else if (b.x > w - BALL) { b.x = w - BALL; b.vx = -Math.abs(b.vx); }
      else if (solid.some((r) => hits(b, r))) { b.x -= (b.vx * dt) / steps; b.vx = -b.vx; }
      b.y += (b.vy * dt) / steps;
      if (b.y < 0) { b.y = 0; b.vy = Math.abs(b.vy); } else if (b.y > bottom - BALL) { b.y = bottom - BALL; b.vy = -Math.abs(b.vy); }
      else if (solid.some((r) => hits(b, r))) { b.y -= (b.vy * dt) / steps; b.vy = -b.vy; }
    }
    for (const r of dyn) {
      if (!hits(b, r)) continue;
      const push = [[r.l - BALL - b.x, 0], [r.r - b.x, 0], [0, r.top - BALL - b.y], [0, r.bot - b.y]]
        .sort((p, q) => Math.abs(p[0] + p[1]) - Math.abs(q[0] + q[1]))[0];
      b.x += push[0]; b.y += push[1];
      if (push[0]) b.vx = Math.sign(push[0]) * Math.abs(b.vx); else b.vy = Math.sign(push[1]) * Math.abs(b.vy);
    }
    b.x = Math.min(Math.max(0, b.x), Math.max(0, w - BALL)); b.y = Math.min(Math.max(0, b.y), bottom - BALL);
  }
  // bola com bola: choque elástico (massas iguais trocam a velocidade na linha entre os centros)
  for (let i = 0; i < balls.length; i++) {
    for (let j = i + 1; j < balls.length; j++) {
      const p = balls[i], q = balls[j], dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy);
      if (!d || d >= BALL) continue;
      const nx = dx / d, ny = dy / d, sep = (BALL - d) / 2;
      p.x -= nx * sep; p.y -= ny * sep; q.x += nx * sep; q.y += ny * sep;
      const k = (p.vx - q.vx) * nx + (p.vy - q.vy) * ny;
      if (k > 0) { p.vx -= k * nx; p.vy -= k * ny; q.vx += k * nx; q.vy += k * ny; ballNormalize(p); ballNormalize(q); }
    }
  }
  for (const b of balls) b.el.style.transform = `translate(${b.x}px, ${b.y}px)`;
}
let ballNext = 0;

const typing = (el) => !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

const frameStyle = (f, sheet = SHEET) => ({
  position: 'absolute', left: 0, bottom: -(f.pad ?? 0) * S, width: f.w * S, height: f.h * S, display: 'none',
  backgroundImage: `url(${sheet.src})`, backgroundRepeat: 'no-repeat',
  backgroundSize: `${sheet.w * S}px ${sheet.h * S}px`, backgroundPosition: `-${f.x * S}px -${f.y * S}px`,
  left: (W - f.w * S) / 2,
});

// ---- o desenho do mascote, usado pelo seu e pelos dos outros ----
// modo: x morto · h levando dano · i parado · r correndo · a no ar · c carregando o spin dash · d investida · u olhando para cima
const useSpriteRefs = () => ({ wrap: useRef(null), stand: useRef(null), look: useRef(null), hurt: useRef(null), dead: useRef(null), runs: useRef([]), jumps: useRef([]) });

function Sprite({ r, tag, skin = SKIN_SONIC }) {
  const { sheet, IDLE, LOOK_UP, RUN, JUMP, HURT, DEAD } = skin;
  r.skin = skin;
  return (
    <div className={`sonic${tag ? ' ghost' : ''}`} ref={r.wrap} aria-hidden="true">
      <div style={{ position: 'relative', width: W, height: H }}>
        <div ref={r.stand} style={{ ...frameStyle(IDLE, sheet), display: 'block' }} />
        <div ref={r.look} style={frameStyle(LOOK_UP, sheet)} />
        <div ref={r.dead} style={{ ...frameStyle(DEAD, sheet), bottom: (H - DEAD.h * S) / 2 - (DEAD.pad ?? 0) * S }} />
        <div ref={r.hurt} style={{ ...frameStyle(HURT, sheet), bottom: (H - HURT.h * S) / 2 - (HURT.pad ?? 0) * S }} />
        {RUN.map((f, i) => <div key={`r${i}`} ref={(n) => { r.runs.current[i] = n; }} style={frameStyle(f, sheet)} />)}
        {JUMP.map((f, i) => <div key={i} ref={(n) => { r.jumps.current[i] = n; }} style={{ ...frameStyle(f, sheet), bottom: (H - f.h * S) / 2 - (f.pad ?? 0) * S }} />)}
      </div>
      {tag && <span className="sonic-tag">{tag}</span>}
    </div>
  );
}

// run/spin = relógios dos ciclos de animação (já multiplicados pela velocidade de cada um)
function paint(r, mode, dir, run, spin) {
  const vis = (n, on) => { if (n) n.style.display = on ? 'block' : 'none'; };
  r.wrap.current.firstChild.style.transform = `scaleX(${dir})`;
  vis(r.stand.current, mode === 'i');
  vis(r.look.current, mode === 'u');
  vis(r.hurt.current, mode === 'h');
  vis(r.dead.current, mode === 'x');
  const { RUN, JUMP } = r.skin ?? SKIN_SONIC, rc = Math.floor(run * 12) % RUN.length, jc = Math.floor(spin) % JUMP.length, ball = mode === 'a' || mode === 'c' || mode === 'd';
  r.runs.current.forEach((n, i) => vis(n, mode === 'r' && i === rc));
  r.jumps.current.forEach((n, i) => vis(n, ball && i === jc));
}

// Mascote de outra pessoa da conversa: segue o estado recebido pelo WebSocket, suavizado.
const skinOf = (k) => (k === 't' ? SKIN_TAILS : SKIN_SONIC); // k vem no estado do mascote: 's' Sonic · 't' Tails
function Ghost({ stageRef, login, states, onGone }) {
  const r = useSpriteRefs();
  const [skin, setSkin] = useState(() => skinOf(states.current.get(login)?.k));
  useEffect(() => {
    let raf, last = performance.now(), x = null, fy = null, cur = skin;
    const tick = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const st = states.current.get(login), stage = stageRef.current;
      if (!st || now - st.at > GHOST_TTL) return onGone(login);
      const want = skinOf(st.k);
      if (want !== cur) { cur = want; setSkin(want); } // o personagem dele mudou (desempate de quem entrou junto)
      if (stage && r.wrap.current) {
        const maxX = Math.max(0, stage.clientWidth - W), floor = stage.clientHeight - FLOOR_GAP;
        let base = floor; // chão em que ele está: a linha (mesma mensagem, mesmo deslocamento) ou o fundo do palco
        if (st.a) {
          const m = document.getElementById(`msg-${st.a[0]}`);
          if (m) { const top = m.getBoundingClientRect().top - stage.getBoundingClientRect().top + st.a[1]; if (top >= 0 && top <= floor) base = top; }
        }
        const tx = st.x * maxX, ty = st.m === 'x' ? base - st.h : Math.min(floor, base - st.h);
        const k = 1 - Math.exp(-dt * 18);
        x = x === null ? tx : x + (tx - x) * k;
        fy = fy === null ? ty : fy + (ty - fy) * k;
        st.px = x + W / 2; // para a quebra e a pisada saberem onde ele está
        st.fy = fy;
        r.wrap.current.style.opacity = now < (st.blinkUntil ?? 0) ? (Math.floor(now / 70) % 2 ? '.25' : '.85') : '';
        r.wrap.current.style.transform = `translate(${x}px, ${fy - H + FEET_UP}px)`;
        const sec = now / 1000;
        paint(r, st.m, st.d, sec, sec * (st.m === 'd' ? 40 : st.m === 'a' ? 20 : 30));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [stageRef, login, states, onGone]);
  return <Sprite r={r} tag={login} skin={skin} />;
}

// Mestre: figura de túnica, barba e auréola que anda devagar de um lado a outro do chão. Também só depende do relógio (todos veem no mesmo lugar).
const MASTER_W = 28, MASTER_H = 44, MASTER_SPEED = 28;
function Master({ stageRef }) {
  const el = useRef(null);
  useEffect(() => {
    let raf;
    const tick = () => {
      const stage = stageRef.current, node = el.current;
      if (stage && node) {
        const range = Math.max(1, stage.clientWidth - MASTER_W), cycle = range / MASTER_SPEED, t = ((Date.now() / 1000) + cycle * 0.5) % (2 * cycle);
        const right = t < cycle, x = (right ? t : 2 * cycle - t) * MASTER_SPEED;
        const bob = Math.abs(Math.sin(Date.now() / 1000 * Math.PI * 0.9)) * 2;
        node.style.transform = `translate(${x}px, ${stage.clientHeight - FLOOR_GAP + FEET_UP - MASTER_H - bob}px) scaleX(${right ? 1 : -1})`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [stageRef]);
  return (
    <svg className="master" ref={el} width={MASTER_W} height={MASTER_H} viewBox="0 0 28 44" aria-hidden="true">
      <ellipse cx="14" cy="4" rx="7" ry="2.2" fill="none" stroke="#ffd84a" strokeWidth="1.6" />
      <path d="M6 12 Q6 5 14 5 Q22 5 22 12 L22 22 L18 20 L10 20 L6 22 Z" fill="#5a3a22" />
      <ellipse cx="14" cy="13" rx="5" ry="6" fill="#e8b890" />
      <path d="M9 14 Q14 24 19 14 Q19 20 14 22 Q9 20 9 14 Z" fill="#5a3a22" />
      <circle cx="12" cy="12" r=".8" fill="#222" /><circle cx="16" cy="12" r=".8" fill="#222" />
      <path d="M9 20 L19 20 L24 42 L4 42 Z" fill="#f4f1ea" />
      <path d="M12 20 L14 42 L16 20 Z" fill="#c9302c" opacity=".85" />
      <path d="M9 22 L4 32" stroke="#e8b890" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M4 42 L24 42" stroke="#8b6b43" strokeWidth="2" />
    </svg>
  );
}

// `conv`: { friend } ou { server } (para quem o estado é enviado) e `channel`.
export default function Sonic({ stageRef, me: login, conv, channel, onLookUp, onSmash, noTv, noLightning, noBall, noTypeJump }) {
  const me = useSpriteRefs();
  const lookCb = useRef(onLookUp);
  lookCb.current = onLookUp;
  const flags = useRef({ noTv, noLightning, noBall, noTypeJump });
  flags.current = { noTv, noLightning, noBall, noTypeJump };
  useEffect(() => { if (noTv) tvRemove(false); }, [noTv]); // desligou a TV: some a que estava no palco
  useEffect(() => { if (noLightning) clearLightning(); }, [noLightning]);
  useEffect(() => { if (noBall) clearBalls(); }, [noBall]);
  useEffect(() => clearBalls, []); // Sonic desligado: as bolinhas somem junto
  const smashCb = useRef(onSmash);
  smashCb.current = onSmash;
  const loginRef = useRef(login);
  loginRef.current = login;
  const mePos = useRef({ px: 0, fy: 0, blinkUntil: 0, hurt: false, invUntil: 0, dead: false }); // onde o seu está (para as rings quando é você que leva a pisada)
  // raio: desenha e, se cair em cima do seu mascote (e ele não estiver imune/morto), ele leva dano como numa pisada
  const doStrike = (stage, fx, z) => {
    strikeAt(stage, fx, z);
    const m = mePos.current, now = performance.now();
    if (!m.dead && now >= m.invUntil && Math.abs(m.px - fx * stage.clientWidth) < W / 2) { m.blinkUntil = now + HIT_BLINK; m.hurt = true; }
  };
  const target = useRef({ conv, channel });
  target.current = { conv, channel };
  const convKey = `${conv.friend ? `f:${conv.friend}` : `s:${conv.server}`}|${channel}`;

  // mascotes dos outros: estado em Map (chega ~15x/s, fora do React); a lista de quem aparece é estado
  const states = useRef(new Map());
  const [ghosts, setGhosts] = useState([]);
  const [ringCount, setRingCount] = useState(START_RINGS);
  const dropGhost = useRef((login) => { states.current.delete(login); setGhosts((g) => g.filter((l) => l !== login)); });
  // Quem é o Sonic e quem é o Tails: o primeiro a entrar é o Sonic; quem entra depois vira o Tails; se só há Tails na
  // conversa, quem entra vira o Sonic. Ao entrar, espera ver quem já está (os estados chegam em até ~1 s) para escolher.
  // Dois que entram juntos escolhem Sonic; o de maior login passa a Tails (desempate igual nas duas telas).
  const skinCtl = useRef({ skin: null, joinAt: 0 });
  const [mySkin, setMySkin] = useState(null);
  const pickSkin = (now) => {
    const c = skinCtl.current, others = [...states.current.values()];
    if (!c.skin && (others.length || now - c.joinAt > 1300)) {
      c.skin = others.some((o) => (o.k ?? 's') === 's') ? 't' : 's';
      setMySkin(c.skin);
    } else if (c.skin === 's') {
      for (const [who, o] of states.current) if ((o.k ?? 's') === 's' && who < loginRef.current) { c.skin = 't'; setMySkin('t'); break; }
    }
    return c.skin;
  };

  useEffect(() => {
    skinCtl.current = { skin: null, joinAt: performance.now() }; setMySkin(null);
    states.current.clear();
    setGhosts([]);
    clearRings();
    clearLightning(); lightningNext = tvDelay(15000, 30000);
    clearBalls(); ballNext = tvDelay(20000, 40000);
    tvRemove(false); tvNext = tvDelay(8000, 20000); // a primeira TV cai alguns segundos depois de entrar
    const t = target.current; // ao sair da conversa/canal avisa que o mascote some
    return () => { mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, s: null }); };
  }, [convKey]);

  useEffect(() => mascotBus.on((ev) => {
    const t = target.current;
    if (ev.channel !== t.channel || (t.conv.friend ? ev.with !== t.conv.friend : ev.server !== t.conv.server)) return;
    if (ev.lt) { const stage = stageRef.current; if (stage && !flags.current.noLightning) doStrike(stage, ev.lt.x, ev.lt.z); return; } // raio vindo de outro cliente
    if (ev.ab) { const stage = stageRef.current; if (stage && !flags.current.noBall) ballMake(stage, ev.ab.x, ev.ab.a); return; } // bolinha vinda de outro cliente
    if (ev.tv) { const stage = stageRef.current; if (stage && !flags.current.noTv) tvMake(stage, ev.tv.i, ev.tv.x); return; } // outro mascote soltou uma TV
    if (ev.tvd) { if (tv && tv.id === ev.tvd) tvRemove(true); return; } // alguém a destruiu
    if (ev.rs) { // outro mascote perdeu as rings: gera as mesmas rings aqui (qualquer um pode recolher)
      const stage = stageRef.current, { n, c, x, y, z } = ev.rs;
      if (stage) scatterRings(stage, ev.from, n, c, x * stage.clientWidth, stage.clientHeight - FLOOR_GAP - y, z, false);
      return;
    }
    if (ev.rt) { // ele recolheu rings: somem aqui também
      ev.rt.forEach((v) => { const g = ringById.get(`${ev.ro || ev.from}:${Math.floor(v / 100)}:${v % 100}`); if (g) dropRing(g); });
      return;
    }
    if (ev.smash) { // o outro mascote quebrou uma mensagem: mostra a quebra (o aviso de apagada chega depois)
      const el = document.getElementById(`msg-${ev.smash}`), st = states.current.get(ev.from);
      if (el && shatter(el, st?.px, st?.d)) setTimeout(() => { if (el.isConnected) { el.style.visibility = ''; delete el.dataset.shattered; } }, 2500); // não apagou: volta
      return;
    }
    if (ev.hit) { // alguém pisou na cabeça de ev.hit: rings saem dele (de você ou do mascote dele na sua tela)
      const stage = stageRef.current, now = performance.now();
      if (ev.hit === loginRef.current) {
        if (mePos.current.dead || now < mePos.current.invUntil) return; // imune (piscando) ou já morto
        mePos.current.blinkUntil = now + HIT_BLINK;
        mePos.current.hurt = true; // o laço do mascote começa a animação de dano
      } else {
        const st = states.current.get(ev.hit);
        if (st) { st.blinkUntil = now + HIT_BLINK; st.hitUntil = now + HIT_BLINK; } // as rings dele chegam do próprio mascote (ev.rs)
      }
      return;
    }
    if (ev.s === null) return dropGhost.current(ev.from);
    if (!ev.s) return;
    const had = states.current.get(ev.from);
    if (had) Object.assign(had, ev.s, { at: performance.now() });
    else states.current.set(ev.from, { ...ev.s, at: performance.now() });
    if (!had) {
      setGhosts((g) => (g.includes(ev.from) ? g : [...g, ev.from]));
      // alguém novo (ou que voltou à conversa): reenvia a TV que já está no palco, senão ele não a vê
      if (tv && tv.stage === stageRef.current) { const c = target.current; mascotBus.send?.({ type: 'mascot', ...c.conv, channel: c.channel, tv: { i: tv.id, x: tv.fx } }); }
    }
  }), []);

  useEffect(() => {
    const s = { x: null, fy: null, ground: null, lastAnchor: null, vy: 0, dir: 1, left: false, right: false, up: false, crouch: false, charging: false, charge: 0, dash: false, dashT: 0, air: false, t: 0, rt: 0, rings: START_RINGS, ringSeq: 0, noPick: 0, shown: -1, takes: [], flush: 0, deadT: 0, hx: 0, last: performance.now(), sentAt: 0, sentKey: '' };
    const launch = () => {
      s.charging = false;
      if (s.charge >= DASH_MIN_CHARGE && !s.air) { s.dash = true; s.dashT = 0; }
    };
    const keys = (e, down) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((s.hurt || s.dead) && down) return; // levando dano ou morto: sem controle
      const inField = typing(e.target);
      if (inField && flags.current.noTypeJump && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.code === 'Space') && down) return; // opção: digitando, só as setas esquerda/direita movem o mascote
      // na caixa de mensagem as setas também movem o mascote; com texto o cursor continua andando junto (só vazia bloqueamos o padrão)
      const composer = e.target.tagName === 'TEXTAREA' && !e.target.closest('.editor');
      if (e.key === 'ArrowUp') {
        // olhar para cima: fora de campos, ou na caixa de mensagem vazia (como o Discord). Soltar sempre solta.
        const emptyComposer = e.target.tagName === 'TEXTAREA' && !e.target.value && !e.target.closest('.editor');
        if (!down) s.up = false;
        else if (!inField || emptyComposer) {
          e.preventDefault();
          if (!e.repeat && !s.air) { s.up = true; lookCb.current?.(); }
        }
        return;
      }
      if (e.key === 'ArrowDown') {
        // agachar; com Espaço segurado vira spin dash. Soltar baixo (ou espaço) lança a investida.
        if (!down) { s.crouch = false; if (s.charging) launch(); }
        else if (!inField || composer) { if (!inField) e.preventDefault(); s.crouch = true; }
        return;
      }
      if (e.code === 'Space') {
        if (!inField) e.preventDefault(); // digitando, o espaço continua escrevendo e o mascote pula junto
        if (!down) { // soltar o Espaço corta a subida: toque = pulo curto, segurar = pulo alto
          if (s.charging) launch(); else if (s.air && s.vy > HOP_VY) s.vy = HOP_VY;
          return;
        }
        if (e.repeat || s.air || s.charging) return; // em investida (no chão) dá para pular
        if (s.crouch && !inField) { s.charging = true; s.charge = 0; }
        else { s.smashed = false; s.vy = JUMP_VY; s.air = true; s.ground = null; s.t = 0; }
      } else if (inField && !composer) return;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (!inField || !e.target.value) e.preventDefault();
        if (e.key === 'ArrowLeft') s.left = down; else s.right = down;
      }
    };
    const kd = (e) => keys(e, true), ku = (e) => keys(e, false);
    const blur = () => { s.left = s.right = s.up = s.crouch = s.charging = false; };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    window.addEventListener('blur', blur);

    // manda o estado aos outros: ao mudar (no máximo ~15x/s) e como sinal de vida a cada segundo
    const sync = (now, state) => {
      const key = `${state.x}|${state.h}|${state.m}|${state.v}|${state.d}|${state.a?.[0]}|${state.a?.[1]}|${state.k}`;
      if (now - s.sentAt < SEND_EVERY || (key === s.sentKey && now - s.sentAt < HEARTBEAT)) return;
      s.sentAt = now; s.sentKey = key;
      const t = target.current;
      mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, s: state });
    };

    let raf;
    const tick = (now) => {
      const dt = Math.min(0.05, (now - s.last) / 1000); s.last = now;
      const stage = stageRef.current, el = me.wrap.current;
      if (stage && el) {
        const maxX = Math.max(0, stage.clientWidth - W);
        if (s.x === null) { // cada um nasce num ponto diferente (não um em cima do outro): em DM o menor login fica na ponta, o outro um pouco à frente
          const hash = [...login].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
          const slot = target.current.conv.friend ? (login < target.current.conv.friend ? 0 : 1) : hash % 6;
          s.x = Math.max(0, maxX - slot * W * 0.9);
        }
        if (mePos.current.hurt) { // acabou de levar a pisada
          mePos.current.hurt = false;
          s.charging = false; s.dash = false; s.charge = 0; s.up = false; s.air = true; s.ground = null; s.t = 0;
          if (s.rings > 0) { // perde todas as argolas (elas quicam pelo chão e dá para recolher) e é lançado para cima e para trás
            const n = ++s.ringSeq, z = Math.floor(Math.random() * 2 ** 30), cy = s.fy - HEAD / 2, t = target.current;
            scatterRings(stage, loginRef.current, n, s.rings, s.x + W / 2 , cy, z, true);
            mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, rs: { n, c: s.rings, x: Math.round(((s.x + W / 2) / stage.clientWidth) * 1e4) / 1e4, y: Math.round(stage.clientHeight - FLOOR_GAP - cy), z } });
            s.noPick = now + NO_PICK;
            s.rings = 0; s.hurt = true; s.vy = HURT_VY; s.hx = -s.dir * HURT_VX;
            mePos.current.invUntil = now + HIT_BLINK;
          } else { s.dead = true; s.hurt = false; s.deadT = 0; s.vy = DEAD_VY; mePos.current.blinkUntil = 0; }
        }
        if (s.dead) { // morto: sobe, cai pelo abismo sem tocar em nada e renasce depois, imune
          s.deadT += dt; s.fy -= s.vy * dt; s.vy -= 1500 * dt;
          if (s.deadT >= DEAD_TIME) {
            s.dead = false; s.air = false; s.vy = 0; s.ground = null; s.fy = null; s.rings = 0;
            mePos.current.invUntil = now + INV_TIME; mePos.current.blinkUntil = now + INV_TIME;
          }
        }
        ringCollector = { px: s.x + W / 2, py: (s.fy ?? 0) - HEAD / 2, ok: !s.dead && !s.hurt && now >= s.noPick, take: (g) => {
          s.rings++; s.takes.push([g.owner, g.n * 100 + g.i]);
          if (!s.flush) s.flush = setTimeout(() => { s.flush = 0; const t = target.current, by = {};
            s.takes.splice(0).forEach(([o, v]) => { (by[o] ||= []).push(v); }); // uma mensagem por dono das rings
            Object.entries(by).forEach(([ro, rt]) => mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, rt, ro }));
          }, 150);
        } };
        if (s.shown !== s.rings) { s.shown = s.rings; setRingCount(s.rings); }
        mePos.current.dead = s.dead;
        if (s.charging) { s.charge += dt; if (s.air) s.charging = false; }
        const move = s.hurt || s.charging || s.dash ? 0 : (s.right ? 1 : 0) - (s.left ? 1 : 0);
        if (move) s.dir = move;
        const x0 = s.x;
        if (s.dash) { s.dashT += dt; s.x = Math.min(maxX, Math.max(0, s.x + s.dir * DASH_SPEED * dt)); }
        else s.x = Math.min(maxX, Math.max(0, s.x + (s.hurt ? s.hx : move * (s.air ? 300 : 240)) * dt));
        // plataformas: só as linhas com texto do chat, em coordenadas do palco
        const floor = stage.clientHeight - FLOOR_GAP, cx = s.x + W / 2;
        const plats = textPlatforms(stage, floor);
        if (!tv && !flags.current.noTv && now >= tvNext && document.hasFocus() && [...states.current.keys()].every((l) => l > login)) { // só o menor login solta a TV: sem duplicatas
          const id = `${login}-${Date.now().toString(36)}`, fx = Math.round((0.5 + Math.random() * 0.5) * 1e3) / 1e3, t = target.current;
          tvMake(stage, id, fx);
          mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, tv: { i: id, x: fx } });
        }
        if (!flags.current.noLightning && now >= lightningNext && document.hasFocus() && [...states.current.keys()].every((l) => l > login)) { // só o menor login sorteia o raio (igual à TV)
          const fx = Math.round((0.05 + Math.random() * 0.9) * 1e3) / 1e3, z = Math.floor(Math.random() * 2 ** 30), t = target.current;
          lightningNext = tvDelay(...LIGHTNING_GAP);
          doStrike(stage, fx, z);
          mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, lt: { x: fx, z } });
        }
        if (!flags.current.noBall && now >= ballNext && document.hasFocus() && [...states.current.keys()].every((l) => l > login)) { // só o menor login solta a bolinha (igual ao raio)
          const fx = Math.round((0.05 + Math.random() * 0.9) * 1e3) / 1e3, a = Math.round((Math.floor(Math.random() * 4) * (Math.PI / 2) + (Math.PI / 180) * (25 + Math.random() * 40)) * 1e3) / 1e3, t = target.current; // direção aleatória, sempre na diagonal (25° a 65° em qualquer quadrante)
          ballNext = tvDelay(...BALL_GAP);
          ballMake(stage, fx, a);
          mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, ab: { x: fx, a } });
        }
        const dyn = []; // a bolinha também bate na TV, no seu mascote e nos dos outros (no corpo, sem a folga do sprite)
        if (tv && tv.stage === stage && Number.isFinite(tv.x)) dyn.push({ l: tv.x, r: tv.x + TV_W, top: tv.y, bot: tv.y + TV_H });
        if (!s.dead && s.fy !== null) dyn.push({ l: s.x + 14, r: s.x + W - 14, top: s.fy - HEAD, bot: s.fy });
        states.current.forEach((st) => { if (st.px !== undefined && st.fy !== undefined && st.m !== 'x') dyn.push({ l: st.px - W / 2 + 14, r: st.px + W / 2 - 14, top: st.fy - HEAD, bot: st.fy }); });
        ballsUpdate(stage, dt, plats, dyn);
        const tvg = tvUpdate(stage, dt, now, floor);
        if (s.fy === null) s.fy = floor;
        if (s.dead) { /* sem chão nem plataformas */ }
        else if (s.ground) { // em cima de uma linha: acompanha a rolagem; sai da borda ou da tela e cai
          // mesma linha de texto da mesma mensagem (mesmo deslocamento dentro dela), mesmo com a rolagem
          const g = s.ground, mt = g.el.isConnected ? g.el.getBoundingClientRect().top - stage.getBoundingClientRect().top : 0;
          const p = plats.find((q) => q.el === g.el && Math.abs(q.top - (mt + g.off)) < 3 && cx >= q.l && cx <= q.r);
          if (p) { s.fy = p.top; g.off = p.off; }
          else { s.ground = null; s.air = true; s.vy = 0; s.t = 0; }
        } else if (!s.air) s.fy = floor;
        if (s.air && !s.dead) {
          const prev = s.fy;
          s.fy -= s.vy * dt; s.vy -= 1500 * dt; s.t += dt;
          if (tvg?.landed && s.vy < 0 && Math.abs(cx - tvg.cx) < TV_W / 2 + 12 && prev <= tvg.topFy + 8 && s.fy >= tvg.topFy) { // pulou em cima da TV
            const id = tv.id, t = target.current;
            s.vy = STOMP_BOUNCE; // quica, como no jogo
            tvRemove(true);
            mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, tvd: id });
          }
          let land = null;
          if (s.vy < 0) plats.forEach((p) => { if (p.el !== s.smashEl && cx >= p.l && cx <= p.r && prev <= p.top + 0.5 && s.fy >= p.top && (!land || p.top < land.top)) land = p; });
          if (land && s.crouch && !s.smashed && land.el.id && smashCb.current?.(land.el)) { // caindo com a seta para baixo apertada: quebra a mensagem e continua caindo
            const t = target.current;
            mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, smash: land.el.id.slice(4) });
            shatter(land.el, cx, s.dir);
            s.smashed = true; s.smashEl = land.el; // uma mensagem por queda: só volta a quebrar depois de pousar
          } else if (land) { s.smashed = false; s.fy = land.top; s.ground = { el: land.el, off: land.off }; s.air = false; s.vy = 0; }
          else if (s.fy >= floor) { s.smashed = false; s.fy = floor; s.air = false; s.vy = 0; }
          else if (s.vy < 0) { // caindo: pisou na cabeça de outro mascote? (cruzou a linha da cabeça vindo de cima)
            states.current.forEach((st, who) => {
              if (s.vy >= 0 || st.px === undefined || st.fy === undefined || st.v || st.m === 'x' || now < (st.hitUntil ?? 0)) return;
              const head = st.fy - HEAD;
              if (Math.abs(cx - st.px) < STOMP_HALF && prev <= head + 6 && s.fy >= head && s.fy < st.fy - 16) {
                s.vy = STOMP_BOUNCE; // quica, como no jogo
                st.hitUntil = now + HIT_BLINK; st.blinkUntil = now + HIT_BLINK;
                const t = target.current;
                mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, hit: who });
              }
            });
          }
        }
        if (s.hurt && !s.air) { s.hurt = false; s.hx = 0; } // aterrissou: volta a ser controlável
        if (s.ground) s.lastAnchor = s.ground; else if (!s.air) s.lastAnchor = null;
        if (s.dash && tv && tvg?.landed && Math.abs(cx - tvg.cx) < TV_W / 2 + 16 && s.fy > tvg.topFy + 4) { // atropelou a TV rolando
          const id = tv.id, t = target.current;
          tvRemove(true);
          mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, tvd: id });
        }
        if (s.dash) { // girando em investida também causa dano: atropela o outro mascote (mesma altura do corpo)
          states.current.forEach((st, who) => {
            if (st.px === undefined || st.fy === undefined || st.v || st.m === 'x' || now < (st.hitUntil ?? 0)) return;
            if (Math.abs(cx - st.px) < STOMP_HALF + 12 && Math.abs(s.fy - st.fy) < 40) {
              st.hitUntil = now + HIT_BLINK; st.blinkUntil = now + HIT_BLINK;
              const t = target.current;
              mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, hit: who });
            }
          });
        }
        if (s.dash) { // investida (no chão ou pulando): bate na primeira linha de texto à frente, na altura do corpo
          const xl = Math.min(x0, s.x) + W / 2 - 16, xr = Math.max(x0, s.x) + W / 2 + 16;
          let hit = null;
          plats.forEach((p) => {
            if (p.top < s.fy - 4 && p.bot > s.fy - 44 && p.r >= xl && p.l <= xr && (!hit || (s.dir > 0 ? p.l < hit.l : p.r > hit.r))) hit = p;
          });
          if (hit) {
            s.dash = false;
            if (smashCb.current?.(hit.el)) { // deu para apagar: avisa os outros (antes do pedido de apagar) e quebra
              const t = target.current;
              mascotBus.send?.({ type: 'mascot', ...t.conv, channel: t.channel, smash: hit.el.id.slice(4) });
              shatter(hit.el, s.dir > 0 ? hit.l : hit.r, s.dir);
            }
          } else if (s.x <= 0 || s.x >= maxX || s.dashT > DASH_MAX_TIME) s.dash = false;
        }
        if (s.air || move || s.charging || s.dash) s.up = false;
        s.rt = move ? s.rt + dt : 0;
        const mode = s.dead ? 'x' : s.hurt ? 'h' : s.dash ? 'd' : s.charging ? 'c' : s.air ? 'a' : s.up ? 'u' : move ? 'r' : 'i';
        el.style.transform = `translate(${s.x}px, ${s.fy - H + FEET_UP}px)`;
        mePos.current.px = cx; mePos.current.fy = s.fy;
        el.style.opacity = now < mePos.current.blinkUntil ? (Math.floor(now / 70) % 2 ? '.25' : '.9') : '';
        // bola rolando: girando rápido ao carregar, mais ainda na investida
        paint(me, mode, s.dir, s.rt, s.dash ? s.dashT * 40 : s.air ? s.t * 20 : s.charge * 30);

        // estado para os outros: posição relativa à largura, chão (linha + deslocamento) e altura acima dele
        let h = 0;
        if (s.air) {
          const a = s.lastAnchor;
          const base = a?.el.isConnected ? a.el.getBoundingClientRect().top - stage.getBoundingClientRect().top + a.off : floor;
          h = Math.round(base - s.fy);
        }
        const a = s.lastAnchor?.el.isConnected && s.lastAnchor.el.id ? [s.lastAnchor.el.id.slice(4), Math.round(s.lastAnchor.off)] : null;
        const skin = pickSkin(now);
        el.style.visibility = skin ? '' : 'hidden'; // até escolher o personagem, não aparece (nem avisa os outros)
        if (skin) sync(now, { x: maxX ? Math.round((s.x / maxX) * 1000) / 1000 : 0, h, m: mode, v: now < mePos.current.invUntil ? 1 : 0, d: s.dir, a, k: skin });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { ringCollector = null; cancelAnimationFrame(raf); window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); window.removeEventListener('blur', blur); };
  }, [stageRef]);

  return (
    <>
      {ghosts.map((g) => <Ghost key={g} stageRef={stageRef} login={g} states={states} onGone={dropGhost.current} />)}
      <div className="ring-hud" aria-label={`${ringCount} argolas`}>
        <span className="ring-icon" style={{ backgroundImage: `url(${RING_SHEET.src})`, backgroundSize: `${RING_SHEET.w * 2}px ${RING_SHEET.h * 2}px`, backgroundPosition: `-${RING_FRAMES[0].x * 2}px -${RING_FRAMES[0].y * 2}px` }} />
        <b>{ringCount}</b>
      </div>
      <Master stageRef={stageRef} />
      <Sprite r={me} skin={mySkin === 't' ? SKIN_TAILS : SKIN_SONIC} />{/* por último: o seu fica na frente dos outros */}
    </>
  );
}
