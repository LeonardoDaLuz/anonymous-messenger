// Lista completa de emojis (emojibase, em português) com nomes e palavras-chave para a busca.
// Carregada só quando o seletor abre, num arquivo à parte, para não pesar o app.
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
let loading = null;

export function loadEmojis() {
  loading ??= Promise.all([
    import('emojibase-data/pt/compact.json'),
    import('emojibase-data/pt/messages.json'),
  ]).then(([d, m]) => {
    const names = {};
    for (const g of m.default.groups) names[g.order] = g.message;
    const groups = [];
    const byGroup = {};
    const all = [];
    for (const e of d.default) {
      if (e.group === undefined || e.group === 2) continue; // sem grupo (letras de bandeira) e componentes (tons de pele soltos)
      const item = { e: e.unicode, k: norm([e.label, ...(e.tags || [])].join(' ')) };
      all.push(item);
      if (!byGroup[e.group]) { byGroup[e.group] = { name: names[e.group] || '', items: [] }; groups.push(byGroup[e.group]); }
      byGroup[e.group].items.push(item);
    }
    return { groups, all };
  });
  loading.catch(() => { loading = null; });
  return loading;
}

export const searchEmojis = (data, q) => {
  const words = norm(q).split(/\s+/).filter(Boolean);
  return data.all.filter((x) => words.every((w) => x.k.includes(w))).slice(0, 300);
};
