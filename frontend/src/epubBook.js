// Leitor de EPUB (sem rede): abre o .epub (um ZIP) na memória, lê o OPF (metadados, lista de arquivos e ordem de leitura)
// e entrega cada capítulo como um HTML autossuficiente (imagens, CSS e fontes embutidos em data:, sem scripts), pronto para
// ser mostrado na moldura isolada /reader.html (veja public/reader.js e o CSP em nginx.conf).
import { unzipSync } from 'fflate';

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', css: 'text/css',
};
const dec = new TextDecoder('utf-8');
const parseXml = (text) => {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return doc.getElementsByTagName('parsererror').length ? null : doc;
};
const byLocal = (root, name) => [...root.getElementsByTagName('*')].filter((e) => e.localName === name);
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
// resolve "../x/y.png" relativo a um arquivo do pacote ("OEBPS/text/ch1.xhtml") e normaliza
function resolve(from, href) {
  const base = href.startsWith('/') ? '' : dirOf(from);
  const out = [];
  for (const part of (base + safeDecode(href)).split('/')) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return out.join('/');
}
const toB64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

// palavra = trecho separado por espaços que tenha ao menos uma letra ou número
export const countWords = (t) => { let n = 0; for (const w of t.split(/\s+/)) if (/[\p{L}\p{N}]/u.test(w)) n++; return n; };

