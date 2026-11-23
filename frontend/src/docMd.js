// Conversão entre o arquivo .md de uma nota e os blocos do editor (estilo Notion).
// Formato no arquivo (markdown comum, legível em qualquer editor):
//   texto → parágrafo · h1–h5 → # … · lista → "- " / "1. " · tarefa → "- [ ]" / "- [x]" (recuo de 2 espaços por nível)
//   citação → "> " · destaque → "> [!NOTE] " · código → cerca ``` · divisor → --- · tabela → tabela GFM
//   imagem → ![nome](<Nota/arquivo.png>) · vídeo/arquivo → [nome](<Nota/arquivo> "video"|"file")  (caminho relativo: o arquivo fica na pasta com o nome da nota)
//   página (nota filha) → [📄 título](<caminho/relativo.md> "page")
const rid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random()}`).replace(/-/g, '').slice(0, 12);
const mk = (type, extra = {}) => ({ id: rid(), type, text: '', ...extra });

const LISTS = new Set(['bullet', 'number', 'todo']);
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const DIV = /^([-*_])(\s*\1){2,}\s*$/; // ---  ***  * * *  ___
const LINK_ONLY = /^(!?)\[([^\]]*)\]\((<[^>]*>|(?:[^()\s]|\([^()\s]*\))+)(?:\s+"(video|file|page)")?\)\s*$/; // alvo pode ter parênteses balanceados: Nome%20(Depois)%20hash.md
// linha que começaria outro tipo de bloco (usada para escapar texto comum e para saber onde um parágrafo termina)
const startsBlock = (l) => /^(#{1,6}\s|[-*+](\s|$)|\d+[.)](\s|$)|>|```|!\[|\|)/.test(l) || DIV.test(l) || /^\[[^\]]*\]\(.*\)\s*$/.test(l);

