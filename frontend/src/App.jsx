import { Fragment, createContext, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api, convApi, setUnauthorizedHandler } from './api.js';
import { takeShare } from './share.js';
import GifPicker from './GifPicker.jsx';
import StickerPicker from './StickerPicker.jsx';
import SoundPicker from './SoundPicker.jsx';
import { loadFavs, saveFavs, loadRecent, pushRecent } from './favorites.js';
import ErrorBoundary from './ErrorBoundary.jsx';
import { useCall } from './useCall.js';
import { blockUpdate } from './updater.js';
import { disablePush, enablePush, notify, notifyLocal, syncPush } from './push.js';
import { loadSettings, saveSettings, shouldNotifyOnline, markNotifiedOnline, loadTranscriptOverrides, saveTranscriptOverrides } from './settings.js';
import { embedOf, splitLinks } from './embeds.js';
import { Markdown, hasMarkdown } from './markdown.jsx';
import { htmlToMarkdown } from './htmlToMd.js';
import { shakeScreen } from './nudge.js';
import Sonic from './Sonic.jsx';
import { mascotBus } from './mascotBus.js';
import { shatter, unshatter } from './shatter.js';
import { loadEmojis, searchEmojis } from './emojiData.js';
import { speak, playAudio, speechSupported, loadBehavior, saveBehavior, setQuiet, quiet, claimManual, releaseManual } from './speech.js';
import { syncNotifyKeys, clearNotifyKeys } from './notifyKeys.js';
import './playback.js'; // só uma coisa toca por vez
import CameraCapture from './CameraCapture.jsx';
import ImageEditor from './ImageEditor.jsx';
import { readerStore, ReaderHost } from './EpubReader.jsx';
import { outbox } from './outbox.js';
import { downloadUrlOf, downloadFromLink, useDownloadState, chooseAudio, useAudioChoice } from './ytdlClient.js';
import { screenRec, useScreenRec, screenRecordingSupported } from './screenRecorder.js';
import ScreenRecReview from './ScreenRecReview.jsx';
import { live, useLive } from './live.js';
import { LiveBlock, LocationCard, LocationConfirm, AudioToggles } from './LiveUI.jsx';
import { net, useNet } from './net.js';
import { hasHevc, assertMediaFile, audioMessage, fileMime, fileType, hasPreview, isVideoMime, playMime, cryptoAvailable, decryptText, deriveKey, encryptText, fetchDecryptedBlob, gifToDataUrl, imageToDataUrl, makeThumb, mediaOf, messageOf, forwardBody, previewOf, decryptStream, uploadFile, withReply } from './crypto.js';
import { avatarBlob, gifAvatarOk } from './avatar.js';
import { typeIn } from './typewriter.js';
import { startClockSync } from './clock.js';
import { THEMES, getTheme, setTheme } from './themes.js';
import Select from './Select.jsx';
import ImageViewer from './ImageViewer.jsx';
import { polishTranscript } from './punctuate.js';
import { NotesSearch, NotesTree, NotePage, copyText, useNotes, createNote, noteIdOf, noteRoute } from './Notes.jsx';
import { ClaudeChat, ClaudeFriend, CLAUDE_KEY, TARS_ROUTE, TarsChat, claudeStore, tarsStoreFor, tarsAvailable, useClaude } from './Claude.jsx';
import { fightBus } from './Fight.jsx';
import { ChessLayer, GameInviteButton, GameIcon, GAMES, chessStore, chessWith, useChess } from './Chess.jsx';
import { BoardsList, BoardPage, boardOf, boardRoute, DEFAULT_COLS, TODO_KEY } from './Board.jsx';
import { transcribingStore, trackTranscription } from './transcribe.js';
import { useP2P, P2PPanel } from './p2p.jsx';

const EMOJIS = [...'😀😃😄😁😆😅😂🤣🙂😉😊😇🥰😍🤩😘😋😛😜🤪🤔🤨😐😑😶🙄😏😒😞😔😟😕🙁😮😲😳🥺😢😭😤😠😡🤬🤯😱😨😰😥😓🤗🤭🤫😴🤤😷🤒🤕🤢🤮🥳😎🤓🧐👍👎👌✌️🤞🤟🤘👏🙌🙏💪👋🤝👀🧠❤️🧡💛💚💙💜🖤💔💕💖🔥✨🎉🎂🎁💯✅❌⚠️❓❗💤💩👻💀🤖🐶🐱🐭🐸🐵🍕🍔🍟🍺☕⚽🎮🎵🚀🌈☀️🌙⭐🗿'.matchAll(/\p{Extended_Pictographic}(?:\uFE0F)?(?:\u200D\p{Extended_Pictographic}\uFE0F?)*/gu)].map((m) => m[0]);

// login -> versão do avatar enviado (quem não tem aparece com a inicial numa cor derivada do login)
const AvatarsCtx = createContext({});
const hueOf = (s) => {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % 360;
};
function Avatar({ login, size = 40 }) {
  const v = useContext(AvatarsCtx)[login];
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [v]);
  const img = v && !broken;
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.45, ...(!img && { background: `hsl(${hueOf(login)} 45% 40%)` }) }} aria-hidden="true">
      {img ? <img src={api.avatarUrl(login, v)} alt="" onError={() => setBroken(true)} /> : [...login][0]?.toUpperCase()}
    </span>
  );
}

const ICON = {
  camera: 'M9 2L7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2h-3.17L15 2H9zm3 15c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z',
  download: 'M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z',
  forward: 'M14 9V5l7 7-7 7v-4.1c-5 0-8.5 1.6-11 5.1 1-5 4-10 11-11z',
  refresh: 'M17.65 6.35A7.96 7.96 0 0012 4a8 8 0 108 8h-2a6 6 0 11-1.76-4.24L13 11h7V4l-2.35 2.35z',
  smile: 'M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm3.5-9c.83 0 1.5-.67 1.5-1.5S16.33 8 15.5 8 14 8.67 14 9.5s.67 1.5 1.5 1.5zm-7 0c.83 0 1.5-.67 1.5-1.5S9.33 8 8.5 8 7 8.67 7 9.5 7.67 11 8.5 11zm3.5 6.5c2.33 0 4.31-1.46 5.11-3.5H6.89c.8 2.04 2.78 3.5 5.11 3.5z',
  reply: 'M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z',
  edit: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z',
  trash: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
  close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
};
// Escolha dos destinos de uma mensagem encaminhada (amigos, servidores e as suas notas), com busca.
function ForwardDialog({ friends, servers, me, labels, onCancel, onSend }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(null); // { key: % } enquanto envia
  const items = [
    { key: me, name: '📝 My notes' },
    ...friends.map((f) => ({ key: f, name: labels[f] ? `${labels[f]} · ${f}` : f })),
    ...(servers ?? []).map((s) => ({ key: serverKey(s.id), name: `# ${s.name}` })),
  ].filter((i) => i.name.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (k) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [busy]);
  const go = () => { setBusy({}); onSend(picked, (k, p) => setBusy((b) => ({ ...b, [k]: p }))); };
  return (
    <div className="share-overlay" onClick={() => !busy && onCancel()}>
      <div className="share-box forward-box" role="dialog" aria-label="Forward message" onClick={(e) => e.stopPropagation()}>
        <h3>Forward to…</h3>
        <input type="search" autoFocus placeholder="Search conversation" value={q} onChange={(e) => setQ(e.target.value)} disabled={!!busy} />
        <ul className="forward-list">
          {items.map((i) => (
            <li key={i.key} onClick={() => !busy && toggle(i.key)}>
              <label><input type="checkbox" checked={picked.includes(i.key)} readOnly disabled={!!busy} /> <span>{i.name}</span></label>
              {busy && picked.includes(i.key) && <small>{busy[i.key] != null ? `${busy[i.key]}%` : '…'}</small>}
            </li>
          ))}
          {!items.length && <li className="share-what">Nothing found</li>}
        </ul>
        <div className="paste-actions">
          <button type="button" className="secondary" onClick={onCancel} disabled={!!busy}>Cancel</button>
          <button type="button" onClick={go} disabled={!picked.length || !!busy}>{busy ? 'Forwarding…' : `Forward${picked.length ? ` (${picked.length})` : ''} ➤`}</button>
        </div>
      </div>
    </div>
  );
}

// Opções do servidor (engrenagem ao lado do nome)
function ServerSettingsDialog({ server, isOwner, onTemp, onCopyId, onClose }) {
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <div className="share-overlay" onClick={onClose}>
      <div className="share-box server-settings-box" role="dialog" aria-label="Server settings" onClick={(e) => e.stopPropagation()}>
        <h3>Server settings · {server.name}</h3>
        <div className="opt-group">
          <label className="opt">
            <input type="checkbox" checked={!!server.tempNotes} disabled={!isOwner} onChange={(e) => onTemp(e.target.checked)} />
            <span>Temporary notes</span>
          </label>
          <small className="hint">
            Notes are kept inside the backend container instead of the persistent volume, so they are lost whenever that container is rebuilt.
            {!isOwner && ' Only the server owner can change this.'}
          </small>
        </div>
        <div className="opt-group">
          <span>Server ID</span>
          <small className="hint"><code>{server.id}</code> <button type="button" className="link" onClick={onCopyId}>copy</button></small>
        </div>
        <div className="paste-actions">
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// Escolha dos amigos que entram no servidor (sem precisar do e-mail deles)
function AddMembersDialog({ friends, labels, members, onAdd, onCancel }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const items = friends.filter((f) => !members.includes(f)).map((f) => ({ key: f, name: labels[f] ? `${labels[f]} · ${f}` : f })).filter((i) => i.name.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (k) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [busy]);
  const go = async () => { setBusy(true); await onAdd(picked); setBusy(false); };
  return (
    <div className="share-overlay" onClick={() => !busy && onCancel()}>
      <div className="share-box forward-box" role="dialog" aria-label="Add members" onClick={(e) => e.stopPropagation()}>
        <h3>Add friends to the server</h3>
        <input type="search" autoFocus placeholder="Search friends" value={q} onChange={(e) => setQ(e.target.value)} disabled={busy} />
        <ul className="forward-list">
          {items.map((i) => (
            <li key={i.key} onClick={() => !busy && toggle(i.key)}>
              <label><input type="checkbox" checked={picked.includes(i.key)} readOnly disabled={busy} /> <span>{i.name}</span></label>
            </li>
          ))}
          {!items.length && <li className="share-what">{friends.some((f) => !members.includes(f)) ? 'Nothing found' : 'All your friends are already on this server'}</li>}
        </ul>
        <div className="paste-actions">
          <button type="button" className="secondary" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" onClick={go} disabled={!picked.length || busy}>{busy ? 'Adding…' : `Add${picked.length ? ` (${picked.length})` : ''}`}</button>
        </div>
      </div>
    </div>
  );
}

// Níveis de reconhecimento do Whisper (escolhidos por conversa): mais preciso = mais lento (a transcrição roda em CPU).
const WHISPER_LEVELS = [
  { id: 'normal', name: 'Fast', info: 'The fastest; good for clear audio.' },
  { id: 'alto', name: 'High', info: 'More accurate, with a bit more waiting time.' },
  { id: 'maximo', name: 'Maximum (default)', info: 'Larger model: the most accurate, but it can take several minutes on long audio.' },
];

// Escolha do nível para refazer a transcrição de um áudio.
function ReprocessDialog({ current, onPick, onCancel }) {
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <div className="share-overlay" onClick={onCancel}>
      <div className="share-box" role="dialog" aria-label="Reprocess transcript" onClick={(e) => e.stopPropagation()}>
        <h3>Reprocess the transcript</h3>
        <p className="share-what">Choose the quality. Higher levels take longer, and the current text is replaced when it finishes.</p>
        <ul className="forward-list">
          {WHISPER_LEVELS.map((l) => (
            <li key={l.id} onClick={() => onPick(l.id)}>
              <span><b>{l.name}</b>{l.id === current && ' · this conversation\'s level'}<br /><small>{l.info}</small></span>
            </li>
          ))}
        </ul>
        <div className="paste-actions"><button type="button" className="secondary" onClick={onCancel}>Cancel</button></div>
      </div>
    </div>
  );
}

// Status de envio de uma mensagem que ainda não chegou ao servidor (veja outbox.js)
function SendStatus({ item }) {
  const secs = Math.max(0, Math.ceil((item.nextAt - Date.now()) / 1000));
  const fmt = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`);
  if (item.state === 'failed') {
    return (
      <small className="send-status failed" role="status">
        ❌ Não foi possível enviar{item.error ? ` (${item.error})` : ''}
        <button type="button" className="link" onClick={() => outbox.retryNow(item.cid)}>Try again</button>
        <button type="button" className="link" onClick={() => outbox.cancel(item.cid)}>Discard</button>
      </small>
    );
  }
  if (item.state === 'waiting') {
    return (
      <small className="send-status waiting" role="status">
        ⏳ No connection to the server: retrying in {fmt(secs)}{item.attempts > 1 ? ` · attempt ${item.attempts + 1}` : ''}
        <button type="button" className="link" onClick={() => outbox.retryNow(item.cid)}>Try now</button>
        <button type="button" className="link" onClick={() => outbox.cancel(item.cid)}>Cancel</button>
      </small>
    );
  }
  return null; // enviando normalmente: nada a mostrar (só os avisos de espera e de falha aparecem)
}

// Confirmação do que foi colado (Ctrl+V): mostra a imagem/vídeo antes de enviar. Enter envia, Esc cancela.
function PasteConfirm({ file, onSend, onCancel }) {
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const isImg = file.type.startsWith('image/'), isVid = file.type.startsWith('video/');
  return (
    <div className="share-overlay paste-overlay" onClick={onCancel}>
      <div className="share-box paste-confirm" role="dialog" aria-label="Send what was pasted?" onClick={(e) => e.stopPropagation()}>
        <h3>Send what you pasted?</h3>
        {isImg ? <img src={url} alt="Preview of the pasted image" /> : isVid ? <video src={url} controls muted playsInline /> : <p className="share-what">📎 {file.name || 'file'} · {fmtSize(file.size)}</p>}
        <div className="paste-actions">
          <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
          <button type="button" autoFocus onClick={onSend}>Send ➤</button>
        </div>
      </div>
    </div>
  );
}

// Este aparelho é um celular/tablet? (o servidor mostra o ícone de celular aos amigos quando você só está online assim)
const isMobileDevice = () => navigator.userAgentData?.mobile ?? (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const PhoneIcon = () => (
  <svg className="phone-ico" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="Online on mobile">
    <title>Online on mobile</title>
    <rect x="7" y="2.5" width="10" height="19" rx="2" />
    <path d="M11 18.5h2" />
  </svg>
);
// "Está olhando esta conversa agora": o amigo está com a janela em foco e a conversa com você aberta.
const Icon = ({ name }) => <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d={ICON[name]} /></svg>;

// "Hoje às 14:05" / "27/10/2026 14:05"
function stamp(ts) {
  const d = new Date(ts);
  const clock = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `Today at ${clock}` : `${d.toLocaleDateString()} ${clock}`;
}
const GROUP_MS = 5 * 60 * 1000; // mensagens seguidas do mesmo autor dentro disso ficam agrupadas

function AuthScreen({ onAuth }) {
  const [mode, setMode] = useState('login'); // login | register | pending | forgot
  const [login, setLogin] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [unverifiedEmail, setUnverifiedEmail] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setInfo('');
    setUnverifiedEmail('');
    try {
      if (mode === 'register') {
        if (password.length < 6) throw new Error('The password must be at least 6 characters');
        await api.register(login, email, password);
        setMode('pending');
      } else {
        const res = await api.login(login, password);
        onAuth(res.login);
      }
    } catch (err) {
      setError(err.message);
      if (err.status === 403) setUnverifiedEmail(login.includes('@') ? login : '');
    }
  };

  const resend = async (to) => {
    setInfo('');
    try {
      await api.resendConfirmation(to);
      setInfo('If the email exists and is not confirmed, we sent a new link.');
    } catch (err) {
      setError(err.message);
    }
  };

  const sendReset = async (e) => {
    e.preventDefault();
    setError('');
    setInfo('');
    try {
      await api.forgotPassword(email);
      setInfo('If this email is registered, we sent a link to create a new password (check your spam too).');
    } catch (err) {
      setError(err.message);
    }
  };

  if (mode === 'forgot') {
    return (
      <form className="auth" onSubmit={sendReset}>
        <h1>Recover password</h1>
        <input placeholder="Account email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        {error && <p className="error">{error}</p>}
        {info && <p>{info}</p>}
        <button type="submit">Send link</button>
        <button type="button" className="link" onClick={() => { setMode('login'); setError(''); setInfo(''); }}>Back</button>
      </form>
    );
  }

  if (mode === 'pending') {
    return (
      <div className="auth">
        <h1>Confirm your email</h1>
        <p>We sent a confirmation link to  <b>{email}</b>. Open it to activate the account and sign in automatically.</p>
        <p className="hint">It may take a few minutes and land in the spam folder.</p>
        {info && <p>{info}</p>}
        {error && <p className="error">{error}</p>}
        <button type="button" onClick={() => resend(email)}>Resend email</button>
        <button type="button" className="link" onClick={() => { setMode('login'); setError(''); setInfo(''); }}>Back</button>
      </div>
    );
  }

  return (
    <form className="auth" onSubmit={submit}>
      <h1>Anonymous Messenger</h1>
      <input
        placeholder={mode === 'login' ? 'Email or username' : 'Username'}
        value={login}
        onChange={(e) => setLogin(e.target.value)}
        autoFocus
      />
      {mode === 'register' && (
        <input placeholder="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      )}
      <input placeholder="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
      {error && <p className="error">{error}</p>}
      {info && <p>{info}</p>}
      {unverifiedEmail && <button type="button" className="link" onClick={() => resend(unverifiedEmail)}>Resend confirmation email</button>}
      <button type="submit">{mode === 'login' ? 'Sign in' : 'Create account'}</button>
      {mode === 'login' && <button type="button" className="link" onClick={() => { setMode('forgot'); setError(''); setInfo(''); }}>Forgot password</button>}
      <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}>
        {mode === 'login' ? 'Sign up' : 'I already have an account'}
      </button>
    </form>
  );
}

const fmtSize = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`);
const AUTO_LOAD_BYTES = 8 * 1024 * 1024; // até aqui o vídeo/GIF carrega sozinho; acima, só ao clicar

