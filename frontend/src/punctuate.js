// Depois do Whisper, o texto passa pelo Claude (claude-interceptor, rota /punctuate) para arrumar a pontuação e separar palavras emendadas. Ele
// não pode reescrever a fala: se as letras da resposta não baterem com as originais (veja punctAlign.js), descartamos e fica o texto do Whisper.
// Sem permissão, serviço fora do ar ou lento: devolve a transcrição original, sem atrapalhar o envio (a pontuação é um extra; o motivo vai ao console).
import { api } from './api.js';
import { sameSpeech, spread } from './punctAlign.js';

const BASE = `${import.meta.env.BASE_URL.replace(/\/$/, '')}/claude`;
let token = null; // { value, exp }
async function freshToken() {
  if (token && token.exp * 1000 - Date.now() > 60_000) return token.value;
  const r = await api.claudeToken();
  token = { value: r.token, exp: r.exp };
  return token.value;
}
let blocked = 0; // depois de um 403/404, não insiste por um tempo (conta sem acesso ou serviço antigo)

// r = { text, segments?: [[ini, fim, texto], ...] } -> o mesmo formato, com o texto corrigido (ou r intacto)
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
    if (!res.ok) {
      console.warn(`pontuação indisponível (${res.status})`);
      if ([401, 403, 404].includes(res.status)) blocked = Date.now() + 60_000;
      return r;
    }
    const out = String((await res.json()).text ?? '').trim();
    if (!out || !sameSpeech(orig, out)) { console.warn('pontuação descartada: o texto devolvido não bate com o que foi dito'); return r; }
    return { ...r, text: out, ...(segs && { segments: spread(segs, out) }) };
  } catch (err) {
    console.warn('pontuação falhou:', err?.message ?? err);
    return r;
  }
}