const dirOf = (id) => (id && id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '');
const isLocal = (t) => !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(t) && !t.startsWith('/') || /^\/?assets\//.test(t); // caminho relativo (ou o antigo assets/)
const unangle = (s) => (s.startsWith('<') && s.endsWith('>') ? s.slice(1, -1) : s);
// caminho relativo (com "/") de um diretório até um alvo; e o inverso
function relPath(fromDir, to) {
  const a = fromDir ? fromDir.split('/') : [], b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...Array(a.length - i).fill('..'), ...b.slice(i)].join('/');
}
export function resolvePath(fromDir, rel) {
  const out = fromDir ? fromDir.split('/') : [];
  for (const p of rel.split('/')) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
const safeDecode = (s) => { try { return decodeURI(s); } catch { return s; } };
const cell = (c) => String(c ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
const mdCells = (ln) => ln.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|').replace(/<br\s*\/?>/gi, '\n'));
const esc = (s) => String(s).replace(/[[\]]/g, ' ');

export function mdToBlocks(md, noteId = '') {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n'), out = [], base = dirOf(noteId);
  let cont = null; // bloco que aceita continuação (texto/lista) na linha seguinte
  const push = (b, canCont = false) => { out.push(b); cont = canCont ? b : null; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (line.trim() === '') { cont = null; continue; }
    if ((m = /^(`{3,})(.*)$/.exec(line))) { // cerca de código
      const fence = m[1], code = [];
      for (i++; i < lines.length && !new RegExp(`^\`{${fence.length},}\\s*$`).test(lines[i]); i++) code.push(lines[i]);
      push(mk('code', { text: code.join('\n'), ...(m[2].trim() && { lang: m[2].trim() }) }));
      continue;
    }
    const t = line.trimStart(), sp = line.length - t.length, indent = Math.min(4, Math.floor(line.slice(0, sp).replace(/\t/g, '  ').length / 2));
    if (DIV.test(t)) { push(mk('divider')); continue; }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(t))) { push(mk(`h${Math.min(5, m[1].length)}`, { text: m[2] })); continue; }
    if (t.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && /\|/.test(lines[i + 1])) { // tabela
      const rows = [mdCells(t)];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(mdCells(lines[i]));
      i--;
      const cols = Math.max(...rows.map((r) => r.length));
      push(mk('table', { rows: rows.map((r) => Array.from({ length: cols }, (_, k) => r[k] ?? '')) }));
      continue;
    }
    if ((m = /^[-*+]\s+\[( |x|X)\](?:\s+(.*))?$/.exec(t))) { push(mk('todo', { text: m[2] ?? '', ...(m[1] !== ' ' && { checked: true }), ...(indent && { indent }) }), true); continue; }
    if ((m = /^[-*+](?:\s+(.*))?$/.exec(t))) { push(mk('bullet', { text: m[1] ?? '', ...(indent && { indent }) }), true); continue; }
    if ((m = /^\d+[.)](?:\s+(.*))?$/.exec(t))) { push(mk('number', { text: m[1] ?? '', ...(indent && { indent }) }), true); continue; }
    if (t.startsWith('>')) { // citação / destaque (linhas seguidas com ">")
      const q = [];
      for (; i < lines.length && lines[i].trimStart().startsWith('>'); i++) q.push(lines[i].trimStart().replace(/^>\s?/, ''));
      i--;
      const first = /^\[!NOTE\](?:\s+(.*))?$/.exec(q[0]);
      push(first ? mk('callout', { text: [first[1] ?? '', ...q.slice(1)].join('\n') }) : mk('quote', { text: q.join('\n') }));
      continue;
    }
    if ((m = LINK_ONLY.exec(t))) {
      const bang = m[1], name = m[2], target = m[3].startsWith('<') ? unangle(m[3]) : safeDecode(m[3]), kind = m[4];
      if (bang && isLocal(target)) { push(mk('image', { src: target.replace(/^\.?\//, ''), name: name || 'imagem' })); continue; }
      if (!bang && (kind === 'video' || kind === 'file') && isLocal(target)) { push(mk(kind, { src: target.replace(/^\.?\//, ''), name: name || 'arquivo' })); continue; }
      if (!bang && (!kind || kind === 'page') && /\.md$/i.test(target) && isLocal(target)) { push(mk('page', { ref: resolvePath(base, target.replace(/\.md$/i, '')) })); continue; } // link para outra nota (inclusive do Notion: com hash e %-codificado)
      if (!bang && !kind && isLocal(target) && /[^/]\.[A-Za-z0-9]{1,8}$/.test(target)) { push(mk('file', { src: target.replace(/^\.?\//, ''), name: name || target.split('/').pop() })); continue; } // link solto para um arquivo local
    }
    // parágrafo (ou continuação do bloco anterior)
    const raw = t.startsWith('\\') && startsBlock(t.slice(1)) ? t.slice(1) : t;
    if (cont && !startsBlock(t)) {
      cont.text += `\n${LISTS.has(cont.type) ? raw : (line.startsWith('\\') && startsBlock(line.slice(1)) ? line.slice(1) : line)}`;
      continue;
    }
    push(mk('text', { text: raw, ...(indent && { indent }) }), true);
  }
  return out;
}

// a linha, sozinha, continuaria sendo um parágrafo igual? (então não precisa de barra)
const plainText = (l) => { const r = mdToBlocks(l); return r.length === 1 && r[0].type === 'text' && r[0].text === l; };

export function blocksToMd(blocks, noteId = '', titleOf = () => '') {
  const base = dirOf(noteId), counters = {};
  const parts = [];
  let prevList = false, any = false;
  for (const b of blocks) {
    if (b.pending) continue;
    const ind = '  '.repeat(b.indent ?? 0), text = b.text ?? '';
    const isList = LISTS.has(b.type);
    if (b.type !== 'number') for (const k of Object.keys(counters)) delete counters[k];
    let s;
    switch (b.type) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': s = `${'#'.repeat(Number(b.type[1]))} ${text.replace(/\n/g, ' ')}`; break;
      case 'bullet': s = `${ind}- ${text.replace(/\n/g, `\n${ind}  `)}`; break;
      case 'number': {
        const n = (counters[b.indent ?? 0] = (counters[b.indent ?? 0] ?? 0) + 1);
        for (const k of Object.keys(counters)) if (Number(k) > (b.indent ?? 0)) delete counters[k]; // sub-lista recomeça
        s = `${ind}${n}. ${text.replace(/\n/g, `\n${ind}   `)}`;
        break;
      }
      case 'todo': s = `${ind}- [${b.checked ? 'x' : ' '}] ${text.replace(/\n/g, `\n${ind}  `)}`; break;
      case 'quote': s = text.split('\n').map((l) => `> ${l}`).join('\n'); break;
      case 'callout': s = text.split('\n').map((l, k) => (k === 0 ? `> [!NOTE] ${l}` : `> ${l}`)).join('\n'); break;
      case 'code': {
        const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((x) => x[0].length)), fence = '`'.repeat(longest + 1);
        s = `${fence}${b.lang ?? ''}\n${text}\n${fence}`;
        break;
      }
      case 'divider': s = '---'; break;
      case 'table': {
        const rows = b.rows?.length ? b.rows : [['', ''], ['', '']], cols = Math.max(1, ...rows.map((r) => r.length));
        const line = (r) => `| ${Array.from({ length: cols }, (_, k) => cell(r[k])).join(' | ')} |`;
        s = [line(rows[0]), `| ${Array(cols).fill('---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
        break;
      }
      case 'image': if (!b.src) continue; s = `![${esc(b.name || 'imagem')}](<${b.src}>)`; break;
      case 'video': case 'file': if (!b.src) continue; s = `[${esc(b.name || 'arquivo')}](<${b.src}> "${b.type}")`; break;
      case 'page': if (!b.ref) continue; s = `[📄 ${esc(titleOf(b.ref) || b.ref.split('/').pop())}](<${relPath(base, `${b.ref}.md`)}> "page")`; break;
      default: { // texto: escapa o que viraria outro bloco
        if (!text && !isList) continue;
        s = text.split('\n').map((l, k) => { const lt = l.trimStart(), e = startsBlock(lt) && !plainText(lt) ? `\\${lt}` : l; return k === 0 ? `${ind}${e}` : e; }).join('\n');
      }
    }
    parts.push(any ? (prevList && isList ? '\n' : '\n\n') : '', s);
    any = true; prevList = isList;
  }
  return any ? `${parts.join('')}\n` : '';
}