// Vídeo/GIF guardado como arquivo cifrado: baixa os bytes, decifra no navegador e toca. Acima de
// PLAY_LIMIT (200 MB) não toca: vira um arquivo para baixar, decifrado em stream pelo service worker.
function FileMedia({ media, conv, secret, saltA, saltB, onZoom, extra }) {
  const f = media.file;
  const [url, setUrl] = useState(null);
  const [loaded, setLoaded] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unplayable, setUnplayable] = useState(false); // navegador não decodifica o vídeo (ex.: .mov em HEVC)
  const made = useRef(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; if (made.current) URL.revokeObjectURL(made.current); };
  }, []);

  const load = async () => {
    setError('');
    setBusy(true);
    try {
      const key = await deriveKey(secret, saltA, saltB);
      const blob = await fetchDecryptedBlob({
        url: conv.fileUrl(f.id), fid: f.id, key, size: f.size, mime: playMime(f.mime),
        onProgress: (b) => alive.current && setLoaded(b),
      });
      if (!alive.current) return;
      made.current = URL.createObjectURL(blob);
      setUrl(made.current);
    } catch (err) {
      if (alive.current) setError(err.message);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const save = async () => {
    setError('');
    try {
      // Chrome/Edge no computador: pergunta onde salvar e grava o arquivo decifrado direto no disco, bloco a bloco
      // (sem service worker e sem juntar tudo na memória). Precisa ser chamado já no clique.
      let out = null;
      if (window.showSaveFilePicker) {
        try {
          const handle = await window.showSaveFilePicker({ suggestedName: f.name });
          out = await handle.createWritable();
        } catch (err) {
          if (err.name === 'AbortError') return;
          out = null;
        }
      }
      setBusy(true);
      const key = await deriveKey(secret, saltA, saltB);
      if (out) {
        try {
          const res = await fetch(conv.fileUrl(f.id));
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not download the file');
          await decryptStream(res.body, {
            fid: f.id, key, size: f.size,
            onPlain: (p) => out.write(p),
            onProgress: (b) => alive.current && setLoaded(b),
          });
          await out.close();
        } catch (err) {
          await out.abort().catch(() => {});
          throw err;
        }
      } else {
        // sem acesso direto ao disco (celular, Firefox, Safari): decifra na memória e baixa de uma vez
        const blob = await fetchDecryptedBlob({
          url: conv.fileUrl(f.id), fid: f.id, key, size: f.size, mime: 'application/octet-stream',
          onProgress: (b) => alive.current && setLoaded(b),
        });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = f.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  useEffect(() => {
    if (f.playable && f.size <= AUTO_LOAD_BYTES && secret && !url) load();
  }, [f.id, secret]);

  if (url && !unplayable) {
    return isVideoMime(f.mime)
      ? (
        <video
          src={url} controls loop playsInline preload="metadata"
          style={f.w && f.h ? { aspectRatio: `${f.w} / ${f.h}` } : undefined}
          onError={() => setUnplayable(true)}
          // som sem imagem (videoWidth 0): o navegador não decodifica o vídeo, quase sempre HEVC/H.265 de iPhone; mostra o aviso e o botão de baixar
          onLoadedMetadata={(e) => { if (e.currentTarget.duration > 0 && e.currentTarget.videoWidth === 0) setUnplayable(true); }}
        />
      )
      : <img src={url} alt="GIF" onClick={() => onZoom(url)} />;
  }
  const icon = f.generic ? '📎' : isVideoMime(f.mime) ? '🎬' : '🖼️';
  const canPlay = f.playable && !unplayable;
  const fmtDur = (n) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
  const pct = Math.min(100, Math.floor((loaded / f.size) * 100));
  if (f.thumb) {
    // miniatura com botão no meio: ▶ carrega e toca; ⬇ (arquivo grande) baixa decifrado em stream
    return (
      <div>
        <button
          type="button"
          className="file-thumb"
          style={f.w && f.h ? { aspectRatio: `${f.w} / ${f.h}`, width: `${Math.round(Math.min(480, (480 * f.w) / f.h))}px` } : undefined}
          disabled={busy}
          title={f.name}
          onClick={canPlay ? load : save}
        >
          <img src={f.thumb} alt={f.name} />
          <span className="play">{busy ? `${pct}%` : canPlay ? '▶' : '⬇'}</span>
          <span className="meta">{f.duration ? `${fmtDur(f.duration)} · ` : ''}{fmtSize(f.size)}</span>
        </button>
        {unplayable && <small className="hint">This browser cannot display the picture of this video (almost always HEVC/H.265, common in iPhone videos); download it to watch in another player.</small>}
        {!f.playable && <small className="hint">Grande demais para tocar aqui (máx. {fmtSize(200 * 1024 * 1024)}); baixa já decifrado.</small>}
        {error && <small className="error">{error}</small>}
      </div>
    );
  }
  return (
    <div className="file-card">
      <span>{icon} {f.name} · {fmtSize(f.size)}</span>
      {unplayable && <small>This browser cannot display the picture of this video (almost always HEVC/H.265, common in iPhone videos); download it to watch in another player.</small>}
      {canPlay ? (
        <button type="button" disabled={busy} onClick={load}>
          {busy ? `Downloading… ${Math.min(100, Math.floor((loaded / f.size) * 100))}%` : `▶ Load ${isVideoMime(f.mime) ? 'video' : 'GIF'}`}
        </button>
      ) : (
        <>
          {!f.generic && !f.playable && <small>Grande demais para tocar aqui (máx. {fmtSize(200 * 1024 * 1024)}). É baixado já decifrado.</small>}
          <div className="file-actions">
            {extra}
            <button type="button" disabled={busy} onClick={save}>{busy ? `Downloading… ${pct}%` : '⬇ Download'}</button>
          </div>
        </>
      )}
      {error && <small className="error">{error}</small>}
    </div>
  );
}

// Arquivo .html recebido: é decifrado no navegador e mostrado dentro do balão, num iframe isolado (veja
// public/sandbox.js e o CSP de /sandbox.html no nginx.conf): sem scripts, sem rede e sem acesso ao app; o CSS do
// arquivo fica preso no iframe. Acima de 1 MB vira arquivo comum para baixar.
const HTML_PREVIEW_MAX = 50 * 1024 * 1024, HTML_MAX_HEIGHT = 60000; // o quadro cresce até mostrar tudo, sem rolagem; este teto só evita altura absurda // acima de AUTO_LOAD_BYTES (8 MB) só carrega ao clicar
const isHtmlFile = (f) => f.generic && f.size <= HTML_PREVIEW_MAX && (f.mime === 'text/html' || /\.html?$/i.test(f.name));

// Arquivo .epub: o balão mostra o arquivo com um botão "Ler"; ao clicar ele é decifrado e abre o leitor em tela cheia.
const EPUB_MAX = 150 * 1024 * 1024;
const isEpubFile = (f) => f.generic && f.size <= EPUB_MAX && (f.mime === 'application/epub+zip' || /\.epub$/i.test(f.name));
// .md abre no mesmo leitor (o Markdown vira páginas, como num livro)
const isPdfFile = (f) => f.generic && f.size <= 150 * 1024 * 1024 && (f.mime === 'application/pdf' || /\.pdf$/i.test(f.name));
const isMdFile = (f) => f.generic && f.size <= 20 * 1024 * 1024 && /\.(md|markdown)$/i.test(f.name);

function EpubCard({ media, conv, secret, saltA, saltB, onZoom }) {
  const f = media.file;
  const kind = isMdFile(f) ? 'md' : isPdfFile(f) ? 'pdf' : 'epub';
  const blobRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [error, setError] = useState('');
  // PDF: por padrão abre como PDF (páginas originais); "como livro" (texto convertido) é opcional
  const read = async (as = kind) => {
    if (!secret) return setError('Enter the conversation key to open');
    setError('');
    try {
      if (!blobRef.current) {
        setBusy(true);
        const key = await deriveKey(secret, saltA, saltB);
        blobRef.current = await fetchDecryptedBlob({ url: conv.fileUrl(f.id), fid: f.id, key, size: f.size, mime: kind === 'md' ? 'text/markdown' : kind === 'pdf' ? 'application/pdf' : 'application/epub+zip', onProgress: (b) => setPct(Math.min(100, Math.floor((b / f.size) * 100))) });
      }
      readerStore.open({ blob: blobRef.current, name: f.name, id: f.id, kind: as }); // o leitor fica no topo do app e pode ser minimizado
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <FileMedia
        media={media} conv={conv} secret={secret} saltA={saltA} saltB={saltB} onZoom={onZoom}
        extra={kind === 'pdf' ? (
          <>
            <button type="button" className="epub-read" disabled={busy} onClick={() => read('pdfview')}>{busy ? `Opening… ${pct}%` : '📄 Open PDF'}</button>
            <button type="button" className="secondary" disabled={busy} title="Converts the text into book pages (optional)" onClick={() => read('pdf')}>📖 Read as book</button>
          </>
        ) : <button type="button" className="epub-read" disabled={busy} onClick={() => read()}>{busy ? `Opening… ${pct}%` : '📖 Read'}</button>}
      />
      {error && <small className="error">{error}</small>}
    </div>
  );
}

function HtmlPreview({ media, conv, secret, saltA, saltB }) {
  const f = media.file;
  const frame = useRef(null), blobRef = useRef(null);
  const [html, setHtml] = useState(null);
  const [height, setHeight] = useState(120);
  const [error, setError] = useState('');
  const [go, setGo] = useState(f.size <= AUTO_LOAD_BYTES); // arquivos grandes esperam o clique

  useEffect(() => {
    if (!secret || !go) return undefined;
    let alive = true;
    (async () => {
      try {
        const key = await deriveKey(secret, saltA, saltB);
        const blob = await fetchDecryptedBlob({ url: conv.fileUrl(f.id), fid: f.id, key, size: f.size, mime: 'text/html' });
        const text = await blob.text();
        if (alive) { blobRef.current = blob; setHtml(text); }
      } catch (err) {
        if (alive) setError(err.message);
      }
    })();
    return () => { alive = false; };
  }, [f.id, secret, go]);

  useEffect(() => { // altura enviada pela moldura (o app não enxerga dentro dela)
    const onMsg = (e) => {
      if (e.source === frame.current?.contentWindow && e.data?.k === 'h' && Number.isFinite(e.data.h)) setHeight(Math.max(40, Math.min(e.data.h, 20000)));
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  const download = () => {
    if (!blobRef.current) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blobRef.current);
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  };

  return (
    <div className="html-preview">
      {html !== null && (
        <iframe
          ref={frame} title={f.name} sandbox="allow-scripts" referrerPolicy="no-referrer"
          src={`${import.meta.env.BASE_URL}sandbox.html`}
          style={{ height: Math.min(height, HTML_MAX_HEIGHT) }}
          onLoad={() => frame.current?.contentWindow?.postMessage({ html }, '*')}
        />
      )}
      <div className="bar">
        <span>📄 {f.name}</span>
        {html === null && !error && (go ? <small>Loading…</small> : <button type="button" className="link" onClick={() => setGo(true)}>▶ Mostrar HTML ({fmtSize(f.size)})</button>)}
        {html !== null && <button type="button" className="link" onClick={download}>⬇ Download</button>}
      </div>
      {error && <small className="error">{error}</small>}
    </div>
  );
}

// Página aberta pelo link de recuperação: define a nova senha e já entra.
function ResetPassword({ token, onAuth }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      if (password.length < 6) throw new Error('The password must be at least 6 characters');
      const res = await api.resetPassword(token, password);
      history.replaceState(null, '', import.meta.env.BASE_URL);
      onAuth(res.login);
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <form className="auth" onSubmit={submit}>
      <h1>New password</h1>
      <input placeholder="New password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
      {error && <p className="error">{error}</p>}
      <button type="submit">Save and sign in</button>
      <button type="button" className="link" onClick={() => { history.replaceState(null, '', import.meta.env.BASE_URL); location.reload(); }}>Cancel</button>
    </form>
  );
}

// Página aberta pelo link do e-mail: confirma, já entra com a sessão e segue para o app.
function ConfirmEmail({ token, onAuth }) {
  const [state, setState] = useState('loading'); // loading | ok | error
  const [message, setMessage] = useState('');
  useEffect(() => {
    api.confirmEmail(token).then(
      (res) => {
        setState('ok');
        setTimeout(() => {
          history.replaceState(null, '', import.meta.env.BASE_URL);
          onAuth(res.login);
        }, 1500);
      },
      (err) => { setState('error'); setMessage(err.message); }
    );
  }, [token, onAuth]);
  return (
    <div className="auth">
      <h1>Anonymous Messenger</h1>
      {state === 'loading' && <p>Confirming email…</p>}
      {state === 'ok' && <p>Email confirmed! Signing in…</p>}
      {state === 'error' && (
        <>
          <p className="error">{message}</p>
          <button type="button" onClick={() => { history.replaceState(null, '', import.meta.env.BASE_URL); location.reload(); }}>
            Go to sign in
          </button>
        </>
      )}
    </div>
  );
}

// YouTube e posts do X são carregados direto ao exibir a mensagem (o provedor vê o IP de quem lê).
// Botão "Download the video" no painel de ações do balão (mensagens com link do YouTube, X/Twitter ou Instagram) e o aviso embaixo da mensagem
function DlButton({ url }) {
  const st = useDownloadState(url);
  const working = st.phase === 'working' || st.phase === 'choose';
  return (
    <button type="button" title={working ? 'Preparing the download…' : 'Download the video (MP4)'} aria-label="Download the video" disabled={working} onClick={() => downloadFromLink(url)}>
      {working ? <i className="reproc-spinner" /> : <Icon name="download" />}
    </button>
  );
}
// Janela para escolher o idioma do áudio quando o vídeo tem mais de uma faixa (português primeiro, depois inglês)
function YtAudioDialog() {
  const c = useAudioChoice();
  useEffect(() => {
    if (!c) return undefined;
    const key = (e) => { if (e.key === 'Escape') chooseAudio(c.url, null); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [c?.url]);
  if (!c) return null;
  return (
    <div className="share-overlay" onClick={() => chooseAudio(c.url, null)}>
      <div className="share-box" role="dialog" aria-label="Audio language" onClick={(e) => e.stopPropagation()}>
        <h3>Which language should the audio be downloaded in?</h3>
        <p className="share-what">{c.name}</p>
        <ul className="forward-list">
          {c.audios.map((a, i) => (
            <li key={a.key} onClick={() => chooseAudio(c.url, a.key)}>
              <span><b>{a.label}</b>{i === 0 && ' · suggested'}</span>
            </li>
          ))}
        </ul>
        <div className="paste-actions"><button type="button" className="secondary" onClick={() => chooseAudio(c.url, null)}>Cancel</button></div>
      </div>
    </div>
  );
}

function DlNote({ url }) {
  const st = useDownloadState(url);
  if (st.phase === 'done') return <small className="embed-dl-note ok">⬇ Download iniciado: {st.name}</small>;
  if (st.phase === 'error') return <small className="embed-dl-note error" role="alert">{st.error}</small>;
  return null;
}

function EmbedCard({ embed }) {
  const tweet = embed.kind === 'tweet', insta = embed.kind === 'instagram', trello = embed.kind === 'trello';
  const src = tweet
    ? `https://platform.twitter.com/embed/Tweet.html?id=${embed.id}&theme=dark&dnt=true`
    : trello
      ? `https://trello.com/embed/${embed.type}?id=${embed.id}`
      : insta
      ? `https://www.instagram.com/${embed.type}/${embed.code}/embed/`
      : `https://www.youtube-nocookie.com/embed/${embed.id}?rel=0${embed.start ? `&start=${embed.start}` : ''}`;
  const frame = (
    <iframe
      className={`embed ${tweet ? 'tweet' : insta ? 'insta' : trello ? `trello trello-${embed.type}` : 'yt'}`}
      src={src}
      title={tweet ? 'X/Twitter post' : insta ? 'Instagram post' : trello ? 'Trello' : 'YouTube video'}
      loading="lazy"
      allow={tweet || insta || trello ? '' : 'encrypted-media; picture-in-picture; fullscreen'}
      allowFullScreen={!tweet && !insta && !trello}
      referrerPolicy="strict-origin-when-cross-origin"
    />
  );
  return frame;
}

function Linkified({ text }) {
  return splitLinks(text).map((part, i) => part.link
    ? <a key={i} href={part.href} target="_blank" rel="noopener noreferrer nofollow" className={part.app ? 'app-link' : undefined}>{part.text}</a>
    : part.text);
}

const AUDIO_SPEEDS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4];
const loadSpeed = () => {
  try { const v = Number(localStorage.getItem('am:audioSpeed')); return AUDIO_SPEEDS.includes(v) ? v : 1; } catch { return 1; }
};
const fmtDuration = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

// Mensagem de voz: ícone de play à esquerda (com a duração embaixo) e o texto transcrito ao lado.
function VoiceMessage({ media, pending }) {
  const audio = useRef(null);
  const [on, setOn] = useState(false);
  const [duration, setDuration] = useState(media.duration);
  const [speed, setSpeed] = useState(loadSpeed);
  const segRefs = useRef([]);
  // preenche cada trecho do texto conforme o ponto atual do áudio
  // cada trecho é dividido em palavras; o tempo é distribuído pelo nº de caracteres, então só as
  // palavras (e portanto a linha) que estão sendo ditas se preenchem
  const words = useMemo(() => {
    let prevEnd = 0; // garante tempos em ordem, sem sobreposição entre trechos
    return (media.segments || []).flatMap(([a0, b0, t]) => {
      const a = Math.max(a0, prevEnd);
      const b = Math.max(b0, a + 0.05);
      prevEnd = b;
      const ws = t.match(/\S+\s*/g) || [];
      const total = ws.reduce((n, w) => n + w.length, 0) || 1;
      let c = 0;
      return ws.map((w) => {
        const start = a + ((b - a) * c) / total;
        c += w.length;
        return { w, start, end: a + ((b - a) * c) / total };
      });
    });
  }, [media.segments]);
  // Agrupa as palavras por linha visual (medindo o layout) e preenche UMA linha por vez: linhas
  // anteriores ficam cheias, a atual enche da esquerda para a direita, as seguintes ficam vazias.
  const lines = useRef(null);
  const measure = useCallback(() => {
    const out = [];
    let top = null;
    words.forEach((w, i) => {
      const el = segRefs.current[i];
      if (!el) return;
      if (top === null || Math.abs(el.offsetTop - top) > 4) { out.push({ idx: [], start: w.start }); top = el.offsetTop; }
      const l = out[out.length - 1];
      l.idx.push(i);
      l.end = w.end;
    });
    out.forEach((l) => {
      const first = segRefs.current[l.idx[0]];
      const last = segRefs.current[l.idx[l.idx.length - 1]];
      l.left = first.offsetLeft;
      l.width = Math.max(1, last.offsetLeft + last.offsetWidth - first.offsetLeft);
    });
    lines.current = out;
  }, [words]);
  useEffect(() => {
    lines.current = null;
    const el = segRefs.current[0]?.parentElement;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => { lines.current = null; });
    ro.observe(el);
    return () => ro.disconnect();
  }, [words]);
  const paintSegs = useCallback((t) => {
    if (!words.length) return;
    if (!lines.current) measure();
    for (const l of lines.current) {
      const p = t >= l.end ? 1 : t <= l.start ? 0 : (t - l.start) / (l.end - l.start);
      const px = p * l.width;
      for (const i of l.idx) {
        const el = segRefs.current[i];
        if (!el) continue;
        const f = p >= 1 ? 1 : Math.min(1, Math.max(0, (px - (el.offsetLeft - l.left)) / Math.max(1, el.offsetWidth)));
        el.style.setProperty('--p', `${f * 100}%`);
      }
    }
  }, [words, measure]);
  // clicar numa palavra leva o áudio ao começo dela (e toca, se estiver pausado)
  const seekTo = (i) => {
    const a = audio.current;
    if (!a || !segRefs.current[i]) return;
    if (!lines.current) measure();
    const l = lines.current.find((x) => x.idx.includes(i));
    let t = words[i].start;
    if (l) {
      const f = Math.min(1, Math.max(0, (segRefs.current[i].offsetLeft - l.left) / l.width)); // começo da palavra
      t = l.start + f * (l.end - l.start);
    }
    a.currentTime = Math.min(t, Number.isFinite(a.duration) ? a.duration - 0.05 : t);
    paintSegs(a.currentTime);
    if (a.paused) toggle();
  };
  useEffect(() => {
    if (!on || !media.segments) return;
    let raf;
    const tick = () => { const a = audio.current; if (!a) return; paintSegs(a.currentTime); raf = requestAnimationFrame(tick); }; // a mensagem pode ter sido apagada (elemento removido)
    tick();
    return () => cancelAnimationFrame(raf);
  }, [on, words, paintSegs]);
  // mensagem apagada enquanto toca: para o áudio e solta a vez de tocar
  useEffect(() => {
    const a = audio.current;
    return () => { try { a?.pause(); releaseManual(a); } catch {} };
  }, []);
  const applySpeed = (a, v) => { if (a) { a.playbackRate = v; a.preservesPitch = true; } };
  const cycleSpeed = () => {
    const v = AUDIO_SPEEDS[(AUDIO_SPEEDS.indexOf(speed) + 1) % AUDIO_SPEEDS.length];
    setSpeed(v);
    applySpeed(audio.current, v);
    try { localStorage.setItem('am:audioSpeed', String(v)); } catch {}
    window.dispatchEvent(new CustomEvent('am:speed', { detail: v }));
  };
  useEffect(() => {
    const h = (e) => { setSpeed(e.detail); if (!media.sound) applySpeed(audio.current, e.detail); };
    window.addEventListener('am:speed', h);
    return () => window.removeEventListener('am:speed', h);
  }, []);
  // ao terminar, toca automaticamente o próximo áudio da conversa
  const playNext = () => {
    setOn(false);
    // segue com o próximo áudio da mesma pessoa; só quando acabarem os dela passa para o de outra
    const cur = audio.current;
    if (!cur) return; // a mensagem foi apagada
    const all = [...document.querySelectorAll('.voice audio')];
    const author = (el) => el.closest('.msg')?.dataset.from;
    const rest = all.slice(all.indexOf(cur) + 1);
    const next = rest.find((el) => author(el) === author(cur)) || rest[0];
    if (!next || quiet.on) return;
    next.playbackRate = next.closest('.voice')?.dataset.sound ? 1 : loadSpeed();
    next.preservesPitch = true;
    claimManual(next);
    next.play().catch(() => {});
  };
  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (!a.paused) return a.pause();
    if (quiet.on) return; // gravando: nada toca
    claimManual(a); // só um áudio por vez: para o que estiver tocando
    applySpeed(a, media.sound ? 1 : speed);
    a.play().catch(() => {});
  };
  return (
    <div className="voice" data-sound={media.sound ? 1 : undefined}>
      <div className="voice-play">
        <button type="button" className="play" onClick={toggle} aria-label={on ? 'Pause audio' : 'Play audio'}>
          {on ? '⏸' : '▶'}
        </button>
        <span className="dur">{fmtDuration(duration)}</span>
        {!media.sound && <button type="button" className="speed" onClick={cycleSpeed} aria-label="Audio speed" title="Speed">{speed}x</button>}
      </div>
      {pending && media.transcript && <small className="voice-reproc" role="status"><i className="reproc-spinner" /> Reprocessing the transcript…</small>}
      <p className={`voice-text ${media.transcript ? '' : 'none'}${pending && media.transcript ? ' reprocessing' : ''}`}>
        {media.segments ? words.map(({ w, start }, i) => (
          <span
            key={i}
            ref={(el) => { segRefs.current[i] = el; }}
            className="seg"
            onClick={() => seekTo(i)}
          >{w}</span>
        )) : media.transcript ? <Linkified text={media.transcript} /> : pending ? 'Transcribing…' : 'Audio message'}
      </p>
      <audio
        ref={audio}
        src={media.src}
        preload="metadata"
        onPlay={(e) => { setOn(true); claimManual(e.currentTarget); }}
        onPause={(e) => { setOn(false); releaseManual(e.currentTarget); }}
        onEnded={(e) => { const el = e.currentTarget; paintSegs(Infinity); playNext(); releaseManual(el); }}
        onLoadedMetadata={(e) => {
          const d = e.target.duration; // gravações do navegador podem não informar (Infinity)
          if (!media.duration && Number.isFinite(d)) setDuration(Math.round(d));
        }}
      />
    </div>
  );
}

// chave usada quando a conversa não tem chave definida (ou ela está vazia)
const DEFAULT_SECRET = 'aleatoria123';
const secretsKey = (me) => `am:secrets:${me}`;
function loadSecrets(me) {
  try {
    const v = JSON.parse(localStorage.getItem(secretsKey(me)));
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function saveSecrets(me, secrets) {
  try {
    if (Object.keys(secrets).length) localStorage.setItem(secretsKey(me), JSON.stringify(secrets));
    else localStorage.removeItem(secretsKey(me));
  } catch {}
}

const MAX_RECORDING_SECONDS = 20 * 60; // limite de uma mensagem de áudio: 20 minutos (o Whisper na CPU leva ~1x a duração para transcrever)
const DEFAULT_CHANNELS = [{ id: 'main', name: 'general' }];

// Emoji do seletor: clique escolhe; segurar (toque) ou botão direito favorita/desfavorita.
// Painel de emojis: busca por nome/palavra-chave (pt) e a lista completa por categoria.
function EmojiPanel({ favs, recent = [], onPick, onFav }) {
  const [data, setData] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => { loadEmojis().then(setData).catch(() => setData(false)); }, []);
  const btn = (e, key = e) => <EmojiBtn key={key} emoji={e} fav={favs.emojis.includes(e)} onPick={onPick} onFav={onFav} />;
  const results = data && q.trim() ? searchEmojis(data, q) : null;
  return (
    <div className="emoji-picker">
      <input className="emoji-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search emoji (e.g. heart, laughing, pizza)" aria-label="Search emoji" />
      {!results && favs.emojis.length > 0 && (
        <>
          {favs.emojis.map((e) => <EmojiBtn key={`f${e}`} emoji={e} fav onPick={onPick} onFav={onFav} />)}
          <hr className="emoji-sep" />
        </>
      )}
      {!results && recent.length > 0 && (
        <>
          <p className="emoji-group">Recently used</p>
          {recent.map((e) => btn(e, `r${e}`))}
        </>
      )}
      {results ? (
        results.length ? results.map((x) => btn(x.e)) : <p className="emoji-hint">No emoji found</p>
      ) : data ? data.groups.map((g) => (
        <Fragment key={g.name}>
          <p className="emoji-group">{g.name}</p>
          {g.items.map((x) => btn(x.e))}
        </Fragment>
      )) : data === false ? EMOJIS.map((e) => btn(e)) : <p className="emoji-hint">Loading…</p>}
      <p className="emoji-hint">Hold an emoji (or right-click) to favorite ★</p>
    </div>
  );
}

function EmojiBtn({ emoji, fav, onPick, onFav }) {
  const timer = useRef(0);
  const held = useRef(false);
  const start = () => { held.current = false; timer.current = setTimeout(() => { held.current = true; onFav(emoji); }, 500); };
  const cancel = () => clearTimeout(timer.current);
  return (
    <button
      type="button"
      className={`emoji${fav ? ' fav' : ''}`}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => { e.preventDefault(); cancel(); if (!held.current) onFav(emoji); held.current = false; }}
      onClick={() => { if (held.current) { held.current = false; return; } onPick(emoji); }}
    >{emoji}</button>
  );
}

// Caixa de texto da mensagem. O texto digitado fica aqui dentro: a cada tecla só este componente
// renderiza, não o chat inteiro. O Chat fala com ele pelo ref (get/clear/insert/append/focus) e só é
// avisado quando a caixa passa de vazia para preenchida (onHasText).
// Controles touch do Sonic: cada botão dispara os mesmos eventos de teclado que o mascote já escuta.
const PAD_KEYS = { left: ['ArrowLeft', 'ArrowLeft'], right: ['ArrowRight', 'ArrowRight'], up: ['ArrowUp', 'ArrowUp'], down: ['ArrowDown', 'ArrowDown'], jump: [' ', 'Space'] };
function TouchPad({ onClose }) {
  const held = useRef(new Set());
  const fire = (name, down) => {
    const [key, code] = PAD_KEYS[name];
    window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { key, code, bubbles: true }));
  };
  const press = (name) => { if (!held.current.has(name)) { held.current.add(name); fire(name, true); } };
  const release = (name) => { if (held.current.delete(name)) fire(name, false); };
  useEffect(() => () => { [...held.current].forEach((n) => release(n)); }, []);
  const btn = (name, label, title, cls = '') => (
    <button
      type="button"
      className={`pad-btn ${cls}`}
      title={title}
      aria-label={title}
      onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); press(name); }}
      onPointerUp={() => release(name)}
      onPointerCancel={() => release(name)}
      onLostPointerCapture={() => release(name)}
      onContextMenu={(e) => e.preventDefault()}
    >{label}</button>
  );
  return (
    <div className="touchpad">
      <button type="button" className="pad-close" title="Close controls" aria-label="Close controls" onClick={onClose}>✕</button>
      <div className="pad-dir">
        {btn('left', '◀', 'Left', 'l')}
        {btn('up', '▲', 'Look up', 'u')}
        {btn('down', '▼', 'Crouch', 'd')}
        {btn('right', '▶', 'Right', 'r')}
      </div>
      <div className="pad-act">{btn('jump', '⤒', 'Jump', 'jump')}</div>
    </div>
  );
}

