// Transmissão de tela ao vivo no chat (WebRTC, direto entre os navegadores: o vídeo nunca passa pelo servidor).
//
//  - Quem transmite escolhe o que mostrar (aba, janela ou tela inteira; microfone opcional). O chat recebe uma mensagem-bloco
//    {k:'live', id} e, quem quiser, clica em "Assistir": o espectador manda um pedido ("req") ao transmissor, que cria uma conexão
//    só para ele e manda a oferta; a resposta e os candidatos ICE seguem pelo servidor (POST /api/live), que apenas repassa.
//  - Um transmissor aceita até MAX_VIEWERS espectadores ao mesmo tempo (cada um recebe um fluxo próprio, então a internet de quem
//    transmite limita).
//  - Parar encerra as conexões, avisa os espectadores e marca a mensagem como "encerrada". Não há corte nem edição do vídeo.
import { useSyncExternalStore } from 'react';
import { api } from './api.js';
import { captureDisplay } from './screenRecorder.js';
import { iceServers } from './p2p.jsx';

const MAX_VIEWERS = 4;
const OFFER_TIMEOUT_MS = 15_000;
const rid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);

// estado visível para a interface
let state = { broadcast: null, watching: {} }; // broadcast: { id, key, startedAt, stream, viewers } | null ; watching: liveId -> { status, stream?, error? }
const subs = new Set();
const set = (patch) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
const setWatch = (id, w) => set({ watching: w ? { ...state.watching, [id]: w } : Object.fromEntries(Object.entries(state.watching).filter(([k]) => k !== id)) });

let handlers = { announce: null, end: null }; // App: announce(key, channel, liveId) -> id da mensagem; end(key, messageId, liveId)
let me = null;
let cap = null; // captura (stream, cleanup)
const peers = new Map(); // transmissor: `${viewerLogin}:${vid}` -> { pc, to, server }
const watchers = new Map(); // espectador: liveId -> { pc, vid, to, server, pending: [], timer }

const sendSignal = (body) => api.liveSignal(body).catch(() => {});

// ---------------------------------------------------------------- transmissor
async function start({ key, channel, server, surface }) {
  if (state.broadcast) throw new Error('Você já está transmitindo');
  cap = await captureDisplay(surface);
  const id = rid();
  const [video] = cap.stream.getVideoTracks();
  if (video) video.contentHint = 'detail'; // tela: prioriza nitidez ao invés de fluidez
  cap.display.getVideoTracks()[0].addEventListener('ended', () => stop()); // "Parar de compartilhar" do navegador
  set({ broadcast: { id, key, channel, server, startedAt: Date.now(), stream: cap.stream, viewers: 0, messageId: null, audio: audioView() } });
  try {
    const messageId = await handlers.announce(key, channel, id);
    if (state.broadcast?.id === id) set({ broadcast: { ...state.broadcast, messageId } });
  } catch (err) {
    teardown();
    throw err;
  }
  return { micDenied: cap.micDenied };
}

const audioView = () => ({ mic: cap.mic, desktop: cap.desktop, hasDesktop: cap.hasDesktop, micDenied: cap.micDenied });
async function setMic(on) { if (!cap) return; await cap.setMic(on); if (state.broadcast) set({ broadcast: { ...state.broadcast, audio: audioView() } }); }
function setDesktop(on) { if (!cap) return; cap.setDesktop(on); if (state.broadcast) set({ broadcast: { ...state.broadcast, audio: audioView() } }); }

function teardown() {
  for (const { pc } of peers.values()) { try { pc.close(); } catch {} }
  peers.clear();
  cap?.cleanup();
  cap = null;
  set({ broadcast: null });
}

async function stop() {
  const b = state.broadcast;
  if (!b) return;
  for (const p of peers.values()) sendSignal({ to: p.to, ...(p.server && { server: p.server }), type: 'end', id: b.id, vid: p.vid });
  teardown();
  try { await handlers.end?.(b.key, b.messageId, b.id, b.startedAt); } catch {}
}

