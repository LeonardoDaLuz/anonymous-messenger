// Conferência e redistribuição do texto que o Claude devolve (sem dependências, para dar para testar).
// O Claude pode pontuar, usar maiúsculas, acentuar, SEPARAR palavras emendadas e juntar palavras partidas; não pode reescrever o que foi dito:
// as LETRAS (sem acento, espaço e pontuação) têm de ser praticamente as mesmas.
const letters = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const words = (s) => s.split(/\s+/).filter(Boolean);
const TOLERANCE = 0.03; // até 3% das letras diferentes (correções pontuais)

// distância de edição limitada a `max` (em faixa diagonal, rápida mesmo em textos longos); devolve max + 1 se passar disso
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  // cada linha guarda só a faixa j = i-max .. i+max (posição k = j - i + max); um vetor reaproveitado por linha
  const width = 2 * max + 1, out = max + 1;
  let prev = new Int32Array(width).fill(out), cur = new Int32Array(width);
  for (let j = 0; j <= Math.min(b.length, max); j++) prev[j + max] = j;
  for (let i = 1; i <= a.length; i++) {
    cur.fill(out);
    let best = out;
    const from = Math.max(0, i - max), to = Math.min(b.length, i + max), c = a.charCodeAt(i - 1);
    for (let j = from; j <= to; j++) {
      const k = j - i + max;
      let v;
      if (j === 0) v = i;
      else {
        v = prev[k] + (c === b.charCodeAt(j - 1) ? 0 : 1); // diagonal
        if (k + 1 < width && prev[k + 1] + 1 < v) v = prev[k + 1] + 1; // apagou
        if (k > 0 && cur[k - 1] + 1 < v) v = cur[k - 1] + 1; // inseriu
      }
      cur[k] = v;
      if (v < best) best = v;
    }
    if (best > max) return out;
    [prev, cur] = [cur, prev];
  }
  return prev[b.length - a.length + max];
}

export function sameSpeech(orig, out) {
  const a = letters(orig), b = letters(out);
  if (!a || !b) return false;
  const max = Math.max(2, Math.floor(a.length * TOLERANCE));
  return a === b || distance(a, b, max) <= max;
}

// devolve o texto corrigido a cada trecho (os horários do karaokê continuam valendo): cada palavra vai para o trecho onde cai o meio dela,
// medido em letras (proporcional, porque o total pode mudar um pouco)
export function spread(segs, out) {
  const sizes = segs.map((s) => letters(String(s[2] ?? '')).length);
  const total = sizes.reduce((x, y) => x + y, 0) || 1;
  const toks = words(out), outTotal = toks.reduce((n, w) => n + letters(w).length, 0) || 1;
  const ends = []; let acc = 0;
  for (const n of sizes) { acc += n; ends.push(acc / total); }
  const pieces = segs.map(() => []);
  let at = 0, seg = 0;
  for (const w of toks) {
    const n = letters(w).length, middle = (at + n / 2) / outTotal;
    while (seg < segs.length - 1 && middle > ends[seg]) seg++;
    pieces[seg].push(w);
    at += n;
  }
  return segs.map((s, i) => [s[0], s[1], `${/^\s/.test(String(s[2] ?? '')) ? ' ' : ''}${pieces[i].join(' ')}`]);
}