const MessageInput = forwardRef(function MessageInput({ placeholder, disabled, hidden, onHasText, onTyping, onFocusChange, onEscape, onArrowUp, onPaste }, ref) {
  const [text, setText] = useState('');
  const el = useRef(null);
  useImperativeHandle(ref, () => ({
    get: () => text,
    clear: () => setText(''),
    focus: () => el.current?.focus(),
    append: (add) => setText((t) => (t ? `${t}\n` : '') + add),
    insert: (emoji) => {
      const node = el.current;
      const start = node?.selectionStart ?? text.length;
      const end = node?.selectionEnd ?? text.length;
      setText(text.slice(0, start) + emoji + text.slice(end));
      requestAnimationFrame(() => {
        node?.focus();
        node?.setSelectionRange(start + emoji.length, start + emoji.length);
      });
    },
  }), [text]);
  useEffect(() => { onHasText(text.trim() !== ''); onTyping(text.trim() !== ''); }, [text]);
  // a caixa cresce com as linhas (até um limite) e volta ao tamanho de uma linha ao esvaziar
  useLayoutEffect(() => {
    const node = el.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${node.scrollHeight}px`;
  }, [text, hidden]);
  return (
    <textarea
      ref={el}
      rows={1}
      placeholder={placeholder}
      value={text}
      style={hidden ? { display: 'none' } : undefined}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        // Enter envia e Shift+Enter quebra a linha; no celular (teclado de toque) Enter quebra a linha
        if (e.key === 'Escape') return onEscape();
        // seta para cima com a caixa vazia: edita a última mensagem enviada por você (como no Discord/Slack)
        if (e.key === 'ArrowUp' && !text && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.nativeEvent.isComposing && onArrowUp) { e.preventDefault(); onArrowUp(); return; }
        if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || matchMedia('(pointer: coarse)').matches) return;
        e.preventDefault();
        e.currentTarget.form.requestSubmit();
      }}
      onFocus={() => onFocusChange(true)}
      onBlur={() => onFocusChange(false)}
      onPaste={(e) => {
        onPaste?.(e); // arquivos/imagens: tratado fora
        if (e.defaultPrevented) return;
        // texto copiado de um site: converte a formatação (negrito, links, listas...) em markdown
        const md = htmlToMarkdown(e.clipboardData.getData('text/html'));
        if (!md || md === e.clipboardData.getData('text/plain').trim()) return;
        e.preventDefault();
        const node = e.currentTarget, start = node.selectionStart, end = node.selectionEnd;
        setText((t) => t.slice(0, start) + md + t.slice(end));
        requestAnimationFrame(() => { node.focus(); node.setSelectionRange(start + md.length, start + md.length); });
      }}
    />
  );
});

function Chat({
  me, friend, server, canManage, memberCount, channel, channels, unreadCh, onChannel, onCreateChannel, onDeleteChannel,
  onForward, mobile, busy, viewing, secret, secretInput, onSecretChange, incoming, reactionEv, editEv, bgEv, deleteEv, online, pendingShare, onShareDone, readEv, typingEv, behavior, onBehavior, idle, cleared, onBack, onRemove, onBlock, onCall, onP2P, callBusy, label, onRegister,
}) {
  const [raw, setRaw] = useState([]);
  // Caixa de saída: o que ainda não chegou ao servidor aparece na conversa já com o status do envio
  const outItems = useSyncExternalStore(outbox.subscribe, outbox.get);
  const pendingMsgs = useMemo(() => outItems
    .filter((it) => it.channel === channel && (server ? it.target.server === server.id : it.target.friend === friend))
    .filter((it) => !raw.some((m) => m.cid === it.cid))
    .map((it) => ({ id: `p:${it.cid}`, cid: it.cid, from: me, to: server ? null : friend, ...(server && { server: server.id }), channel, data: it.data, ts: it.cts, cts: it.cts, seq: Infinity, reactions: [], pending: it })),
  [outItems, raw, channel, friend, server?.id]);
  // ordem de exibição: horário de criação no navegador (cts); mensagens antigas, sem cts, usam o horário do servidor
  const view = useMemo(() => [...raw, ...pendingMsgs].sort((a, b) => (a.cts ?? a.ts) - (b.cts ?? b.ts) || (a.seq ?? Infinity) - (b.seq ?? Infinity)), [raw, pendingMsgs]);
  const [, setTick] = useState(0);
  const anyWaiting = pendingMsgs.some((m) => m.pending.state === 'waiting');
  useEffect(() => { // contagem regressiva do "nova tentativa em Ns"
    if (!anyWaiting) return undefined;
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [anyWaiting]);
  const [plain, setPlain] = useState({});
  const [hasText, setHasText] = useState(false); // a caixa de mensagem tem algo digitado
  const [error, setError] = useState('');
  const chessGame = chessWith(useChess().games, friend); // convite ou partida de xadrez em aberto com este amigo
  const [mediaJobs, setMediaJobs] = useState([]); // envios de mídia grande em andamento: { id, text } ('Codificando vídeo…' / 'Enviando…')
  const jobId = useRef(0);
  const [zoom, setZoom] = useState(null);
  // gravação de áudio: null | { seconds } enquanto grava; 'sending' enquanto transcreve e envia
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [noticeHidden, setNoticeHidden] = useState(() => {
    try { return localStorage.getItem('am:notice-closed') === '1'; } catch { return false; }
  });
  const hideNotice = () => {
    setNoticeHidden(true);
    try { localStorage.setItem('am:notice-closed', '1'); } catch {}
  };
  const [selected, setSelected] = useState(null); // mensagem clicada: mostra as ações (responder, editar, apagar)
  const [replyTo, setReplyTo] = useState(null); // { id, from, p } da mensagem que está sendo respondida
  const [editing, setEditing] = useState(null); // { id, text }
  const [rec, setRec] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [behaviorOpen, setBehaviorOpen] = useState(false);
  const p2pInput = useRef(null);
  // imagem de fundo da conversa (cifrada com a chave; vale para todos da conversa)
  const bgInput = useRef(null);
  const [bg, setBg] = useState(null); // data URL da imagem
  const [dim, setDim] = useState(35); // escuridão (%) sobre a imagem, vale para todos da conversa
  const [bgOpen, setBgOpen] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const dimTimer = useRef(null);
  const packBg = (img, d) => encrypt(JSON.stringify({ i: img, d }));
  useEffect(() => {
    let off = false;
    conv.background()
      .then(async (r) => {
        const raw = r.data ? await decryptText(r.data, secret, saltA, saltB) : null;
        let img = null, d = 35;
        if (raw) {
          if (raw.startsWith('data:image/')) img = raw; // formato antigo: só a imagem
          else { try { const o = JSON.parse(raw); img = o.i; d = Number(o.d); } catch {} }
        }
        if (off) return;
        setBg(img && img.startsWith('data:image/') ? img : null);
        setDim(Number.isFinite(d) ? Math.min(90, Math.max(0, d)) : 35);
      })
      .catch(() => { if (!off) setBg(null); });
    return () => { off = true; };
  }, [secret, bgEv?.n]);
  const changeDim = (v) => { // prévia na hora; o envio (reenvia a imagem cifrada) espera o dedo parar
    setDim(v);
    clearTimeout(dimTimer.current);
    if (!bg) return;
    dimTimer.current = setTimeout(guard(async () => { await conv.setBackground(await packBg(bg, v)); }), 700);
  };
  const pickBg = (e) => guard(async () => { // guard e conv ficam definidos mais abaixo: só são usados quando o evento dispara
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    assertMediaFile(file);
    const url = await imageToDataUrl(file);
    await conv.setBackground(await packBg(url, dim));
  })();
  const self = !server && friend === me; // "My notes": conversa consigo mesmo
  const [inputFocused, setInputFocused] = useState(false); // com o cursor na caixa de texto o microfone some
  // quem está digitando/gravando nesta conversa: { login: 'typing' | 'recording' } (expira sozinho)
  const [typers, setTypers] = useState({});
  const typerTimers = useRef({});
  useEffect(() => {
    const ev = typingEv;
    if (!ev || ev.channel !== channel || (friend ? ev.with !== friend : ev.server !== server?.id)) return;
    clearTimeout(typerTimers.current[ev.from]);
    setTypers((t) => {
      const n = { ...t };
      if (ev.state) n[ev.from] = ev.state; else delete n[ev.from];
      return n;
    });
    if (ev.state) typerTimers.current[ev.from] = setTimeout(() => setTypers((t) => { const n = { ...t }; delete n[ev.from]; return n; }), 6000);
  }, [typingEv]);
  useEffect(() => { setTypers({}); }, [friend, server?.id, channel]);
  useEffect(() => () => Object.values(typerTimers.current).forEach(clearTimeout), []);
  // avisa os outros (no máximo a cada 3s enquanto continua digitando/gravando; '' ao parar)
  const lastTyping = useRef({ state: '', at: 0 });
  const sendTyping = (state) => {
    const l = lastTyping.current;
    if (state === l.state && (!state || Date.now() - l.at < 3000)) return;
    lastTyping.current = { state, at: Date.now() };
    convApi(server ? { server: server.id } : { friend }).typing(channel, state).catch(() => {});
  };
  useEffect(() => {
    if (!rec || rec === 'sending') return;
    sendTyping('recording');
    setQuiet(true);
    const t = setInterval(() => sendTyping('recording'), 3000);
    return () => { clearInterval(t); sendTyping(''); setQuiet(false); };
  }, [!!rec && rec !== 'sending']);
  const typingLabel = (() => {
    const names = Object.keys(typers);
    if (!names.length) return '';
    const rec = names.every((n) => typers[n] === 'recording');
    if (friend) return rec ? 'Recording audio...' : 'digitando...';
    const who = names.length > 2 ? `${names.length} people` : names.join(' and ');
    return `${who} ${rec ? 'recording audio...' : 'typing...'}`;
  })();
  const transcribing = useSyncExternalStore(transcribingStore.subscribe, transcribingStore.get); // ids dos áudios aguardando transcrição (sobrevive a sair do chat)
  const lateEdits = useRef({}); // edições que chegaram antes de a lista carregar
  const recorder = useRef(null);
  useEffect(() => { blockUpdate('rec', !!rec); return () => blockUpdate('rec', false); }, [rec]);
  const hold = useRef(null); // { startX, startY } enquanto o dedo/ponteiro está sobre o microfone
  const [willCancel, setWillCancel] = useState(false);
  const [willLock, setWillLock] = useState(false);
  const [recLocked, setRecLocked] = useState(false); // gravação fixa (swipe para cima): grava até enviar/cancelar no painel
  const lockedRef = useRef(false);
  const [touchControls, setTouchControls] = useState(() => { try { return localStorage.getItem('am:touch') === '1'; } catch { return false; } });
  const setTouch = (on) => { setTouchControls(on); try { localStorage.setItem('am:touch', on ? '1' : '0'); } catch {} };
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const [pickerTab, setPickerTab] = useState('gif');
  const [favs, setFavs] = useState(() => loadFavs(me));
  const [recent, setRecent] = useState(() => loadRecent(me));
  const updateFavs = (fn) => setFavs((f) => { const n = fn(f); saveFavs(me, n); return n; });
  const toggleEmojiFav = (e) => updateFavs((f) => ({ ...f, emojis: f.emojis.includes(e) ? f.emojis.filter((x) => x !== e) : [e, ...f.emojis] }));
  const toggleGifFav = (g) => updateFavs((f) => ({
    ...f,
    gifs: f.gifs.some((x) => x.id === g.id) ? f.gifs.filter((x) => x.id !== g.id) : [{ id: g.id, src: g.src, preview: g.preview, w: g.w, h: g.h, title: g.title }, ...f.gifs],
  }));
  const [picker, setPicker] = useState(null); // null | 'compose' | id da mensagem que vai receber a reação
  useEffect(() => { // Esc fecha o painel de emojis/GIFs/stickers/sons (de onde estiver o foco)
    if (!picker) return undefined;
    const key = (e) => { if (e.key === 'Escape') setPicker(null); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [picker]);
  const input = useRef(null);
  const bottom = useRef(null);
  const list = useRef(null);
  const typeIds = useRef(new Set()); // mensagens que chegaram ao vivo (só elas "digitam")
  const glowIds = useRef(new Set()); // mensagens recém-chegadas que brilham uma vez
  const stageRef = useRef(null);
  const [hasMore, setHasMore] = useState(false); // há mensagens mais antigas no servidor
  const [friendRead, setFriendRead] = useState(0); // até que seq o amigo já leu
  const stick = useRef(true); // a lista está perto do fim: novas mensagens rolam para baixo
  const anchor = useRef(null); // posição antes de inserir mensagens antigas, para não "pular"
  const loadingOlder = useRef(false);
  const readSent = useRef(0);
  const cache = useRef({ secret: null, map: {} }); // mensagens já decifradas com a chave atual
  // Num servidor a chave é do servidor inteiro: o "par" do salt da criptografia é o próprio servidor.
  // Ao abrir o chat a altura da lista ainda muda (decifragem, imagens carregando, aviso de "carregando
  // anteriores"), o que empurraria a rolagem para cima. Por ~3s, ou até a pessoa mexer na lista, ela
  // é mantida no fim; nesse período o "carregar anteriores" fica de fora.
  const pin = useRef({ raf: 0, until: 0 });
  const stopPin = () => { cancelAnimationFrame(pin.current.raf); pin.current = { raf: 0, until: 0 }; };
  const pinToBottom = () => {
    cancelAnimationFrame(pin.current.raf);
    pin.current.until = Date.now() + 3000;
    const tick = () => {
      const el = list.current;
      if (!el || Date.now() > pin.current.until) { pin.current.until = 0; return; }
      el.scrollTop = el.scrollHeight;
      pin.current.raf = requestAnimationFrame(tick);
    };
    pin.current.raf = requestAnimationFrame(tick);
  };

  const conv = convApi(server ? { server: server.id } : { friend });
  const queueSend = (data) => outbox.enqueue({ target: server ? { server: server.id } : { friend }, channel, data });
  const [saltA, saltB] = server ? [`server:${server.id}`, `server:${server.id}`] : [me, friend];
  const encrypt = (text) => encryptText(text, secret, saltA, saltB);

  useEffect(() => {
    let cancelled = false;
    setRaw([]);
    setHasMore(false);
    stick.current = true;
    conv.messages(channel)
      .then((r) => {
        if (cancelled) return;
        setRaw(r.messages.map((m) => (lateEdits.current[m.id] ? { ...m, data: lateEdits.current[m.id].data } : m)));
        setHasMore(r.hasMore);
        setFriendRead(r.read);
        pinToBottom();
      })
      .catch((e) => setError(e.message));
    return () => { cancelled = true; stopPin(); };
  }, [friend, channel]);

  useEffect(() => {
    if (cleared > 0) { setRaw([]); setHasMore(false); }
  }, [cleared]);

  useEffect(() => {
    if (!incoming) return;
    const { from, to } = incoming;
    if (incoming.channel !== channel) return;
    const mine = server ? incoming.server === server.id : (from === friend && to === me) || (from === me && to === friend);
    if (mine) {
      if (from === me) stick.current = true; // ao enviar, vai para o fim
      typeIds.current.add(incoming.id); // chegou agora, ao vivo: o texto aparece digitado
      setRaw((prev) => (prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]));
    }
  }, [incoming, friend, server?.id, me, channel]);

  useEffect(() => {
    if (!editEv || editEv.channel !== channel) return;
    if (!raw.some((m) => m.id === editEv.id)) { lateEdits.current[editEv.id] = editEv; return; }
    delete cache.current.map[editEv.id]; // decifra de novo com o conteúdo atualizado
    setRaw((prev) => prev.map((m) => (m.id === editEv.id ? { ...m, data: editEv.data, ...(editEv.edited && { edited: editEv.edited }) } : m)));
  }, [editEv]);

  useEffect(() => {
    if (!deleteEv || deleteEv.channel !== channel) return;
    shatter(document.getElementById(`msg-${deleteEv.id}`)); // quem apagou foi a outra pessoa (ou o mascote dela): quebra antes de sumir
    delete cache.current.map[deleteEv.id];
    setRaw((prev) => prev.filter((m) => m.id !== deleteEv.id));
    setReplyTo((r) => (r?.id === deleteEv.id ? null : r));
    setEditing((e) => (e?.id === deleteEv.id ? null : e));
  }, [deleteEv]);

  useEffect(() => {
    if (!reactionEv) return;
    setRaw((prev) => prev.map((m) => (m.id === reactionEv.id ? { ...m, reactions: reactionEv.reactions } : m)));
  }, [reactionEv]);

  // Decifra só o que ainda não foi decifrado com a chave atual (a lista cresce aos poucos).
  const decryptMissing = async (msgs) => {
    if (cache.current.secret !== secret) {
      cache.current = { secret, map: {} };
      setPlain({});
    }
    const cur = cache.current;
    if (!secret) return;
    let changed = false;
    for (const m of msgs) {
      if (m.id in cur.map) continue;
      cur.map[m.id] = await decryptText(m.data, secret, saltA, saltB);
      changed = true;
    }
    if (changed && cache.current === cur) setPlain({ ...cur.map });
  };

  useEffect(() => { decryptMissing(view); }, [view, secret, saltA, saltB]);
  // mensagens recém-chegadas de texto aparecem "digitadas" (uma vez só por balão)
  useLayoutEffect(() => {
    list.current?.querySelectorAll('.msg-body[data-type]:not([data-typed])').forEach((el) => { el.dataset.typed = '1'; typeIn(el); });
  }, [raw, plain]);

  useEffect(() => {
    if (readEv && readEv.with === friend && readEv.channel === channel) setFriendRead((r) => Math.max(r, readEv.seq));
  }, [readEv]);

  // Marca como lido o que o amigo mandou, mas só se a janela está em foco, a lista no fim e a mensagem decifrada.
  const markRead = () => {
    if (!document.hasFocus() || document.visibilityState !== 'visible' || !stick.current) return;
    const last = raw.reduce((a, m) => ((server ? m.from !== me : m.from === friend) && m.seq > a && plain[m.id] != null ? m.seq : a), 0); // em servidor vale o que qualquer outra pessoa mandou
    if (last > readSent.current) {
      readSent.current = last;
      conv.markRead(channel, last).catch(() => {});
    }
  };
  useEffect(() => {
    markRead();
    window.addEventListener('focus', markRead);
    return () => window.removeEventListener('focus', markRead);
  }, [raw, plain]);

  // Rolagem: mensagens antigas entram por cima sem mexer na posição; o resto acompanha o fim.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (anchor.current) {
      el.scrollTop = el.scrollHeight - anchor.current.height + anchor.current.top;
      anchor.current = null;
    } else if (stick.current) {
      bottom.current?.scrollIntoView();
    }
  }, [raw, plain]);

  const loadOlder = async () => {
    const el = list.current;
    if (!el || loadingOlder.current || !hasMore || !raw.length) return;
    loadingOlder.current = true;
    try {
      const r = await conv.messages(channel, raw[0].seq);
      await decryptMissing(r.messages); // decifra antes de mostrar, para a altura não mudar depois
      anchor.current = { height: el.scrollHeight, top: el.scrollTop };
      setRaw((prev) => {
        const ids = new Set(prev.map((m) => m.id));
        return [...r.messages.filter((m) => !ids.has(m.id)), ...prev];
      });
      setHasMore(r.hasMore);
    } catch (err) {
      setError(err.message);
    } finally {
      loadingOlder.current = false;
    }
  };

  // ---------- pesquisa na conversa ----------
  // Feita aqui no navegador (o servidor só tem texto cifrado). As mensagens carregam por páginas; se o termo não está nas que já
  // estão na memória, as anteriores vão sendo baixadas e decifradas, página por página, até aparecer um resultado (ou acabar o histórico).
  const [sr, setSr] = useState(null); // null = fechada | { q, hits: [ids do mais antigo ao mais novo], cur: id, busy, note }
  const srRun = useRef(0), srRef = useRef(null), srLast = useRef(''), srTimer = useRef(0), rawRef = useRef(raw), hasMoreRef = useRef(hasMore);
  srRef.current = sr; rawRef.current = raw; hasMoreRef.current = hasMore;
  const hitSet = useMemo(() => new Set(sr?.hits ?? []), [sr?.hits]);
  const fold = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(); // sem acento e sem diferença de caixa
  const searchable = (m) => {
    const t = cache.current.map[m.id];
    if (typeof t !== 'string') return '';
    const body = messageOf(t).body;
    const media = mediaOf(body);
    if (!media) return body;
    if (media.kind === 'audio') return media.transcript || '';
    if (media.file) return media.file.name || '';
    return '';
  };
  const scan = (msgs, nq) => msgs.filter((m) => fold(searchable(m)).includes(nq)).map((m) => m.id);
  const runSearch = async (q, dir) => { // dir: 'new' (busca nova: o resultado mais recente) | 'older' | 'newer'
    const run = ++srRun.current;
    clearTimeout(srTimer.current);
    const nq = fold(q.trim());
    if (!nq) { loadingOlder.current = false; setSr((c) => c && { ...c, hits: [], cur: null, busy: false, note: '' }); return; }
    if (!secret) { setSr((c) => c && { ...c, hits: [], cur: null, busy: false, note: 'Enter the conversation key to search' }); return; }
    srLast.current = q;
    await decryptMissing(rawRef.current);
    let all = rawRef.current;
    let hits = scan(all, nq);
    const idx = hits.indexOf(srRef.current?.cur);
    let target = dir === 'new' ? hits[hits.length - 1] : dir === 'older' ? (idx < 0 ? hits[hits.length - 1] : hits[idx - 1]) : (idx >= 0 ? hits[idx + 1] : undefined);
    if (!target && dir !== 'newer' && hasMoreRef.current) {
      loadingOlder.current = true; stick.current = false;
      setSr((c) => c && { ...c, hits, busy: true, note: 'Searching earlier messages…' });
      try {
        let more = true, checked = 0;
        while (more && run === srRun.current) {
          const r = await conv.messages(channel, all[0].seq);
          await decryptMissing(r.messages);
          if (run !== srRun.current) break;
          const have = new Set(all.map((m) => m.id));
          const add = r.messages.filter((m) => !have.has(m.id));
          anchor.current = null;
          all = [...add, ...all]; more = r.hasMore; checked += add.length;
          setRaw(all); setHasMore(more);
          const found = scan(add, nq);
          if (found.length) { hits = [...found, ...hits]; target = found[found.length - 1]; break; }
          setSr((c) => c && run === srRun.current ? { ...c, note: `Searching… ${checked.toLocaleString('en-US')} earlier messages checked` } : c);
          if (!add.length) break;
        }
      } catch (err) {
        setError(err.message);
      } finally {
        if (run === srRun.current) loadingOlder.current = false;
      }
    }
    if (run !== srRun.current) return;
    setSr((c) => c && {
      ...c, hits, busy: false, cur: target ?? (dir === 'new' ? null : c.cur),
      note: target ? '' : dir === 'newer' ? 'This is the most recent result' : hits.length ? 'There are no older results' : 'Nothing found',
    });
  };
  const openSearch = () => { setSr((c) => c ?? { q: '', hits: [], cur: null, busy: false, note: '' }); setTimeout(() => document.getElementById('chat-search')?.focus(), 0); };
  const closeSearch = () => { srRun.current++; clearTimeout(srTimer.current); loadingOlder.current = false; srLast.current = ''; setSr(null); };
  const onSearchInput = (q) => {
    setSr((c) => c && { ...c, q });
    clearTimeout(srTimer.current);
    srTimer.current = setTimeout(() => runSearch(q, 'new'), 450);
  };
  useEffect(() => { closeSearch(); }, [friend, channel]);
  useEffect(() => { if (sr?.cur) document.getElementById(`msg-${sr.cur}`)?.scrollIntoView({ block: 'center' }); }, [sr?.cur, sr?.busy]);
  // destaca o termo dentro dos balões (CSS Custom Highlight API, onde houver suporte)
  useEffect(() => {
    if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return undefined;
    CSS.highlights.delete('am-search');
    const nq = sr ? fold(sr.q.trim()) : '';
    if (!nq || !sr.hits.length) return undefined;
    const ranges = [];
    for (const id of sr.hits.slice(-150)) {
      const el = document.getElementById(`msg-${id}`)?.querySelector('.msg-body');
      if (!el) continue;
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const txt = n.nodeValue;
        let f = '';
        const map = [];
        for (let i = 0; i < txt.length; i++) { const c = fold(txt[i]); for (let k = 0; k < c.length; k++) map.push(i); f += c; }
        for (let at = f.indexOf(nq); at >= 0; at = f.indexOf(nq, at + nq.length)) {
          const r = new Range();
          r.setStart(n, map[at]); r.setEnd(n, map[at + nq.length - 1] + 1);
          ranges.push(r);
        }
      }
    }
    if (ranges.length) CSS.highlights.set('am-search', new Highlight(...ranges));
    return () => CSS.highlights.delete('am-search');
  }, [sr?.hits, sr?.q, raw, plain]);

  const onScroll = () => {
    const el = list.current;
    if (pin.current.until) return; // ainda assentando a rolagem inicial
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 150;
    if (el.scrollTop < 120) loadOlder();
    if (stick.current) markRead();
  };

  const send = async (e) => {
    e.preventDefault();
    const text = input.current?.get() ?? '';
    if (!text.trim() || !secret) return;
    setError('');
    try {
      queueSend(await encrypt(withReply(text, replyTo))); // aparece na hora; se falhar, é reenviada sozinha
      input.current?.clear();
      setReplyTo(null);
    } catch (err) {
      setError(err.message);
    }
  };

  const guard = (fn) => async (...args) => {
    setError('');
    try {
      await fn(...args);
    } catch (err) {
      setError(err.message);
    }
  };

  const newChannel = guard(async () => {
    const name = window.prompt('New channel name:');
    if (name?.trim()) await onCreateChannel(name);
  });

  const toggleMute = guard(async () => {
    await api.muteChannel(server.id, channel, !channels.find((c) => c.id === channel)?.muted);
  });
  const delChannel = guard(async () => {
    const name = channels.find((c) => c.id === channel)?.name;
    if (window.confirm(`Delete the channel #${name} and all its messages, for ${server ? 'everyone' : 'both sides'}? This cannot be undone.`)) {
      await onDeleteChannel(channel);
    }
  });

  const react = guard((id, emoji) => conv.react(id, emoji));

  const partsOf = (m) => (typeof plain[m.id] === 'string' ? messageOf(plain[m.id]) : null); // { reply, body } ou null (sem chave)
  const canEdit = (m) => m.from === me && !!partsOf(m) && !mediaOf(partsOf(m).body);
  const canDelete = (m) => m.from === me || !server || canManage;

  const startReply = (m) => {
    const parts = partsOf(m);
    if (!parts) return;
    setReplyTo({ id: m.id, from: m.from, p: previewOf(parts.body) });
    setSelected(null);
    input.current?.focus();
  };
  const startEdit = (m) => {
    setEditing({ id: m.id, text: partsOf(m).body });
    setSelected(null);
  };
  // Abre a edição da última mensagem de texto enviada por mim (seta para cima na caixa vazia; o Sonic olhando para cima faz o mesmo)
  const editLast = () => {
    if (editing) return;
    const last = [...view].reverse().find((m) => !m.pending && canEdit(m));
    if (!last) return;
    startEdit(last);
    setTimeout(() => document.getElementById(`msg-${last.id}`)?.scrollIntoView({ block: 'nearest' }), 0);
  };
  const saveEdit = guard(async (m) => {
    const parts = partsOf(m);
    const text = editing.text.trim();
    setEditing(null);
    if (!text || text === parts.body) return;
    await conv.editMessage(m.id, await encrypt(withReply(text, parts.reply)), true);
  });
  const remove = guard(async (m) => {
    setSelected(null);
    if (!window.confirm('Delete this message? This cannot be undone.')) return;
    const node = document.getElementById(`msg-${m.id}`);
    shatter(node);
    try { await conv.deleteMessage(m.id); } catch (err) { unshatter(node); throw err; }
  });
  const jumpTo = (id) => {
    const el = document.getElementById(`msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1500);
  };

  const sendGif = async (src) => {
    setPicker(null);
    try {
      await sendImage(new File([await api.gifBlob(src)], 'gif.gif', { type: 'image/gif' }));
    } catch (err) {
      setError(err.message);
    }
  };

  // sticker: vai como mensagem de imagem comum (data URL PNG/GIF), cifrada como as outras
  const sendSticker = guard(async (s) => {
    if (!secret) return setError('Enter the conversation key to send');
    setPicker(null);
    queueSend(await encrypt(withReply(s.src, replyTo)));
    setReplyTo(null);
  });

  // som pronto: vai como mensagem de áudio comum (o nome do som faz as vezes de transcrição)
  const sendSound = guard(async (s) => {
    if (!secret) return setError('Enter the conversation key to send');
    setPicker(null);
    queueSend(await encrypt(withReply(await audioMessage(s.blob, s.name, s.duration, null, true), replyTo)));
    setReplyTo(null);
  });

  // chama a atenção do amigo: ele recebe uma mensagem cifrada minúscula que balança a tela dele
  const sendNudge = guard(async () => {
    if (!secret) return setError('Enter the conversation key to send');
    await conv.send(channel, await encrypt('{"k":"nudge"}'));
    shakeScreen(); // feedback para quem mandou também
  });

  // a TV do mascote foi destruída: chama a atenção da conversa (sem erro na tela se ainda não pode)

  const pickEmoji = (emoji) => {
    setRecent(pushRecent(me, emoji));
    if (picker === 'compose') return addEmoji(emoji);
    setPicker(null);
    react(picker, emoji);
  };

  const addEmoji = (emoji) => input.current?.insert(emoji);

  const [camera, setCamera] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const fileInput = useRef(null), galleryInput = useRef(null);
  // gravação de tela: vive fora do chat (continua se você trocar de conversa) e é enviada à conversa em que começou
  const activeRec = useScreenRec();
  const liveState = useLive();
  const beginScreenRec = async (surface) => {
    if (!secret) return setError('Enter the conversation key to send');
    setError('');
    try {
      await screenRec.start({ key: server ? serverKey(server.id) : friend, channel, surface }); // microfone/áudio do computador: caixas na barra de gravação
      if (screenRec.get()?.audio?.micDenied) setError('No microphone permission: recording only the screen sound');
    } catch (err) {
      if (err?.name !== 'NotAllowedError') setError(err.message || 'Could not record the screen'); // NotAllowedError = a pessoa fechou a janela de escolha
    }
  };
  // transmissão ao vivo: o bloco aparece na conversa e quem quiser clica em "Assistir"
  const beginLive = async (surface) => {
    if (!secret) return setError('Enter the conversation key to broadcast');
    if (self) return setError('Live broadcast is for conversations with other people');
    setError('');
    try {
      const r = await live.start({ key: server ? serverKey(server.id) : friend, channel, server: server?.id, surface });
      if (r?.micDenied) setError('No microphone permission: broadcasting only the screen sound');
    } catch (err) {
      if (err?.name !== 'NotAllowedError') setError(err.message || 'Could not broadcast the screen');
    }
  };
  // localização: pede ao navegador, mostra o ponto no mapa e só envia depois de confirmar
  const [locConfirm, setLocConfirm] = useState(null);
  const [locating, setLocating] = useState(false);
  const shareLocation = () => {
    if (!secret) return setError('Enter the conversation key to send');
    if (!navigator.geolocation) return setError('This browser cannot get the location');
    setError(''); setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => { setLocating(false); setLocConfirm({ lat: Math.round(pos.coords.latitude * 1e6) / 1e6, lng: Math.round(pos.coords.longitude * 1e6) / 1e6, acc: Math.round(pos.coords.accuracy || 0) }); },
      (err) => { setLocating(false); setError(err.code === 1 ? 'Location permission denied' : err.code === 3 ? 'Could not get the location in time' : 'Could not get the location'); },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  };
  const sendLocation = async () => {
    const loc = locConfirm;
    setLocConfirm(null);
    if (loc) { queueSend(await encrypt(withReply(JSON.stringify({ k: 'loc', lat: loc.lat, lng: loc.lng, acc: loc.acc }), replyTo))); setReplyTo(null); }
  };
  const [imgEditing, setImgEditing] = useState(null); // imagem do chat aberta no editor (data URL)
  const sendImage = async (file) => {
    if (!secret) return;
    setError('');
    const job = ++jobId.current;
    const setJob = (text) => setMediaJobs((j) => (j.some((x) => x.id === job) ? j.map((x) => (x.id === job ? { ...x, text } : x)) : [...j, { id: job, text }]));
    try {
      const type = fileType(file);
      // vídeo em HEVC/H.265 (iPhone): Chromium/Firefox quase sempre não mostram a imagem de quem recebe; avisa antes de enviar
      if (isVideoMime(type) && (await hasHevc(file)) && !window.confirm('This video is HEVC (H.265), common on iPhone. Anyone opening it in Chrome/Chromium/Firefox may hear the sound but see a black screen and only be able to download it. Send anyway?')) { setMediaJobs((j) => j.filter((x) => x.id !== job)); return; }
      if (isVideoMime(type) || (type === 'image/gif' && file.size > 512 * 1024) || !type.startsWith('image/')) {
        // vídeo/GIF grande: bytes cifrados em blocos (AES-GCM, chave da conversa) e enviados como arquivo
        await assertMediaFile(file);
        const thumb = hasPreview(file) ? await makeThumb(file) : {};
        const fid = crypto.randomUUID();
        const key = await deriveKey(secret, saltA, saltB);
        const what = isVideoMime(type) ? 'video' : type === 'image/gif' ? 'GIF' : 'file';
        setJob(`🔒 Encrypting ${what}… 0%`);
        await uploadFile(file, fid, key, (blob, offset, final) => conv.putFilePart(fid, channel, offset, final, blob),
          ({ phase, enc, sent }) => setJob(phase === 'encrypt'
            ? `🔒 Encrypting ${what}… ${enc}% (sent ${sent}%)`
            : `⬆ Uploading ${what}… ${sent}% (encrypted ${enc}%)`));
        const body = JSON.stringify({ k: 'file', id: fid, m: fileMime(file), n: file.name || 'file', s: file.size, ...thumb });
        await conv.send(channel, await encrypt(withReply(body, replyTo)), fid);
      } else {
        const url = file.type === 'image/gif' ? await gifToDataUrl(file) : await imageToDataUrl(file);
        queueSend(await encrypt(withReply(url, replyTo)));
      }
      setReplyTo(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setMediaJobs((j) => j.filter((x) => x.id !== job));
    }
  };

  const fmtTime = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  // Grava do microfone; ao enviar, o áudio vai ao servidor só para ser transcrito (Whisper) e a
  // mensagem segue cifrada com o áudio e o texto dentro.
  const startRecording = guard(async () => {
    if (!secret || recorder.current) return;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      throw new Error(err?.name === 'NotAllowedError' ? 'Microphone permission denied' : 'Could not access the microphone');
    }
    if (!hold.current && !lockedRef.current) { // soltou antes de o microfone ficar pronto (ex.: prompt de permissão)
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 32000 });
    const r = { mr, stream, chunks: [], started: Date.now(), cancelled: false, timer: null };
    recorder.current = r;
    mr.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
    mr.onstop = () => {
      clearInterval(r.timer);
      stream.getTracks().forEach((t) => t.stop());
      recorder.current = null;
      lockedRef.current = false; setRecLocked(false);
      if (r.cancelled) return setRec(null);
      const duration = (Date.now() - r.started) / 1000;
      finishRecording(new Blob(r.chunks, { type: mr.mimeType || mimeType || 'audio/webm' }), duration);
    };
    mr.start(1000);
    setRec({ seconds: 0 });
    r.timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - r.started) / 1000);
      setRec({ seconds });
      if (seconds >= MAX_RECORDING_SECONDS) mr.stop();
    }, 500);
  });

  const stopRecording = (cancel) => {
    const r = recorder.current;
    if (!r) return;
    r.cancelled = cancel;
    r.mr.stop();
  };

  const SWIPE = 60; // px arrastados até cancelar (esquerda) ou fixar (cima)
  const micDown = (e) => {
    if (!secret || recorder.current || e.button > 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    hold.current = { startX: e.clientX, startY: e.clientY };
    lockedRef.current = false;
    setWillCancel(false); setWillLock(false);
    startRecording();
  };
  const micMove = (e) => {
    const h = hold.current;
    if (!h || lockedRef.current) return;
    const dx = h.startX - e.clientX, dy = h.startY - e.clientY;
    if (dy > SWIPE && dy > dx) { // swipe para cima: a gravação fica fixa
      lockedRef.current = true; setRecLocked(true); setWillCancel(false); setWillLock(false);
      return;
    }
    setWillCancel(dx > SWIPE);
    setWillLock(dy > SWIPE / 2 && dy > dx);
  };
  const micUp = (e, aborted) => {
    const h = hold.current;
    if (!h) return;
    hold.current = null;
    setWillCancel(false); setWillLock(false);
    if (lockedRef.current && !aborted) return; // fixada: continua gravando até o painel
    lockedRef.current = false;
    stopRecording(aborted || h.startX - e.clientX > SWIPE);
  };

  // O áudio é enviado na hora; a transcrição roda depois e, quando termina, a mensagem é atualizada.
  const finishRecording = guard(async (blob, duration) => {
    if (duration < 0.5) return setRec(null);
    setRec('sending');
    let queued;
    try {
      queued = queueSend(await encrypt(withReply(await audioMessage(blob, '', duration), replyTo)));
      setReplyTo(null);
    } finally {
      setRec(null);
    }
    // a transcrição só começa depois que o áudio chegou ao servidor (pode demorar se a conexão estiver ruim)
    queued.delivered.then((sent) => transcribeLater(sent.id, blob, duration, replyTo, queued.cts)).catch(() => {});
  });

  // Reprocessar a transcrição de um áudio já enviado/recebido.
  // Áudio meu: a mensagem é editada com o texto novo. Áudio de outra pessoa: não dá para editar, então o texto novo fica só neste navegador.
  const [reprocessing, setReprocessing] = useState(null); // { m, parts }
  const [trOv, setTrOv] = useState(() => loadTranscriptOverrides(me));
  const ovKey = (m) => `${server ? server.id : friend}:${m.id}`;
  const dataUrlBlob = (src) => {
    const [head, b64] = src.split(',');
    const bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: /^data:([^;,]+)/.exec(head)?.[1] || 'audio/webm' });
  };
  const reprocess = (m, parts, level) => {
    setReprocessing(null);
    const media = mediaOf(parts.body);
    if (media?.kind !== 'audio') return;
    trackTranscription(m.id, async () => {
      try {
        const r = await polishTranscript(await api.transcribe(dataUrlBlob(media.src), level));
        const text = r.text.trim();
        if (!text) return setError('Could not recognize speech in this audio');
        const segs = Array.isArray(r.segments) ? r.segments : [];
        if (m.from === me) {
          const o = JSON.parse(parts.body);
          o.t = text.slice(0, 5000);
          if (segs.length) o.s = segs; else delete o.s;
          await conv.editMessage(m.id, await encrypt(withReply(JSON.stringify(o), parts.reply)), true); // vale a qualquer hora; fica marcada como editada
        } else {
          setTrOv((cur) => { const n = { ...cur }; delete n[ovKey(m)]; n[ovKey(m)] = { t: text.slice(0, 5000), s: segs }; saveTranscriptOverrides(me, n); return n; });
        }
      } catch (err) {
        setError(err.message);
      }
    });
  };

  const transcribeLater = (id, blob, duration, reply, cts = 0) => trackTranscription(id, async () => {
    try {
      const r = await polishTranscript(await api.transcribe(blob, behavior.whisper ?? 'maximo')); // nível escolhido nesta conversa (padrão: máximo); o Claude arruma a pontuação
      const text = r.text.trim();
      // o servidor só aceita o ajuste automático nos primeiros 30 min; áudios longos (ou envio atrasado) terminam depois disso e entram como edição
      const late = cts && Date.now() - cts > 25 * 60_000;
      if (text) await conv.editMessage(id, await encrypt(withReply(await audioMessage(blob, text, duration, r.segments), reply)), late || undefined);
    } catch {
      // sem transcrição (serviço fora do ar, fila cheia...): o áudio já foi enviado
    }
  });

  // sair do chat durante a gravação descarta o áudio e libera o microfone
  useEffect(() => () => {
    const r = recorder.current;
    if (r) { r.cancelled = true; r.mr.stop(); }
  }, []);

  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  // veio do menu Compartilhar do sistema: o texto vai para a caixa e as mídias são enviadas
  useEffect(() => {
    if (!pendingShare) return;
    if (pendingShare.text) input.current?.append(pendingShare.text);
    if (pendingShare.files.length) sendFiles(pendingShare.files);
    onShareDone();
  }, [pendingShare]);

  const sendFiles = async (files) => {
    if (!secret) return setError('Enter the conversation key to send files');
    const ok = files.filter((f) => f.size > 0);
    if (!ok.length) return setError('Empty file');
    if (files.length > 5) setError('Maximum of 5 files at a time; sending the first 5');
    for (const f of ok.slice(0, 5)) await sendImage(f);
  };
  const dnd = {
    onDragEnter: (e) => { if (hasFiles(e)) { e.preventDefault(); dragDepth.current++; setDragging(true); } },
    onDragOver: (e) => { if (hasFiles(e)) e.preventDefault(); },
    onDragLeave: (e) => { if (hasFiles(e) && --dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } },
    onDrop: (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      sendFiles([...e.dataTransfer.files]);
    },
  };

  // Ctrl+V com imagem/arquivo: mostra o que foi colado e só envia depois da confirmação
  const [pasted, setPasted] = useState(null);
  const paste = (e) => {
    const file = [...e.clipboardData.files][0];
    if (!file) return;
    e.preventDefault();
    if (!secret) return setError('Enter the conversation key to send');
    setPasted(file);
  };

  const pick = (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) sendImage(file);
  };

  const clear = async () => {
    const name = channels.find((c) => c.id === channel)?.name ?? 'general';
    const where = server ? `on the server ${server.name}? This deletes for all members` : (self ? "in My notes?" : `with ${friend}? This deletes for both sides`);
    if (!window.confirm(`Permanently delete all messages of #${name} ${where}; this cannot be undone.`)) return;
    setError('');
    try {
      await conv.clearMessages(channel);
    } catch (err) {
      setError(err.message);
    }
  };

  const show = (m) => {
    if (!secret) return <em className="locked">🔒 {m.data.slice(0, 40)}…</em>;
    if (plain[m.id] === undefined) return '…';
    if (plain[m.id] == null) return <em className="locked">🔒 wrong key</em>;
    const p = messageOf(plain[m.id]).body;
    const media = mediaOf(p);
    if (media?.kind === 'live') return <LiveBlock media={media} m={m} me={me} server={server?.id} />;
    if (media?.kind === 'location') return <LocationCard media={media} />;
    if (media?.kind === 'nudge') return <em className="nudge-line">📳 {m.from === me ? 'You nudged' : `${m.from} nudged`} you!</em>;
    if (media?.kind === 'audio') {
      const ov = trOv[ovKey(m)]; // transcrição refeita neste navegador (áudio de outra pessoa)
      return <VoiceMessage media={ov ? { ...media, transcript: ov.t, segments: ov.s } : media} pending={transcribing.has(m.id)} />;
    }
    if (!media) {
      const embed = embedOf(p);
      return <>{hasMarkdown(p) ? <Markdown text={p} /> : <Linkified text={p} />}{embed && <EmbedCard embed={embed} />}</>;
    }
    if (media.file && isHtmlFile(media.file)) {
      return <HtmlPreview media={media} conv={conv} secret={secret} saltA={saltA} saltB={saltB} />;
    }
    if (media.file && (isEpubFile(media.file) || isMdFile(media.file) || isPdfFile(media.file))) {
      return <EpubCard media={media} conv={conv} secret={secret} saltA={saltA} saltB={saltB} onZoom={setZoom} />;
    }
    if (media.file) {
      return <FileMedia media={media} conv={conv} secret={secret} saltA={saltA} saltB={saltB} onZoom={setZoom} />;
    }
    if (media.kind === 'video') {
      return <video src={media.src} controls loop muted playsInline preload="metadata" referrerPolicy="no-referrer" />;
    }
    const editable = secret && /^data:image\/(png|jpeg|webp);/.test(media.src); // GIFs animados não: o editor desenharia só no primeiro quadro
    return (
      <span className="img-wrap">
        <img src={media.src} alt="image" referrerPolicy="no-referrer" onClick={() => setZoom(media.src)} />
        {editable && <button type="button" className="img-edit" title="Edit image" aria-label="Edit image" onClick={(e) => { e.stopPropagation(); setImgEditing({ src: media.src, id: m.id, mine: m.from === me, reply: messageOf(plain[m.id]).reply }); }}><Icon name="edit" /></button>}
      </span>
    );
  };

  return (
    <section className="chat" {...dnd}>
      <input ref={bgInput} type="file" accept="image/*" hidden onChange={pickBg} />
      <input ref={p2pInput} type="file" hidden onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) onP2P(f); }} />
      {dragging && <div className="drop-overlay">Drop to send (images, videos and files)</div>}
      <header>
        <button type="button" className="link back" onClick={onBack}>←</button>
        {server ? (
          <strong># {channels.find((c) => c.id === channel)?.name ?? 'general'}<small className={typingLabel ? 'status on' : undefined}>{typingLabel || `${server.name} · ${memberCount ?? '…'} members`}</small></strong>
        ) : (
          <strong>{self ? 'My notes' : label ? `${label} · ${friend}` : friend}<small className={self ? undefined : `status${typingLabel ? ' on' : online && busy ? ' busy' : online && !idle ? ' on' : online ? ' away' : ''}`}>{self ? 'only you see it' : typingLabel || (online ? (busy ? 'busy' : idle ? 'away' : 'online') : 'offline')}{mobile && !self && !server && online && <PhoneIcon />}</small></strong>
        )}
         <button type="button" className="link" title="Search this conversation" aria-label="Search this conversation" onClick={openSearch}>
           <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
         </button>
         {onRegister && <button type="button" className="link" title="Create your account" onClick={onRegister}>Cadastrar</button>}
         {!server && !self && <button type="button" className="link" title="Audio call" disabled={callBusy} onClick={onCall}>📞</button>}
         {!server && !self && <GameInviteButton friend={friend} onError={setError} />}
        {(
          <div className="more-menu">
            <button type="button" className="link" title="More options" aria-label="More options" onClick={() => setMenuOpen((o) => !o)}>⋮</button>
            {menuOpen && (
              <>
                <div className="more-backdrop" onClick={() => setMenuOpen(false)} />
                <div className="more-list" onClick={() => setMenuOpen(false)}>
                  {!server && !self && (
                    <button type="button" className="with-icon" disabled={!secret} title={secret ? 'Shakes the contact\'s screen' : 'Set the conversation key first'} onClick={sendNudge}>
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="8" y="3" width="8" height="18" rx="2" />
                        <path d="M11 18h2" />
                        <path d="M4 8c-1 2.5-1 5.5 0 8M20 8c1 2.5 1 5.5 0 8" />
                      </svg>
                      Nudge
                    </button>
                  )}
                  {!server && !self && (chessGame ? (
                    <button type="button" title="Opens the open match with this friend" onClick={() => chessStore.invite(friend).catch((err) => setError(err.message))}>
                      <GameIcon id={chessGame.game ?? 'chess'} /> {chessGame.status === 'active' ? 'Open the match' : 'Game invitation sent'}
                    </button>
                  ) : GAMES.map((g) => (
                    <button type="button" key={g.id} title={`Invite to an online ${g.name.toLowerCase()} match`} onClick={() => chessStore.invite(friend, g.id).catch((err) => setError(err.message))}>
                      <GameIcon id={g.id} /> Convidar para {g.name.toLowerCase()}
                    </button>
                  )))}
                  {!server && <button type="button" title={self ? 'Sends directly to another device of yours, without going through the server' : 'Sends directly to your friend (they must be online), without going through the server'} onClick={() => p2pInput.current?.click()}>Send file directly (P2P)</button>}
                  <button type="button" onClick={() => setKeyOpen(true)}>{secretInput ? 'Conversation key' : 'Conversation key (default)'}</button>
                  {(!server || canManage) && <button type="button" onClick={() => setBgOpen(true)}>Chat background</button>}
                  <button type="button" onClick={() => setBehaviorOpen(true)}>Behavior</button>
                  <button type="button" onClick={() => setTouch(!touchControls)}>{touchControls ? 'Turn off touch controls' : 'Turn on touch controls'}</button>
                  {!server && !self && <button type="button" className="danger" onClick={onRemove}>Remove friend</button>}
                  {server && canManage && <button type="button" onClick={toggleMute}>{channels.find((c) => c.id === channel)?.muted ? '🔔 Unmute channel' : '🔕 Mute channel'}</button>}
                  {server && canManage && channel !== 'main' && <button type="button" className="danger" onClick={delChannel}>Delete channel</button>}
                  {canManage && <button type="button" className="danger" onClick={clear}>Clear chat</button>}
                  {!server && !self && <button type="button" className="danger" onClick={onBlock}>Block</button>}
                </div>
              </>
            )}
          </div>
        )}
      </header>
      {!noticeHidden && (
        <div className="notice info-notice">
          <span className={`notice-text${noticeOpen ? ' open' : ''}`}>
            🔒 Messages (and media sent) are encrypted in your browser (exception: the audio of a voice message is sent unencrypted to the server only to be transcribed and then discarded; server notes are stored as plain .md files). The backend never saves the conversation key, only the already encrypted message. The key is kept only in this browser (localStorage, one per friend) and is erased when you click Sign out. It is never sent to the backend. You can check this in the Network tab of your browser developer tools: no request contains the key.
          </span>
          <button type="button" className="link" onClick={() => setNoticeOpen((o) => !o)}>{noticeOpen ? 'show less' : 'show more'}</button>
          <button type="button" className="link" title="Close" onClick={hideNotice}>✕</button>
        </div>
      )}
      {keyOpen && (
        <div className="share-overlay" onClick={() => setKeyOpen(false)}>
          <form className="share-box behavior" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); setKeyOpen(false); }}>
            <h3>Chave · {server ? server.name : self ? 'My notes' : friend}</h3>
            <input
              autoFocus
                type="text"
                className="secret-input"
                name="conversation-key"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                placeholder={server ? 'Server key (empty = default)' : 'Conversation key (empty = default)'}
                value={secretInput}
                onChange={(e) => onSecretChange(e.target.value)}
              />
            <button type="submit">Ok</button>
          </form>
        </div>
      )}
      {bgOpen && (
        <div className="share-overlay" onClick={() => setBgOpen(false)}>
          <div className="share-box behavior" onClick={(e) => e.stopPropagation()}>
            <h3>Fundo do chat · {server ? server.name : self ? 'My notes' : friend}</h3>
            <div className="bg-preview" style={bg ? { backgroundImage: `linear-gradient(rgba(0,0,0,${dim / 100}), rgba(0,0,0,${dim / 100})), url("${bg}")` } : undefined}>
              {!bg && <span>No image</span>}
            </div>
            <button type="button" onClick={() => bgInput.current?.click()}>{bg ? 'Change image' : 'Choose image'}</button>
            <label className="bg-dim">
              <span>Escuridão · {dim}%</span>
              <input type="range" min="0" max="90" step="5" value={dim} disabled={!bg} onChange={(e) => changeDim(Number(e.target.value))} />
            </label>
            {bg && <button type="button" className="danger" onClick={guard(() => conv.clearBackground())}>Remove image</button>}
            <p className="hint">Applies to everyone in this conversation. {error && <b>{error}</b>}</p>
            <button type="button" onClick={() => setBgOpen(false)}>Close</button>
          </div>
        </div>
      )}
      {behaviorOpen && (
        <div className="share-overlay" onClick={() => setBehaviorOpen(false)}>
          <div className="share-box behavior" onClick={(e) => e.stopPropagation()}>
            <h3>Behavior · {server ? server.name : friend}</h3>
            <label className="opt">
              <input type="checkbox" checked={!!behavior.speak} disabled={!speechSupported} onChange={(e) => onBehavior({ speak: e.target.checked })} />
              <span>Ler mensagens com falador{!speechSupported && ' (unavailable in this browser)'}</span>
            </label>
            <label className="opt">
              <input type="checkbox" checked={!!behavior.audio} onChange={(e) => onBehavior({ audio: e.target.checked })} />
              <span>Read audio messages automatically</span>
            </label>
            <div className="opt opt-select">
              <span>Audio transcription quality</span>
              <Select ariaLabel="Audio transcription quality" value={behavior.whisper ?? 'maximo'} options={WHISPER_LEVELS.map((l) => ({ value: l.id, label: l.name }))} onChange={(v) => onBehavior({ whisper: v })} />
              <small>{WHISPER_LEVELS.find((l) => l.id === (behavior.whisper ?? 'maximo'))?.info} Applies to the audio you send in this conversation.</small>
            </div>
            <label className="opt">
              <input type="checkbox" checked={behavior.noSonic ?? true} onChange={(e) => onBehavior({ noSonic: e.target.checked })} />
              <span>Disable Sonic (mascot, TV, lightning and ball)</span>
            </label>
            <label className="opt">
              <input type="checkbox" checked={!!behavior.noTv} disabled={behavior.noSonic ?? true} onChange={(e) => onBehavior({ noTv: e.target.checked })} />
              <span>Disable the TV</span>
            </label>
            <label className="opt">
              <input type="checkbox" checked={!!behavior.noLightning} disabled={behavior.noSonic ?? true} onChange={(e) => onBehavior({ noLightning: e.target.checked })} />
              <span>Disable the lightning</span>
            </label>
            <label className="opt">
              <input type="checkbox" checked={!!behavior.noBall} disabled={behavior.noSonic ?? true} onChange={(e) => onBehavior({ noBall: e.target.checked })} />
              <span>Disable the ball</span>
            </label>
            <label className="opt">
              <input type="checkbox" checked={!!behavior.noTypeJump} disabled={behavior.noSonic ?? true} onChange={(e) => onBehavior({ noTypeJump: e.target.checked })} />
              <span>When typing, move Sonic only with the left/right arrows</span>
            </label>
            <p className="hint">Applies only to this conversation and only with the app open (the audio, only with the screen on).</p>
            <button type="button" onClick={() => setBehaviorOpen(false)}>Close</button>
          </div>
        </div>
      )}
      <div className="stage" ref={stageRef} style={bg ? { backgroundImage: `linear-gradient(rgba(0,0,0,${dim / 100}), rgba(0,0,0,${dim / 100})), url("${bg}")`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}>
        {!(behavior.noSonic ?? true) && <Sonic noTv={!!behavior.noTv} noLightning={!!behavior.noLightning} noBall={!!behavior.noBall} noTypeJump={!!behavior.noTypeJump} stageRef={stageRef} me={me} conv={server ? { server: server.id } : { friend }} channel={channel} onSmash={(node) => {
          // o mascote bateu num texto: apaga a mensagem (só se eu puder) e devolve true para ele quebrar a div
          const m = raw.find((x) => `msg-${x.id}` === node.id);
          if (!m || !canDelete(m)) return false;
          conv.deleteMessage(m.id).catch(() => unshatter(node));
          return true;
        }} onLookUp={editLast} />}
      {sr && (
        <div className="searchbar" role="search">
          <input
            id="chat-search" type="search" autoFocus value={sr.q} placeholder="Search this conversation" aria-label="Search"
            onChange={(e) => onSearchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') closeSearch();
              else if (e.key === 'Enter') { e.preventDefault(); runSearch(sr.q, srLast.current !== sr.q ? 'new' : e.shiftKey ? 'newer' : 'older'); }
            }}
          />
          <span className="search-count" aria-live="polite">
            {sr.busy || !sr.hits.length || !sr.cur ? sr.note : `${sr.hits.length - sr.hits.indexOf(sr.cur)}/${sr.hits.length}${hasMore ? '+' : ''}`}
          </span>
          <button type="button" className="link" title="Older result (Enter)" aria-label="Older result" disabled={!sr.q.trim()} onClick={() => runSearch(sr.q, srLast.current !== sr.q ? 'new' : 'older')}>↑</button>
          <button type="button" className="link" title="Newer result (Shift+Enter)" aria-label="Newer result" disabled={!sr.q.trim() || srLast.current !== sr.q} onClick={() => runSearch(sr.q, 'newer')}>↓</button>
          <button type="button" className="link" title="Close (Esc)" aria-label="Close the search" onClick={closeSearch}>✕</button>
        </div>
      )}
      <div className="messages" ref={list} onScroll={onScroll} onWheel={stopPin} onTouchStart={stopPin} onPointerDown={stopPin}>
        {hasMore && <p className="older">Loading earlier messages…</p>}
        {view.map((m, i) => {
          const parts = partsOf(m);
          const reply = parts?.reply;
          const prev = view[i - 1];
          const head = !prev || prev.from !== m.from || (m.cts ?? m.ts) - (prev.cts ?? prev.ts) > GROUP_MS || !!reply;
          const isEditing = editing?.id === m.id;
          if (!glowIds.current.has(m.id) && Date.now() - m.ts < 6000) glowIds.current.add(m.id);
          const glow = glowIds.current.has(m.id);
          return (
            <div
              key={m.cid || m.id}
              id={`msg-${m.id}`}
              data-from={m.from}
              className={`msg${head ? ' head' : ''}${m.from === me ? ' mine' : ''}${selected === m.id ? ' selected' : ''}${glow ? ' glow' : ''}${hitSet.has(m.id) ? ' hit' : ''}${sr?.cur === m.id ? ' hit-cur' : ''}`}
              onClick={(e) => {
                if (e.target.closest('a,button,img,video,audio,textarea,iframe')) return;
                setSelected(selected === m.id ? null : m.id);
              }}
            >
              <div className="msg-gutter">
                {head ? <Avatar login={m.from} /> : <time>{new Date(m.cts ?? m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>}
              </div>
              <div className="msg-main">
                {reply && (
                  <button type="button" className="reply-ref" title="Go to the message" onClick={() => jumpTo(reply.id)}>
                    <Icon name="reply" /><b>{reply.from}</b><span>{reply.p}</span>
                  </button>
                )}
                {parts?.fwd && <small className="fwd-label"><Icon name="forward" /> Forwarded</small>}
                {head && (
                  <div className="msg-head">
                    <b className="author">{m.from}</b>
                    <time>{stamp(m.cts ?? m.ts)}</time>
                  </div>
                )}
                {isEditing ? (
                  <div className="editor">
                    <textarea
                      autoFocus
                      ref={(el) => { if (el && !el.dataset.placed) { el.dataset.placed = '1'; el.setSelectionRange(el.value.length, el.value.length); } }} // cursor depois do último caractere ao abrir
                      rows={2}
                      value={editing.text}
                      onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setEditing(null);
                        else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !matchMedia('(pointer: coarse)').matches) {
                          e.preventDefault();
                          saveEdit(m);
                        }
                      }}
                    />
                    <div className="editor-actions">
                      <button type="button" onClick={() => saveEdit(m)}>Save</button>
                      <button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button>
                      <small>Esc cancels · Enter saves</small>
                    </div>
                  </div>
                ) : (
                  <div className="msg-body" data-type={typeIds.current.has(m.id) && plain[m.id] != null && !mediaOf(messageOf(plain[m.id]).body) ? '1' : undefined}>
                    {show(m)}
                    {m.edited && <small className="edited" title={stamp(m.edited)}>(editado)</small>}
                    {m.from === me && !server && (
                      <span className={`ticks ${m.seq <= friendRead ? 'read' : ''}`} title={m.seq <= friendRead ? 'Read' : 'Sent'}>
                        {m.seq <= friendRead ? '✓✓' : '✓'}
                      </span>
                    )}
                  </div>
                )}
                {m.pending && <SendStatus item={m.pending} />}
                {parts && downloadUrlOf(parts.body) && <DlNote url={downloadUrlOf(parts.body)} />}
                {(m.reactions ?? []).length > 0 && (
                  <div className="reactions">
                    {m.reactions.map((r) => (
                      <button
                        key={r.emoji}
                        type="button"
                        className={`reaction ${r.users.includes(me) ? 'mine' : ''}`}
                        title={r.users.join(', ')}
                        onClick={() => react(m.id, r.emoji)}
                      >
                        {r.emoji} {r.users.length}
                      </button>
                    ))}
                  </div>
                )}
              {!isEditing && !m.pending && (
                <div className="msg-actions-wrap">
                <div className="msg-actions" role="toolbar">
                  <button type="button" title="React" aria-label="React" onClick={() => { setSelected(null); setPicker(picker === m.id ? null : m.id); }}><Icon name="smile" /></button>
                  {parts && <button type="button" title="Reply" aria-label="Reply" onClick={() => startReply(m)}><Icon name="reply" /></button>}
                  {parts && mediaOf(parts.body)?.kind === 'audio' && !mediaOf(parts.body).sound && !transcribing.has(m.id) && <button type="button" title="Reprocess the transcript" aria-label="Reprocess the transcript" onClick={() => setReprocessing({ m, parts })}><Icon name="refresh" /></button>}
                  {parts && downloadUrlOf(parts.body) && <DlButton url={downloadUrlOf(parts.body)} />}
                  {parts && !['nudge', 'live'].includes(mediaOf(parts.body)?.kind) && <button type="button" title="Forward" aria-label="Forward" onClick={() => onForward?.({ body: parts.body, source: { conv, secret, saltA, saltB } })}><Icon name="forward" /></button>}
                  {canEdit(m) && <button type="button" title="Edit" aria-label="Edit" onClick={() => startEdit(m)}><Icon name="edit" /></button>}
                  {canDelete(m) && <button type="button" className="danger" title="Delete" aria-label="Delete" onClick={() => remove(m)}><Icon name="trash" /></button>}
                </div>
                </div>
              )}
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>
      </div>
      {mediaJobs.map((j) => <p key={j.id} className="media-status"><span className="spinner" /> {j.text}</p>)}
      {error && <p className="error">{error}</p>}
      {zoom && <ImageViewer src={zoom} onClose={() => setZoom(null)} />}
      {picker === 'compose' && (
        <div className="picker-tabs">
          <button type="button" className={`chip${pickerTab === 'gif' ? ' active' : ''}`} onClick={() => setPickerTab('gif')}>GIF</button>
          <button type="button" className={`chip${pickerTab === 'emoji' ? ' active' : ''}`} onClick={() => setPickerTab('emoji')}>Emoji</button>
          <button type="button" className={`chip${pickerTab === 'sound' ? ' active' : ''}`} onClick={() => setPickerTab('sound')}>Sounds</button>
          <button type="button" className={`chip${pickerTab === 'sticker' ? ' active' : ''}`} onClick={() => setPickerTab('sticker')}>Stickers</button>
        </div>
      )}
      {picker === 'compose' && pickerTab === 'sticker' && <StickerPicker me={me} onSend={sendSticker} />}
      {picker === 'compose' && pickerTab === 'gif' && <GifPicker onPick={sendGif} favs={favs} onToggleFav={toggleGifFav} />}
      {picker === 'compose' && pickerTab === 'sound' && <SoundPicker me={me} onSend={sendSound} />}
      {picker && !(picker === 'compose' && (pickerTab === 'gif' || pickerTab === 'sound' || pickerTab === 'sticker')) && (
        <EmojiPanel favs={favs} recent={recent} onPick={pickEmoji} onFav={toggleEmojiFav} />
      )}
      {rec && rec !== 'sending' && (
        <p className="notice rec-notice">
          🎙️ When sent, the audio goes to the server unencrypted only for transcription (Whisper) and is then discarded.
          After that, audio and text are stored only encrypted.
        </p>
      )}
      {replyTo && (
        <div className="reply-bar">
          <Icon name="reply" />
          <span>Replying to  <b>{replyTo.from}</b></span>
          <span className="reply-preview">{replyTo.p}</span>
          <button type="button" className="link" title="Cancel reply" aria-label="Cancel reply" onClick={() => setReplyTo(null)}><Icon name="close" /></button>
        </div>
      )}
      <form className="composer" style={touchControls ? { display: 'none' } : undefined} onSubmit={(e) => { setPicker(null); send(e); }} onMouseDown={(e) => { if (e.target.tagName === 'TEXTAREA') setSelected(null); }}>
        <button type="button" className="link emoji-toggle" title="GIFs and emojis" aria-label="GIFs and emojis" disabled={!secret} onClick={() => setPicker((p) => (p === 'compose' ? null : 'compose'))}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm3.5-9c.83 0 1.5-.67 1.5-1.5S16.33 8 15.5 8 14 8.67 14 9.5s.67 1.5 1.5 1.5zm-7 0c.83 0 1.5-.67 1.5-1.5S9.33 8 8.5 8 7 8.67 7 9.5 7.67 11 8.5 11zm3.5 6.5c2.33 0 4.31-1.46 5.11-3.5H6.89c.8 2.04 2.78 3.5 5.11 3.5z" /></svg>
        </button>
        <MessageInput
          ref={input}
          placeholder={secret ? 'Message' : 'Enter the conversation key to send'}
          hidden={!!rec}
          disabled={!secret}
          onHasText={setHasText}
          onFocusChange={setInputFocused}
          onTyping={(on) => sendTyping(on ? 'typing' : '')}
          onEscape={() => { if (!picker && replyTo) setReplyTo(null); }}
          onArrowUp={editLast}
          onPaste={paste}
        />
        {rec ? (
          <div className="recording">
            {rec === 'sending' ? (
              <span>⏳ Sending…</span>
            ) : (
              <>
                <span className="rec-dot">●</span>
                <span>{fmtTime(rec.seconds)}</span>
                {recLocked ? (
                  <>
                    <button type="button" className="round rec-cancel" title="Cancel recording" aria-label="Cancel recording" onClick={() => stopRecording(true)}>🗑️</button>
                    <button type="button" className="round" title="Send recording" aria-label="Send recording" onClick={() => stopRecording(false)}>
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11h12.17l-5.58-5.59L12 4l8 8-8 8-1.41-1.41L16.17 13H4z" /></svg>
                    </button>
                  </>
                ) : (
                  <span className="rec-hint">{willCancel ? 'Release to cancel' : willLock ? 'Release to lock' : 'Release to send · ← cancel · ↑ lock'}</span>
                )}
              </>
            )}
          </div>
        ) : null}
        <input ref={fileInput} type="file" hidden disabled={!secret} onChange={pick} />
        <input ref={galleryInput} type="file" hidden accept="image/*,video/*" multiple disabled={!secret} onChange={(e) => { const l = [...e.target.files]; e.target.value = ''; if (l.length) sendFiles(l); }} />
        {!rec && (
          <div className="attach-wrap">
            <button type="button" className="attach attach-btn" title="Attach: file, gallery, camera or record the screen" aria-label="Attach" aria-haspopup="menu" aria-expanded={attachOpen} disabled={!secret || !!activeRec} onClick={() => setAttachOpen((o) => !o)}>📎</button>
            {attachOpen && (
              <>
                <div className="more-backdrop" onClick={() => setAttachOpen(false)} />
                <div className="attach-menu" role="menu" onClick={() => setAttachOpen(false)}>
                  <button type="button" role="menuitem" onClick={() => fileInput.current?.click()}>📎 <span>File</span></button>
                  <button type="button" role="menuitem" onClick={() => galleryInput.current?.click()}>
                    <svg className="ico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z" /></svg> <span>Gallery (photos and videos)</span>
                  </button>
                  {!!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined' && (
                    <button type="button" role="menuitem" onClick={() => setCamera(true)}><Icon name="camera" /> <span>Camera (photo or video)</span></button>
                  )}
                  {!!navigator.geolocation && (
                    <button type="button" role="menuitem" onClick={shareLocation}>📍 <span>Location (Google Maps)</span></button>
                  )}
                  {screenRecordingSupported() && (
                    <>
                      <p className="attach-sep">⏺ Record the screen</p>
                      <button type="button" role="menuitem" onClick={() => beginScreenRec('browser')}><span>Browser tab</span></button>
                      <button type="button" role="menuitem" onClick={() => beginScreenRec('window')}><span>Window</span></button>
                      <button type="button" role="menuitem" onClick={() => beginScreenRec('monitor')}><span>Entire screen</span></button>
                      {!self && (
                        <>
                          <p className="attach-sep">🔴 Broadcast the screen live</p>
                          <button type="button" role="menuitem" disabled={!!liveState.broadcast} onClick={() => beginLive('browser')}><span>Browser tab</span></button>
                          <button type="button" role="menuitem" disabled={!!liveState.broadcast} onClick={() => beginLive('window')}><span>Window</span></button>
                          <button type="button" role="menuitem" disabled={!!liveState.broadcast} onClick={() => beginLive('monitor')}><span>Entire screen</span></button>
                        </>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        )}
        {hasText && !rec ? (
          <button type="submit" className="round" title="Send" aria-label="Send" disabled={!secret}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11h12.17l-5.58-5.59L12 4l8 8-8 8-1.41-1.41L16.17 13H4z" /></svg>
          </button>
        ) : recLocked ? null : inputFocused && !rec ? null : (
          <div className="mic-wrap">
            {rec && rec !== 'sending' && <div className={`trash${willCancel ? ' active' : ''}`}>🗑️</div>}
            {rec && rec !== 'sending' && <div className={`lockhint${willLock ? ' active' : ''}`}>🔒</div>}
            <button
              type="button"
              className={`round mic${rec && rec !== 'sending' ? ' held' : ''}`}
              title="Hold to record an audio message"
              aria-label="Record an audio message"
              disabled={!secret || rec === 'sending'}
              onPointerDown={micDown}
              onPointerMove={micMove}
              onPointerUp={micUp}
              onPointerCancel={(e) => micUp(e, true)}
              onContextMenu={(e) => e.preventDefault()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z" /></svg>
            </button>
          </div>
        )}
      </form>
      {touchControls && <TouchPad onClose={() => setTouch(false)} />}
      {reprocessing && <ReprocessDialog current={behavior.whisper ?? 'maximo'} onCancel={() => setReprocessing(null)} onPick={(level) => reprocess(reprocessing.m, reprocessing.parts, level)} />}
      {locConfirm && <LocationConfirm loc={locConfirm} onSend={sendLocation} onCancel={() => setLocConfirm(null)} />}
      {locating && <div className="media-status" role="status"><span className="spinner" /> Getting your location…</div>}
      {pasted && <PasteConfirm file={pasted} onCancel={() => setPasted(null)} onSend={() => { const f = pasted; setPasted(null); sendImage(f); }} />}
      {imgEditing && (
        <ImageEditor
          src={imgEditing.src} saveLabel={imgEditing.mine ? 'Save' : 'Send copy ➤'} onCancel={() => setImgEditing(null)}
          onSend={async (file) => {
            if (imgEditing.mine) { // minha mensagem: o resultado substitui a imagem original (a mensagem fica como "editada")
              const url = await imageToDataUrl(file);
              await conv.editMessage(imgEditing.id, await encrypt(withReply(url, imgEditing.reply)), true);
            } else await sendImage(file); // imagem de outra pessoa não pode ser alterada: vai como uma nova mensagem minha
            setImgEditing(null);
          }}
        />
      )}
      {camera && <CameraCapture onClose={() => setCamera(false)} onCapture={(f) => { setCamera(false); sendImage(f); }} />}
    </section>
  );
}

// Cada conversa tem uma chave: o login do amigo ou, num servidor, o id dele com um prefixo que nenhum
// login pode ter (caractere de controle). Assim secrets, não lidas e canais usam o mesmo mapa.
const SERVER_PREFIX = '\u0001';
const serverKey = (id) => SERVER_PREFIX + id;
const isServerKey = (k) => typeof k === 'string' && k.startsWith(SERVER_PREFIX);
const serverIdOf = (k) => k.slice(1);
const targetOf = (k) => (isServerKey(k) ? { server: serverIdOf(k) } : { friend: k });

const SERVER_COLORS = ['#5865f2', '#2f6feb', '#1f9d8f', '#3fb950', '#d29922', '#e5484d', '#db61a2', '#a371f7'];
const initials = (name) => [...name.trim()].slice(0, 2).join('').toUpperCase();
const serverIcon = (s) => s.icon || initials(s.name);
// Ícone do servidor: a foto (se o dono colocou uma) ou o emoji/iniciais
function ServerGlyph({ s }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [s.iconV]);
  return s.iconV && !broken ? <img className="server-photo" src={api.serverIconUrl(s.id, s.iconV)} alt="" onError={() => setBroken(true)} /> : serverIcon(s);
}

// Rota na URL (#/amigo/canal ou #/@s/servidor/canal): o refresh volta para a mesma conversa e o botão
// voltar do aparelho funciona. "@s" sem codificar nunca é um login, pois o login vai codificado.
function routeFromHash() {
  const raw = location.hash.replace(/^#\/?/, '').split('/');
  const dec = (p) => {
    try { return decodeURIComponent(p ?? ''); } catch { return ''; }
  };
  if (raw[0] === '@s') {
    const id = dec(raw[1]);
    return id ? { key: serverKey(id), channel: dec(raw[2]) || 'main' } : null;
  }
  const friend = dec(raw[0]);
  return friend ? { key: friend, channel: dec(raw[1]) || 'main' } : null;
}
function hashFor(key, channel) {
  if (!key) return '';
  const ch = channel && channel !== 'main' ? `/${encodeURIComponent(channel)}` : '';
  return isServerKey(key) ? `#/@s/${encodeURIComponent(serverIdOf(key))}${ch}` : `#/${encodeURIComponent(key)}${ch}`;
}

const PlusIcon = () => (
  <svg className="plus" viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z" /></svg>
);

function CreateServer({ onClose, onCreate }) {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('🚀');
  const [color, setColor] = useState(SERVER_COLORS[0]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) return setError('Give the server a name');
    setBusy(true);
    setError('');
    try {
      await onCreate(name.trim(), icon, color);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <div className="share-overlay" onClick={onClose}>
      <form className="share-box create-server" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h3>Create server</h3>
        <div className="server-preview" style={{ background: color }}>{icon || initials(name) || '?'}</div>
        <input placeholder="Server name" maxLength={32} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <div className="swatches">
          {SERVER_COLORS.map((c) => (
            <button key={c} type="button" aria-label={`Color ${c}`} className={`swatch${c === color ? ' on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} />
          ))}
        </div>
        <div className="icon-grid">
          {EMOJIS.map((e) => (
            <button key={e} type="button" className={`emoji${e === icon ? ' on' : ''}`} onClick={() => setIcon(e)}>{e}</button>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
        <button type="submit" disabled={busy}>Create</button>
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
      </form>
    </div>
  );
}

function Messenger({ me, guest, onLogout }) {
  useEffect(() => { chessStore.reset(); return () => chessStore.reset(); }, []); // as partidas são de quem está logado
  const claude = useClaude();
  const [tarsOk, setTarsOk] = useState(false); // o serviço de pesquisa nas notas (Tars) está no ar
  useEffect(() => { claudeStore.connect(); return () => claudeStore.disconnect(); }, []); // o Claude só aparece para as contas liberadas
  const [friends, setFriends] = useState([]);
  const [requests, setRequests] = useState([]);
  const [blocked, setBlocked] = useState([]);
  const [regOpen, setRegOpen] = useState(false);
  const [invLabels, setInvLabels] = useState({}); // login do convidado -> nome que você deu ao convite
  const [active, setActive] = useState(() => routeFromHash()?.key ?? null);
  const [serverView, setServerView] = useState(() => { const k = routeFromHash()?.key; return isServerKey(k) ? serverIdOf(k) : null; }); // servidor aberto na lateral
  const [servers, setServers] = useState([]);
  const tarsSid = serverView ?? servers[0]?.id ?? null; // o canal Tars aparece para qualquer membro: o teste usa o token do servidor
  useEffect(() => {
    if (tarsOk || !tarsSid) return undefined;
    let alive = true;
    const check = () => tarsAvailable(tarsSid).then((ok) => { if (alive && ok) setTarsOk(true); });
    check();
    const iv = setInterval(check, 120000);
    return () => { alive = false; clearInterval(iv); };
  }, [tarsOk, tarsSid]);
  const [serverInfo, setServerInfo] = useState(null); // detalhes (membros) do servidor aberto
  const [creating, setCreating] = useState(false);
  const [newFriend, setNewFriend] = useState('');
  const [info, setInfo] = useState({ text: '', error: false });
  const [incoming, setIncoming] = useState(null);
  const [cleared, setCleared] = useState({}); // conversa -> canal -> contador; muda quando o canal é apagado
  const [channelsBy, setChannelsBy] = useState({}); // conversa -> [{ id, name }]
  const [channelOf, setChannelOf] = useState(() => { const r = routeFromHash(); return r ? { [r.key]: r.channel } : {}; }); // conversa -> canal aberto
  const [reactionEv, setReactionEv] = useState(null);
  const [readEv, setReadEv] = useState(null);
  const [typingEv, setTypingEv] = useState(null);
  const [editEv, setEditEv] = useState(null);
  const [bgEv, setBgEv] = useState(null);
  const [notesEv, setNotesEv] = useState(null);
  const [noteViewers, setNoteViewers] = useState({}); // servidor -> [[login, nota]] (quem está com cada nota aberta) // alguém criou/editou/moveu/apagou uma nota de servidor
  const [deleteEv, setDeleteEv] = useState(null);
  const [avatars, setAvatars] = useState({});
  const [online, setOnline] = useState(() => new Set());
  const [idle, setIdle] = useState(() => new Set()); // online mas parado (ausente)
  const wsRef = useRef(null);
  useEffect(() => { startClockSync(); }, []); // mantém o relógio alinhado ao do servidor (horário das mensagens)
  useEffect(() => { outbox.start(me); return () => outbox.stop(); }, [me]); // retoma os envios que ficaram pendentes
  useEffect(() => () => readerStore.close(), []); // ao sair da conta o leitor não pode ficar aberto para o próximo login
  const [mobileLogins, setMobileLogins] = useState(() => new Set()); // amigos online só no celular
  const [busyLogins, setBusyLogins] = useState(() => new Set()); // amigos com o status "ocupado"
  const [viewers, setViewers] = useState(() => new Set()); // amigos olhando a conversa com você agora (janela em foco)
  const [settings, setSettings] = useState(() => loadSettings(me));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [theme, setThemeState] = useState(getTheme);
  const [forwarding, setForwarding] = useState(null); // mensagem sendo encaminhada: { body, source }
  const idleRef = useRef(false); // este aparelho está ausente?
  const [share, setShare] = useState(null); // algo recebido pelo menu Compartilhar, aguardando escolher o amigo
  const [sharePick, setSharePick] = useState(null); // ... e depois de escolhido, entregue ao chat aberto
  useEffect(() => { takeShare().then((s) => s && setShare(s)); }, []);
  // chave de cada conversa (amigo), lembrada neste navegador; sai junto com o logout
  const [secrets, setSecrets] = useState(() => loadSecrets(me));
  const [unread, setUnread] = useState({}); // conversa -> canal -> não lidas
  const { call, audio, canShare, start: startCall, accept: acceptCall, hangup, toggleMute, startShare, stopShare, handle: handleCall } = useCall();
  useEffect(() => { blockUpdate('call', call.status !== 'idle'); }, [call.status]);
  const p2p = useP2P(me);
  const handleP2PRef = useRef(p2p.handle);
  handleP2PRef.current = p2p.handle;
  const handleCallRef = useRef(handleCall);
  handleCallRef.current = handleCall;
  const [pushIssue, setPushIssue] = useState('');
  // "Comportamento" de cada conversa (falador e áudio automático), desligado por padrão
  const [behaviors, setBehaviors] = useState(() => loadBehavior(me));
  const behaviorsRef = useRef(behaviors);
  behaviorsRef.current = behaviors;
  const setBehavior = (key, patch) => setBehaviors((all) => {
    const next = { ...all, [key]: { ...all[key], ...patch } };
    saveBehavior(me, next);
    return next;
  });
  const [perm, setPerm] = useState(() => ('Notification' in window ? Notification.permission : 'denied'));
  // refs para o handler do WebSocket enxergar sempre o estado atual
  const activeRef = useRef(null);
  const secretsRef = useRef(secrets);
  const permRef = useRef(perm);
  const channelOfRef = useRef(channelOf);
  const channelsByRef = useRef(channelsBy);
  const serversRef = useRef(servers);
  const viewKeyRef = useRef(null);
  serversRef.current = servers;
  viewKeyRef.current = serverView ? serverKey(serverView) : null;
  channelOfRef.current = channelOf;
  channelsByRef.current = channelsBy;
  activeRef.current = active;
  secretsRef.current = secrets;
  permRef.current = perm;
  // ---- configurações globais e aviso de "amigo entrou"
  const settingsRef = useRef(settings), friendsRef = useRef(friends), invLabelsRef = useRef(invLabels);
  settingsRef.current = settings; friendsRef.current = friends; invLabelsRef.current = invLabels;
  const updateSettings = (patch) => setSettings((s) => { const n = { ...s, ...patch }; saveSettings(me, n); return n; });
  const onFriendOnline = useCallback(async (login) => {
    const why = (r) => console.info('[arrival notice]', login, r);
    if (!settingsRef.current.notifyOnline) return why('option turned off');
    if (!('Notification' in window) || Notification.permission !== 'granted') return why('no notification permission in the browser');
    if (!friendsRef.current.includes(login)) return why('not a friend');
    if (!shouldNotifyOnline(me, login)) return why('already notified in the last hour'); // quem oscila não avisa de novo na mesma hora
    const label = invLabelsRef.current[login];
    if (await notifyLocal(label ? `${label} · ${login}` : login, { body: 'is online', tag: `online:${login}`, data: { from: login } })) markNotifiedOnline(me, login);
    else why('the browser did not show the notification');
  }, [me]);
  // Encaminhar: o texto é decifrado aqui e cifrado de novo com a chave de cada destino (o servidor nunca vê o conteúdo).
  // Arquivos (vídeo/GIF/anexos) ficam no servidor cifrados com a chave da conversa de origem: baixa, decifra e sobe de novo com a do destino.
  const forwardOne = async (key, { body, source }, onProgress) => {
    const secret = secretsRef.current[key] || DEFAULT_SECRET;
    if (!secret) throw new Error(`Set the conversation key of ${isServerKey(key) ? 'the server' : key} before forwarding there`);
    const [a, b] = isServerKey(key) ? [`server:${serverIdOf(key)}`, `server:${serverIdOf(key)}`] : [me, key];
    const tconv = convApi(targetOf(key));
    const channel = channelOfRef.current[key] ?? 'main';
    let out = body, fid;
    const media = mediaOf(body);
    if (media?.file) {
      if (media.file.size > 200 * 1024 * 1024) throw new Error('File too large to forward (max 200 MB)');
      const skey = await deriveKey(source.secret, source.saltA, source.saltB);
      const blob = await fetchDecryptedBlob({ url: source.conv.fileUrl(media.file.id), fid: media.file.id, key: skey, size: media.file.size, mime: media.file.mime || 'application/octet-stream', onProgress: (n) => onProgress?.(Math.min(50, Math.floor((n / media.file.size) * 50))) });
      const tkey = await deriveKey(secret, a, b);
      fid = crypto.randomUUID();
      await uploadFile(new File([blob], media.file.name || 'file', { type: media.file.mime || 'application/octet-stream' }), fid, tkey, (part, offset, final) => tconv.putFilePart(fid, channel, offset, final, part), ({ sent }) => onProgress?.(50 + Math.floor(sent / 2)));
      out = JSON.stringify({ ...JSON.parse(body), id: fid });
    }
    await tconv.send(channel, await encryptText(forwardBody(out), secret, a, b), fid);
  };
  // Transmissão ao vivo: anuncia no chat (mensagem-bloco) e, ao parar, marca como encerrada
  useEffect(() => {
    const ctx = (key) => {
      const secret = secretsRef.current[key] || DEFAULT_SECRET;
      if (!secret) throw new Error('Set the conversation key before broadcasting');
      const [a, b] = isServerKey(key) ? [`server:${serverIdOf(key)}`, `server:${serverIdOf(key)}`] : [me, key];
      return { secret, a, b, tconv: convApi(targetOf(key)) };
    };
    live.setMe(me);
    live.setHandlers({
      announce: async (key, channel, id) => {
        const { secret, a, b, tconv } = ctx(key);
        return (await tconv.send(channel, await encryptText(JSON.stringify({ k: 'live', id }), secret, a, b))).id;
      },
      end: async (key, messageId, id, startedAt) => {
        if (!messageId) return;
        const { secret, a, b, tconv } = ctx(key);
        const late = Date.now() - (startedAt || Date.now()) > 25 * 60_000; // depois de 30 min o servidor só aceita edição marcada
        await tconv.editMessage(messageId, await encryptText(JSON.stringify({ k: 'live', id, e: 1 }), secret, a, b), late || undefined);
      },
    });
    return () => live.reset();
  }, [me]);
  // Envia a gravação de tela para a conversa em que ela começou (cifra com a chave dessa conversa, mesmo que você já esteja em outra)
  useEffect(() => {
    screenRec.setHandler(async (key, channel, file, onProgress) => {
     try {
      const secret = secretsRef.current[key] || DEFAULT_SECRET;
      if (!secret) throw new Error('Set the conversation key before sending the recording');
      const [a, b] = isServerKey(key) ? [`server:${serverIdOf(key)}`, `server:${serverIdOf(key)}`] : [me, key];
      await assertMediaFile(file);
      const thumb = hasPreview(file) ? await makeThumb(file) : {};
      const fid = crypto.randomUUID();
      const tconv = convApi(targetOf(key));
      await uploadFile(file, fid, await deriveKey(secret, a, b), (part, offset, final) => tconv.putFilePart(fid, channel, offset, final, part), ({ sent }) => onProgress(sent));
      await tconv.send(channel, await encryptText(JSON.stringify({ k: 'file', id: fid, m: fileMime(file), n: file.name, s: file.size, ...thumb }), secret, a, b), fid);
      say('Screen recording sent');
     } catch (err) {
      say(err.message || 'Could not send the screen recording', true);
     }
    });
    return () => { screenRec.setHandler(null); screenRec.cancel(); };
  }, [me]);
  const recLabel = (k) => (k === me ? 'My notes' : isServerKey(k) ? `# ${servers.find((x) => serverKey(x.id) === k)?.name ?? 'server'}` : invLabels[k] ? `${invLabels[k]} · ${k}` : k);
  const onlineRef = useRef(new Set()), onlineLoaded = useRef(false);
  onlineRef.current = online;
  // status "ocupado" (forçado por quem está online): vale em todos os aparelhos; o servidor guarda só enquanto a pessoa está online
  const setMyBusy = (busy) => {
    updateSettings({ busy });
    const ws = wsRef.current;
    if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'busy', busy }));
  };
  const onFriendOnlineRef = useRef(onFriendOnline);
  onFriendOnlineRef.current = onFriendOnline;
  // ---- "olhando a conversa": só vale com a janela em foco, visível, sem estar ausente e com a conversa de um amigo aberta
  const viewingSent = useRef(null);
  const sendViewing = useCallback(() => {
    const a = activeRef.current;
    const t = a && a !== CLAUDE_KEY && a !== TODO_KEY && !isServerKey(a) && a !== me && document.hasFocus() && document.visibilityState === 'visible' && !idleRef.current ? a : null;
    if (viewingSent.current === t) return;
    viewingSent.current = t;
    const ws = wsRef.current;
    if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'viewing', with: t }));
  }, [me]);
  const sendViewingRef = useRef(sendViewing);
  sendViewingRef.current = sendViewing;
  useEffect(() => { sendViewing(); }, [active]);
  useEffect(() => {
    const f = () => sendViewingRef.current();
    window.addEventListener('focus', f); window.addEventListener('blur', f); document.addEventListener('visibilitychange', f);
    return () => { window.removeEventListener('focus', f); window.removeEventListener('blur', f); document.removeEventListener('visibilitychange', f); };
  }, []);

  // Ausente. Com a Idle Detection API (Chrome/Edge, com permissão) vale o computador todo: 2 min sem mexer em
  // nada ou tela bloqueada. Sem ela o navegador não enxerga os outros programas, então:
  // - janela com foco: 5 min sem mexer no app (mouse, teclado, toque, rolagem) = ausente;
  // - janela sem foco mas visível: a pessoa está usando outro programa no PC, continua online;
  // - aba escondida/minimizada: ausente depois de 15 min.
  useEffect(() => {
    const IDLE_MS = 2 * 60 * 1000, FOCUSED_IDLE_MS = 5 * 60 * 1000, HIDDEN_MS = 15 * 60 * 1000;
    let timer;
    const set = (idle) => {
      if (idleRef.current === idle) return;
      idleRef.current = idle;
      sendViewingRef.current();
      const ws = wsRef.current;
      if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'idle', idle }));
    };
    // Chrome/Edge: Idle Detection API enxerga o computador todo (precisa de permissão, pedida no primeiro
    // clique). Quando está ativa ela manda; sem ela vale só a atividade dentro do app.
    let detecting = false;
    let detector = null;
    const startDetector = async () => {
      if (detector || !('IdleDetector' in window)) return;
      try {
        if ((await IdleDetector.requestPermission()) !== 'granted') return;
        detector = new IdleDetector();
        detector.addEventListener('change', () => set(detector.userState === 'idle' || detector.screenState === 'locked'));
        await detector.start({ threshold: IDLE_MS });
        detecting = true;
        clearTimeout(timer);
      } catch { detector = null; detecting = false; }
    };
    if ('IdleDetector' in window) {
      navigator.permissions?.query({ name: 'idle-detection' }).then((st) => {
        if (st.state === 'granted') startDetector();
        else if (st.state === 'prompt') {
          // o pedido de permissão exige um gesto do usuário: usa o primeiro clique/toque, uma vez só
          const ask = () => { cleanupAsk(); startDetector(); };
          window.addEventListener('pointerdown', ask, true);
          window.addEventListener('keydown', ask, true);
          cleanupAsk = () => { window.removeEventListener('pointerdown', ask, true); window.removeEventListener('keydown', ask, true); };
        }
      }).catch(() => {});
    }
    let cleanupAsk = () => {};
    const arm = () => {
      clearTimeout(timer);
      if (detecting) return;
      if (document.visibilityState !== 'visible') timer = setTimeout(() => set(true), HIDDEN_MS);
      else if (document.hasFocus()) timer = setTimeout(() => set(true), FOCUSED_IDLE_MS);
      // visível e sem foco: sem contagem (está mexendo em outra janela)
    };
    let last = 0;
    const activity = () => {
      if (detecting) return;
      const now = Date.now();
      if (now - last < 1000 && !idleRef.current) return;
      last = now;
      set(false);
      arm();
    };
    const events = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart', 'pointerdown', 'scroll'];
    events.forEach((e) => window.addEventListener(e, activity, { passive: true, capture: true }));
    const vis = () => { if (document.visibilityState === 'visible') activity(); else arm(); };
    // trocou de janela: é atividade no computador; continua online e para a contagem
    const blur = () => { if (detecting) return; set(false); arm(); };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('focus', activity);
    window.addEventListener('blur', blur);
    arm();
    return () => {
      clearTimeout(timer);
      cleanupAsk();
      events.forEach((e) => window.removeEventListener(e, activity, { capture: true }));
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('focus', activity);
      window.removeEventListener('blur', blur);
    };
  }, []);

  const say = (text, error = false) => setInfo({ text, error });

  const refresh = useCallback(async () => {
    const [f, r, b, on, sv, av, idl, inv] = await Promise.all([api.friends(), api.requests(), api.blocks(), api.presence().catch(() => []), api.servers().catch(() => null), api.avatars().catch(() => null), api.idle().catch(() => []), guest ? null : api.invites().catch(() => null)]);
    if (av) setAvatars(av);
    if (inv) setInvLabels(Object.fromEntries(inv.filter((i) => i.label).map((i) => [i.login, i.label])));
    // quem entrou enquanto a conexão estava fora (o evento "entrou" se perdeu, ex.: o servidor reiniciou) também avisa
    if (onlineLoaded.current) for (const l of on) if (!onlineRef.current.has(l) && l !== me) onFriendOnlineRef.current(l);
    onlineLoaded.current = true;
    setOnline(new Set(on));
    setIdle(new Set(idl));
    api.viewing().then((v) => setViewers(new Set(v))).catch(() => {});
    // contadores de mensagens novas vindos do servidor (inclui o que chegou com o app fechado ou desconectado); a conversa aberta e em foco não conta
    api.unread().then((list) => {
      const next = {};
      for (const r of list) {
        const key = r.server ? serverKey(r.server) : r.friend;
        if (document.hasFocus() && activeRef.current === key && (channelOfRef.current[key] ?? 'main') === r.channel) continue;
        next[key] = { ...next[key], [r.channel]: r.n };
      }
      setUnread(next);
    }).catch(() => {});
    api.mobile().then((l) => setMobileLogins(new Set(l))).catch(() => {});
    api.busy().then((l) => { setBusyLogins(new Set(l.filter((x) => x !== me))); if (l.includes(me) && !settingsRef.current.busy) updateSettings({ busy: true }); }).catch(() => {});
    setFriends(f);
    setRequests(r);
    setBlocked(b);
    if (sv) {
      setServers(sv);
      // saiu/foi removido/apagaram o servidor aberto
      setServerView((v) => (v && !sv.some((s) => s.id === v) ? null : v));
      setActive((a) => (isServerKey(a) && !sv.some((s) => serverKey(s.id) === a) ? null : a));
    }
    setActive((a) => (a && a !== CLAUDE_KEY && a !== TODO_KEY && !isServerKey(a) && !f.includes(a) ? null : a)); // a conversa com o Claude não é de um amigo da lista
  }, [guest]);

  useEffect(() => {
    if (!serverView) return setServerInfo(null);
    let cancelled = false;
    api.server(serverView).then((i) => !cancelled && setServerInfo(i)).catch(() => {});
    return () => { cancelled = true; };
  }, [serverView, servers]);

  const loadChannels = useCallback(async (key) => {
    const list = await convApi(targetOf(key)).channels();
    setChannelsBy((c) => ({ ...c, [key]: list }));
    // o canal aberto pode ter sido apagado pelo outro lado
    setChannelOf((c) => (c[key] && !noteIdOf(c[key]) && !boardOf(c[key]) && c[key] !== TARS_ROUTE && !list.some((ch) => ch.id === c[key]) ? { ...c, [key]: 'main' } : c));
  }, []);

  // "Chamar atenção" (como o MSN): chegou um nudge ao vivo, então a tela balança e toca um zumbido
  const nudgeIfAny = useCallback(async (m) => {
    const key = m.server ? serverKey(m.server) : m.from;
    const secret = (secretsRef.current[key] || DEFAULT_SECRET);
    if (!secret || m.data.length > 200) return; // o nudge é uma mensagem minúscula
    const salt = `server:${m.server}`;
    const plain = await (m.server ? decryptText(m.data, secret, salt, salt) : decryptText(m.data, secret, me, m.from));
    if (!plain || mediaOf(messageOf(plain).body)?.kind !== 'nudge') return;
    shakeScreen();
  }, [me]);
  const nudgeRef = useRef(nudgeIfAny);
  nudgeRef.current = nudgeIfAny;

  // lê em voz alta a mensagem que acabou de chegar (decifrada aqui; o servidor nunca vê o texto)
  const pendingSpeak = useRef([]);
  const mountedAt = useRef(Date.now());
  const seenIds = useRef(new Set()); // mensagens já tratadas pelo ws, para o catch-up não repetir
  const speakNow = useCallback(async (m, replay = false) => {
    const key = m.server ? serverKey(m.server) : m.from;
    const beh = behaviorsRef.current[key] ?? {};
    if (!beh.speak && !beh.audio) return;
    if (m.server && channelsByRef.current[key]?.find((c) => c.id === m.channel)?.muted) return; // canal silenciado: não fala nem toca
    // ausente ou tela apagada: não fala nem toca agora; fica na fila e toca quando a pessoa voltar
    if (idleRef.current || document.visibilityState !== 'visible') {
      if (!replay) pendingSpeak.current = [...pendingSpeak.current, m].slice(-50);
      return;
    }
    const secret = (secretsRef.current[key] || DEFAULT_SECRET);
    if (!secret) return;
    const salt = `server:${m.server}`;
    const plain = await (m.server ? decryptText(m.data, secret, salt, salt) : decryptText(m.data, secret, me, m.from));
    if (!plain) return;
    const inner = messageOf(plain).body;
    const media = mediaOf(inner);
    // áudio recebido toca sozinho enquanto a tela está ligada (com ela apagada o navegador não deixa)
    if (media?.kind === 'audio' && beh.audio && document.visibilityState === 'visible') return playAudio(media.src, m.from);
    if (!beh.speak || media?.kind === 'nudge') return;
    const said = media ? (media.kind === 'live' ? 'started broadcasting the screen' : media.kind === 'location' ? 'sent the location' : media.kind === 'audio' ? (media.transcript || 'sent an audio message') : media.kind === 'video' ? 'sent a video' : media.kind === 'file' ? 'sent a file' : 'sent an image') : inner;
    speak(me, m.from, said);
  }, [me]);
  // respostas do Claude (Anon Builder) também são lidas em voz alta quando a voz está ligada no chat dele.
  // O histórico que já existia ao conectar não é falado; só o que chega depois.
  const claudeSpoken = useRef(null);
  useEffect(() => {
    if (!claude.connected) return;
    if (!claudeSpoken.current) { claudeSpoken.current = new Set(claude.messages.map((m) => m.id)); return; }
    for (const m of claude.messages) {
      if (claudeSpoken.current.has(m.id)) continue;
      claudeSpoken.current.add(m.id);
      if (m.role !== 'assistant' || !behaviorsRef.current[CLAUDE_KEY]?.speak || quiet.on || idleRef.current || document.visibilityState !== 'visible') continue;
      const text = String(m.text || '').replace(/```[\s\S]*?```/g, ' code snippet. ').replace(/[`*_#>|~]/g, ' ');
      speak(me, CLAUDE_KEY, text, 800);
    }
  }, [claude.messages, claude.connected]);
  // mensagens são decifradas e enfileiradas uma de cada vez, para falar na ordem em que chegaram
  const speakChain = useRef(Promise.resolve());
  const speakMessage = useCallback((m, replay = false) => {
    speakChain.current = speakChain.current.then(() => speakNow(m, replay)).catch(() => {});
  }, [speakNow]);

  const notifyMessage = useCallback(async (m) => {
    const key = m.server ? serverKey(m.server) : m.from;
    const openCh = channelOfRef.current[key] ?? 'main';
    if (document.hasFocus() && activeRef.current === key && openCh === m.channel) return;
    setUnread((u) => ({ ...u, [key]: { ...u[key], [m.channel]: (u[key]?.[m.channel] || 0) + 1 } }));
    if (m.server && channelsByRef.current[key]?.find((c) => c.id === m.channel)?.muted) return; // canal silenciado: sem aviso
    if (permRef.current !== 'granted') return;
    const secret = (secretsRef.current[key] || DEFAULT_SECRET);
    const salt = `server:${m.server}`;
    const plain = secret && (await (m.server ? decryptText(m.data, secret, salt, salt) : decryptText(m.data, secret, me, m.from)));
    const inner = plain && messageOf(plain).body;
    const text = !inner ? 'New message 🔒' : mediaOf(inner)?.kind === 'nudge' ? '📳 Got your attention' : mediaOf(inner)?.kind === 'live' ? '🔴 Live screen broadcast' : mediaOf(inner)?.kind === 'location' ? '📍 Location' : mediaOf(inner)?.kind === 'video' ? '🎬 Video' : mediaOf(inner)?.kind === 'audio' ? '🎤 Audio' : mediaOf(inner)?.kind === 'file' ? '📎 File' : mediaOf(inner) ? '📷 Image' : inner;
    const chName = (m.server || m.channel !== 'main') && channelsByRef.current[key]?.find((c) => c.id === m.channel)?.name;
    const place = m.server ? serversRef.current.find((s) => s.id === m.server)?.name ?? 'Server' : m.from;
    notify(chName ? `${place} · #${chName}` : place, {
      body: m.server ? `${m.from}: ${text}` : text,
      tag: `msg:${key}:${m.channel}`,
      data: { from: m.from, channel: m.channel, server: m.server },
    });
  }, [me]);
  // clique na notificação: o service worker avisa a página (ou abre o app com ?open=amigo&ch=canal)
  const openFromNotice = (key, ch) => {
    setChannelOf((c) => ({ ...c, [key]: ch }));
    openChat(key, ch);
  };
  useEffect(() => {
    const onClick = (e) => {
      const a = e.target.closest?.('a[href]');
      if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      let u;
      try { u = new URL(a.href, location.href); } catch { return; }
      if (u.origin !== location.origin || u.pathname !== location.pathname || !u.hash.startsWith('#/')) return;
      e.preventDefault();
      if (location.hash !== u.hash) location.hash = u.hash;
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);
  const openFromNoticeRef = useRef(openFromNotice);
  openFromNoticeRef.current = openFromNotice;
  useEffect(() => {
    syncPush().then(setPushIssue);
    const params = new URLSearchParams(location.search);
    if (params.get('open') || params.get('server')) {
      openFromNoticeRef.current(params.get('server') ? serverKey(params.get('server')) : params.get('open'), params.get('ch') || 'main');
      history.replaceState(null, '', location.pathname);
    }
    const onMsg = (e) => e.data?.type === 'open-chat'
      && openFromNoticeRef.current(e.data.server ? serverKey(e.data.server) : e.data.from, e.data.channel);
    navigator.serviceWorker?.addEventListener('message', onMsg);
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg);
  }, []);
  const speakMessageRef = useRef(speakMessage);
  speakMessageRef.current = speakMessage;
  // ao ligar a tela / voltar ao app, toca o que chegou enquanto estava apagada ou ausente
  useEffect(() => {
    let t;
    const flush = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        if (document.visibilityState !== 'visible' || idleRef.current) return;
        const list = pendingSpeak.current;
        pendingSpeak.current = [];
        list.forEach((m) => speakMessageRef.current(m, true));
      }, 400);
    };
    // Com a tela apagada o Android costuma derrubar o WebSocket: o que chegou nesse meio tempo não passa
    // pelo ws. Ao voltar, busca a conversa aberta e trata como nova toda mensagem de fora posterior ao
    // momento em que a tela apagou.
    const catchUp = async () => {
      if (document.visibilityState !== 'visible') return;
      const key = activeRef.current;
      if (!key) return;
      try {
        const conv = convApi(isServerKey(key) ? { server: serverIdOf(key) } : { friend: key });
        const r = await conv.messages(channelOfRef.current[key] ?? 'main');
        for (const m of r.messages) {
          if (m.ts < mountedAt.current || m.from === me || seenIds.current.has(m.id)) continue;
          seenIds.current.add(m.id);
          setIncoming(m);
          speakMessageRef.current(m, true);
        }
      } catch {}
    };
    const back = () => { if (document.visibilityState === 'visible') { flush(); setTimeout(catchUp, 500); } };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    window.addEventListener('pageshow', back);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
      window.removeEventListener('pageshow', back);
    };
  }, [me]);
  const notifyMessageRef = useRef(notifyMessage);
  notifyMessageRef.current = notifyMessage;

  const friendUnread = (f) => Object.values(unread[f] ?? {}).reduce((a, b) => a + b, 0);
  const total = Object.keys(unread).reduce((a, f) => a + friendUnread(f), 0);
  useEffect(() => {
    document.title = total ? `(${total}) Anonymous Messenger` : 'Anonymous Messenger';
  }, [total]);

  const clearUnread = (f, ch) => setUnread((u) => (u[f]?.[ch] ? { ...u, [f]: { ...u[f], [ch]: 0 } } : u));
  function openChat(key, ch = channelOfRef.current[key] ?? 'main') {
    setActive(key);
    setServerView(isServerKey(key) ? serverIdOf(key) : null);
    clearUnread(key, ch);
  }
  const viewKey = serverView ? serverKey(serverView) : null;
  // No celular a lista de canais e membros vem antes; no computador já abre a conversa.
  const openServer = (id) => {
    setServerView(id);
    if (matchMedia('(min-width: 701px)').matches) openChat(serverKey(id));
    else setActive(null);
  };
  const goHome = () => {
    setServerView(null);
    setActive(null);
  };
  const openServerChannel = (ch) => {
    setChannelOf((c) => ({ ...c, [viewKey]: ch }));
    openChat(viewKey, ch);
  };
  const openChannel = (ch) => {
    setChannelOf((c) => ({ ...c, [active]: ch }));
    clearUnread(active, ch);
  };
  const activeChannel = active ? channelOf[active] ?? 'main' : null;
  // As notificações do Android ficam na bandeja (e contam no número do ícone) até alguém tocar nelas, mesmo que a mensagem já tenha
  // sido lida aqui ou em outro aparelho. Ao voltar para o app, some com as de conversas sem mensagens novas e com as da conversa aberta.
  const unreadRef = useRef(unread), activeNowRef = useRef({ active, ch: activeChannel });
  unreadRef.current = unread; activeNowRef.current = { active, ch: activeChannel };
  const clearStaleNotifications = useCallback(async () => {
    try {
      if (document.visibilityState !== 'visible') return;
      const reg = await navigator.serviceWorker?.getRegistration();
      if (!reg?.getNotifications) return;
      for (const n of await reg.getNotifications()) {
        const t = n.tag || '';
        if (t.startsWith('msg:')) {
          const rest = t.slice(4), cut = rest.lastIndexOf(':');
          const key = rest.slice(0, cut), ch = rest.slice(cut + 1);
          const open = activeNowRef.current.active === key && (activeNowRef.current.ch ?? 'main') === ch;
          if (open || !(unreadRef.current[key]?.[ch] > 0)) n.close();
        } else if (t.startsWith('call:') && Date.now() - (n.timestamp || 0) > 2 * 60_000) n.close(); // chamada perdida não fica para sempre
      }
    } catch {}
  }, []);
  useEffect(() => {
    const t = setTimeout(clearStaleNotifications, 1500); // dá tempo de o app saber o que está sem ler
    return () => clearTimeout(t);
  }, [unread, active, activeChannel]);
  useEffect(() => {
    const back = () => setTimeout(clearStaleNotifications, 1500);
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => { document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); };
  }, []);
  useEffect(() => {
    const clear = () => active && clearUnread(active, channelOfRef.current[active] ?? 'main');
    window.addEventListener('focus', clear);
    return () => window.removeEventListener('focus', clear);
  }, [active]);
  useEffect(() => {
    const want = hashFor(active, activeChannel);
    if (want !== (location.hash === '#' ? '' : location.hash)) {
      if (want) location.hash = want;
      else history.pushState(null, '', location.pathname + location.search);
    }
  }, [active, activeChannel]);
  useEffect(() => {
    const onHash = () => {
      const r = routeFromHash();
      if (!r) return setActive(null);
      openFromNoticeRef.current(r.key, r.channel);
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    return () => { window.removeEventListener('hashchange', onHash); window.removeEventListener('popstate', onHash); };
  }, []);
  useEffect(() => { if (active && active !== CLAUDE_KEY && active !== TODO_KEY) loadChannels(active).catch(() => {}); }, [active, loadChannels]);
  useEffect(() => { if (viewKey) loadChannels(viewKey).catch(() => {}); }, [viewKey, loadChannels]);

  useEffect(() => { refresh().catch(() => {}); }, [refresh]);

  // Soltar um arquivo fora da área do chat faria o navegador abri-lo e sair do app (derrubando a chamada).
  useEffect(() => {
    const stop = (e) => { if ([...(e.dataTransfer?.types ?? [])].includes('Files')) e.preventDefault(); };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => { window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop); };
  }, []);

  useEffect(() => {
    let ws;
    let closed = false;
    let delay = 1000;
    let retry = 0;
    let lastRx = Date.now();
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
      ws = new WebSocket(`${proto}://${location.host}${basePath}/ws?p=${isMobileDevice() ? 'mobile' : 'desktop'}`);
      wsRef.current = ws;
      ws.onopen = () => {
        delay = 1000;
        net.setWs(true);
        mascotBus.send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
        if (idleRef.current) ws.send(JSON.stringify({ type: 'idle', idle: true }));
        if (settingsRef.current.busy) ws.send(JSON.stringify({ type: 'busy', busy: true, init: true }));
        outbox.retryAll();
        viewingSent.current = null; sendViewingRef.current(); // reconectou: o servidor não sabe mais com quem estou
        refresh().catch(() => {});
        chessStore.reload();
      }; // ao reconectar, ressincroniza (inclui quem está online)
      ws.onmessage = (e) => {
        lastRx = Date.now();
        const ev = JSON.parse(e.data);
        if (ev.type === 'pong') return;
        if (ev.type === 'live') return live.onEvent(ev); // transmissão de tela ao vivo (WebRTC)
        if (ev.type === 'mascot') return mascotBus.emit(ev); // mascote dos outros: ~15x/s, fora do estado do React
        if (ev.type === 'fight' || (ev.type === 'p2p' && (ev.signal?.type === 'fsdp' || ev.signal?.type === 'fice'))) return fightBus.emit(ev); // jogo de luta: estado (reserva) e sinais do canal direto
        if (ev.type === 'message') {
          if (ev.message.cid) outbox.confirm(ev.message); // chegou ao servidor (mesmo que a resposta do POST tenha se perdido)
          setIncoming(ev.message);
          if (ev.message.from !== me) {
            notifyMessageRef.current(ev.message);
            nudgeRef.current(ev.message).catch(() => {});
            seenIds.current.add(ev.message.id);
            speakMessageRef.current(ev.message);
          }
        }
        if (ev.type === 'p2p') handleP2PRef.current(ev);
        if (ev.type === 'call') {
          handleCallRef.current(ev);
          if (ev.signal.type === 'invite' && permRef.current === 'granted' && !document.hasFocus()) {
            notify('Audio call', { body: `${ev.from} is calling`, tag: `call:${ev.from}`, data: { from: ev.from } });
          }
        }
        const key = ev.server ? serverKey(ev.server) : ev.with; // conversa a que o evento se refere
        if (ev.type === 'cleared') {
          setCleared((c) => ({ ...c, [key]: { ...c[key], [ev.channel]: (c[key]?.[ev.channel] || 0) + 1 } }));
        }
        if (ev.type === 'reactions') setReactionEv(ev);
        if (ev.type === 'edited') setEditEv(ev);
        if (ev.type === 'background') setBgEv({ key, n: Date.now() });
        if (ev.type === 'deleted') setDeleteEv(ev);
        if (ev.type === 'avatar') {
          setAvatars((a) => {
            const n = { ...a };
            if (ev.v) n[ev.login] = ev.v; else delete n[ev.login];
            return n;
          });
        }
        if (ev.type === 'idle') {
          setIdle((s) => {
            const n = new Set(s);
            if (ev.idle) n.add(ev.login); else n.delete(ev.login);
            return n;
          });
        }
        if (ev.type === 'presence') {
          setOnline((s) => {
            const n = new Set(s);
            if (ev.online) n.add(ev.login); else n.delete(ev.login);
            return n;
          });
          if (ev.online && ev.login !== me) onFriendOnlineRef.current(ev.login);
          if (!ev.online) setViewers((s) => { if (!s.has(ev.login)) return s; const n = new Set(s); n.delete(ev.login); return n; });
        }
        if (ev.type === 'mobile') setMobileLogins((s) => { const n = new Set(s); if (ev.mobile) n.add(ev.login); else n.delete(ev.login); return n; });
        if (ev.type === 'busy') {
          if (ev.login === me) updateSettings({ busy: !!ev.busy }); // outro aparelho meu mudou o status
          else setBusyLogins((s) => { const n = new Set(s); if (ev.busy) n.add(ev.login); else n.delete(ev.login); return n; });
        }
        if (ev.type === 'viewing') {
          setViewers((s) => { const n = new Set(s); if (ev.viewing) n.add(ev.login); else n.delete(ev.login); return n; });
        }
        if (ev.type === 'read') setReadEv(ev);
        if (ev.type === 'typing' && ev.from !== me) setTypingEv(ev);
        if (ev.type === 'notes' || ev.type === 'docs') setNotesEv({ ...ev, n: Date.now() });
        if (ev.type === 'noteviewers' && Array.isArray(ev.viewers)) setNoteViewers((v) => ({ ...v, [ev.server]: ev.viewers }));
        if (ev.type === 'channels' && (key === activeRef.current || key === viewKeyRef.current)) loadChannels(key).catch(() => {});
        if (ev.type === 'chess') chessStore.merge(ev.game);
        if (ev.type === 'friend') chessStore.reload(); // amizade desfeita/conta apagada: as partidas somem
        if (ev.type === 'friend' || ev.type === 'request' || ev.type === 'servers') refresh().catch(() => {});
        if (ev.type === 'request' && permRef.current === 'granted' && !document.hasFocus()) {
          notify('Friend request', { body: `${ev.login} wants to be your friend`, tag: `req:${ev.login}` });
        }
      };
      ws.onclose = () => {
        mascotBus.send = null;
        if (closed) return;
        net.setWs(false);
        // a sessão pode ter expirado (o servidor recusa a conexão): pergunta; só um 401 de verdade leva ao login, rede fora não
        api.me().catch(() => {});
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30000);
      };
    };
    // a internet voltou: reconecta já, sem esperar o intervalo
    const backOnline = () => { if (!closed && ws?.readyState !== 0 && ws?.readyState !== 1) { clearTimeout(retry); delay = 1000; connect(); } };
    window.addEventListener('online', backOnline);
    // a tela do celular voltou: a conexão pode ter morrido sem avisar (o sistema congela a página). Reconecta já, sem esperar o intervalo,
    // e se ela parece aberta testa com um ping: sem resposta em 2,5 s, troca por uma nova.
    const reconnectNow = () => {
      clearTimeout(retry); delay = 1000;
      if (ws) { ws.onclose = null; ws.onmessage = null; try { ws.close(); } catch {} }
      connect();
    };
    const wake = () => {
      if (closed || document.visibilityState !== 'visible') return;
      if (!ws || ws.readyState > 1) return reconnectNow();
      if (ws.readyState !== 1) return;
      const t0 = Date.now();
      try { ws.send('{"type":"ping"}'); } catch { return reconnectNow(); }
      setTimeout(() => { if (!closed && lastRx < t0 && ws.readyState === 1) reconnectNow(); }, 2500);
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('focus', wake);
    connect();
    return () => { closed = true; clearTimeout(retry); window.removeEventListener('online', backOnline); document.removeEventListener('visibilitychange', wake); window.removeEventListener('pageshow', wake); window.removeEventListener('focus', wake); ws.close(); };
  }, [me, refresh, loadChannels]);

  // conversas sem senha própria usam a padrão: o service worker também precisa dessa chave para decifrar os avisos
  useEffect(() => {
    const all = { ...secrets };
    friends.forEach((f) => { if (!all[f]) all[f] = DEFAULT_SECRET; });
    servers.forEach((sv) => { const k = serverKey(sv.id); if (!all[k]) all[k] = DEFAULT_SECRET; });
    syncNotifyKeys(me, all);
  }, [me, secrets, friends, servers]);
  // convidado: cai direto na conversa de quem o convidou
  useEffect(() => { if (guest && !active && friends.length === 1) openChat(friends[0]); }, [guest, friends]);

  const setSecret = (friend, value) => setSecrets((s) => {
    const next = { ...s, [friend]: value };
    if (!value) delete next[friend];
    saveSecrets(me, next);
    return next;
  });

  // Executa uma ação da API, mostra o erro se houver e atualiza as listas.
  const act = async (fn, okText) => {
    try {
      await fn();
      if (okText) say(okText);
      await refresh();
    } catch (err) {
      say(err.message, true);
    }
  };

  const addFriend = async (e) => {
    e.preventDefault();
    try {
      const r = await api.addFriend(newFriend);
      say(r.status === 'friends' ? 'You are now friends' : 'Request sent');
      setNewFriend('');
      await refresh();
    } catch (err) {
      say(err.message, true);
    }
  };

  const view = servers.find((s) => s.id === serverView) ?? null; // servidor aberto na lateral
  const isOwner = view?.owner === me; // o dono de verdade: apaga o servidor e define admins
  const canManageServer = isOwner || !!view?.admin; // dono e admins: canais, membros, ícone, apagar mensagens
  const members = view && serverInfo?.id === view.id ? serverInfo.members : [];
  const admins = view && serverInfo?.id === view.id ? serverInfo.admins ?? [] : [];
  const dmUnread = Object.keys(unread).reduce((a, k) => a + (isServerKey(k) ? 0 : friendUnread(k)), 0);
  const activeServer = isServerKey(active) ? servers.find((s) => serverKey(s.id) === active) ?? null : null;
  // notas do servidor: usam a mesma chave do servidor (vale para todos os canais)
  const notesSid = view?.id ?? activeServer?.id ?? null;
  const notesSecret = notesSid ? secrets[serverKey(notesSid)] || DEFAULT_SECRET : '';
  const [notes, reloadNotes, setNotes] = useNotes(notesSid, notesSecret, notesEv);
  // Todo List pessoal: quadros e cartões só da conta, cifrados com a chave de "My notes"
  const personalSecret = secrets[me] || DEFAULT_SECRET;
  const [pNotes, reloadPNotes, setPNotes] = useNotes('personal', personalSecret, notesEv);
  const todoBoard = active === TODO_KEY ? boardOf(channelOf[TODO_KEY]) : null;
  const openTodoRoute = (route) => { setChannelOf((c) => ({ ...c, [TODO_KEY]: route })); openChat(TODO_KEY, route); };
  const [todoFolded, setTodoFolded] = useState(() => localStorage.getItem('todo-folded') === '1');
  const toggleTodoFold = () => setTodoFolded((f) => { try { localStorage.setItem('todo-folded', f ? '0' : '1'); } catch {} return !f; });
  const newPersonalBoard = async () => {
    try {
      const r = await createNote('personal', personalSecret, null, 'New board', { kind: 'board', headExtra: { cols: DEFAULT_COLS() } });
      await reloadPNotes();
      openTodoRoute(boardRoute(r.id));
    } catch (err) { say(err.message, true); }
  };
  const activeNote = activeServer ? noteIdOf(activeChannel) : null;
  const activeNoteRef = useRef(null);
  activeNoteRef.current = activeNote;
  useEffect(() => { if (notesSid) api.noteViewers(notesSid).then((v) => setNoteViewers((x) => ({ ...x, [notesSid]: v })), () => {}); }, [notesSid]);
  const viewersByNote = useMemo(() => {
    const out = {};
    for (const [login, note] of noteViewers[notesSid] ?? []) (out[note] ||= []).push(login);
    return out;
  }, [noteViewers, notesSid]);
  const activeBoard = activeServer ? boardOf(activeChannel) : null;
  // abre uma rota do servidor da lateral (nota, quadro ou cartão)
  const openRoute = (route) => (activeServer && active === serverKey(notesSid) ? openChannel(route) : (setChannelOf((c) => ({ ...c, [serverKey(notesSid)]: route })), openChat(serverKey(notesSid), route)));
  const openNote = (id) => openRoute(noteRoute(id));
  const newBoard = async () => {
    try {
      const r = await createNote(notesSid, notesSecret, null, 'New board', { kind: 'board', headExtra: { cols: DEFAULT_COLS() } });
      await reloadNotes();
      openRoute(boardRoute(r.id));
    } catch (err) { say(err.message, true); }
  };
  // seções da lateral do servidor que podem ser recolhidas (lembra por servidor)
  const [folded, setFolded] = useState(() => { try { return new Set(JSON.parse(localStorage.getItem('side-folded') || '[]')); } catch { return new Set(); } });
  const isFolded = (k) => folded.has(`${view?.id}:${k}`);
  const toggleFold = (k) => setFolded((cur) => {
    const next = new Set(cur), key = `${view?.id}:${k}`;
    if (next.has(key)) next.delete(key); else next.add(key);
    try { localStorage.setItem('side-folded', JSON.stringify([...next])); } catch {}
    return next;
  });
  const zipPicker = useRef(null);
  const importZip = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!window.confirm(`Upload "${f.name}"? ALL current notes on this server will be deleted and replaced by the ones in the zip (same folder structure). This cannot be undone.`)) return;
    try {
      const r = await api.uploadDocsZip(notesSid, f);
      await reloadNotes();
      if (activeNote) openChannel('main');
      say(`${r.notes} nota(s) importada(s)`);
    } catch (err) { say(err.message, true); }
  };
  const newNote = async (parent, open = true) => {
    try {
      const r = await createNote(notesSid, notesSecret, parent);
      await reloadNotes();
      if (open) openNote(r.id);
      return r;
    } catch (err) {
      say(err.message, true);
      return null;
    }
  };

  const pickAvatar = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const animated = await gifAvatarOk(file); // GIF dentro do limite: vai como está, com a animação
      const { v } = await api.setAvatar(animated ? file : await avatarBlob(file));
      if (file.type === 'image/gif' && !animated) say('GIF above 1 MB or 512×512: only the first frame was used (no animation).');
      setAvatars((a) => ({ ...a, [me]: v }));
    } catch (err) {
      say(err.message, true);
    }
  };
  // foto do ícone do servidor (só o dono): JPEG recortado em quadrado, ou GIF dentro do limite (mantém a animação)
  const pickServerIcon = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !view) return;
    try {
      const animated = await gifAvatarOk(file);
      await api.setServerIcon(view.id, animated ? file : await avatarBlob(file));
      await refresh();
      if (file.type === 'image/gif' && !animated) say('GIF above 1 MB or 512×512: only the first frame was used (no animation).');
    } catch (err) {
      say(err.message, true);
    }
  };
  const removeServerIcon = async () => {
    try { await api.removeServerIcon(view.id); await refresh(); } catch (err) { say(err.message, true); }
  };
  const removeAvatar = async () => {
    try {
      await api.removeAvatar();
      setAvatars((a) => { const n = { ...a }; delete n[me]; return n; });
    } catch (err) {
      say(err.message, true);
    }
  };

  const createServer = async (name, icon, color) => {
    const server = await api.createServer(name, icon, color);
    await refresh();
    setCreating(false);
    openServer(server.id);
  };

  const newServerChannel = async () => {
    const name = window.prompt('New channel name:');
    if (!name?.trim()) return;
    try {
      const ch = await convApi({ server: view.id }).createChannel(name);
      await loadChannels(viewKey);
      openServerChannel(ch.id);
    } catch (err) {
      say(err.message, true);
    }
  };

  const [addingMembers, setAddingMembers] = useState(false);
  const [serverSettingsOpen, setServerSettingsOpen] = useState(false);
  const addMembers = async (logins) => {
    const failed = [];
    for (const login of logins) {
      try { await api.addServerMemberByLogin(view.id, login); } catch (err) { failed.push(`${login} (${err.message})`); }
    }
    await refresh();
    if (failed.length) say(`Could not add: ${failed.join(', ')}`, true);
    else say(logins.length > 1 ? `${logins.length} friends added to the server` : 'Friend added to the server');
    if (!failed.length) setAddingMembers(false);
  };

  const removeMember = (login) => window.confirm(`Remove ${login} from the server ${view.name}?`) && act(() => api.removeServerMember(view.id, login), `${login} removido`);

  const dropServer = async (fn, text) => {
    if (!window.confirm(text)) return;
    const key = viewKey;
    try {
      await fn();
      setSecret(key, ''); // esquece a chave do servidor que não é mais seu
      await refresh();
    } catch (err) {
      say(err.message, true);
    }
  };
  const leaveServer = () => dropServer(() => api.removeServerMember(view.id, me), `Leave the server ${view.name}?`);
  const deleteServer = () => dropServer(
    () => api.deleteServer(view.id),
    `Delete the server ${view.name} with all channels and messages, for all members? This cannot be undone.`
  );

  return (
    <AvatarsCtx.Provider value={avatars}>
    <div className={`app ${active ? 'in-chat' : ''}`}>
      <audio ref={audio} autoPlay />
      <P2PPanel me={me} transfers={p2p.transfers} onAccept={p2p.accept} onReject={p2p.reject} onCancel={p2p.cancel} />
      {(call.status !== 'idle' || call.error) && (
        <div className="call">
          {call.status === 'idle' ? (
            <>
              <span className="error">{call.error}</span>
              <button className="secondary" onClick={hangup}>OK</button>
            </>
          ) : (
            <>
              <span>
                {call.error && <span className="error">{call.error} · </span>}
                📞 {call.peer} —{' '}
                {{ calling: 'calling…', incoming: 'incoming call', connecting: 'connecting…', active: 'in call' }[call.status]}
              </span>
              {call.status === 'incoming' && <button className="accept" onClick={acceptCall}>Atender</button>}
              {(call.status === 'connecting' || call.status === 'active') && (
                <button className="secondary" onClick={toggleMute}>{call.muted ? '🔇 Unmute' : '🎙️ Mute'}</button>
              )}
              {call.status === 'active' && canShare && (
                <button className="secondary" onClick={call.sharing ? stopShare : startShare}>
                  {call.sharing ? '⏹ Stop sharing' : '🖥️ Share screen'}
                </button>
              )}
              <button className="decline" onClick={hangup}>{call.status === 'incoming' ? 'Decline' : 'Hang up'}</button>
            </>
          )}
        </div>
      )}
      {call.remoteScreen && (
        <div className="screen-view">
          <video
            autoPlay
            playsInline
            muted
            ref={(el) => { if (el && el.srcObject !== call.remoteScreen) el.srcObject = call.remoteScreen; }}
          />
          <button className="secondary" onClick={(e) => e.currentTarget.previousSibling.requestFullscreen?.()}>⛶ Full screen</button>
        </div>
      )}
      {share && (
        <div className="share-overlay" onClick={() => setShare(null)}>
          <div className="share-box" onClick={(e) => e.stopPropagation()}>
            <h3>Send to…</h3>
            <p className="share-what">
              {share.text && <span>{share.text.length > 120 ? `${share.text.slice(0, 120)}…` : share.text}</span>}
              {share.files.length > 0 && <span>📎 {share.files.length} file{share.files.length > 1 ? 's' : ''}</span>}
            </p>
            <ul>
              <li onClick={() => { setSharePick({ friend: me, ...share }); setShare(null); openChat(me); }}>
                <span>📝 My notes  <small>(only you see it)</small></span>
              </li>
              {friends.map((f) => (
                <li key={f} onClick={() => { setSharePick({ friend: f, ...share }); setShare(null); openChat(f); }}>
                  <span><i className={`presence${online.has(f) ? (busyLogins.has(f) ? ' busy' : idle.has(f) ? ' away' : ' on') : ''}`} />{f}</span>
                </li>
              ))}
            </ul>
            
            <button type="button" className="secondary" onClick={() => setShare(null)}>Cancel</button>
          </div>
        </div>
      )}
      <ReaderHost />
      <YtAudioDialog />
      <ScreenRecReview label={recLabel} />
      <ScreenRecBar label={recLabel} />
      {forwarding && (
        <ForwardDialog
          friends={friends} servers={servers} me={me} labels={invLabels}
          onCancel={() => setForwarding(null)}
          onSend={async (keys, progress) => {
            const failed = [];
            for (const k of keys) {
              try { await forwardOne(k, forwarding, (p) => progress(k, p)); } catch (err) { failed.push(`${k === me ? 'My notes' : isServerKey(k) ? 'server' : k}: ${err.message}`); }
            }
            setForwarding(null);
            if (failed.length) say(`Could not forward → ${failed.join(' · ')}`, true);
            else say(`Message forwarded to ${keys.length} conversation${keys.length > 1 ? 's' : ''}`);
          }}
        />
      )}
      {serverSettingsOpen && view && (
        <ServerSettingsDialog
          server={view}
          isOwner={isOwner}
          onTemp={async (on) => {
            if (!window.confirm(on ? 'Make this server notes temporary? They will move into the backend container and be LOST whenever it is rebuilt.' : 'Move this server notes back to the persistent volume?')) return;
            try { await api.setTempNotes(view.id, on); await refresh(); await reloadNotes(); say(on ? 'Notes are now temporary' : 'Notes are now persistent'); } catch (err) { say(err.message, true); }
          }}
          onCopyId={async () => { if (await copyText(view.id)) say('ID copied'); }}
          onClose={() => setServerSettingsOpen(false)}
        />
      )}
      {addingMembers && view && (
        <AddMembersDialog friends={friends} labels={invLabels} members={members} onAdd={addMembers} onCancel={() => setAddingMembers(false)} />
      )}
      {regOpen && <GuestRegisterModal onClose={() => setRegOpen(false)} />}
      {creating && <CreateServer onClose={() => setCreating(false)} onCreate={createServer} />}
      <nav className="rail" aria-label="Servidores">
        <button type="button" className={`rail-btn home${view ? '' : ' active'}`} title="Direct messages" onClick={goHome}>
          💬{dmUnread > 0 && <span className="badge">{dmUnread}</span>}
        </button>
        <span className="rail-sep" />
        {servers.map((s) => (
          <span key={s.id} className="rail-item">
            <button
              type="button"
              className={`rail-btn${view?.id === s.id ? ' active' : ''}`}
              style={{ background: s.color }}
              title={friendUnread(serverKey(s.id)) > 0 ? `${s.name} · ${friendUnread(serverKey(s.id))} mensagens novas` : s.name}
              onClick={() => openServer(s.id)}
            >
              <ServerGlyph s={s} />
            </button>
            {/* mensagens novas: mesmo selo vermelho dos amigos, ao lado do ícone */}
            {friendUnread(serverKey(s.id)) > 0 && <span className="badge rail-badge">{friendUnread(serverKey(s.id))}</span>}
          </span>
        ))}
        {!guest && <button type="button" className="rail-btn add" title="Create server" aria-label="Create server" onClick={() => setCreating(true)}><PlusIcon /></button>}
      </nav>
      <aside className={view ? 'server-side' : undefined}>
        <div className="me">
          <label className="avatar-edit" title="Alterar avatar">
            <Avatar login={me} size={36} />
            <span className="edit-badge"><Icon name="edit" /></span>
            <input type="file" accept="image/*" hidden onChange={pickAvatar} />
          </label>
          <button type="button" className="link me-status" title={settings.busy ? 'Status: busy (click to become available)' : 'Status: online (click to become busy)'} aria-label={settings.busy ? 'Busy status' : 'Online status'} aria-pressed={settings.busy} onClick={() => setMyBusy(!settings.busy)}>
            <i className={`presence${settings.busy ? ' busy' : ' on'}`} />
          </button>
          <span className="me-name">{me}</span>
          <button type="button" className="link settings-btn" title="Settings" aria-label="Settings" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((o) => !o)}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" />
            </svg>
          </button>
          {avatars[me] && <button type="button" className="link" title="Remove avatar" aria-label="Remove avatar" onClick={removeAvatar}><Icon name="close" /></button>}
          <button className="link" onClick={() => { if (!guest || window.confirm('To come back to this conversation you will need to open the invitation link again. Sign out?')) onLogout(); }}>Sign out</button>
        </div>
        {settingsOpen && (
          <>
            <div className="more-backdrop" onClick={() => setSettingsOpen(false)} />
            <div className="settings-panel" role="dialog" aria-label="Settings">
              <h4>Settings</h4>
              <label className="setting">
                <input type="checkbox" checked={!!settings.busy} onChange={(e) => setMyBusy(e.target.checked)} />
                <span>Busy status <small>(friends see you as busy while you are online)</small></span>
              </label>
              <div className="setting theme-setting">
                <span>Theme</span>
                <Select ariaLabel="Theme" value={theme} options={THEMES.map((t) => ({ value: t.id, label: t.name }))} onChange={(v) => setThemeState(setTheme(v))} />
              </div>
              <label className="setting">
                <input
                  type="checkbox" checked={settings.notifyOnline}
                  onChange={(e) => {
                    updateSettings({ notifyOnline: e.target.checked });
                    if (e.target.checked && perm === 'default') enablePush().then((p) => { setPerm(p); syncPush().then(setPushIssue); });
                  }}
                />
                <span>Notify when a friend comes online</span>
              </label>
              {settings.notifyOnline && perm === 'denied' && <small className="error">Notifications are blocked in this browser; allow them in the site settings.</small>}
              {settings.notifyOnline && perm === 'granted' && (
                <button type="button" className="secondary" onClick={() => notifyLocal('Notification test', { body: 'If you are seeing this, the arrival alerts will work.', tag: 'online-test' }).then((ok) => { if (!ok) setPushIssue('Could not show the test notification: check the browser/system permissions (and Do Not Disturb mode).'); })}>Test notification</button>
              )}
              {settings.notifyOnline && <small className="hint">Each friend notifies at most once per hour, so people with a flaky connection do not flood you with alerts.</small>}
            </div>
          </>
        )}
        {perm === 'default' && (
          <button onClick={() => enablePush().then((p) => { setPerm(p); syncPush().then(setPushIssue); })}>Turn on notifications</button>
        )}
        {pushIssue && <p className="error">{pushIssue}</p>}
        {view ? (
          <>
            <div className="server-head">
              {canManageServer ? (
                <label className="server-icon editable" style={{ background: view.color }} title="Change the server icon (photo)">
                  <ServerGlyph s={view} />
                  <span className="icon-edit" aria-hidden="true"><Icon name="camera" /></span>
                  <input type="file" accept="image/*" hidden onChange={pickServerIcon} />
                </label>
              ) : (
                <span className="server-icon" style={{ background: view.color }}><ServerGlyph s={view} /></span>
              )}
              <strong>{view.name}</strong>
              {canManageServer && (
                <button type="button" className="link settings-btn" title="Server settings" aria-label="Server settings" onClick={() => setServerSettingsOpen(true)}>
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" />
                  </svg>
                </button>
              )}
              {canManageServer && view.iconV && <button type="button" className="link" title="Remove the icon photo" aria-label="Remove the icon photo" onClick={removeServerIcon}><Icon name="close" /></button>}
            </div>
            {info.text && <p className={info.error ? 'error' : 'ok'}>{info.text}</p>}
            <h3 className="side-title">
              Canais
              {canManageServer && <button type="button" className="link" title="New channel" onClick={newServerChannel}><PlusIcon /></button>}
            </h3>
            <ul>
              {(channelsBy[viewKey] ?? DEFAULT_CHANNELS).map((c) => (
                <li key={c.id} className={`${active === viewKey && activeChannel === c.id ? 'active' : ''}${c.muted ? ' muted' : ''}`.trim()} onClick={() => openServerChannel(c.id)}>
                  <span># {c.name}</span>
                  {unread[viewKey]?.[c.id] > 0 && <span className="badge">{unread[viewKey][c.id]}</span>}
                </li>
              ))}
              {tarsOk && (
                <li className={active === viewKey && activeChannel === TARS_ROUTE ? 'active' : ''} onClick={() => openRoute(TARS_ROUTE)}>
                  <span>🤖 Tars</span>
                </li>
              )}
            </ul>
            <h3 className="side-title">
              <button type="button" className="side-fold" aria-expanded={!isFolded('notes')} title={isFolded('notes') ? 'Show the notes' : 'Collapse the notes'} onClick={() => toggleFold('notes')}>{isFolded('notes') ? '▸' : '▾'} Notes</button>
              <span className="side-actions">
                <a className="link" title="Download all notes (.zip)" href={api.docsZipUrl(view.id)} download>⬇</a>
                {canManageServer && <button type="button" className="link" title="Upload a .zip of notes (deletes all current ones)" onClick={() => zipPicker.current?.click()}>⬆</button>}
                <button type="button" className="link" title="New note" onClick={() => newNote(null)}><PlusIcon /></button>
              </span>
              <input ref={zipPicker} type="file" accept=".zip,application/zip" hidden onChange={importZip} />
            </h3>
            {!isFolded('notes') && (
              <>
            <NotesSearch key={`s${view.id}`} sid={view.id} onOpen={openNote} />
            <NotesTree key={view.id} sid={view.id} notes={notes} activeId={active === viewKey ? noteIdOf(activeChannel) : null} onOpen={openNote} onCreate={(parent) => newNote(parent)} onError={(m) => say(m, true)} onDeleted={(parent) => { reloadNotes().catch(() => {}); openChannel('main'); }} viewers={viewersByNote} />
              </>
            )}
            <h3 className="side-title">
              <button type="button" className="side-fold" aria-expanded={!isFolded('todo')} title={isFolded('todo') ? 'Show the Todo List' : 'Collapse the Todo List'} onClick={() => toggleFold('todo')}>{isFolded('todo') ? '▸' : '▾'} Todo List</button>
              <button type="button" className="link" title="New board" onClick={newBoard}><PlusIcon /></button>
            </h3>
            {!isFolded('todo') && <BoardsList notes={notes} activeId={active === viewKey ? boardOf(activeChannel)?.board : null} onOpen={(id) => openRoute(boardRoute(id))} viewers={viewersByNote} />}
            <h3 className="side-title">Membros — {members.length}</h3>
            <ul>
              {members.map((m) => (
                <li key={m} className="member">
                  <span><i className={`presence${m === me ? (settings.busy ? ' busy' : ' on') : online.has(m) ? (busyLogins.has(m) ? ' busy' : idle.has(m) ? ' away' : ' on') : ''}`} />{m}{m === view.owner && ' 👑'}{admins.includes(m) && <span title="Admin" aria-label="Admin"> 🛡️</span>}</span>
                  <span className="member-actions">
                    {isOwner && m !== me && m !== view.owner && (
                      <button type="button" className="link" title={admins.includes(m) ? 'Remove admin role' : 'Make admin'} aria-label={admins.includes(m) ? `Remove admin from ${m}` : `Make ${m} admin`} onClick={() => act(() => api.setServerAdmin(view.id, m, !admins.includes(m)), admins.includes(m) ? `${m} is no longer an admin` : `${m} is now an admin`)}>🛡️</button>
                    )}
                    {canManageServer && m !== me && m !== view.owner && (isOwner || !admins.includes(m)) && (
                      <button type="button" className="link danger" title="Remove from the server" onClick={() => removeMember(m)}>✕</button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {canManageServer && (
              <button type="button" className="secondary" onClick={() => setAddingMembers(true)}>＋ Add members</button>
            )}
            <button type="button" className="secondary danger" onClick={isOwner ? deleteServer : leaveServer}>
              {isOwner ? 'Delete server' : 'Leave server'}
            </button>
          </>
        ) : (
          <>
        {guest ? (
          <div className="guest-box">
            <p>You can chat, but if you want to keep the account you will have to sign up.</p>
            <button type="button" onClick={() => setRegOpen(true)}>Cadastrar</button>
          </div>
        ) : (
          <>
            <form className="add-row" onSubmit={addFriend}>
              <input type="email" inputMode="email" autoCapitalize="none" placeholder="Add a friend (their email)" value={newFriend} onChange={(e) => setNewFriend(e.target.value)} />
              <button type="submit" disabled={!newFriend.trim()}>Add</button>
            </form>
            <InvitePanel setSecret={setSecret} onChanged={refresh} />
          </>
        )}
        {info.text && <p className={info.error ? 'error' : 'ok'}>{info.text}</p>}
        {requests.length > 0 && (
          <div className="requests">
            <h3>Friend requests</h3>
            {requests.map((r) => (
              <div key={r} className="request">
                <span>{r}</span>
                <button onClick={() => act(() => api.acceptRequest(r))}>✓</button>
                <button className="secondary" onClick={() => act(() => api.rejectRequest(r))}>✗</button>
              </div>
            ))}
          </div>
        )}
        <ul>
          <li className={me === active ? 'active' : ''} onClick={() => openChat(me)}>
            <span>📝 My notes</span>
          </li>
          <ClaudeFriend active={active === CLAUDE_KEY} onOpen={() => openChat(CLAUDE_KEY)} />
          {friends.map((f) => (
            <li key={f} className={f === active ? 'active' : ''} onClick={() => openChat(f)}>
              <span><i className={`presence${online.has(f) ? (busyLogins.has(f) ? ' busy' : idle.has(f) ? ' away' : ' on') : ''}`} title={online.has(f) ? (busyLogins.has(f) ? 'busy' : idle.has(f) ? 'away' : 'online') : 'offline'} />{invLabels[f] ? `${invLabels[f]} · ${f}` : f}{online.has(f) && mobileLogins.has(f) && <PhoneIcon />}</span>{friendUnread(f) > 0 && <span className="badge">{friendUnread(f)}</span>}
            </li>
          ))}
        </ul>
        <h3 className="side-title">
          <button type="button" className="side-fold" aria-expanded={!todoFolded} title={todoFolded ? 'Show the Todo List' : 'Collapse the Todo List'} onClick={toggleTodoFold}>{todoFolded ? '▸' : '▾'} Todo List</button>
          <button type="button" className="link" title="New board" onClick={newPersonalBoard}><PlusIcon /></button>
        </h3>
        {!todoFolded && <BoardsList notes={pNotes} activeId={todoBoard?.board ?? null} onOpen={(id) => openTodoRoute(boardRoute(id))} viewers={{}} />}
        {blocked.length > 0 && (
          <details className="blocked">
            <summary>Bloqueados ({blocked.length})</summary>
            {blocked.map((b) => (
              <div key={b} className="request">
                <span>{b}</span>
                <button className="link" onClick={() => act(() => api.unblock(b))}>Unblock</button>
              </div>
            ))}
          </details>
        )}
          </>
        )}
      </aside>
      {active === TODO_KEY ? (
        todoBoard ? (
          <ErrorBoundary global={false} key={`todo/${todoBoard.board}`}>
            <BoardPage
              key={`${todoBoard.board}|${personalSecret}`}
              sid="personal"
              boardId={todoBoard.board}
              cardId={todoBoard.card}
              secret={personalSecret}
              me={me}
              notes={pNotes}
              setNotes={setPNotes}
              ev={notesEv}
              viewersByNote={{}}
              Avatar={Avatar}
              onOpenCard={(card) => openTodoRoute(boardRoute(todoBoard.board, card))}
              onDeleted={() => { reloadPNotes().catch(() => {}); setActive(null); }}
              onBack={() => setActive(null)}
              onError={(m) => say(m, true)}
            />
          </ErrorBoundary>
        ) : <section className="chat empty"><p>Choose a board in the Todo List or create a new one.</p></section>
      ) : active === CLAUDE_KEY ? (
        claude.allowed ? <ClaudeChat onBack={() => setActive(null)} speak={!!behaviors[CLAUDE_KEY]?.speak} onSpeak={(v) => setBehavior(CLAUDE_KEY, { speak: v })} /> : <section className="chat empty">{claude.ready ? 'You do not have access to Claude' : 'Connecting to Claude…'}</section>
      ) : activeServer && activeChannel === TARS_ROUTE && tarsOk ? (
        <ErrorBoundary global={false} key={`${active}/tars`}>
          <TarsChat sid={activeServer.id} onBack={() => setActive(null)} />
        </ErrorBoundary>
      ) : activeBoard ? (
        <ErrorBoundary global={false} key={`${active}/board:${activeBoard.board}`}>
          <BoardPage
            key={`${activeBoard.board}|${notesSecret}`}
            sid={activeServer.id}
            boardId={activeBoard.board}
            cardId={activeBoard.card}
            secret={notesSecret}
            me={me}
            notes={activeServer.id === notesSid ? notes : null}
            setNotes={setNotes}
            ev={notesEv}
            viewersByNote={activeServer.id === notesSid ? viewersByNote : {}}
            Avatar={Avatar}
            onOpenCard={(card) => openChannel(boardRoute(activeBoard.board, card))}
            onDeleted={() => { reloadNotes().catch(() => {}); openChannel('main'); }}
            onBack={() => setActive(null)}
            onError={(m) => say(m, true)}
          />
        </ErrorBoundary>
      ) : activeNote ? (
        <ErrorBoundary global={false} key={`${active}/${activeChannel}`}>
          <NotePage
            key={`${activeNote}|${notesSecret}`}
            sid={activeServer.id}
            noteId={activeNote}
            secret={notesSecret}
            me={me}
            notes={notes}
            ev={notesEv}
            viewers={(noteViewers[activeServer.id] ?? []).filter(([, n]) => n === activeNote).map(([l]) => l)}
            Avatar={Avatar}
            onOpen={openNote}
            onCreate={newNote}
            onRenamed={(from, to) => { reloadNotes().catch(() => {}); if (activeNoteRef.current === from) openNote(to); }}
            onDeleted={(parent) => {
              reloadNotes().catch(() => {});
              const by = new Map((notes ?? []).map((n) => [n.id, n]));
              let p = parent;
              for (let k = 0; p && by.get(p)?.folder && k < 50; k++) p = by.get(p).parent; // pasta virtual não abre: sobe até uma nota
              openChannel(p && by.get(p) ? noteRoute(p) : 'main');
            }}
            onBack={() => setActive(null)}
          />
        </ErrorBoundary>
      ) : active && (!isServerKey(active) || activeServer) ? (
        <ErrorBoundary global={false} key={`${active}/${activeChannel}`}>
        <Chat
          me={me}
          label={invLabels[active]}
          onRegister={guest ? () => setRegOpen(true) : undefined}
          friend={active}
          server={activeServer}
          canManage={activeServer ? activeServer.owner === me || !!activeServer.admin : true}
          memberCount={activeServer && serverInfo?.id === activeServer.id ? serverInfo.members.length : undefined}
          channel={activeChannel}
          channels={channelsBy[active] ?? DEFAULT_CHANNELS}
          unreadCh={unread[active] ?? {}}
          onChannel={openChannel}
          onCreateChannel={async (name) => {
            const ch = await convApi(targetOf(active)).createChannel(name);
            await loadChannels(active);
            openChannel(ch.id);
          }}
          onDeleteChannel={async (id) => {
            await convApi(targetOf(active)).deleteChannel(id);
            openChannel('main');
            await loadChannels(active);
          }}
          reactionEv={reactionEv}
          online={online.has(active)}
          viewing={viewers.has(active)}
          busy={busyLogins.has(active)}
          mobile={mobileLogins.has(active)}
          onForward={setForwarding}
          idle={idle.has(active)}
          pendingShare={sharePick?.friend === active ? sharePick : null}
          onShareDone={() => setSharePick(null)}
          editEv={editEv}
          bgEv={bgEv}
          deleteEv={deleteEv}
          readEv={readEv}
          typingEv={typingEv}
          behavior={behaviors[active] ?? {}}
          onBehavior={(patch) => setBehavior(active, patch)}
          secret={secrets[active] || DEFAULT_SECRET}
          secretInput={secrets[active] || ''}
          onSecretChange={(v) => setSecret(active, v)}
          incoming={incoming}
          cleared={cleared[active]?.[activeChannel] || 0}
          onCall={() => startCall(active)}
          onP2P={(file) => p2p.sendFile(active, file)}
          callBusy={call.status !== 'idle'}
          onBack={() => setActive(null)}
          onRemove={() => window.confirm(`Remove ${active} as a friend? All messages and files of the conversation will be deleted for both sides and cannot be recovered.`) && act(() => api.removeFriend(active))}
          onBlock={() => window.confirm(`Block ${active}?`) && act(() => api.block(active))}
        />
        </ErrorBoundary>
      ) : (
        <section className="chat empty">{view ? 'Select a channel' : 'Select or add a friend'}</section>
      )}
      <ChessLayer me={me} />
    </div>
    </AvatarsCtx.Provider>
  );
}

// Link de convite (<base>/convite/<token>#k=<chave>): entra direto na conversa como convidado, sem cadastro.
// A chave da conversa, se houver, vem no fragmento (#), que o navegador nunca manda ao servidor.
function InviteEntry({ token, confirmFirst, onAuth, onCancel }) {
  const [state, setState] = useState('loading'); // confirm | loading | error
  const [message, setMessage] = useState('');
  const convKeyRef = useRef(new URLSearchParams(location.hash.replace(/^#/, '')).get('k') || '');
  const enter = useCallback(() => {
    setState('loading');
    api.redeemInvite(token).then(
      (res) => {
        if (convKeyRef.current && res.inviter) {
          const s = loadSecrets(res.login);
          s[res.inviter] = convKeyRef.current;
          saveSecrets(res.login, s);
        }
        // já abre a conversa de quem convidou (o Messenger lê o # ao iniciar)
        history.replaceState(null, '', import.meta.env.BASE_URL + (res.inviter ? `#/${encodeURIComponent(res.inviter)}` : ''));
        onAuth(res.login, res.inviter);
      },
      (err) => { setState('error'); setMessage(err.message); }
    );
  }, [token, onAuth]);
  // primeiro confere o link: inválido/expirado avisa na hora, sem pedir confirmação nem trocar de conta
  useEffect(() => {
    api.checkInvite(token).then(
      () => { if (!confirmFirst) enter(); else setState('confirm'); },
      (err) => { setState('error'); setMessage(err.message); }
    );
  }, []);
  return (
    <div className="auth">
      <h1>Anonymous Messenger</h1>
      {state === 'loading' && <p>Joining the conversation…</p>}
      {state === 'confirm' && (
        <>
          <p>You are already signed in with an account. Opening this invitation signs you out and joins as a guest.</p>
          <button type="button" onClick={enter}>Join as guest</button>
          <button type="button" className="link" onClick={onCancel}>Cancel</button>
        </>
      )}
      {state === 'error' && (
        <>
          <p className="error">{message}</p>
          <button type="button" onClick={onCancel}>Go to sign in</button>
        </>
      )}
    </div>
  );
}

// Convidado: transforma o acesso provisório em conta (nome, e-mail e senha digitada 2x). Vale depois de confirmar o e-mail.
function GuestRegisterModal({ onClose }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (password !== password2) return setError('The passwords do not match');
    setBusy(true);
    setError('');
    try {
      const r = await api.guestRegister(name.trim(), email, password);
      setSent(r.email);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="share-overlay" onClick={onClose}>
      <form className="share-box behavior" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h3>Cadastrar</h3>
        {sent ? (
          <>
            <p className="ok">Enviamos um link para {sent}. Confirme o e-mail para concluir o cadastro (veja o spam).</p>
            <button type="button" className="link" onClick={() => api.resendConfirmation(sent).then(() => setError(''), (err) => setError(err.message))}>Reenviar link</button>
            <button type="button" onClick={onClose}>Ok</button>
          </>
        ) : (
          <>
            <input placeholder="Your name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
            <input type="email" inputMode="email" autoCapitalize="none" placeholder="Your email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            <input type="password" autoComplete="new-password" placeholder="Password (min. 6)" value={password} onChange={(e) => setPassword(e.target.value)} minLength={6} required />
            <input type="password" autoComplete="new-password" placeholder="Repita a senha" value={password2} onChange={(e) => setPassword2(e.target.value)} minLength={6} required />
            {error && <p className="error">{error}</p>}
            <button type="submit" disabled={busy}>Cadastrar</button>
            <button type="button" className="link" onClick={onClose}>Not now</button>
          </>
        )}
      </form>
    </div>
  );
}

// Quem convida: gera links de convite (valem 1 mês) e acompanha/cancela os que criou.
function InvitePanel({ setSecret, onChanged }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null); // { link, login }
  const [copied, setCopied] = useState(false);
  const [list, setList] = useState([]);
  const load = useCallback(() => api.invites().then(setList).catch(() => {}), []);
  useEffect(() => { if (open) load(); }, [open, load]);
  const create = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.createInvite(label.trim());
      const k = key.trim();
      if (k) setSecret(r.login, k);
      setCreated({ login: r.login, link: k ? `${r.link}#k=${encodeURIComponent(k)}` : r.link });
      setCopied(false);
      setLabel('');
      setKey('');
      load();
      onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(created.link); setCopied(true); } catch { setError('Could not copy: select the link and copy it.'); }
  };
  const cancel = async (i) => {
    if (!window.confirm(i.pending ? `Cancel the invitation for ${i.label || i.login}? The conversation with them will be deleted.` : 'Remove this invitation? The person already has an account and remains your friend.')) return;
    try { await api.deleteInvite(i.id); load(); onChanged(); } catch (err) { setError(err.message); }
  };
  return (
    <div className="invite-panel">
      <button type="button" className="link" title="With this link the person does not need to sign up: they open the link and go straight into the conversation with you." onClick={() => setOpen((o) => !o)}>{open ? '▾' : '▸'} Invite by link</button>
      {open && (
        <>
          <form onSubmit={create}>
            <input placeholder="Person name (only you see it)" maxLength={40} value={label} onChange={(e) => setLabel(e.target.value)} />
            <input placeholder="Conversation key (optional)" value={key} onChange={(e) => setKey(e.target.value)} />
            <button type="submit" disabled={busy}>Create link</button>
          </form>
          {created && (
            <div className="invite-link">
              <p>Link for  <strong>{created.login}</strong>  (save it now: it cannot be shown again; valid for 1 month):</p>
              <input readOnly value={created.link} onFocus={(e) => e.target.select()} />
              {navigator.share && <button type="button" onClick={() => navigator.share({ title: 'Invitation to chat', text: 'Join the conversation with me (no sign-up needed):', url: created.link }).catch(() => {})}>Share…</button>}
              <button type="button" className={navigator.share ? 'secondary' : undefined} onClick={copy}>{copied ? 'Copiado ✓' : 'Copy link'}</button>
            </div>
          )}
          {error && <p className="error">{error}</p>}
          {list.length > 0 && (
            <ul className="invite-list">
              {list.map((i) => (
                <li key={i.id}>
                  <span>{i.label || i.login}<small> · {i.pending ? 'convidado' : 'cadastrado'} · até {new Date(i.expiresAt).toLocaleDateString()}</small></span>
                  <button type="button" className="link" onClick={() => cancel(i)}>Cancel</button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

// Barra da gravação de tela (no topo, em qualquer conversa): REC, tempo, para onde vai, e os botões Parar/Cancelar
function ScreenRecBar({ label }) {
  const r = useScreenRec();
  if (!r || r.phase === 'review') return null; // na revisão (corte) quem aparece é a tela de corte
  const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return (
    <div className="screenrec" role="status">
      {r.phase === 'rec' ? (
        <>
          <i className="rec-dot2" /> <b>REC</b> <span>{fmt(r.seconds)}</span>
          <span className="screenrec-to">enviará para {label(r.key)}</span>
          <AudioToggles audio={r.audio} onMic={(on) => screenRec.setMic(on)} onDesktop={(on) => screenRec.setDesktop(on)} />
          <span className="spacer" />
          <button type="button" onClick={() => screenRec.finish().catch((e) => alert(e.message))} title="Stop recording and send the video">⏹ Stop and send</button>
          <button type="button" className="secondary" onClick={() => screenRec.cancel()} title="Cancel: discards the recording and sends nothing">✕ Cancel</button>
        </>
      ) : r.phase === 'cropping' ? (
        <>
          <i className="reproc-spinner" /> <span>Trimming the video… {r.pct}% · keep this tab open and visible</span>
          <span className="spacer" />
          <button type="button" className="secondary" onClick={() => screenRec.cancel()}>✕ Cancel</button>
        </>
      ) : (
        <><i className="reproc-spinner" /> <span>Sending the recording to {label(r.key)}… {r.pct}%</span></>
      )}
    </div>
  );
}

// Tela de espera quando o app abre sem internet e ainda não sabe quem você é (nunca mostra o login por causa disso).
function OfflineScreen() {
  return (
    <div className="offline-screen" role="status">
      <h2>No connection</h2>
      <p>I could not reach the server. I will try again on my own as soon as the internet is back.</p>
    </div>
  );
}

// Barrinha no canto avisando que está offline (some sozinha quando a conexão volta)
function OfflineBar() {
  const n = useNet();
  const offline = !n.browser || n.ws === false;
  const [shown, setShown] = useState(false);
  const [back, setBack] = useState(false);
  useEffect(() => {
    if (offline) {
      setBack(false);
      const t = setTimeout(() => setShown(true), 1500); // ignora quedas de um instante
      return () => clearTimeout(t);
    }
    if (!shown) return undefined;
    setBack(true);
    const t = setTimeout(() => { setShown(false); setBack(false); }, 2500);
    return () => clearTimeout(t);
  }, [offline]);
  if (!shown) return null;
  return (
    <div className={`offline-bar${back ? ' back' : ''}`} role="status" aria-live="polite">
      {back ? '✓ Connected' : <><i className="reproc-spinner" /> {!n.browser ? 'No internet' : 'No connection to the server'} · reconnecting…</>}
    </div>
  );
}

export default function App() {
  const [me, setMe] = useState(undefined); // undefined = verificando a sessão
  const [guest, setGuest] = useState(false); // convidado: entrou por um link de convite, ainda sem cadastro
  const signIn = useCallback((login) => { setGuest(false); setMe(login); }, []);
  // Link de convite: <base>/convite/<token>
  const [inviteToken, setInviteToken] = useState(() => location.pathname.match(/\/convite\/([^/]+)\/?$/)?.[1] ?? null);

  // Link do e-mail: <base>/confirmar-email?token=...
  const [confirmToken] = useState(() =>
    location.pathname.replace(/\/$/, '').endsWith('/confirmar-email') ? new URLSearchParams(location.search).get('token') : null
  );

  const [resetToken] = useState(() =>
    location.pathname.replace(/\/$/, '').endsWith('/redefinir-senha') ? new URLSearchParams(location.search).get('token') : null
  );

  // Só o servidor dizendo "sessão inválida" (401) leva ao login. Sem internet ou com o servidor fora do ar o app continua aberto
  // (com a barra de "sem conexão") e tenta de novo; sem rede e sem sessão conhecida, mostra uma tela de espera, não a de login.
  const [bootOffline, setBootOffline] = useState(false);
  const boot = useCallback(async () => {
    try {
      const r = await api.me();
      try { localStorage.setItem('am:last-session', JSON.stringify({ login: r.login, guest: !!r.guest })); } catch {}
      setBootOffline(false);
      setGuest(!!r.guest); setMe(r.login);
    } catch (err) {
      if (err.status === 401) { try { localStorage.removeItem('am:last-session'); } catch {} setBootOffline(false); setMe(null); return; }
      let cached = null;
      try { cached = JSON.parse(localStorage.getItem('am:last-session')); } catch {}
      if (cached?.login) { setBootOffline(false); setGuest(!!cached.guest); setMe((cur) => cur ?? cached.login); } // abre com a última sessão conhecida
      else setBootOffline(true);
    }
  }, []);
  useEffect(() => {
    setUnauthorizedHandler(() => { try { localStorage.removeItem('am:last-session'); } catch {} setMe(null); });
    boot();
  }, []);
  useEffect(() => { // sem sessão conhecida e sem rede: tenta de novo sozinho
    if (!bootOffline) return undefined;
    const t = setInterval(boot, 5000);
    window.addEventListener('online', boot);
    return () => { clearInterval(t); window.removeEventListener('online', boot); };
  }, [bootOffline]);

  if (!cryptoAvailable) {
    return <p className="error pad">
      This browser requires HTTPS or localhost to use encryption (WebCrypto).
    </p>;
  }
  if (me === undefined) return bootOffline ? <OfflineScreen /> : null;

  const logout = async () => {
    await disablePush();
    await clearNotifyKeys();
    saveSecrets(me, {});
    await api.logout().catch(() => {});
    try { localStorage.removeItem('am:last-session'); } catch {}
    setGuest(false);
    setMe(null);
  };

  if (inviteToken) {
    const leave = () => { history.replaceState(null, '', import.meta.env.BASE_URL); setInviteToken(null); };
    return <InviteEntry token={inviteToken} confirmFirst={!!me && !guest} onCancel={leave}
      onAuth={(login) => { setInviteToken(null); setGuest(true); setMe(login); }} />;
  }
  if (resetToken && !me) return <ResetPassword token={resetToken} onAuth={signIn} />;
  if (confirmToken && (!me || guest)) return <ConfirmEmail token={confirmToken} onAuth={signIn} />;
  return me ? <><Messenger key={me} me={me} guest={guest} onLogout={logout} /><OfflineBar /></> : <AuthScreen onAuth={signIn} />;
}
