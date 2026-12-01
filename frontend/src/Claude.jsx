import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';
import { Markdown } from './markdown.jsx';
import { speechSupported, setQuiet } from './speech.js';

// O Claude aparece como um "amigo" na lista, para as contas liberadas. O navegador fala direto com o container
// claude-interceptor (pelo nginx, em /claude/): pega um JWT de curta duração no backend, manda em Authorization e
// recebe a resposta em eventos (SSE): texto chegando, arquivos editados, comandos executados.
export const CLAUDE_KEY = '@claude'; // chave da conversa (um login de verdade nunca começa com @)
const ROOT = import.meta.env.BASE_URL.replace(/\/$/, '');
export const TARS_ROUTE = 'tars'; // canal fixo do servidor com a IA que pesquisa nas notas

// Cada conversa com um serviço Claude tem o seu estado (mensagens, fila, conexão). `persist`: guarda a fila no backend (só o Anon Builder).
function makeStore(BASE, persist, server) {
let snap = { allowed: false, ready: false, connected: false, messages: [], live: '', status: { state: 'idle', ahead: 0 }, unread: 0, visible: false, queue: [], paused: false };
const subs = new Set();
const set = (patch) => {
  const before = snap;
  snap = { ...snap, ...(typeof patch === 'function' ? patch(snap) : patch) };
  if (persist && queueSynced && (snap.queue !== before.queue || snap.paused !== before.paused)) saveQueueSoon();
  subs.forEach((f) => f());
};
// a fila fica guardada no servidor (sobrevive a fechar a janela): carrega ao conectar e grava a cada mudança
let queueSynced = false, saveTimer = 0;
function saveQueueSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { api.saveClaudeQueue(snap.queue.map(({ id, text }) => ({ id, text })), snap.paused).catch(() => {}); }, 400);
}
async function loadQueue() {
  try {
    const r = await api.claudeQueue();
    const ids = new Set(r.items.map((q) => q.id));
    snap = { ...snap, queue: [...r.items, ...snap.queue.filter((q) => !ids.has(q.id))], paused: r.paused || snap.paused };
    subs.forEach((f) => f());
    queueSynced = true;
    if (snap.queue.length !== r.items.length) saveQueueSoon(); // havia itens só locais
  } catch {}
}
let abort = null, token = null; // token: { value, exp }

