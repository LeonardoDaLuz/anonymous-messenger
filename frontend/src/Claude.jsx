import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';
import { Markdown } from './markdown.jsx';
import { speechSupported } from './speech.js';

// O Claude aparece como um "amigo" na lista, para as contas liberadas. O navegador fala direto com o container
// claude-interceptor (pelo nginx, em /claude/): pega um JWT de curta duração no backend, manda em Authorization e
// recebe a resposta em eventos (SSE): texto chegando, arquivos editados, comandos executados.
export const CLAUDE_KEY = '@claude'; // chave da conversa (um login de verdade nunca começa com @)
const BASE = `${import.meta.env.BASE_URL.replace(/\/$/, '')}/claude`;

let snap = { allowed: false, ready: false, connected: false, messages: [], live: '', status: { state: 'idle', ahead: 0 }, unread: 0, visible: false };
const subs = new Set();
const set = (patch) => { snap = { ...snap, ...(typeof patch === 'function' ? patch(snap) : patch) }; subs.forEach((f) => f()); };
let abort = null, token = null; // token: { value, exp }

async function freshToken(force = false) {
  if (!force && token && token.exp * 1000 - Date.now() > 60_000) return token.value;
  const r = await api.claudeToken(); // 401/403/503: sem sessão, sem e-mail confirmado ou recurso desligado
  token = { value: r.token, exp: r.exp };
  return token.value;
}
async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method, headers: { Authorization: `Bearer ${await freshToken()}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `Erro ${res.status}`), { status: res.status });
  return json;
}

// lê o fluxo de eventos (SSE) com fetch, porque o EventSource não deixa mandar o cabeçalho Authorization
async function stream(signal, onEvent) {
  const res = await fetch(`${BASE}/events`, { headers: { Authorization: `Bearer ${await freshToken()}` }, signal });
  if (!res.ok || !res.body) throw Object.assign(new Error(`Erro ${res.status}`), { status: res.status });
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
  if (ev === 'state') return set({ messages: d.messages, live: d.live || '', status: d.status, connected: true });
  if (ev === 'status') return set({ status: d });
  if (ev === 'delta') return set((s) => ({ live: d.reset ? '' : s.live + (d.text || '') }));
  if (ev === 'update') return set((s) => ({ messages: s.messages.map((m) => (m.id === d.id ? { ...m, text: d.text } : m)) }));
  if (ev === 'message') {
    return set((s) => (s.messages.some((m) => m.id === d.id) ? {} : {
      messages: [...s.messages, d].slice(-400),
      unread: s.unread + (!s.visible && (d.role === 'assistant' || d.role === 'error') ? 1 : 0),
    }));
  }
  if (ev === 'done' && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try { new Notification(d.ok ? 'Claude terminou' : 'Claude parou', { body: 'Veja a resposta no chat.', tag: 'claude-done' }); } catch {}
  }
  return undefined;
}

export const claudeStore = {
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
    abort?.abort(); abort = null; token = null;
    snap = { allowed: false, ready: false, connected: false, messages: [], live: '', status: { state: 'idle', ahead: 0 }, unread: 0, visible: false };
    subs.forEach((f) => f());
  },
  setVisible(v) { set({ visible: v, ...(v && { unread: 0 }) }); },
  send: (text) => call('POST', '/send', { text }),
  stop: () => call('POST', '/stop', {}),
  reset: () => call('POST', '/reset', {}),
};
export const useClaude = () => useSyncExternalStore(claudeStore.subscribe, claudeStore.get);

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
export function ClaudeChat({ onBack, speak = false, onSpeak }) {
  const c = useClaude();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const list = useRef(null), stick = useRef(true), input = useRef(null);
  const busy = c.status.state !== 'idle';

  useEffect(() => { claudeStore.setVisible(true); return () => claudeStore.setVisible(false); }, []);
  useEffect(() => { if (stick.current) list.current?.scrollTo({ top: 1e7 }); }, [c.messages.length, c.live, c.status.state]);
  useEffect(() => { if (!busy) input.current?.focus(); }, [busy]);
  useEffect(() => { if (typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); }, []);

  const run = async (fn) => { setError(''); try { await fn(); return true; } catch (e) { setError(e.message); return false; } };
  const submit = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setText(''); stick.current = true;
    if (!(await run(() => claudeStore.send(t)))) setText(t);
  };
  const status = !c.connected ? 'reconectando…' : c.status.state === 'running' ? 'trabalhando…' : c.status.state === 'queued' ? `na fila (${c.status.ahead} na frente)` : 'online';

  return (
    <section className="chat claude-chat">
      <header>
        <button type="button" className="link back" onClick={onBack}>←</button>
        <strong>🤖 Claude<small className={`status${c.connected ? (busy ? ' away' : ' on') : ''}`}>{status}</small></strong>
        {speechSupported && onSpeak && (
          <button type="button" className={`link cl-voice${speak ? ' on' : ''}`} aria-pressed={speak} title={speak ? 'Voz ligada: as respostas são lidas em voz alta (clique para desligar)' : 'Voz desligada (clique para o Claude falar as respostas)'} onClick={() => onSpeak(!speak)}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 9v6h4l5 4V5L7 9z" fill="currentColor" />
              {speak ? <path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13" /> : <path d="M16 9l5 6M21 9l-5 6" />}
            </svg>
          </button>
        )}
        {busy && <button type="button" className="secondary danger" onClick={() => run(() => claudeStore.stop())}>⏹ Parar</button>}
        <button type="button" className="secondary" disabled={busy} title="Apaga esta conversa e começa outra" onClick={() => window.confirm('Apagar a conversa e começar do zero? O Claude esquece o que vocês falaram.') && run(() => claudeStore.reset())}>Nova conversa</button>
      </header>
      <p className="cl-notice">Peça aqui o que você quer que o Claude modifique no Anonymous Messenger. <small>Acesso restrito a leohotluz@gmail.com e sysware@sysware.com.br.</small></p>
      <div
        className="cl-list" ref={list}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
      >
        {c.messages.length === 0 && !busy && (
          <p className="cl-hint">Peça uma mudança no projeto, por exemplo: <em>“troque a cor do botão Enviar”</em> ou <em>“explique como funcionam as notas”</em>. Ele trabalha só na pasta do projeto e faz o commit do que mudar.</p>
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
        {busy && !c.live && (
          <div className="cl-msg assistant"><span className="cl-avatar">🤖</span><div className="cl-bubble typing" aria-label="pensando">{c.status.state === 'queued' ? <small>Esperando a vez ({c.status.ahead} na frente)…</small> : <><i /><i /><i /></>}</div></div>
        )}
      </div>
      {error && <p className="error cl-error">{error}</p>}
      <form className="cl-composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <textarea
          ref={input} rows={1} value={text} disabled={!c.connected} maxLength={20000}
          placeholder={!c.connected ? 'Conectando ao Claude…' : busy ? 'Claude trabalhando…' : 'Peça algo ao Claude…'}
          onChange={(e) => { setText(e.target.value); e.target.style.height = '0'; e.target.style.height = `${Math.min(e.target.scrollHeight, 200)}px`; }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
        />
        <button type="submit" className="round" title="Enviar" aria-label="Enviar" disabled={!c.connected || busy || !text.trim()}>➤</button>
      </form>
    </section>
  );
}
