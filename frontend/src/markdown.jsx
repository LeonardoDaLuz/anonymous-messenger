import { splitLinks } from './embeds.js';

// Markdown enxuto e seguro para o chat: só gera elementos React (nada de HTML cru).
// Suporta: **negrito**, *itálico*/_itálico_, ~~riscado~~, `código`, ```bloco```, # títulos, > citação, listas, ---, [texto](url).
const A = { target: '_blank', rel: 'noopener noreferrer nofollow' };
const safeHref = (u) => { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null; } catch { return null; } };

const INLINE = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^\n]+?)\*\*|~~([^\n]+?)~~|(?<![\w*])\*([^\s*][^*\n]*?)\*(?![\w*])|(?<![\w_])_([^\s_][^_\n]*?)_(?![\w_])/g;

function plainLinks(text, key) {
  return splitLinks(text).map((p, i) => p.link ? <a key={`${key}l${i}`} href={p.href} {...A} className={p.app ? 'app-link' : undefined}>{p.text}</a> : p.text);
}

function inline(text, key = 'i') {
  const out = [];
  let last = 0, n = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(...plainLinks(text.slice(last, m.index), `${key}${n}`));
    const k = `${key}${n++}`;
    if (m[1] !== undefined) out.push(<code key={k}>{m[1]}</code>);
    else if (m[2] !== undefined) {
      const href = safeHref(m[3]);
      out.push(href ? <a key={k} href={href} {...A}>{inline(m[2], k)}</a> : m[0]);
    } else if (m[4] !== undefined) out.push(<strong key={k}>{inline(m[4], k)}</strong>);
    else if (m[5] !== undefined) out.push(<s key={k}>{inline(m[5], k)}</s>);
    else out.push(<em key={k}>{inline(m[6] ?? m[7], k)}</em>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...plainLinks(text.slice(last), `${key}e`));
  return out;
}

const BLOCK_HINT = /(^|\n)(\|?[ :]*-{3,}[ :]*\|[ :|-]*(\n|$)|#{1,6} |> |[-*+] |\d+[.)] |```|---+\s*($|\n))|\*\*|~~|`|\[[^\]\n]+\]\(https?:|(?<![\w*])\*[^\s*]|(?<![\w_])_[^\s_]/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
// divide a linha em células, respeitando \| escapado
const cells = (ln) => {
  const t = ln.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
};
export const hasMarkdown = (t) => BLOCK_HINT.test(t);

export function Markdown({ text }) {
  const lines = text.split('\n');
  const blocks = [];
  let i = 0, para = [];
  const flush = () => { if (para.length) { blocks.push(<span key={`p${blocks.length}`} className="md-p">{inline(para.join('\n'), `p${blocks.length}`)}</span>); para = []; } };
  while (i < lines.length) {
    const ln = lines[i];
    let m;
    if ((m = /^```(.*)$/.exec(ln))) {
      flush();
      const code = []; i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) code.push(lines[i++]);
      i++;
      blocks.push(<pre key={`c${blocks.length}`} className="md-code"><code>{code.join('\n')}</code></pre>);
    } else if (ln.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      flush();
      const head = cells(ln), align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : undefined));
      const body = []; i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') body.push(cells(lines[i++]));
      const k = `t${blocks.length}`;
      blocks.push(
        <div key={k} className="md-table-wrap"><table className="md-table">
          <thead><tr>{head.map((c, j) => <th key={j} style={{ textAlign: align[j] }}>{inline(c, `${k}h${j}`)}</th>)}</tr></thead>
          <tbody>{body.map((r, ri) => <tr key={ri}>{head.map((_, j) => <td key={j} style={{ textAlign: align[j] }}>{inline(r[j] ?? '', `${k}${ri}c${j}`)}</td>)}</tr>)}</tbody>
        </table></div>
      );
    } else if ((m = /^(#{1,6}) +(.+)$/.exec(ln))) {
      flush();
      blocks.push(<div key={`h${blocks.length}`} className={`md-h md-h${m[1].length}`}>{inline(m[2], `h${blocks.length}`)}</div>); i++;
    } else if (/^---+\s*$/.test(ln)) {
      flush(); blocks.push(<hr key={`r${blocks.length}`} className="md-hr" />); i++;
    } else if (/^> ?/.test(ln)) {
      flush();
      const q = [];
      while (i < lines.length && /^> ?/.test(lines[i])) q.push(lines[i++].replace(/^> ?/, ''));
      blocks.push(<div key={`q${blocks.length}`} className="md-quote">{inline(q.join('\n'), `q${blocks.length}`)}</div>);
    } else if (/^([-*+]|\d+[.)]) +/.test(ln)) {
      flush();
      const ordered = /^\d/.test(ln), items = [], same = ordered ? /^\d+[.)] +/ : /^[-*+] +/;
      while (i < lines.length && same.test(lines[i])) items.push(lines[i++].replace(/^([-*+]|\d+[.)]) +/, ''));
      const Tag = ordered ? 'ol' : 'ul', k = `l${blocks.length}`;
      blocks.push(<Tag key={k} className="md-list">{items.map((t, j) => <li key={j}>{inline(t, `${k}${j}`)}</li>)}</Tag>);
    } else { para.push(ln); i++; }
  }
  flush();
  return blocks;
}

// Só a parte inline (negrito, itálico, código, links), para os blocos das notas.
export const InlineMd = ({ text }) => inline(text);
export const hasInline = (t) => /\*\*|~~|`|\[[^\]\n]+\]\(https?:|https?:\/\/|(?<![\w*])\*[^\s*]|(?<![\w_])_[^\s_]/.test(t);