async function freshToken(force = false) {
  if (!force && token && token.exp * 1000 - Date.now() > 60_000) return token.value;
  const r = await api.claudeToken(server); // 401/403/503: sem sessão, sem e-mail confirmado ou recurso desligado
  token = { value: r.token, exp: r.exp };
  return token.value;
}
async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method, headers: { Authorization: `Bearer ${await freshToken()}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `Error ${res.status}`), { status: res.status });
  return json;
}

// lê o fluxo de eventos (SSE) com fetch, porque o EventSource não deixa mandar o cabeçalho Authorization
async function stream(signal, onEvent) {
  const res = await fetch(`${BASE}/events`, { headers: { Authorization: `Bearer ${await freshToken()}` }, signal });
  if (!res.ok || !res.body) throw Object.assign(new Error(`Error ${res.status}`), { status: res.status });
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /^event: (\w+)/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
      if (ev && data) { try { onEvent(ev, JSON.parse(data)); } catch {} }
    }
  }
}

function onEvent(ev, d) {
  if (ev === 'state') { set({ messages: d.messages, live: d.live || '', status: d.status, connected: true }); return pump(); }
  if (ev === 'status') { set({ status: d }); return pump(); }
  if (ev === 'delta') return set((s) => ({ live: d.reset ? '' : s.live + (d.text || '') }));
  if (ev === 'update') return set((s) => ({ messages: s.messages.map((m) => (m.id === d.id ? { ...m, text: d.text } : m)) }));
  if (ev === 'message') {
    return set((s) => (s.messages.some((m) => m.id === d.id) ? {} : {
      messages: [...s.messages, d].slice(-400),
      unread: s.unread + (!s.visible && (d.role === 'assistant' || d.role === 'error') ? 1 : 0),
    }));
  }
  if (ev === 'done' && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try { new Notification(d.ok ? 'Claude finished' : 'Claude stopped', { body: 'See the reply in the chat.', tag: 'claude-done' }); } catch {}
  }
  return undefined;
}

// despacha o próximo da fila quando o Claude está livre
let dispatching = false;
function pump() {
  if (dispatching || snap.paused || !snap.connected || snap.status.state !== 'idle' || !snap.queue.length) return;
  const [next, ...rest] = snap.queue;
  dispatching = true;
  set({ queue: rest });
  // avisa o Claude que ainda há pedidos na fila: ele só faz deploy/restart no último
  const note = persist && rest.length ? `\n\n[Fila do chat: ainda há ${rest.length} pedido(s) na fila depois deste. NÃO rode ./deploy/request (deploy ou restart) agora: faça só as edições, os testes e o commit. O deploy e o restart ficam para o último pedido da fila.]` : '';
  call('POST', '/send', { text: next.text + note })
    .catch((err) => {
      if (err.status === 409) set((s) => ({ queue: [next, ...s.queue] })); // ainda ocupado: volta para a frente e espera o próximo aviso de status
      else set((s) => ({ queue: [next, ...s.queue], paused: true })); // erro de verdade: pausa para a pessoa decidir
    })
    .finally(() => { setTimeout(() => { dispatching = false; pump(); }, 400); });
}

const store = {
  subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
  get: () => snap,
  async connect() {
    if (abort) return;
    const ctl = (abort = new AbortController());
    let wait = 2000;
    while (!ctl.signal.aborted) {
      try {
        await call('GET', '/session'); // 403 = a conta não está na lista do interceptor
        set({ allowed: true, ready: true });
        if (persist && !queueSynced) await loadQueue();
        wait = 2000;
        await stream(ctl.signal, onEvent); // volta quando o token vence ou a conexão cai
      } catch (err) {
        if (ctl.signal.aborted) return;
        if (err.status === 403 || err.status === 401 || err.status === 503) { // sem permissão: nada a mostrar, não insiste
          set({ allowed: false, ready: true, connected: false });
          return;
        }
      }
      set({ connected: false, ready: true });
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 60_000);
    }
  },
  disconnect() {
    abort?.abort(); abort = null; token = null; queueSynced = false; clearTimeout(saveTimer);
    snap = { allowed: false, ready: false, connected: false, messages: [], live: '', status: { state: 'idle', ahead: 0 }, unread: 0, visible: false, queue: [], paused: false };
    subs.forEach((f) => f());
  },
  setVisible(v) { set({ visible: v, ...(v && { unread: 0 }) }); },
  // Pedidos enquanto o atual não termina entram numa fila (aqui no navegador) e seguem sozinhos, um por vez. O servidor aceita um
  // pedido por pessoa de cada vez, então o próximo só sai quando o anterior acaba.
  send: (text) => call('POST', '/send', { text }),
  submit(text) {
    if (snap.status.state === 'idle' && !snap.queue.length && !snap.paused) return call('POST', '/send', { text });
    set((s) => ({ queue: [...s.queue, { id: crypto.randomUUID(), text }] }));
    pump();
    return Promise.resolve();
  },
  removeQueued: (id) => set((s) => ({ queue: s.queue.filter((q) => q.id !== id) })),
  clearQueue: () => set({ queue: [], paused: false }),
  resume() { set({ paused: false }); pump(); },
  async upload(file) { // manda o arquivo cru; devolve { path } (relativo à pasta do projeto)
    const res = await fetch(`${BASE}/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST', headers: { Authorization: `Bearer ${await freshToken()}`, 'Content-Type': file.type || 'application/octet-stream' }, body: file,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
    return json;
  },
  stop: () => { if (snap.queue.length) set({ paused: true }); return call('POST', '/stop', {}); }, // parar o atual também pausa a fila (nada sai sem você ver)
  reset: () => { set({ queue: [], paused: false }); return call('POST', '/reset', {}); },
};
  return store;
}
export const claudeStore = makeStore(`${ROOT}/claude`, true);
// Tars: pesquisa nas notas de UM servidor (container notes-claude). Cada servidor tem a sua conversa; o servidor vai dentro do token.
const tarsStores = new Map();
export const tarsStoreFor = (sid) => { if (!tarsStores.has(sid)) tarsStores.set(sid, makeStore(`${ROOT}/claude-notes`, false, sid)); return tarsStores.get(sid); };
// o serviço de pesquisa está no ar (e a conta tem permissão)?
export async function tarsAvailable(sid) {
  try {
    const r = await api.claudeToken(sid); // token do servidor: vale para qualquer membro
    const res = await fetch(`${ROOT}/claude-notes/session`, { headers: { Authorization: `Bearer ${r.token}` } });
    return res.ok;
  } catch { return false; }
}
export const useClaude = (store = claudeStore) => useSyncExternalStore(store.subscribe, store.get);

