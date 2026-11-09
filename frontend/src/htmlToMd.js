// Converte o HTML da área de transferência (copiado de um site) em markdown.
// Devolve null quando não há formatação relevante (aí a colagem de texto puro segue normal).
const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'FIGURE']);
const FORMAT = /<(strong|b|em|i|del|s|strike|code|pre|a|h[1-6]|ul|ol|li|blockquote|hr|table)[\s>]/i;

export function htmlToMarkdown(html, { maxHeading = 3 } = {}) {
  if (typeof html !== 'string' || !FORMAT.test(html)) return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,head,noscript,svg,button').forEach((n) => n.remove());

  const wrap = (s, m) => (s.trim() ? `${s.match(/^\s*/)[0]}${m}${s.trim()}${m}${s.match(/\s*$/)[0]}` : s);
  const inline = (n) => [...n.childNodes].map(walk).join('');

  function list(n, depth) {
    const ordered = n.tagName === 'OL';
    let i = 0;
    const items = [...n.children].filter((c) => c.tagName === 'LI').map((li) => {
      i++;
      const sub = [...li.children].filter((c) => c.tagName === 'UL' || c.tagName === 'OL');
      const own = [...li.childNodes].filter((c) => !sub.includes(c)).map(walk).join('').trim();
      const nested = sub.map((s) => list(s, depth + 1)).join('\n');
      return `${'  '.repeat(depth)}${ordered ? `${i}.` : '-'} ${own}${nested ? `\n${nested}` : ''}`;
    });
    return items.join('\n');
  }

  // tabela -> tabela markdown (a 1ª linha é o cabeçalho); células com quebra de linha viram espaço
  function table(n) {
    const rows = [...n.querySelectorAll('tr')].filter((tr) => tr.closest('table') === n)
      .map((tr) => [...tr.children].filter((c) => c.tagName === 'TD' || c.tagName === 'TH')
        .flatMap((c) => {
          const txt = inline(c).replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|').trim();
          return [txt, ...Array(Math.max(0, (+c.getAttribute('colspan') || 1) - 1)).fill('')];
        }));
    const cols = Math.max(0, ...rows.map((r) => r.length));
    if (!rows.length || !cols) return '';
    const line = (r) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? '').join(' | ')} |`;
    return `\n\n${[line(rows[0]), `| ${Array(cols).fill('---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n')}\n\n`;
  }

  function walk(n) {
    if (n.nodeType === 3) return n.nodeValue.replace(/\s+/g, ' ');
    if (n.nodeType !== 1) return '';
    const t = n.tagName;
    switch (t) {
      case 'BR': return '\n';
      case 'HR': return '\n\n---\n\n';
      case 'B': case 'STRONG': return wrap(inline(n), '**');
      case 'I': case 'EM': return wrap(inline(n), '*');
      case 'S': case 'DEL': case 'STRIKE': return wrap(inline(n), '~~');
      case 'CODE': return n.parentElement?.tagName === 'PRE' ? n.textContent : `\`${n.textContent}\``;
      case 'PRE': return `\n\n\`\`\`\n${n.textContent.replace(/\n$/, '')}\n\`\`\`\n\n`;
      case 'A': {
        const text = inline(n).trim(), href = n.getAttribute('href') || '';
        return /^https?:\/\//i.test(href) && text ? (text === href ? href : `[${text}](${href})`) : text;
      }
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
        return `\n\n${'#'.repeat(Math.min(maxHeading, +t[1]))} ${inline(n).trim()}\n\n`;
      case 'UL': case 'OL': return `\n\n${list(n, 0)}\n\n`;
      case 'BLOCKQUOTE': return `\n\n${inline(n).trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
      case 'TABLE': return table(n);
      case 'IMG': return '';
      default: return BLOCK.has(t) ? `\n\n${inline(n)}\n\n` : inline(n);
    }
  }

  const out = inline(doc.body).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return out || null;
}
