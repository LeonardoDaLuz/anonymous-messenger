// Depois do Whisper, o texto passa pelo Claude (claude-interceptor, rota /punctuate) só para arrumar a pontuação. Ele não pode mudar as
// palavras: se a resposta tiver palavras diferentes das originais (ignorando acento, maiúsculas e pontuação), descartamos e fica o texto do Whisper.
// Sem permissão, serviço fora do ar ou lento: devolve a transcrição original, sem avisar nada (a pontuação é um extra).
import { api } from './api.js';

const BASE = `${import.meta.env.BASE_URL.replace(/\/$/, '')}/claude`;
let token = null; // { value, exp }
async function freshToken() {
  if (token && token.exp * 1000 - Date.now() > 60_000) return token.value;
  const r = await api.claudeToken();
  token = { value: r.token, exp: r.exp };
  return token.value;
}
const key = (w) => w.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const words = (s) => s.split(/\s+/).filter(Boolean);
let blocked = 0; // depois de um 403/404, não insiste por um tempo (conta sem acesso ou serviço antigo)

// r = { text, segments?: [[ini, fim, texto], ...] } -> o mesmo formato, com a pontuação corrigida (ou r intacto)
export async function polishTranscript(r) {
  try {
    if (Date.now() < blocked) return r;
    const segs = Array.isArray(r?.segments) && r.segments.length ? r.segments : null;
    const orig = segs ? segs.map((s) => String(s[2] ?? '').trim()).join(' ') : String(r?.text ?? '').trim();
    if (!orig) return r;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 120_000);
    let res;
    try {
      res = await fetch(`${BASE}/punctuate`, { method: 'POST', headers: { Authorization: `Bearer ${await freshToken()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: orig }), signal: ctl.signal });
    } finally { clearTimeout(timer); }
    if (res.status === 403 || res.status === 404 || res.status === 401) { blocked = Date.now() + 10 * 60_000; return r; }
    if (!res.ok) return r;
    const out = String((await res.json()).text ?? '').trim();
    const a = words(orig), b = words(out);
    if (!out || a.length !== b.length || a.some((w, i) => key(w) !== key(b[i]))) return r; // mudou as palavras: não confia
    if (!segs) return { ...r, text: out };
    let at = 0;
    const next = segs.map((s) => { // devolve as palavras corrigidas para cada trecho (os horários do karaokê continuam valendo)
      const n = words(String(s[2] ?? '')).length;
      const piece = b.slice(at, at + n).join(' ');
      at += n;
      return [s[0], s[1], /^\s/.test(String(s[2] ?? '')) ? ` ${piece}` : piece];
    });
    return { ...r, text: out, segments: next };
  } catch {
    return r;
  }
}