async function onViewerRequest(from, sig, server) {
  const b = state.broadcast;
  if (!b || b.id !== sig.id || !cap) return; // não é esta aba que transmite: ignora (outras abas/aparelhos meus também recebem)
  if (peers.size >= MAX_VIEWERS) return sendSignal({ to: from, ...(server && { server }), type: 'full', id: b.id, vid: sig.vid });
  const k = `${from}:${sig.vid}`;
  if (peers.has(k)) return;
  const pc = new RTCPeerConnection({ iceServers: iceServers() });
  peers.set(k, { pc, to: from, server, vid: sig.vid });
  set({ broadcast: { ...b, viewers: peers.size } });
  cap.stream.getTracks().forEach((t) => pc.addTrack(t, cap.stream));
  pc.onicecandidate = (e) => e.candidate && sendSignal({ to: from, ...(server && { server }), type: 'ice', id: b.id, vid: sig.vid, data: e.candidate.toJSON() });
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) dropViewer(k);
  };
  try {
    await pc.setLocalDescription(await pc.createOffer());
    sendSignal({ to: from, ...(server && { server }), type: 'offer', id: b.id, vid: sig.vid, data: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
  } catch { dropViewer(k); }
}

function dropViewer(k) {
  const p = peers.get(k);
  if (!p) return;
  try { p.pc.close(); } catch {}
  peers.delete(k);
  if (state.broadcast) set({ broadcast: { ...state.broadcast, viewers: peers.size } });
}

// ---------------------------------------------------------------- espectador
function watch({ id, from, server }) {
  if (watchers.has(id)) return;
  const vid = rid();
  const pc = new RTCPeerConnection({ iceServers: iceServers() });
  const w = { pc, vid, to: from, server, pending: [], remoteSet: false, timer: 0 };
  watchers.set(id, w);
  setWatch(id, { status: 'connecting' });
  pc.ontrack = (e) => {
    const stream = e.streams[0] ?? new MediaStream([e.track]);
    clearTimeout(w.timer);
    setWatch(id, { status: 'live', stream });
  };
  pc.onicecandidate = (e) => e.candidate && sendSignal({ to: from, ...(server && { server }), type: 'ice', id, vid, data: e.candidate.toJSON() });
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(pc.connectionState) && watchers.get(id) === w) finishWatch(id, 'ended');
  };
  w.timer = setTimeout(() => { if (watchers.get(id) === w && state.watching[id]?.status === 'connecting') finishWatch(id, 'error', 'A transmissão não respondeu (talvez já tenha terminado).'); }, OFFER_TIMEOUT_MS);
  sendSignal({ to: from, ...(server && { server }), type: 'req', id, vid });
}

function finishWatch(id, status, error) {
  const w = watchers.get(id);
  if (!w) return;
  clearTimeout(w.timer);
  try { w.pc.close(); } catch {}
  watchers.delete(id);
  setWatch(id, status === 'idle' ? null : { status, error });
}

function leave(id) {
  const w = watchers.get(id);
  if (w) sendSignal({ to: w.to, ...(w.server && { server: w.server }), type: 'end', id, vid: w.vid });
  finishWatch(id, 'idle');
}

async function onSignalForViewer(sig) {
  const w = watchers.get(sig.id);
  if (!w || sig.vid !== w.vid) return;
  if (sig.type === 'offer') {
    await w.pc.setRemoteDescription(sig.data);
    w.remoteSet = true;
    for (const c of w.pending.splice(0)) await w.pc.addIceCandidate(c).catch(() => {});
    await w.pc.setLocalDescription(await w.pc.createAnswer());
    sendSignal({ to: w.to, ...(w.server && { server: w.server }), type: 'answer', id: sig.id, vid: w.vid, data: { type: w.pc.localDescription.type, sdp: w.pc.localDescription.sdp } });
  } else if (sig.type === 'ice') {
    if (w.remoteSet) await w.pc.addIceCandidate(sig.data).catch(() => {}); else w.pending.push(sig.data);
  } else if (sig.type === 'end') finishWatch(sig.id, 'ended');
  else if (sig.type === 'full') finishWatch(sig.id, 'error', 'A transmissão está cheia (máximo de 4 espectadores).');
}

async function onSignalForStreamer(from, sig) {
  const k = `${from}:${sig.vid}`;
  const p = peers.get(k);
  if (!p) return;
  if (sig.type === 'answer') await p.pc.setRemoteDescription(sig.data).catch(() => {});
  else if (sig.type === 'ice') await p.pc.addIceCandidate(sig.data).catch(() => {});
  else if (sig.type === 'end') dropViewer(k);
}

// evento 'live' do WebSocket: { from, server?, signal: { type, id, vid?, data? } }
function onEvent(ev) {
  const sig = ev.signal;
  if (!sig) return;
  Promise.resolve().then(() => {
    if (sig.type === 'req') return onViewerRequest(ev.from, sig, ev.server);
    if (state.broadcast?.id === sig.id) return onSignalForStreamer(ev.from, sig);
    return onSignalForViewer(sig);
  }).catch(() => {});
}

// ao sair da conta
function reset() {
  for (const id of [...watchers.keys()]) finishWatch(id, 'idle');
  if (state.broadcast) teardown();
}

export const live = {
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  get: () => state,
  setHandlers: (h) => { handlers = { ...handlers, ...h }; },
  setMe: (login) => { me = login; },
  start, stop, setMic, setDesktop, watch, leave, onEvent, reset,
  get me() { return me; },
};
export const useLive = () => useSyncExternalStore(live.subscribe, live.get);
