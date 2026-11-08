import { useEffect, useRef } from 'react';

// Spritesheet do mascote (690x1558). Cada frame é um recorte {x, y, w, h} em pixels da sheet.
const SHEET = { src: `${import.meta.env.BASE_URL}sprites/mascot.webp`, w: 690, h: 1558 };
const S = 2; // escala de exibição
const IDLE = { x: 37, y: 255, w: 40, h: 44 };
const JUMP = [ // frames de giro, ciclados enquanto está no ar
  { x: 37, y: 621, w: 40, h: 40 },
  { x: 110, y: 621, w: 40, h: 40 },
  { x: 182, y: 621, w: 40, h: 40 },
  { x: 252, y: 621, w: 40, h: 40 },
];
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
const W = 40 * S, H = 44 * S;
const FLOOR_GAP = 11; // distância dos pés até a base do palco
const FEET_UP = 10; // o ponto de colisão fica 10px acima da base do sprite (o desenho afunda 10px na linha)

// Plataformas = cada linha de texto visível (nome do autor e corpo da mensagem), nas coordenadas do palco.
// Retângulos na mesma linha com lacuna pequena (negrito, links, emojis) são unidos para não ter buracos.
function textPlatforms(stage, floor) {
  const sr = stage.getBoundingClientRect(), out = [], range = document.createRange();
  stage.querySelectorAll('.msg').forEach((m) => {
    const mb = m.getBoundingClientRect();
    if (!mb.height || mb.bottom < sr.top || mb.top > sr.bottom) return;
    const lines = [];
    m.querySelectorAll('.author, .msg-body').forEach((root) => {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (!n.nodeValue.trim()) continue;
        range.selectNodeContents(n);
        for (const b of range.getClientRects()) if (b.width > 2) lines.push({ top: b.top - sr.top, bot: b.bottom - sr.top, l: b.left - sr.left, r: b.right - sr.left });
      }
    });
    lines.sort((a, b) => a.top - b.top || a.l - b.l);
    const merged = [];
    for (const ln of lines) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.top - ln.top) < 4 && ln.l - last.r < 24) { last.r = Math.max(last.r, ln.r); last.bot = Math.max(last.bot, ln.bot); }
      else merged.push({ ...ln });
    }
    for (const ln of merged) if (ln.top >= 0 && ln.top <= floor) out.push({ el: m, off: ln.top - (mb.top - sr.top), ...ln });
  });
  return out;
}

// Quebra a mensagem em cacos (triângulos com recorte irregular) que voam e somem. Os cacos são clones visuais:
// a mensagem de verdade é apagada pelo app.
function shatter(stage, msgEl, hitX, dir) {
  const sr = stage.getBoundingClientRect(), b = msgEl.getBoundingClientRect();
  const box = document.createElement('div');
  box.style.cssText = `position:absolute;left:${b.left - sr.left}px;top:${b.top - sr.top}px;width:${b.width}px;height:${b.height}px;pointer-events:none;z-index:3;`;
  const COLS = 7, ROWS = 2, rnd = (a, z) => a + Math.random() * (z - a);
  const pt = [];
  for (let j = 0; j <= ROWS; j++) {
    pt.push([]);
    for (let i = 0; i <= COLS; i++) pt[j].push({ x: (i / COLS) * 100 + (i && i < COLS ? rnd(-5, 5) : 0), y: (j / ROWS) * 100 + (j && j < ROWS ? rnd(-18, 18) : 0) });
  }
  const hit = hitX - (b.left - sr.left);
  const shard = (tri) => {
    const el = msgEl.cloneNode(true);
    el.removeAttribute('id'); el.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    el.classList.remove('selected', 'flash', 'head');
    el.style.cssText = `position:absolute;left:0;top:0;width:100%;height:100%;margin:0;box-sizing:border-box;visibility:visible;clip-path:polygon(${tri.map((q) => `${q.x}% ${q.y}%`).join(',')});`;
    const cx = tri.reduce((a, q) => a + q.x, 0) / 3, cy = tri.reduce((a, q) => a + q.y, 0) / 3;
    el.style.transformOrigin = `${cx}% ${cy}%`;
    const px = (cx / 100) * b.width, dx = dir * rnd(120, 360) + (px - hit) * 0.7, up = -rnd(60, 190), down = rnd(120, 260), rot = rnd(-200, 200);
    el.animate([
      { transform: 'none', opacity: 1 },
      { transform: `translate(${dx * 0.5}px, ${up}px) rotate(${rot * 0.5}deg)`, opacity: 1, offset: 0.35 },
      { transform: `translate(${dx}px, ${up + down}px) rotate(${rot}deg)`, opacity: 0 },
    ], { duration: rnd(650, 950), easing: 'ease-in', fill: 'forwards' });
    box.appendChild(el);
  };
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) {
    const a = pt[j][i], c = pt[j][i + 1], d = pt[j + 1][i + 1], e = pt[j + 1][i];
    shard([a, c, d]); shard([a, d, e]);
  }
  stage.appendChild(box);
  setTimeout(() => box.remove(), 1100);
}