// ---------- o Claude na lista de amigos ----------
export function ClaudeFriend({ active, onOpen }) {
  const c = useClaude();
  if (!c.allowed) return null;
  return (
    <li className={active ? 'active' : ''} onClick={onOpen}>
      <span>🤖 Anon Builder</span>
      {c.unread > 0 && <span className="badge">{c.unread}</span>}
    </li>
  );
}

// ---------- a conversa ----------
export function ClaudeChat({ onBack, speak = false, onSpeak, store = claudeStore, title = 'Claude' }) {
  const c = useClaude(store);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const list = useRef(null), stick = useRef(true), input = useRef(null);
  const busy = c.status.state !== 'idle';

  useEffect(() => { store.setVisible(true); return () => store.setVisible(false); }, []);
  useEffect(() => { if (stick.current) list.current?.scrollTo({ top: 1e7 }); }, [c.messages.length, c.live, c.status.state]);
  useEffect(() => { if (!busy) input.current?.focus(); }, [busy]);
  useEffect(() => { if (typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); }, []);

  const run = async (fn) => { setError(''); try { await fn(); return true; } catch (e) { setError(e.message); return false; } };
  const [files, setFiles] = useState([]); // anexos já enviados: { name, path }
  const [uploading, setUploading] = useState(false);
  const picker = useRef(null);
  const attach = async (list) => {
    setError(''); setUploading(true);
    try {
      for (const f of list) {
        if (f.size > 50 * 1024 * 1024) throw new Error(`${f.name}: larger than 50 MB`);
        const out = await store.upload(f);
        setFiles((cur) => [...cur, { name: f.name, path: out.path }]);
      }
    } catch (e) { setError(e.message); } finally { setUploading(false); }
  };
  const submit = async () => {
    const t = text.trim();
    if ((!t && !files.length) || uploading) return;
    const sent = files;
    const msg = [...sent.map((f) => `[arquivo anexado: ${f.path}]`), t || 'Recebeu o arquivo? Veja o que é.'].join('\n');
    setText(''); setFiles([]); stick.current = true;
    if (input.current) input.current.style.height = '';
    if (!(await run(() => store.submit(msg)))) { setText(t); setFiles(sent); } // ocupado: entra na fila e sai sozinho
  };

  // Áudio para o Claude: grava no microfone, o backend transcreve (Whisper) e o texto vai como mensagem para ele.
  const [rec, setRec] = useState(null); // null | { seconds } | 'transcribing'
  const recorder = useRef(null);
  const recording = !!rec && rec !== 'transcribing';
  useEffect(() => { // gravando: nada toca (a voz do Claude não vaza no microfone)
    if (!recording) return undefined;
    setQuiet(true);
    return () => setQuiet(false);
  }, [recording]);
  useEffect(() => () => { const r = recorder.current; if (r) { r.cancelled = true; try { r.mr.stop(); } catch {} } }, []);
  const startRec = async () => {
    if (recorder.current || busy || !c.connected) return;
    setError('');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (err) {
      return setError(err?.name === 'NotAllowedError' ? 'Microphone permission denied' : 'Could not access the microphone');
    }
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 32000 });
    const r = { mr, chunks: [], started: Date.now(), cancelled: false, timer: null };
    recorder.current = r;
    mr.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
    mr.onstop = async () => {
      clearInterval(r.timer);
      stream.getTracks().forEach((t) => t.stop());
      recorder.current = null;
      if (r.cancelled || (Date.now() - r.started) / 1000 < 0.7) return setRec(null);
      setRec('transcribing');
      try {
        const out = await api.transcribe(new Blob(r.chunks, { type: mr.mimeType || mimeType || 'audio/webm' }));
        const said = (out.text || '').trim();
        if (!said) throw new Error('Could not understand the audio. Try again.');
        stick.current = true;
        await store.submit(`[áudio transcrito] ${said}`); // o prefixo avisa o Claude que pode haver erros de transcrição
      } catch (e) {
        setError(e.message);
      } finally {
        setRec(null);
      }
    };
    mr.start(1000);
    setRec({ seconds: 0 });
    r.timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - r.started) / 1000);
      setRec({ seconds });
      if (seconds >= 180) mr.stop();
    }, 500);
  };
  const stopRec = (cancel) => { const r = recorder.current; if (!r) return; r.cancelled = cancel; r.mr.stop(); };
  const fmtSec = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  const status = !c.connected ? 'reconnecting…' : c.status.state === 'running' ? 'working…' : c.status.state === 'queued' ? `queued (${c.status.ahead} ahead)` : 'online';

  return (
    <section className="chat claude-chat">
      <header>
        <button type="button" className="link back" onClick={onBack}>←</button>
        <strong>🤖 {title}<small className={`status${c.connected ? (busy ? ' away' : ' on') : ''}`}>{status}</small></strong>
        {speechSupported && onSpeak && (
          <button type="button" className={`link cl-voice${speak ? ' on' : ''}`} aria-pressed={speak} title={speak ? 'Voice on: replies are read aloud (click to turn off)' : 'Voice off (click to have Claude speak the replies)'} onClick={() => onSpeak(!speak)}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 9v6h4l5 4V5L7 9z" fill="currentColor" />
              {speak ? <path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13" /> : <path d="M16 9l5 6M21 9l-5 6" />}
            </svg>
          </button>
        )}
        {busy && <button type="button" className="secondary danger" onClick={() => run(() => store.stop())}>⏹ Stop</button>}
        <button type="button" className="secondary" disabled={busy} title="Deletes this conversation and starts a new one" onClick={() => window.confirm('Delete the conversation and start over? Claude forgets what you discussed.') && run(() => store.reset())}>New conversation</button>
      </header>
      <p className="cl-notice">Ask here for what you want Claude to change in Anonymous Messenger.  <small>Restricted access: leohotluz@gmail.com and sysware@sysware.com.br.</small></p>
      <div
        className="cl-list" ref={list}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
      >
        {c.messages.length === 0 && !busy && (
          <p className="cl-hint">Ask for a change to the project, for example:  <em>“change the color of the Send button”</em>  or  <em>“explain how the notes work”</em>. It works only in the project folder and commits what it changes.</p>
        )}
        {c.messages.map((m) => {
          if (m.role === 'tool') return <div key={m.id} className="cl-tool" title={new Date(m.ts).toLocaleTimeString()}>{m.text}</div>;
          if (m.role === 'note' || m.role === 'error') return <div key={m.id} className={`cl-note${m.role === 'error' ? ' error' : ''}`}>{m.text}</div>;
          return (
            <div key={m.id} className={`cl-msg ${m.role}`} title={new Date(m.ts).toLocaleString()}>
              {m.role === 'assistant' && <span className="cl-avatar">🤖</span>}
              <div className="cl-bubble">{m.role === 'assistant' ? <div className="md"><Markdown text={m.text} /></div> : m.text}</div>
            </div>
          );
        })}
        {c.live && (
          <div className="cl-msg assistant live"><span className="cl-avatar">🤖</span><div className="cl-bubble"><div className="md"><Markdown text={c.live} /></div></div></div>
        )}
        {c.queue.map((q, i) => (
          <div key={q.id} className="cl-msg user queued">
            <div className="cl-bubble">
              {q.text}
              <small className="cl-queued"> ⏳ queued (#{i + 1}){c.paused ? ' · paused' : ''} <button type="button" className="link" onClick={() => store.removeQueued(q.id)}>remove</button></small>
            </div>
          </div>
        ))}
        {c.paused && c.queue.length > 0 && (
          <div className="cl-note">⏸ Queue paused. <button type="button" className="link" onClick={() => store.resume()}>Resume</button> · <button type="button" className="link" onClick={() => store.clearQueue()}>Clear queue</button></div>
        )}
        {busy && !c.live && (
          <div className="cl-msg assistant"><span className="cl-avatar">🤖</span><div className="cl-bubble typing" aria-label="pensando">{c.status.state === 'queued' ? <small>Esperando a vez ({c.status.ahead} na frente)…</small> : <><i /><i /><i /></>}</div></div>
        )}
      </div>
      {error && <p className="error cl-error">{error}</p>}
      {(files.length > 0 || uploading) && (
        <div className="cl-files">
          {files.map((f) => <span key={f.path} className="cl-file">📎 {f.name} <button type="button" className="link" aria-label="Remove attachment" onClick={() => setFiles((cur) => cur.filter((x) => x.path !== f.path))}>✕</button></span>)}
          {uploading && <span className="cl-file">uploading…</span>}
        </div>
      )}
      <form className="cl-composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { const l = [...e.target.files]; e.target.value = ''; if (l.length) attach(l); }} />
        {!rec && store === claudeStore && <button type="button" className="round secondary cl-attach" title="Send a file to Claude (up to 50 MB)" aria-label="Attach file" disabled={!c.connected || uploading} onClick={() => picker.current?.click()}>📎</button>}
        {rec ? (
          <div className="cl-rec" role="status">
            {recording ? (
              <><i className="cl-rec-dot" /> Gravando {fmtSec(rec.seconds)} <button type="button" className="link" onClick={() => stopRec(true)}>Cancel</button></>
            ) : 'Transcribing the audio…'}
          </div>
        ) : (
          <textarea
            ref={input} rows={1} value={text} disabled={!c.connected} maxLength={20000}
            placeholder={!c.connected ? 'Connecting to Claude…' : busy ? 'Claude is working… what you send goes to the queue' : 'Ask Claude for something…'}
            onChange={(e) => { setText(e.target.value); e.target.style.height = '0'; e.target.style.height = `${Math.min(e.target.scrollHeight, 200)}px`; }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
          />
        )}
        {(!text.trim() && !files.length) || rec ? (
          <button
            type="button" className={`round cl-mic${recording ? ' on' : ''}`} aria-label={recording ? 'Stop and send the audio' : 'Record audio for Claude'}
            title={recording ? 'Stop and send' : 'Record audio: it is transcribed (Whisper) and sent to Claude as text'}
            disabled={!c.connected || rec === 'transcribing' || typeof MediaRecorder === 'undefined'}
            onClick={() => (recording ? stopRec(false) : startRec())}
          >
            {recording ? (
              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" /><path d="M5 11a7 7 0 0014 0M12 18v3" /></svg>
            )}
          </button>
        ) : (
          <button type="submit" className="round" title={busy ? 'Add to queue' : 'Send'} aria-label={busy ? 'Add to queue' : 'Send'} disabled={!c.connected || uploading || (!text.trim() && !files.length)}>{busy ? '⏳' : '➤'}</button>
        )}
      </form>
    </section>
  );
}

// conversa do canal Tars de um servidor: conecta ao abrir e desconecta ao sair (o histórico fica no serviço)
export function TarsChat({ sid, onBack }) {
  const store = tarsStoreFor(sid);
  useEffect(() => { store.connect(); return () => store.disconnect(); }, [store]);
  return <ClaudeChat store={store} title="Tars" onBack={onBack} />;
}
