import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

// Envio direto de arquivos (P2P) por WebRTC DataChannel: o arquivo vai de um navegador ao outro sem passar
// pelo servidor, que só repassa a sinalização (POST /api/p2p/:friend). O DTLS do WebRTC cifra o canal.
// Em "Minhas notas" (peer = você) a oferta chega aos seus outros aparelhos e vale o primeiro que aceitar.
// Cada aba tem um `dev` aleatório para separar os aparelhos e ignorar o próprio eco.
const CHUNK = 16 * 1024;
const HIGH_WATER = 1024 * 1024;
const OFFER_TIMEOUT_MS = 5 * 60_000;

export function iceServers() {
  try {
    if (import.meta.env.VITE_ICE_SERVERS) return JSON.parse(import.meta.env.VITE_ICE_SERVERS);
  } catch {}
  return [{ urls: 'stun:stun.l.google.com:19302' }];
}

const rid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);

// status: 'waiting' (enviei, aguardando aceite) | 'offered' (recebi, aguardando eu aceitar) | 'connecting' | 'active' | 'done' | 'error'
export function useP2P(me) {
  const [list, setList] = useState([]);
  const dev = useRef(rid());
  const tr = useRef(new Map()); // id -> estado interno (pc, dc, file, writer...)

  const upd = useCallback((id, patch) => setList((l) => l.map((t) => (t.id === id ? { ...t, ...patch } : t))), []);
  const drop = useCallback((id) => setList((l) => l.filter((t) => t.id !== id)), []);
  const send = (t, type, extra = {}) => api.p2pSignal(t.peer, { type, id: t.id, dev: dev.current, ...extra }).catch(() => {});

  // progresso e taxa de transferência (B/s, suavizada), no máximo ~2x por segundo
  const tick = (id, s, bytes, size) => {
    const now = performance.now();
    if (!s.rate) s.rate = { t: now, b: bytes, v: 0, shown: 0 };
    const r = s.rate;
    if (now - r.shown < 400 && bytes < size) return;
    const dt = (now - r.t) / 1000;
    if (dt > 0) { const inst = (bytes - r.b) / dt; r.v = r.v ? r.v * 0.6 + inst * 0.4 : inst; }
    r.t = now; r.b = bytes; r.shown = now;
    upd(id, { status: 'active', progress: Math.min(1, bytes / size), rate: r.v });
  };

  const close = useCallback((id) => {
    const s = tr.current.get(id);
    if (!s) return;
    clearTimeout(s.timer);
    try { s.dc?.close(); } catch {}
    try { s.pc?.close(); } catch {}
    tr.current.delete(id);
  }, []);

  const fail = useCallback(async (id, msg) => {
    const s = tr.current.get(id);
    try { await s?.writer?.abort?.(); } catch {}
    close(id);
    upd(id, { status: 'error', error: msg });
    setTimeout(() => drop(id), 8000);
  }, [close, upd, drop]);

  const finish = useCallback((id) => {
    close(id);
    upd(id, { status: 'done', progress: 1 });
    setTimeout(() => drop(id), 6000);
  }, [close, upd, drop]);

  const makePc = (t, s, remoteDev) => {
    const pc = new RTCPeerConnection({ iceServers: iceServers() });
    s.pc = pc;
    s.remote = remoteDev;
    s.pending = [];
    s.diag = { local: {}, remote: s.remoteEarly ?? 0 };
    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      const c = e.candidate.candidate, kind = /typ (\w+)/.exec(c)?.[1] ?? '?', mdns = /\.local/.test(c) ? '-mdns' : '';
      s.diag.local[kind + mdns] = (s.diag.local[kind + mdns] ?? 0) + 1;
      send(t, 'ice', { to: remoteDev, data: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (['failed', 'disconnected', 'closed'].includes(pc.connectionState) && tr.current.has(t.id) && s.status !== 'finishing') {
        fail(t.id, pc.connectionState === 'failed' ? `Não foi possível conectar direto (rede restritiva?) [locais: ${JSON.stringify(s.diag.local)}, recebidos: ${s.diag.remote}]` : 'Conexão perdida');
      }
    };
    return pc;
  };

  // ---------- quem envia ----------
  const sendFile = useCallback(async (peer, file) => {
    const t = { id: rid(), peer, dir: 'out', name: file.name, size: file.size, status: 'waiting', progress: 0 };
    setList((l) => [...l, t]);
    const s = { t, file, status: 'waiting', timer: setTimeout(() => { send(t, 'cancel'); fail(t.id, 'Ninguém aceitou'); }, OFFER_TIMEOUT_MS) };
    tr.current.set(t.id, s);
    await send(t, 'offer', { data: { name: file.name, size: file.size, mime: file.type } });
  }, [fail]);

  const startSending = async (t, s, remoteDev) => {
    upd(t.id, { status: 'connecting' });
    const pc = makePc(t, s, remoteDev);
    const dc = pc.createDataChannel('file', { ordered: true });
    s.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = HIGH_WATER / 2;
    dc.onopen = async () => {
      upd(t.id, { status: 'active' });
      dc.send(JSON.stringify({ name: t.name, size: t.size }));
      try {
        for (let off = 0; off < t.size; off += CHUNK) {
          if (!tr.current.has(t.id)) return;
          if (dc.bufferedAmount > HIGH_WATER) await new Promise((r) => { dc.onbufferedamountlow = () => { dc.onbufferedamountlow = null; r(); }; });
          dc.send(await s.file.slice(off, off + CHUNK).arrayBuffer());
          tick(t.id, s, off, t.size);
        }
        s.status = 'finishing';
        upd(t.id, { progress: 1 });
      } catch { fail(t.id, 'Falha ao enviar'); }
    };
    dc.onmessage = (e) => { // o receptor confirma que gravou tudo
      if (typeof e.data === 'string' && e.data === 'ok') finish(t.id);
    };
    await pc.setLocalDescription(await pc.createOffer());
    send(t, 'sdp', { to: remoteDev, data: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
  };

  // ---------- quem recebe ----------
  // Chamado direto do clique em "Aceitar" para o seletor de arquivo contar com o gesto do usuário.
  const accept = useCallback(async (id) => {
    const s = tr.current.get(id);
    const t = s?.t;
    if (!s || !t) return;
    try {
      if (window.showSaveFilePicker) {
        const handle = await window.showSaveFilePicker({ suggestedName: t.name });
        s.writer = await handle.createWritable();
      }
    } catch { return; } // cancelou o "salvar como": segue como oferta pendente
    clearTimeout(s.timer);
    s.mem = s.writer ? null : [];
    s.got = 0;
    upd(id, { status: 'connecting' });
    send(t, 'accept');
  }, []);

  const reject = useCallback((id) => {
    const t = tr.current.get(id)?.t;
    if (t && t.peer !== me) send(t, 'reject'); // em Minhas notas outro aparelho ainda pode aceitar
    close(id);
    drop(id);
  }, [me, close, drop]);

  const cancel = useCallback((id) => {
    const t = tr.current.get(id)?.t;
    if (t) send(t, 'cancel');
    const s = tr.current.get(id);
    try { s?.writer?.abort?.(); } catch {}
    close(id);
    drop(id);
  }, [close, drop]);

  const onChannel = (t, s, dc) => {
    s.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.onmessage = async (e) => {
      try {
        if (typeof e.data === 'string') return; // cabeçalho (nome/tamanho já vieram na oferta)
        s.got += e.data.byteLength;
        if (s.writer) s.queue = (s.queue ?? Promise.resolve()).then(() => s.writer.write(e.data)); else s.mem.push(e.data);
        tick(t.id, s, s.got, t.size);
        if (s.got >= t.size) {
          await s.queue;
          if (s.writer) await s.writer.close();
          else {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob(s.mem));
            a.download = t.name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
          }
          s.status = 'finishing';
          dc.send('ok');
          setTimeout(() => finish(t.id), 500);
        }
      } catch { fail(t.id, 'Falha ao gravar o arquivo'); }
    };
  };

  // ---------- sinais vindos do servidor ----------
  const handle = useCallback(async (ev) => {
    const { type, id, dev: from, to, data } = ev.signal;
    if (from === dev.current) return; // eco do próprio aparelho (Minhas notas)
    if (to && to !== dev.current) return; // endereçado a outro aparelho
    const s = tr.current.get(id);
    const peer = ev.from;
    try {
      if (type === 'offer') {
        if (s) return;
        const t = { id, peer, dir: 'in', name: String(data?.name ?? 'arquivo').slice(0, 200), size: Number(data?.size) || 0, status: 'offered', progress: 0 };
        const st = { t, timer: setTimeout(() => { close(id); drop(id); }, OFFER_TIMEOUT_MS) };
        tr.current.set(id, st);
        setList((l) => [...l, t]);
      } else if (type === 'accept' && s?.file && !s.pc) {
        const t = { id, peer, name: s.file.name, size: s.file.size };
        clearTimeout(s.timer);
        await startSending(t, s, from);
      } else if (type === 'accept' && s && !s.file) { // outro aparelho meu aceitou antes: some daqui
        close(id); drop(id);
      } else if (type === 'reject' && s?.file) {
        fail(id, `${peer === me ? 'O outro aparelho' : peer} recusou`);
      } else if (type === 'cancel' && s) {
        close(id); upd(id, { status: 'error', error: 'Cancelado' }); setTimeout(() => drop(id), 4000);
      } else if (type === 'sdp' && s && !s.file) {
        const t = { id, peer };
        const pc = makePc(t, s, from);
        pc.ondatachannel = (e) => onChannel(s.t, s, e.channel);
        await pc.setRemoteDescription(data);
        for (const c of s.early ?? []) await pc.addIceCandidate(c).catch(() => {});
        await pc.setLocalDescription(await pc.createAnswer());
        send(t, 'sdp', { to: from, data: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
      } else if (type === 'sdp' && s?.file && s.pc) {
        await s.pc.setRemoteDescription(data);
        for (const c of s.pending ?? []) await s.pc.addIceCandidate(c).catch(() => {});
        s.pending = [];
      } else if (type === 'ice' && s) {
        if (s.diag) s.diag.remote++; else s.remoteEarly = (s.remoteEarly ?? 0) + 1;
        if (s.pc?.remoteDescription) await s.pc.addIceCandidate(data).catch(() => {});
        else if (s.file) (s.pending ??= []).push(data);
        else (s.early ??= []).push(data);
      }
    } catch { fail(id, 'Falha na conexão'); }
  }, [me]);

  useEffect(() => () => { [...tr.current.keys()].forEach(close); }, [close]);

  return { transfers: list, sendFile, accept, reject, cancel, handle };
}

const fmtRate = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB/s` : `${Math.round(n / 1e3)} KB/s`);
const fmtEta = (sec) => (sec >= 3600 ? `${Math.floor(sec / 3600)}h${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}` : sec >= 60 ? `${Math.floor(sec / 60)}min${String(Math.round(sec % 60)).padStart(2, '0')}s` : `${Math.max(1, Math.round(sec))}s`);
const fmtSize = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.ceil(n / 1e3)} KB`);

export function P2PPanel({ me, transfers, onAccept, onReject, onCancel }) {
  if (!transfers.length) return null;
  return (
    <div className="p2p-panel">
      {transfers.map((t) => {
        const who = t.peer === me ? 'Minhas notas' : t.peer;
        return (
          <div key={t.id} className={`p2p-item ${t.status}`}>
            <div className="p2p-title">
              {t.dir === 'in' ? `📥 ${who} quer enviar` : `📤 Enviando para ${who}`}
              <b title={t.name}>{t.name}</b> <small>{fmtSize(t.size)}</small>
            </div>
            {t.status === 'offered' && (
              <div className="p2p-actions">
                <button type="button" onClick={() => onAccept(t.id)}>Aceitar</button>
                <button type="button" className="secondary" onClick={() => onReject(t.id)}>Recusar</button>
              </div>
            )}
            {t.status === 'waiting' && <div className="p2p-actions"><span>Aguardando aceitar…</span><button type="button" className="secondary" onClick={() => onCancel(t.id)}>Cancelar</button></div>}
            {(t.status === 'connecting' || t.status === 'active') && (
              <div className="p2p-actions">
                <progress value={t.progress} max="1" />
                <small className="p2p-rate">{t.status === 'active' && t.rate > 0 ? `${Math.round(t.progress * 100)}% · ${fmtRate(t.rate)} · ${fmtEta((t.size * (1 - t.progress)) / t.rate)}` : 'conectando…'}</small>
                <button type="button" className="secondary" onClick={() => onCancel(t.id)}>Cancelar</button>
              </div>
            )}
            {t.status === 'done' && <div className="p2p-actions"><span>✅ Concluído</span></div>}
            {t.status === 'error' && <div className="p2p-actions"><span>⚠️ {t.error}</span></div>}
          </div>
        );
      })}
    </div>
  );
}
