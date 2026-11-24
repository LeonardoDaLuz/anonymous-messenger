import { useEffect, useRef } from 'react';
import { live, useLive } from './live.js';

// Caixas de microfone / áudio do computador, valem na hora durante a gravação ou a transmissão (a última escolha fica memorizada)
export function AudioToggles({ audio, onMic, onDesktop }) {
  if (!audio) return null;
  return (
    <span className="audio-toggles">
      <label className="rec-opt" title={audio.micDenied ? 'No microphone permission in this browser' : 'Turn your microphone on/off'}>
        <input type="checkbox" checked={audio.mic} disabled={audio.micDenied} onChange={(e) => onMic(e.target.checked)} /> 🎤 Microfone
      </label>
      <label className="rec-opt" title={audio.hasDesktop ? 'Turn the tab or computer sound on/off' : 'The browser did not capture the screen sound: in the picker, check “Share audio”'}>
        <input type="checkbox" checked={audio.hasDesktop && audio.desktop} disabled={!audio.hasDesktop} onChange={(e) => onDesktop(e.target.checked)} /> 🔊 Áudio do computador
      </label>
    </span>
  );
}

// Bloco da transmissão de tela ao vivo dentro do chat. Clicar no vídeo abre em tela cheia.
export function LiveBlock({ media, m, me, server }) {
  const st = useLive();
  const video = useRef(null);
  const mine = st.broadcast?.id === media.id;
  const w = st.watching[media.id];
  const stream = mine ? st.broadcast.stream : w?.stream ?? null;
  useEffect(() => {
    const el = video.current;
    if (el && el.srcObject !== stream) { el.srcObject = stream; el.play?.().catch(() => {}); }
  }, [stream, mine, w?.status]);
  const fullscreen = () => {
    const el = video.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen?.();
    else (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el);
  };
  const who = m.from === me ? 'You' : m.from;

  if (media.ended) return <div className="live-block ended">⏹ Transmissão de tela de {who === 'You' ? 'you' : who} encerrada</div>;
  if (mine) {
    return (
      <div className="live-block">
        <video ref={video} muted autoPlay playsInline onClick={fullscreen} title="Click for full screen" />
        <div className="live-bar">
          <b>🔴 You are sharing your screen</b>
          <span>{st.broadcast.viewers === 1 ? '1 person watching' : `${st.broadcast.viewers} people watching`}</span>
          <AudioToggles audio={st.broadcast.audio} onMic={(on) => live.setMic(on)} onDesktop={(on) => live.setDesktop(on)} />
          <span className="spacer" />
          <button type="button" className="secondary" onClick={fullscreen} title="Full screen">⛶</button>
          <button type="button" className="danger" onClick={() => live.stop()}>⏹ Stop broadcast</button>
        </div>
      </div>
    );
  }
  if (m.from === me) return <div className="live-block ended">🔴 You started a broadcast on another tab or device.</div>;
  if (w?.status === 'live') {
    return (
      <div className="live-block">
        <video ref={video} autoPlay playsInline onClick={fullscreen} title="Click for full screen" />
        <div className="live-bar">
          <b>🔴 Ao vivo · {m.from}</b>
          <span className="spacer" />
          <button type="button" className="secondary" onClick={fullscreen} title="Full screen">⛶</button>
          <button type="button" className="secondary" onClick={() => live.leave(media.id)}>✕ Leave</button>
        </div>
      </div>
    );
  }
  if (w?.status === 'connecting') return <div className="live-block ended"><i className="reproc-spinner" /> Conectando à transmissão de {m.from}…</div>;
  if (w?.status === 'ended') return <div className="live-block ended">⏹ {m.from}'s broadcast has ended.</div>;
  if (w?.status === 'error') {
    return (
      <div className="live-block ended">
        {w.error}
        <button type="button" className="link" onClick={() => { live.leave(media.id); live.watch({ id: media.id, from: m.from, server }); }}>Try again</button>
      </div>
    );
  }
  return (
    <div className="live-block idle">
      <span>🔴 {m.from} está transmitindo a tela ao vivo</span>
      <button type="button" onClick={() => live.watch({ id: media.id, from: m.from, server })}>▶ Watch</button>
    </div>
  );
}

const mapsUrl = (lat, lng) => `https://www.google.com/maps?q=${lat},${lng}`;

// Localização no Google Maps: mapa embutido + link para abrir no app/site do Maps
export function LocationCard({ media }) {
  return (
    <div className="loc-card">
      <iframe title="Location on the map" loading="lazy" referrerPolicy="no-referrer" src={`${mapsUrl(media.lat, media.lng)}&z=16&output=embed`} />
      <div className="loc-meta">
        <a href={mapsUrl(media.lat, media.lng)} target="_blank" rel="noopener noreferrer">📍 Open in Google Maps</a>
        {media.acc > 0 && <small>precisão ± {media.acc} m</small>}
      </div>
    </div>
  );
}

// Confirmação antes de enviar a localização (mostra o ponto no mapa)
export function LocationConfirm({ loc, onSend, onCancel }) {
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <div className="share-overlay" onClick={onCancel}>
      <div className="share-box loc-confirm" role="dialog" aria-label="Send location" onClick={(e) => e.stopPropagation()}>
        <h3>Send your current location?</h3>
        <LocationCard media={{ lat: loc.lat, lng: loc.lng, acc: loc.acc }} />
        <p className="share-what">Everyone in the conversation will see this spot on the map.</p>
        <div className="paste-actions">
          <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
          <button type="button" autoFocus onClick={onSend}>📍 Send</button>
        </div>
      </div>
    </div>
  );
}
