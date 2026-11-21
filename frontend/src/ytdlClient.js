// Cliente do download por link (YouTube, X/Twitter, Instagram): pede ao servidor para preparar e abre o endereço de streaming como download.
// O estado de cada link (preparando / iniciado / erro) fica aqui, para o botão do painel da mensagem e o aviso embaixo dela mostrarem o mesmo.
import { useSyncExternalStore } from 'react';
import { api } from './api.js';
import { embedOf } from './embeds.js';

const IDLE = { phase: 'idle', error: '', name: '' };
let states = new Map(); // url -> { phase: 'working' | 'done' | 'error', error, name }
const subs = new Set();
const set = (url, v) => { states = new Map(states); if (v) states.set(url, v); else states.delete(url); subs.forEach((f) => f()); };

// Link para baixar a partir do texto de uma mensagem (só quando há um vídeo do YouTube, post do X/Twitter ou do Instagram)
export function downloadUrlOf(text) {
  const e = typeof text === 'string' ? embedOf(text) : null;
  if (!e) return null;
  if (e.kind === 'youtube') return `https://www.youtube.com/watch?v=${e.id}`;
  if (e.kind === 'tweet') return `https://x.com/i/status/${e.id}`;
  if (e.kind === 'instagram') return `https://www.instagram.com/${e.type}/${e.code}/`;
  return null;
}

export async function downloadFromLink(url) {
  if (states.get(url)?.phase === 'working') return;
  set(url, { phase: 'working', error: '', name: '' });
  try {
    const { id, name } = await api.ytdlStart(url);
    const a = document.createElement('a');
    a.href = api.ytdlStreamUrl(id); // o navegador baixa direto da resposta em andamento (o arquivo não fica guardado no servidor)
    a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    set(url, { phase: 'done', error: '', name });
    setTimeout(() => { if (states.get(url)?.phase === 'done') set(url, null); }, 8000);
  } catch (err) {
    set(url, { phase: 'error', error: err.message, name: '' });
    setTimeout(() => { if (states.get(url)?.phase === 'error') set(url, null); }, 15000);
  }
}

export const useDownloadState = (url) => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => states.get(url) ?? IDLE);