export async function openEpub(blob) {
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const lower = new Map(Object.keys(files).map((k) => [k.toLowerCase(), k]));
  const get = (p) => files[p] ?? files[lower.get(p.toLowerCase())];
  const text = (p) => { const f = get(p); return f ? dec.decode(f) : null; };

  const container = text('META-INF/container.xml') && parseXml(text('META-INF/container.xml'));
  const opfPath = container && byLocal(container, 'rootfile')[0]?.getAttribute('full-path');
  const opf = opfPath && text(opfPath) && parseXml(text(opfPath));
  if (!opf) throw new Error('EPUB inválido (não encontrei o conteúdo do livro)');

  const manifest = new Map();
  for (const it of byLocal(opf, 'item')) {
    manifest.set(it.getAttribute('id'), { href: resolve(opfPath, it.getAttribute('href') || ''), type: it.getAttribute('media-type') || '', props: it.getAttribute('properties') || '' });
  }
  const spine = byLocal(opf, 'itemref').map((r) => manifest.get(r.getAttribute('idref'))).filter((m) => m && /x?html|xml/i.test(m.type));
  if (!spine.length) throw new Error('Este EPUB não tem capítulos legíveis');
  const title = byLocal(opf, 'title')[0]?.textContent?.trim() || '';

  // índice: EPUB 3 (nav) ou EPUB 2 (ncx); cada entrada aponta para um capítulo da ordem de leitura
  const indexOfPath = new Map(spine.map((m, i) => [m.href, i]));
  const toc = [];
  const addToc = (label, href, base) => {
    const [path, frag] = href.split('#');
    const i = path ? indexOfPath.get(resolve(base, path)) : undefined;
    if (i !== undefined && label?.trim()) toc.push({ title: label.trim().replace(/\s+/g, ' '), index: i, frag: frag || '' });
  };
  const navItem = [...manifest.values()].find((m) => m.props.split(/\s+/).includes('nav'));
  const navDoc = navItem && text(navItem.href) && new DOMParser().parseFromString(text(navItem.href), 'text/html');
  if (navDoc) {
    const nav = [...navDoc.querySelectorAll('nav')].find((n) => /toc/.test(n.getAttribute('epub:type') || n.getAttribute('type') || '')) || navDoc.querySelector('nav');
    nav?.querySelectorAll('a[href]').forEach((a) => addToc(a.textContent, a.getAttribute('href'), navItem.href));
  }
  if (!toc.length) {
    const ncxId = byLocal(opf, 'spine')[0]?.getAttribute('toc');
    const ncxItem = (ncxId && manifest.get(ncxId)) || [...manifest.values()].find((m) => /dtbncx/.test(m.type));
    const ncx = ncxItem && text(ncxItem.href) && parseXml(text(ncxItem.href));
    if (ncx) byLocal(ncx, 'navPoint').forEach((np) => {
      const label = byLocal(np, 'text')[0]?.textContent;
      const src = byLocal(np, 'content')[0]?.getAttribute('src');
      if (src) addToc(label, src, ncxItem.href);
    });
  }

  const dataCache = new Map();
  const dataUrl = (path) => {
    if (dataCache.has(path)) return dataCache.get(path);
    const f = get(path);
    const mime = MIME[path.split('.').pop().toLowerCase()];
    const url = f && mime && f.length <= 12 * 1024 * 1024 ? `data:${mime};base64,${toB64(f)}` : '';
    dataCache.set(path, url);
    return url;
  };
  const inlineCss = (css, cssPath) => css
    .replace(/@import[^;]*;/g, '')
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, u) => (/^(data:|#)/.test(u) ? m : `url("${dataUrl(resolve(cssPath, u.split(/[?#]/)[0])) || ''}")`));

  const chapters = new Map();
  function chapter(index) {
    if (chapters.has(index)) return chapters.get(index);
    const item = spine[index];
    let src = text(item.href) || '';
    // o parser de HTML não entende "<a id="x"/>" (XHTML): vira tag aberta e engole o resto da página
    src = src.replace(/<(a|div|span|p|b|i|u|em|strong|h[1-6]|section|li|td|title|script|style)(\s[^<>]*?)?\/>/gi, '<$1$2></$1>');
    const doc = new DOMParser().parseFromString(src, 'text/html');
    doc.querySelectorAll('script, iframe, object, embed, audio, video, form, meta[http-equiv], base').forEach((n) => n.remove());
    doc.querySelectorAll('*').forEach((n) => { for (const a of [...n.attributes]) if (/^on/i.test(a.name)) n.removeAttribute(a.name); });
    doc.querySelectorAll('link[rel~="stylesheet"]').forEach((l) => {
      const p = resolve(item.href, (l.getAttribute('href') || '').split(/[?#]/)[0]);
      const css = text(p);
      if (css) { const st = doc.createElement('style'); st.textContent = inlineCss(css, p); l.replaceWith(st); } else l.remove();
    });
    doc.querySelectorAll('link').forEach((l) => l.remove());
    doc.querySelectorAll('style').forEach((st) => { st.textContent = inlineCss(st.textContent, item.href); });
    doc.querySelectorAll('[style]').forEach((n) => { n.setAttribute('style', inlineCss(n.getAttribute('style'), item.href)); });
    doc.querySelectorAll('img[src]').forEach((im) => {
      const p = resolve(item.href, im.getAttribute('src').split(/[?#]/)[0]);
      const u = /^data:/.test(im.getAttribute('src')) ? im.getAttribute('src') : dataUrl(p);
      if (u) im.setAttribute('src', u); else im.removeAttribute('src');
      im.removeAttribute('srcset');
    });
    doc.querySelectorAll('image').forEach((im) => { // imagem dentro de <svg> (capas)
      const attr = im.hasAttribute('href') ? 'href' : 'xlink:href';
      const v = im.getAttribute(attr);
      if (v && !/^data:/.test(v)) { const u = dataUrl(resolve(item.href, v.split(/[?#]/)[0])); if (u) im.setAttribute(attr, u); else im.remove(); }
    });
    doc.querySelectorAll('a[href]').forEach((a) => { // links entre capítulos viram data-epub; os externos perdem o destino
      const href = a.getAttribute('href');
      a.removeAttribute('href');
      if (/^https?:\/\//i.test(href)) { a.setAttribute('data-ext', href); return; } // links externos: o app abre numa aba nova
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return;
      const [path, frag] = href.split('#');
      const target = path ? resolve(item.href, path) : item.href;
      if (indexOfPath.has(target)) a.setAttribute('data-epub', `${indexOfPath.get(target)}#${frag || ''}`);
    });
    const html = `<!doctype html><html><head><meta charset="utf-8">${doc.head.innerHTML}</head>${doc.body ? doc.body.outerHTML : '<body></body>'}</html>`;
    chapters.set(index, html);
    return html;
  }

  // palavras de cada capítulo (só o texto: sem montar imagens nem CSS, para ser rápido)
  const wordCache = new Map();
  function words(index) {
    if (!wordCache.has(index)) {
      const doc = new DOMParser().parseFromString((text(spine[index].href) || '').replace(/<(a|div|span|p|b|i|u|em|strong|h[1-6]|section|li|td|title|script|style)(\s[^<>]*?)?\/>/gi, '<$1$2></$1>'), 'text/html');
      doc.querySelectorAll('script, style, title').forEach((n) => n.remove());
      wordCache.set(index, countWords(doc.body?.textContent || ''));
    }
    return wordCache.get(index);
  }
  return { title, count: spine.length, toc, chapter, words, indexOfHref: (h) => indexOfPath.get(h) };
}
