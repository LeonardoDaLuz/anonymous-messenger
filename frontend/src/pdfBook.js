// PDF -> "livro" para o leitor (mesma interface de epubBook.js/mdBook.js: { title, count, toc, chapter(i) }).
// Conversão determinística, feita no navegador (nada vai ao servidor) e sem IA: o pdf.js entrega o texto posicionado e as
// imagens, e daqui sai a estrutura por regras:
//  - cabeçalhos/rodapés/números de página: texto que se repete nas margens de várias páginas é descartado;
//  - colunas: uma calha vazia entre duas colunas é detectada e a leitura segue coluna esquerda -> direita;
//  - títulos: fonte maior que a do corpo, ou negrito curto e isolado, ou CAIXA-ALTA curta e isolada; os níveis vêm dos tamanhos;
//  - parágrafos: linhas são unidas (com tratamento de hifenização); o recuo, o espaçamento e a linha curta marcam o fim;
//  - capítulos: pelos marcadores (outline) do PDF; se não houver, pelos títulos principais; senão, em blocos de páginas;
//  - imagens: as imagens embutidas entram no texto, na posição em que aparecem na página.
// PDF escaneado (só imagens) não tem texto: seria preciso OCR, então o leitor avisa em vez de mostrar lixo.

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))]; };
const BOLD_RE = /bold|black|heavy|semibold|demi|extrabold/i;
const ITALIC_RE = /italic|oblique/i;
const END_RE = /[.!?…:;”"»)\]]$/;
const SENT_END_RE = /[.!?…”"»)]$/;
const LIST_RE = /^([•◦▪●■□–—*·-]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)])\s+/;
const LIGS = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' };
const clean = (s) => s.replace(/[ﬀ-ﬆ]/g, (c) => LIGS[c] || c).replace(/[­​‌‍﻿\u0000]/g, '').replace(/[  -  ]/g, ' ');
const norm = (s) => clean(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// ---------------------------------------------------------------- layout de uma página
// items: [{ str, x, y, w, size, bold, italic }]; imgs: [{ x0, x1, top, bottom, url }]; devolve elementos na ordem de leitura.
function layoutPage(items, imgs, W, H) {
  items = [...items];
  // calha entre colunas, procurada nos itens estreitos (as linhas largas, como títulos, não entram na conta)
  // capitulares (letra grande no início do parágrafo, com a base abaixo da primeira linha): saem do fluxo e voltam, depois, para o
  // começo da linha de cima que está colada a elas. Sem isso a letra cai na linha errada ("EExpressão") ou some ("ste livro").
  const bySize = new Map();
  for (const it of items) { const k = Math.round(it.size * 2) / 2; bySize.set(k, (bySize.get(k) || 0) + it.str.trim().length); }
  const bodyLocal = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;
  const caps = [];
  items = items.filter((it) => {
    if (it.size >= bodyLocal * 1.6 && it.str.trim().length <= 2 && /^[\p{L}"“‘'¿¡(]{1,2}$/u.test(it.str.trim())) { caps.push(it); return false; }
    return true;
  });
  const narrow = items.filter((it) => it.w < W * 0.45);
  let gutter = null;
  if (narrow.length >= 12) {
    const lo = Math.min(...narrow.map((i) => i.x)), hi = Math.max(...narrow.map((i) => i.x + i.w));
    const span = hi - lo;
    if (span > W * 0.5) {
      const step = 2, bins = Math.ceil(span / step) + 1, cov = new Uint16Array(bins);
      for (const it of narrow) for (let b = Math.floor((it.x - lo) / step); b <= Math.floor((it.x + it.w - lo) / step); b++) cov[b]++;
      let best = null;
      for (let b = Math.floor(bins * 0.3); b < Math.floor(bins * 0.7);) {
        if (cov[b]) { b++; continue; }
        let e = b;
        while (e < bins && !cov[e]) e++;
        if (!best || e - b > best.len) best = { from: b, len: e - b };
        b = e;
      }
      if (best && best.len * step >= Math.max(10, W * 0.02)) {
        const gx = lo + (best.from + best.len / 2) * step;
        const left = narrow.filter((i) => i.x + i.w <= gx + 2).length, right = narrow.filter((i) => i.x >= gx - 2).length;
        if (left >= narrow.length * 0.25 && right >= narrow.length * 0.25) gutter = gx;
      }
    }
  }
  const colOf = (x0, x1) => (gutter === null ? 0 : x1 <= gutter + 2 ? 1 : x0 >= gutter - 2 ? 2 : 0); // 0 = atravessa/única, 1 = esquerda, 2 = direita

  const build = (list) => { // junta itens da mesma linha de base
    const sorted = [...list].sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of sorted) {
      const cur = lines[lines.length - 1];
      if (cur && Math.abs(cur.y - it.y) <= Math.max(2, 0.45 * Math.min(cur.size, it.size))) cur.items.push(it);
      else lines.push({ y: it.y, size: it.size, items: [it] });
    }
    return lines.map((ln) => {
      ln.items.sort((a, b) => a.x - b.x);
      let text = '', prevEnd = null, chars = 0;
      const bySize = new Map();
      let boldChars = 0, italicChars = 0;
      for (const it of ln.items) {
        const s = clean(it.str);
        if (!s) continue;
        if (prevEnd !== null && text && !text.endsWith(' ') && !s.startsWith(' ') && it.x - prevEnd > 0.18 * ln.size) text += ' ';
        text += s;
        prevEnd = it.x + it.w;
        const n = s.trim().length;
        chars += n;
        bySize.set(Math.round(it.size * 2) / 2, (bySize.get(Math.round(it.size * 2) / 2) || 0) + n);
        if (it.bold) boldChars += n;
        if (it.italic) italicChars += n;
      }
      const size = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ln.size;
      return {
        kind: 'line', text: text.replace(/\s+/g, ' ').trim(), y: ln.y, size, bold: chars > 0 && boldChars >= chars * 0.7, italic: chars > 0 && italicChars >= chars * 0.7,
        x0: ln.items[0].x, x1: Math.max(...ln.items.map((i) => i.x + i.w)), chars,
      };
    }).filter((l) => l.text);
  };
  const groups = { 0: [], 1: [], 2: [] };
  for (const it of items) groups[colOf(it.x, it.x + it.w)].push(it);
  const spans = build(groups[0]);
  const left = build(groups[1]), right = build(groups[2]);
  for (const d of caps) { // a capitular vai para a primeira linha (a de cima) que começa logo à direita dela
    const x1 = d.x + d.w;
    const cands = [...spans, ...left, ...right].filter((l) => l.x0 >= x1 - 3 && l.x0 <= x1 + Math.max(12, d.size * 0.8) && l.y >= d.y - 3 && l.y <= d.y + d.size * 1.1);
    const target = cands.sort((a, b) => b.y - a.y)[0];
    if (target) { target.cap = d.str.trim(); target.x0 = Math.min(target.x0, d.x); } // o texto é fechado em convertPages (com ou sem espaço)
    else if (items.length) { // sem linha ao lado: era só uma letra grande qualquer; mantém como texto avulso
      const [one] = build([{ ...d, size: bodyLocal, bold: false }]);
      if (one) spans.push(one);
    }
  }
  for (const l of left) l.col = 1;
  for (const l of right) l.col = 2;
  for (const l of spans) l.col = 0;
  const pics = imgs.map((im) => ({ kind: 'img', url: im.url, y: im.top, x0: im.x0, x1: im.x1, col: gutter === null || im.x1 - im.x0 > W * 0.5 ? 0 : colOf(im.x0, im.x1) || 0, size: 0 }));
  for (const p of pics) if (p.col === 0 && gutter !== null && p.x1 <= gutter + 2) p.col = 1; else if (p.col === 0 && gutter !== null && p.x0 >= gutter - 2) p.col = 2;
  const full = [...spans, ...pics.filter((p) => p.col === 0)].sort((a, b) => b.y - a.y);
  const cols = [...left, ...right, ...pics.filter((p) => p.col !== 0)];
  if (gutter === null) return [...full, ...cols].sort((a, b) => b.y - a.y).map((e) => ({ ...e, gutter }));
  // regiões entre elementos de largura total: em cada uma, coluna esquerda inteira e depois a direita
  const out = [];
  let top = Infinity;
  const region = (bottom) => {
    for (const c of [1, 2]) out.push(...cols.filter((e) => e.col === c && e.y < top && e.y >= bottom).sort((a, b) => b.y - a.y));
  };
  for (const f of full) { region(f.y + 0.001); out.push(f); top = f.y; }
  region(-Infinity);
  return out.map((e) => ({ ...e, gutter }));
}

// ---------------------------------------------------------------- do conjunto de páginas ao livro
export function convertPages(pages, { outline = [], metaTitle = '', name = '' } = {}) {
  const numPages = pages.length;
  // cabeçalhos e rodapés: o que se repete nas margens (com os números trocados por #)
  const zoneKey = (l, H) => (l.y > H * 0.9 || l.y < H * 0.1 ? norm(l.text.replace(/\d+/g, '#')) : null);
  const keyPages = new Map();
  pages.forEach((p, n) => {
    const seen = new Set();
    for (const e of p.elements) {
      if (e.kind !== 'line') continue;
      const k = zoneKey(e, p.H);
      if (k && !seen.has(k)) { seen.add(k); keyPages.set(k, (keyPages.get(k) || new Set()).add(n)); }
    }
  });
  const repeated = new Set([...keyPages].filter(([, s]) => numPages >= 3 && s.size >= Math.max(3, Math.ceil(numPages * 0.25))).map(([k]) => k));
  const PAGE_NUM = /^[\s\-–—|•·]*((p[áa]g(ina)?\.?|page|p\.)\s*)?(\d{1,4}|[ivxlc]{1,7})(\s*(de|of|\/)\s*\d{1,4})?[\s\-–—|•·]*$/i;
  for (const p of pages) {
    p.elements = p.elements.filter((e) => {
      if (e.kind !== 'line') return true;
      const k = zoneKey(e, p.H);
      if (!k) return true;
      return !(repeated.has(k) || PAGE_NUM.test(e.text));
    });
  }
  const lines = pages.flatMap((p) => p.elements.filter((e) => e.kind === 'line'));
  // capitulares: "E" + "ste" é "Este", mas "O" + "homem" é "O homem". Quem decide é o próprio vocabulário do documento:
  // se a primeira palavra da linha existe de verdade no texto e a junção não, é uma palavra solta (com espaço).
  if (lines.some((l) => l.cap)) {
    const vocab = new Map();
    for (const l of lines) {
      if (l.cap) continue;
      for (const w of l.text.toLowerCase().match(/\p{L}+/gu) || []) vocab.set(w, (vocab.get(w) || 0) + 1);
    }
    for (const l of lines) {
      if (!l.cap) continue;
      const letters = l.cap.replace(/[^\p{L}]/gu, '').toLowerCase();
      const first = (l.text.toLowerCase().match(/^\p{L}+/u) || [''])[0];
      const vf = vocab.get(first) || 0, vj = vocab.get(letters + first) || 0;
      const space = first && vf > 0 && vj <= vf * 0.2 && vj < 2;
      l.text = l.cap + (space ? ' ' : '') + l.text;
      l.chars += l.cap.length;
      delete l.cap;
    }
  }
  const totalChars = lines.reduce((n, l) => n + l.chars, 0);
  const imageCount = pages.reduce((n, p) => n + p.elements.filter((e) => e.kind === 'img').length, 0);
  if (totalChars < Math.max(40, numPages * 25)) {
    throw new Error(imageCount ? 'This PDF looks scanned (images only, no text). The reader does not do OCR; download the original file.' : 'This PDF has no readable text to convert. Download the original file.');
  }

  // tamanho do corpo e espaçamento normal entre linhas
  const sizeChars = new Map();
  for (const l of lines) { const k = Math.round(l.size * 2) / 2; sizeChars.set(k, (sizeChars.get(k) || 0) + l.chars); }
  const body = [...sizeChars.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const gaps = [];
  for (const p of pages) {
    let prev = null;
    for (const e of p.elements) {
      if (e.kind === 'line' && prev && prev.col === e.col && Math.abs(prev.size - e.size) < 0.6 && Math.abs(e.size - body) < 0.6 && prev.y - e.y > 0) gaps.push(prev.y - e.y);
      prev = e.kind === 'line' ? e : null;
    }
  }
  const lead = median(gaps.filter((g) => g < body * 3)) || body * 1.3;

  // margens esquerda/largura típicas de cada coluna (por página)
  for (const p of pages) {
    const cols = new Map();
    for (const e of p.elements) if (e.kind === 'line' && Math.abs(e.size - body) < 0.8) { if (!cols.has(e.col)) cols.set(e.col, []); cols.get(e.col).push(e); }
    p.colBox = new Map([...cols].map(([c, ls]) => [c, { left: pct(ls.map((l) => l.x0), 0.15), right: pct(ls.map((l) => l.x1), 0.9) }]));
  }

  // classificação: título / item de lista / texto
  const blocks = []; // { type:'h'|'p'|'li'|'img', text, size, level, page, ... }
  let prevLine = null; // última linha de texto no fluxo
  let prevEl = null;
  pages.forEach((p, pn) => {
    prevEl = null;
    const els = p.elements;
    els.forEach((e, idx) => {
      if (e.kind === 'img') { blocks.push({ type: 'img', url: e.url, page: pn }); prevEl = e; prevLine = null; return; }
      const same = prevEl && prevEl.kind === 'line' && prevEl.col === e.col;
      const gapBefore = same ? prevEl.y - e.y : Infinity;
      const next = els[idx + 1];
      const nextSame = next && next.kind === 'line' && next.col === e.col;
      const gapAfter = nextSame ? e.y - next.y : Infinity;
      const box = p.colBox.get(e.col) || { left: e.x0, right: e.x1 };
      const wide = e.size >= body * 1.18;
      const short = e.text.length <= 100 && !/^[•◦▪●■□·*]\s/.test(e.text);
      const letters = e.text.replace(/[^\p{L}]/gu, '');
      const caps = letters.length >= 3 && letters.length <= 70 && letters === letters.toUpperCase() && e.size >= body * 0.9;
      const isolated = gapBefore >= lead * 1.3 && (gapAfter >= lead * 1.15 || (next && (next.kind !== 'line' || next.size < e.size - 0.4 || !next.bold)));
      let heading = false;
      if (wide && short && e.text.length <= 140) heading = true;
      else if (e.bold && short && e.size >= body * 0.95 && !END_RE.test(e.text.replace(/[:]$/, '')) && isolated && e.chars <= 90) heading = true;
      else if (caps && short && isolated && !END_RE.test(e.text)) heading = true;
      if (/^\d+$/.test(e.text)) heading = false;
      const rec = { text: e.text, size: e.size, bold: e.bold, italic: e.italic, page: pn, col: e.col, y: e.y, x0: e.x0, x1: e.x1, box, gapBefore, caps };
      if (heading) {
        const last = blocks[blocks.length - 1];
        if (last && last.type === 'h' && last.page === pn && last.col === e.col && Math.abs(last.size - e.size) < 0.6 && gapBefore < lead * 1.7 && last.text.length + e.text.length < 200) {
          last.text += ` ${e.text}`; // título que quebrou em duas linhas
        } else blocks.push({ type: 'h', ...rec, bodyBold: !wide && !caps });
      } else if (LIST_RE.test(e.text) && !/^\(?[a-zA-Z][.)]\s/.test(e.text) || (LIST_RE.test(e.text) && e.x0 > box.left + body * 0.5 && e.text.length < 400)) {
        blocks.push({ type: 'li', ...rec, text: e.text });
      } else {
        // texto corrido: continua o parágrafo anterior ou começa outro
        const last = blocks[blocks.length - 1];
        let cont = false;
        if (last && last.type === 'p') {
          const lastLine = prevLine;
          const prevEnds = SENT_END_RE.test(last.text);
          if (lastLine && lastLine.page === pn && lastLine.col === e.col) {
            const indent = e.x0 - box.left > body * 0.9;
            const shortPrev = lastLine.x1 < box.left + (box.right - box.left) * 0.72;
            cont = gapBefore <= lead * 1.5 && !(indent && prevEnds) && !(shortPrev && prevEnds);
          } else {
            // quebra de página/coluna: o parágrafo segue se não terminou a frase ou se a próxima linha começa em minúscula
            cont = !prevEnds || /^\p{Ll}/u.test(e.text);
            if (cont && e.x0 - box.left > body * 0.9 && prevEnds) cont = false;
          }
        } else if (last && last.type === 'li' && same && prevEl && gapBefore <= lead * 1.5 && (e.x0 > (last.x0 || 0) - 1 || /^\p{Ll}/u.test(e.text)) && !LIST_RE.test(e.text)) {
          last.text += ` ${e.text}`; // continuação de item de lista
          prevEl = e; prevLine = e; return;
        }
        if (cont) {
          const t = last.text;
          if (/\p{L}-$/u.test(t) && /^\p{Ll}/u.test(e.text)) last.text = t.slice(0, -1) + e.text; // hifenização no fim da linha
          else last.text = `${t} ${e.text}`;
          last.italic = last.italic && e.italic;
        } else blocks.push({ type: 'p', ...rec });
      }
      prevEl = e;
      prevLine = e;
    });
  });
  // níveis dos títulos: do maior tamanho para o menor (até 3 níveis); negrito do tamanho do corpo fica no nível seguinte
  const hs = blocks.filter((b) => b.type === 'h');
  const sizes = [...new Set(hs.filter((h) => !h.bodyBold).map((h) => Math.round(h.size * 2) / 2))].sort((a, b) => b - a);
  const maxSized = Math.min(sizes.length, 3);
  for (const h of hs) {
    const k = sizes.indexOf(Math.round(h.size * 2) / 2);
    h.level = h.bodyBold || k < 0 ? Math.min(4, maxSized + 1) : Math.min(k + 1, 3);
  }
  if (!blocks.length) throw new Error('No text found in this PDF');

  // ----- capítulos
  const heading = (b) => `${b.text}`;
  const splits = []; // índices de blocos onde começa um capítulo: { at, title }
  const resolved = outline.filter((o) => Number.isInteger(o.page) && o.title).map((o) => ({ ...o, key: norm(o.title) }));
  if (resolved.length >= 2) {
    for (const o of resolved) {
      let at = blocks.findIndex((b) => b.type === 'h' && b.page === o.page && o.key && (norm(b.text) === o.key || norm(b.text).startsWith(o.key) || o.key.startsWith(norm(b.text)) && norm(b.text).length >= 4));
      if (at < 0) at = blocks.findIndex((b) => b.page >= o.page);
      if (at >= 0 && !splits.some((s) => s.at === at)) splits.push({ at, title: o.title });
    }
    splits.sort((a, b) => a.at - b.at);
  }
  if (splits.length < 2) {
    splits.length = 0;
    // pelos títulos: o menor nível com pelo menos 2 ocorrências (um único título no topo é o do documento)
    for (let lvl = 1; lvl <= 4; lvl++) {
      const at = blocks.map((b, i) => (b.type === 'h' && b.level === lvl ? i : -1)).filter((i) => i >= 0);
      if (at.length >= 2) { at.forEach((i) => splits.push({ at: i, title: heading(blocks[i]) })); break; }
    }
  }
  if (splits.length < 2) { // sem estrutura: blocos de páginas
    splits.length = 0;
    const per = numPages <= 14 ? numPages : 12;
    for (let s = 0; s < numPages; s += per) {
      const at = blocks.findIndex((b) => b.page >= s);
      if (at >= 0) splits.push({ at, title: per >= numPages ? (metaTitle || name.replace(/\.pdf$/i, '') || 'Document') : `Pages ${s + 1}–${Math.min(numPages, s + per)}` });
    }
  }
  const starts = splits.map((s) => s.at);
  if (starts[0] > 0) { // texto antes do primeiro capítulo
    const pre = blocks.slice(0, starts[0]);
    const preChars = pre.reduce((n, b) => n + (b.text?.length || 0), 0);
    if (preChars < 250 && !pre.some((b) => b.type === 'img')) splits[0].at = 0; // pouca coisa (capa, título): junta ao primeiro capítulo
    else splits.unshift({ at: 0, title: metaTitle || 'Start' });
  }
  let chapters = splits.map((s, i) => ({ title: s.title.replace(/\s+/g, ' ').trim() || `Part ${i + 1}`, from: s.at, to: i + 1 < splits.length ? splits[i + 1].at : blocks.length }));
  // capítulo que é só um título (ex.: nome do livro numa coleção, logo antes do "Prefácio"): junta ao seguinte, com os dois nomes
  const merged = [];
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i], len = blocks.slice(c.from, c.to).reduce((n, b) => n + (b.type === 'h' ? 0 : (b.text?.length || 0) + (b.type === 'img' ? 500 : 0)), 0);
    if (len < 80 && i + 1 < chapters.length) { chapters[i + 1] = { ...chapters[i + 1], from: c.from, title: `${c.title} · ${chapters[i + 1].title}` }; continue; }
    merged.push(c);
  }
  chapters = merged.length ? merged : chapters;

  const STYLE = 'blockquote{margin:1em 0;padding:.1em 1em;border-left:4px solid #8888}h1,h2,h3,h4{line-height:1.25}img{display:block;margin:1em auto}ul,ol{padding-left:1.4em}figure{margin:1em 0}';
  const cache = new Map();
  const html = (i) => {
    const ch = chapters[i];
    const part = blocks.slice(ch.from, ch.to);
    const firstH = part.find((b) => b.type === 'h');
    const shift = firstH ? firstH.level - 1 : 0; // o primeiro título do capítulo vira <h1>
    const out = [];
    let list = null;
    const endList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const b of part) {
      if (b.type === 'li') {
        const ordered = /^\(?\d/.test(b.text);
        const tag = ordered ? 'ol' : 'ul';
        if (list !== tag) { endList(); out.push(`<${tag}>`); list = tag; }
        out.push(`<li>${esc(b.text.replace(LIST_RE, ''))}</li>`);
        continue;
      }
      endList();
      if (b.type === 'h') { const lv = Math.max(1, Math.min(6, b.level - shift)); out.push(`<h${lv}>${esc(b.text)}</h${lv}>`); }
      else if (b.type === 'img') out.push(`<img src="${b.url}" alt="">`);
      else out.push(b.italic && b.text.length < 300 ? `<p><em>${esc(b.text)}</em></p>` : `<p>${esc(b.text)}</p>`);
    }
    endList();
    return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>${out.join('\n')}</body></html>`;
  };
  return {
    title: metaTitle || (blocks.filter((b) => b.type === 'h' && b.level === 1).length === 1 ? blocks.find((b) => b.type === 'h').text : '') || chapters[0]?.title || '',
    count: chapters.length,
    toc: chapters.map((c, index) => ({ title: c.title, index, frag: '' })),
    chapter(i) { if (!cache.has(i)) cache.set(i, html(i)); return cache.get(i); },
  };
}

// ---------------------------------------------------------------- extração com o pdf.js
let libPromise;
// O visualizador (PdfViewer.jsx) usa um worker só dele: fechar o PDF não atrapalha uma conversão para "livro" que use o worker comum.
export async function newViewerPdf(options) {
  const pdfjs = await loadLib();
  const { default: Ctor } = await import('pdfjs-dist/legacy/build/pdf.worker.mjs?worker');
  const port = new Ctor();
  const worker = new pdfjs.PDFWorker({ port });
  const task = pdfjs.getDocument({ ...options, worker });
  const close = () => { task.destroy().catch(() => {}).finally(() => { worker.destroy(); port.terminate(); }); };
  return { task, close };
}
async function loadLib() {
  libPromise ||= (async () => {
    const [pdfjs, worker] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.mjs?worker'),
    ]);
    pdfjs.GlobalWorkerOptions.workerPort = new worker.default();
    return pdfjs;
  })();
  return libPromise;
}

const MAX_IMG_SIDE = 1400, MAX_IMG_TOTAL = 80 * 1024 * 1024;
function imageToUrl(img) {
  const w = img.width, h = img.height;
  if (!w || !h || w * h > 40_000_000) return null;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  let alpha = false;
  if (img.bitmap) ctx.drawImage(img.bitmap, 0, 0);
  else if (img.data) {
    const id = ctx.createImageData(w, h), d = id.data, s = img.data;
    if (img.kind === 3) { d.set(s.subarray ? s.subarray(0, d.length) : s); alpha = true; }
    else if (img.kind === 2) for (let i = 0, j = 0; i < w * h; i++, j += 3) { d[i * 4] = s[j]; d[i * 4 + 1] = s[j + 1]; d[i * 4 + 2] = s[j + 2]; d[i * 4 + 3] = 255; }
    else if (img.kind === 1) { const rb = (w + 7) >> 3; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = (s[y * rb + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0; const o = (y * w + x) * 4; d[o] = d[o + 1] = d[o + 2] = v; d[o + 3] = 255; } }
    else return null;
    ctx.putImageData(id, 0, 0);
  } else return null;
  let out = c;
  if (Math.max(w, h) > MAX_IMG_SIDE) {
    const k = MAX_IMG_SIDE / Math.max(w, h);
    out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(w * k)); out.height = Math.max(1, Math.round(h * k));
    out.getContext('2d').drawImage(c, 0, 0, out.width, out.height);
  }
  return out.toDataURL(alpha ? 'image/png' : 'image/jpeg', 0.85);
}

const getObj = (store, id) => new Promise((resolve) => {
  const t = setTimeout(() => resolve(null), 3000);
  try { store.get(id, (o) => { clearTimeout(t); resolve(o); }); } catch { clearTimeout(t); resolve(null); }
});

export async function openPdf(blob, name = '', onProgress = () => {}, lib = null, opts = {}) {
  const pdfjs = lib || await loadLib();
  const data = new Uint8Array(await blob.arrayBuffer());
  // isEvalSupported:false (o CSP do app não permite eval); sem fontes embutidas na página (só queremos o texto)
  const pdf = await pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, ...(opts.docOptions || {}) }).promise.catch((e) => {
    throw new Error(e?.name === 'PasswordException' ? 'This PDF is password-protected; the reader cannot open it.' : 'Could not open this PDF');
  });
  const OPS = pdfjs.OPS;
  const pages = [];
  let imgBytes = 0;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const view = page.getViewport({ scale: 1 });
    const W = view.width, H = view.height;
    const [ox, oy] = [view.viewBox[0], view.viewBox[1]];
    const tc = await page.getTextContent();
    const ol = await page.getOperatorList();
    const fontInfo = new Map();
    const fontOf = (id) => {
      if (fontInfo.has(id)) return fontInfo.get(id);
      let name2 = tc.styles?.[id]?.fontFamily || '';
      try { const f = page.commonObjs.has(id) ? page.commonObjs.get(id) : null; if (f?.name) name2 = `${f.name} ${name2}`; var fb = f?.bold, fi = f?.italic; } catch {}
      const info = { bold: !!fb || BOLD_RE.test(name2), italic: !!fi || ITALIC_RE.test(name2) };
      fontInfo.set(id, info);
      return info;
    };
    const items = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const [a, b, c, d, e, f] = it.transform;
      if (Math.abs(b) > Math.abs(a) * 0.3) continue; // texto girado (marca d'água, legenda lateral): fora
      const size = Math.hypot(c, d) || it.height || 10;
      const fo = fontOf(it.fontName);
      items.push({ str: it.str, x: e - ox, y: f - oy, w: it.width, size, bold: fo.bold, italic: fo.italic });
    }
    // imagens (posição pela matriz de transformação acumulada)
    const imgs = [];
    if (!opts.noImages) {
      let ctm = [1, 0, 0, 1, 0, 0];
      const stack = [];
      const mul = (m, t) => [m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1], m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3], m[0] * t[4] + m[2] * t[5] + m[4], m[1] * t[4] + m[3] * t[5] + m[5]];
      for (let i = 0; i < ol.fnArray.length; i++) {
        const fn = ol.fnArray[i], args = ol.argsArray[i];
        if (fn === OPS.save) stack.push(ctm);
        else if (fn === OPS.restore) ctm = stack.pop() || ctm;
        else if (fn === OPS.transform) ctm = mul(ctm, args);
        else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
          const [a, , , d, e, f] = ctm;
          const w = Math.abs(a), h = Math.abs(d);
          if (w < 30 || h < 30 || w > W * 1.05 && h > H * 1.05) continue; // ícones, filetes e fundos de página inteira ficam de fora
          if (imgBytes > MAX_IMG_TOTAL) continue;
          const obj = fn === OPS.paintInlineImageXObject ? args[0] : await getObj(page.objs, args[0]);
          let url = null;
          try { url = obj ? imageToUrl(obj) : null; } catch { url = null; }
          if (!url) continue;
          imgBytes += url.length;
          const y0 = Math.min(f, f + d) - oy, y1 = Math.max(f, f + d) - oy;
          imgs.push({ x0: e - ox, x1: e - ox + w, top: y1, bottom: y0, url });
        }
      }
    }
    pages.push({ W, H, elements: layoutPage(items, imgs, W, H) });
    page.cleanup();
    onProgress(n / pdf.numPages);
    if (n % 5 === 0) await new Promise((r) => setTimeout(r)); // deixa a interface respirar
  }

  // marcadores (índice do PDF): só o primeiro nível
  const outline = [];
  try {
    const raw = (await pdf.getOutline()) || [];
    for (const o of raw) {
      let dest = o.dest;
      if (typeof dest === 'string') dest = await pdf.getDestination(dest);
      let page = null;
      if (Array.isArray(dest) && dest[0] != null) page = typeof dest[0] === 'object' ? await pdf.getPageIndex(dest[0]) : Number(dest[0]);
      outline.push({ title: o.title || '', page });
    }
  } catch { /* sem marcadores utilizáveis */ }
  let metaTitle = '';
  try {
    const m = await pdf.getMetadata();
    const t = (m?.info?.Title || '').trim();
    if (t && t.length < 160 && !/^(microsoft word|untitled|sem t[ií]tulo)/i.test(t) && !/\.(docx?|pdf|indd|tex)$/i.test(t)) metaTitle = t;
  } catch {}
  pdf.destroy?.();
  return convertPages(pages, { outline, metaTitle, name });
}
