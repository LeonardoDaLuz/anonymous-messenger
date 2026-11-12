// Arquivo .md aberto no mesmo leitor do EPUB: o Markdown vira HTML (sem HTML cru, sem rede) e é dividido em "capítulos"
// nos títulos principais. Devolve a mesma interface de epubBook.js: { title, count, toc, chapter(i) }.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const safeUrl = (u) => { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null; } catch { return null; } };

// Links externos viram <a data-ext="..."> : o leitor (reader.js) avisa o app, que abre o endereço numa aba nova.
function inline(raw) {
  const hold = [];
  const keep = (html) => { hold.push(html); return `\u0000${hold.length - 1}\u0000`; };
  let t = raw.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, __, c) => keep(`<code>${esc(c.trim())}</code>`));
  t = t
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, a) => keep(a ? `<em>[${esc(a)}]</em>` : '')) // imagens não carregam (sem rede): mostra o texto alternativo
    .replace(/\[([^\]]+)\]\(\s*<?((?:[^()\s>]|\([^()\s]*\))+)>?(?:\s+"[^"]*")?\s*\)/g, (m, text, url) => {
      const href = safeUrl(url);
      return keep(href ? `<a data-ext="${esc(href)}">${inline(text)}</a>` : `<u>${inline(text)}</u>`);
    })
    .replace(/<(https?:\/\/[^\s<>]+)>/g, (m, url) => { const href = safeUrl(url); return href ? keep(`<a data-ext="${esc(href)}">${esc(url)}</a>`) : m; })
    .replace(/(?<![\w"=])(https?:\/\/[^\s<>]+[^\s<>.,;:!?)\]'"])/g, (m, url) => { const href = safeUrl(url); return href ? keep(`<a data-ext="${esc(href)}">${esc(url)}</a>`) : m; });
  t = esc(t)
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '<strong>$2</strong>')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])/g, '<em>$1</em>')
    .replace(/(?<![\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w_])/g, '<em>$1</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<s>$1</s>')
    .replace(/ {2,}\n|\\\n/g, '<br>');
  for (let n = 0; n < 4 && t.includes('\u0000'); n++) t = t.replace(/\u0000(\d+)\u0000/g, (_, k) => hold[Number(k)]);
  return t;
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = (ln) => ln.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

function list(lines, start) {
  const first = LIST.exec(lines[start]);
  const indent = first[1].replace(/\t/g, '    ').length, tag = /\d/.test(first[2]) ? 'ol' : 'ul';
  let i = start, out = `<${tag}>`;
  while (i < lines.length) {
    const m = LIST.exec(lines[i]);
    if (!m || m[1].replace(/\t/g, '    ').length !== indent) break;
    let text = m[3];
    i++;
    let nested = '';
    while (i < lines.length) {
      const n = LIST.exec(lines[i]);
      if (n && n[1].replace(/\t/g, '    ').length > indent) { const r = list(lines, i); nested += r.html; i = r.next; continue; }
      if (!n && lines[i].trim() && /^\s+/.test(lines[i])) { text += `\n${lines[i].trim()}`; i++; continue; }
      break;
    }
    const task = /^\[( |x|X)\]\s+/.exec(text);
    out += `<li>${task ? `${task[1] === ' ' ? '☐' : '☑'} ` : ''}${inline(task ? text.slice(task[0].length) : text)}${nested}</li>`;
  }
  return { html: `${out}</${tag}>`, next: i };
}