const typing = (el) => !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

const frameStyle = (f) => ({
  position: 'absolute', left: 0, bottom: 0, width: f.w * S, height: f.h * S, display: 'none',
  backgroundImage: `url(${SHEET.src})`, backgroundRepeat: 'no-repeat',
  backgroundSize: `${SHEET.w * S}px ${SHEET.h * S}px`, backgroundPosition: `-${f.x * S}px -${f.y * S}px`,
  left: (W - f.w * S) / 2,
});

export default function Sonic({ stageRef, onLookUp, onSmash }) {
  const wrap = useRef(null);
  const stand = useRef(null);
  const look = useRef(null);
  const lookCb = useRef(onLookUp);
  lookCb.current = onLookUp;
  const smashCb = useRef(onSmash);
  smashCb.current = onSmash;
  const jumps = useRef([]);
  const runs = useRef([]);

  useEffect(() => {
    const s = { x: null, fy: null, ground: null, vy: 0, dir: 1, left: false, right: false, up: false, crouch: false, charging: false, charge: 0, dash: false, dashT: 0, air: false, t: 0, rt: 0, last: performance.now() };
    const launch = () => {
      s.charging = false;
      if (s.charge >= DASH_MIN_CHARGE && !s.air) { s.dash = true; s.dashT = 0; }
    };
    const keys = (e, down) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const inField = typing(e.target);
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
        else if (!inField) { e.preventDefault(); s.crouch = true; }
        return;
      }
      if (e.code === 'Space') {
        if (!inField) e.preventDefault(); // digitando, o espaço continua escrevendo e o mascote pula junto
        if (!down) { if (s.charging) launch(); return; }
        if (e.repeat || s.air || s.charging) return; // em investida (no chão) dá para pular
        if (s.crouch && !inField) { s.charging = true; s.charge = 0; }
        else { s.vy = 970; s.air = true; s.ground = null; s.t = 0; }
      } else if (inField) return;
      else if (e.key === 'ArrowLeft') { e.preventDefault(); s.left = down; }
      else if (e.key === 'ArrowRight') { e.preventDefault(); s.right = down; }
    };
    const kd = (e) => keys(e, true), ku = (e) => keys(e, false);
    const blur = () => { s.left = s.right = s.up = s.crouch = s.charging = false; };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    window.addEventListener('blur', blur);
    let raf;
    const tick = (now) => {
      const dt = Math.min(0.05, (now - s.last) / 1000); s.last = now;
      const stage = stageRef.current, el = wrap.current;
      if (stage && el) {
        const maxX = Math.max(0, stage.clientWidth - W);
        if (s.x === null) s.x = maxX;
        if (s.charging) { s.charge += dt; if (s.air) s.charging = false; }
        const move = s.charging || s.dash ? 0 : (s.right ? 1 : 0) - (s.left ? 1 : 0);
        if (move) s.dir = move;
        const x0 = s.x;
        if (s.dash) { s.dashT += dt; s.x = Math.min(maxX, Math.max(0, s.x + s.dir * DASH_SPEED * dt)); }
        else s.x = Math.min(maxX, Math.max(0, s.x + move * (s.air ? 300 : 240) * dt));
        // plataformas: só as linhas com texto do chat, em coordenadas do palco
        const floor = stage.clientHeight - FLOOR_GAP, cx = s.x + W / 2;
        const plats = textPlatforms(stage, floor);
        if (s.fy === null) s.fy = floor;
        if (s.ground) { // em cima de uma linha: acompanha a rolagem; sai da borda ou da tela e cai
          // mesma linha de texto da mesma mensagem (mesmo deslocamento dentro dela), mesmo com a rolagem
          const g = s.ground, mt = g.el.isConnected ? g.el.getBoundingClientRect().top - stage.getBoundingClientRect().top : 0;
          const p = plats.find((q) => q.el === g.el && Math.abs(q.top - (mt + g.off)) < 3 && cx >= q.l && cx <= q.r);
          if (p) { s.fy = p.top; g.off = p.off; }
          else { s.ground = null; s.air = true; s.vy = 0; s.t = 0; }
        } else if (!s.air) s.fy = floor;
        if (s.air) {
          const prev = s.fy;
          s.fy -= s.vy * dt; s.vy -= 1500 * dt; s.t += dt;
          let land = null;
          if (s.vy < 0) plats.forEach((p) => { if (cx >= p.l && cx <= p.r && prev <= p.top + 0.5 && s.fy >= p.top && (!land || p.top < land.top)) land = p; });
          if (land) { s.fy = land.top; s.ground = { el: land.el, off: land.off }; s.air = false; s.vy = 0; }
          else if (s.fy >= floor) { s.fy = floor; s.air = false; s.vy = 0; }
        }
        if (s.dash) { // investida (no chão ou pulando): bate na primeira linha de texto à frente, na altura do corpo
          const xl = Math.min(x0, s.x) + W / 2 - 16, xr = Math.max(x0, s.x) + W / 2 + 16;
          let hit = null;
          plats.forEach((p) => {
            if (p.top < s.fy - 4 && p.bot > s.fy - 44 && p.r >= xl && p.l <= xr && (!hit || (s.dir > 0 ? p.l < hit.l : p.r > hit.r))) hit = p;
          });
          if (hit) {
            s.dash = false;
            if (smashCb.current?.(hit.el)) { hit.el.style.visibility = 'hidden'; shatter(stage, hit.el, s.dir > 0 ? hit.l : hit.r, s.dir); }
          } else if (s.x <= 0 || s.x >= maxX || s.dashT > DASH_MAX_TIME) s.dash = false;
        }
        if (s.air || move || s.charging || s.dash) s.up = false;
        s.rt = move ? s.rt + dt : 0;
        const running = !s.air && !!move;
        el.style.transform = `translate(${s.x}px, ${s.fy - H + FEET_UP}px)`;
        el.firstChild.style.transform = `scaleX(${s.dir})`;
        if (stand.current) stand.current.style.display = s.air || running || s.up || s.charging || s.dash ? 'none' : 'block';
        if (look.current) look.current.style.display = s.up && !s.air && !running ? 'block' : 'none';
        const rc = Math.floor(s.rt * 12) % RUN.length;
        runs.current.forEach((n, i) => { if (n) n.style.display = running && i === rc ? 'block' : 'none'; });
        // bola rolando: girando rápido ao carregar, mais ainda na investida
        const cur = Math.floor(s.dash ? s.dashT * 40 : s.air ? s.t * 20 : s.charge * 30) % JUMP.length;
        jumps.current.forEach((j, i) => { if (j) j.style.display = (s.air || s.charging || s.dash) && i === cur ? 'block' : 'none'; });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); window.removeEventListener('blur', blur); };
  }, [stageRef]);

  return (
    <div className="sonic" ref={wrap} aria-hidden="true">
      <div style={{ position: 'relative', width: W, height: H }}>
        <div ref={stand} style={{ ...frameStyle(IDLE), display: 'block' }} />
        <div ref={look} style={frameStyle(LOOK_UP)} />
        {RUN.map((f, i) => <div key={`r${i}`} ref={(n) => { runs.current[i] = n; }} style={frameStyle(f)} />)}
        {JUMP.map((f, i) => <div key={i} ref={(n) => { jumps.current[i] = n; }} style={{ ...frameStyle(f), bottom: (H - f.h * S) / 2 }} />)}
      </div>
    </div>
  );
}
