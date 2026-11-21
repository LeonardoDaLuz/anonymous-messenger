// Cliente do download por link (YouTube, X/Twitter, Instagram): pede ao servidor para preparar e abre o endereço de streaming como download.
// O estado de cada link (preparando / escolher idioma / iniciado / erro) fica aqui, para o botão do painel da mensagem, o aviso embaixo dela e a
// janela de escolha do idioma do áudio mostrarem o mesmo.
import { useSyncExternalStore } from 'react';
import { api } from './api.js';
import { embedOf } from './embeds.js';

const IDLE = { phase: 'idle', error: '', name: '' };
let states = new Map(); // url -> { phase: 'working' | 'choose' | 'done' | 'error', error, name, id?, audios? }
const subs = new Set();
const set = (url, v) => { states = new Map(states); if (v) states.set(url, v); else states.delete(url); subs.forEach((f) => f()); };
const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };

// Link para baixar a partir do texto de uma mensagem (só quando há um vídeo do YouTube, post do X/Twitter ou do Instagram)
export function downloadUrlOf(text) {
  const e = typeof text === 'string' ? embedOf(text) : null;
  if (!e) return null;
  if (e.kind === 'youtube') return `https://www.youtube.com/watch?v=${e.id}`;
  if (e.kind === 'tweet') return `https://x.com/i/status/${e.id}`;
  if (e.kind === 'instagram') return `https://www.instagram.com/${e.type}/${e.code}/`;
  return null;
}

function begin(url, id, name, audio) {
  const a = document.createElement('a');
  a.href = api.ytdlStreamUrl(id, audio); // o navegador baixa direto da resposta em andamento (o arquivo não fica guardado no servidor)
  a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  set(url, { phase: 'done', error: '', name });
  setTimeout(() => { if (states.get(url)?.phase === 'done') set(url, null); }, 8000);
}

export async function downloadFromLink(url) {
  const cur = states.get(url)?.phase;
  if (cur === 'working' || cur === 'choose') return;
  set(url, { phase: 'working', error: '', name: '' });
  try {
    const { id, name, audios } = await api.ytdlStart(url);
    if (audios?.length > 1) set(url, { phase: 'choose', error: '', name, id, audios }); // vários idiomas de áudio: pergunta qual
    else begin(url, id, name);
  } catch (err) {
    set(url, { phase: 'error', error: err.message, name: '' });
    setTimeout(() => { if (states.get(url)?.phase === 'error') set(url, null); }, 15000);
  }
}

// escolha do idioma do áudio (key = faixa) ou desistência (key = null)
export function chooseAudio(url, key) {
  const s = states.get(url);
  if (s?.phase !== 'choose') return;
  if (key) begin(url, s.id, s.name, key);
  else { api.ytdlCancel(s.id).catch(() => {}); set(url, null); }
}

export const useDownloadState = (url) => useSyncExternalStore(subscribe, () => states.get(url) ?? IDLE);
// a escolha de idioma pendente (se houver): { url, name, audios }
const choiceOf = () => { for (const [url, s] of states) if (s.phase === 'choose') return { url, name: s.name, audios: s.audios }; return null; };
let lastChoice = null;
export const useAudioChoice = () => useSyncExternalStore(subscribe, () => {
  const c = choiceOf();
  if (!c) { lastChoice = null; return null; }
  if (lastChoice && lastChoice.url === c.url && lastChoice.audios === c.audios) return lastChoice; // mesmo objeto: evita renderizar sem necessidade
  lastChoice = c;
  return c;
});