// Markdown -> HTML de um trecho
function render(md) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0, para = [];
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join('\n'))}</p>`); para = []; } };
  while (i < lines.length) {
    const ln = lines[i];
    let m;
    if ((m = /^\s*(```+|~~~+)/.exec(ln))) {
      flush();
      const fence = m[1][0], code = []; i++;
      while (i < lines.length && !new RegExp(`^\\s*${fence}{3,}\\s*$`).test(lines[i])) code.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
    } else if (!ln.trim()) { flush(); i++; }
    else if (ln.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flush();
      const head = cells(ln), body = []; i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) body.push(cells(lines[i++]));
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${head.map((_, j) => `<td>${inline(r[j] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    } else if ((m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(ln))) { flush(); out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; }
    else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(ln)) { flush(); out.push('<hr>'); i++; }
    else if (/^\s*>/.test(ln)) {
      flush();
      const q = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*> ?/, ''));
      out.push(`<blockquote>${render(q.join('\n'))}</blockquote>`);
    } else if (LIST.test(ln)) { flush(); const r = list(lines, i); out.push(r.html); i = r.next; }
    else if (i + 1 < lines.length && /^(=+|-+)\s*$/.test(lines[i + 1]) && ln.trim() && !para.length) { // título "setext"
      const lvl = lines[i + 1].startsWith('=') ? 1 : 2;
      out.push(`<h${lvl}>${inline(ln.trim())}</h${lvl}>`); i += 2;
    } else { para.push(ln.trim()); i++; }
  }
  flush();
  return out.join('\n');
}

const STYLE = 'blockquote{margin:1em 0;padding:.1em 1em;border-left:4px solid #8888}pre{padding:.8em;border:1px solid #8886;border-radius:6px;overflow:hidden}'
  + 'code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em}table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{border:1px solid #8886;padding:.3em .5em;text-align:left;vertical-align:top;word-break:break-word}'
  + 'hr{border:0;border-top:1px solid #8886;margin:1.5em 0}h1,h2,h3{line-height:1.25}img{max-width:100%}';

export async function openMarkdown(blob, name = '') {
  const src = (await blob.text()).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (!src.trim()) throw new Error('Arquivo vazio');
  // acha os títulos fora de blocos de código
  const lines = src.split('\n'), heads = [];
  let fence = null;
  lines.forEach((ln, n) => {
    const f = /^\s*(```+|~~~+)/.exec(ln);
    if (f) { fence = fence ? (f[1][0] === fence ? null : fence) : f[1][0]; return; }
    if (fence) return;
    let m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(ln);
    if (m) heads.push({ n, level: m[1].length, title: m[2].replace(/[*_`~]/g, '').trim() });
    else if (n + 1 < lines.length && ln.trim() && /^=+\s*$/.test(lines[n + 1])) heads.push({ n, level: 1, title: ln.replace(/[*_`~]/g, '').trim() });
    else if (n + 1 < lines.length && ln.trim() && /^-+\s*$/.test(lines[n + 1]) && !LIST.test(ln) && !/^\s*>/.test(ln)) heads.push({ n, level: 2, title: ln.replace(/[*_`~]/g, '').trim() });
  });
  const h1 = heads.filter((h) => h.level === 1);
  const title = h1[0]?.title || name.replace(/\.(md|markdown)$/i, '') || '';
  // nível de divisão: cada título principal vira um capítulo (o único # do arquivo é o título do documento, então divide nos ##)
  const split = h1.length >= 2 ? 1 : heads.some((h) => h.level === 2) ? 2 : h1.length ? 1 : 0;
  const cuts = split ? heads.filter((h) => h.level === split).map((h) => h.n) : [];
  const starts = [0, ...cuts.filter((n) => n > 0)];
  const parts = starts.map((a, k) => ({ a, b: starts[k + 1] ?? lines.length }));
  const items = parts.map((p, k) => {
    const body = lines.slice(p.a, p.b).join('\n');
    const h = heads.find((x) => x.n >= p.a && x.n < p.b && (x.level === split || k === 0));
    return { body, title: (k === 0 && p.a === 0 && !(cuts[0] === 0) && h?.level !== split ? (h1[0]?.title || 'Início') : h?.title) || `Parte ${k + 1}` };
  }).filter((it) => it.body.trim());
  if (!items.length) throw new Error('Arquivo vazio');
  const cache = new Map();
  return {
    title,
    count: items.length,
    toc: items.map((it, index) => ({ title: it.title, index, frag: '' })),
    chapter(i) {
      if (!cache.has(i)) cache.set(i, `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>${render(items[i].body)}</body></html>`);
      return cache.get(i);
    },
  };
}
