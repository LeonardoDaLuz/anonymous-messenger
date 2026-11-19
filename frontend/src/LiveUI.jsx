import { useEffect, useRef } from 'react';
import { live, useLive } from './live.js';

// Caixas de microfone / áudio do computador, valem na hora durante a gravação ou a transmissão (a última escolha fica memorizada)
export function AudioToggles({ audio, onMic, onDesktop }) {
  if (!audio) return null;
  return (
    <span className="audio-toggles">
      <label className="rec-opt" title={audio.micDenied ? 'Sem permissão do microfone neste navegador' : 'Liga/desliga o seu microfone'}>
        <input type="checkbox" checked={audio.mic} disabled={audio.micDenied} onChange={(e) => onMic(e.target.checked)} /> 🎤 Microfone
      </label>
      <label className="rec-opt" title={audio.hasDesktop ? 'Liga/desliga o som da aba ou do computador' : 'O navegador não trouxe o som da tela: na janela de escolha, marque “Compartilhar áudio”'}>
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
  const who = m.from === me ? 'Você' : m.from;

  if (media.ended) return <div className="live-block ended">⏹ Transmissão de tela de {who === 'Você' ? 'você' : who} encerrada</div>;
  if (mine) {
    return (
      <div className="live-block">
        <video ref={video} muted autoPlay playsInline onClick={fullscreen} title="Clique para tela cheia" />
        <div className="live-bar">
          <b>🔴 Você está transmitindo a tela</b>
          <span>{st.broadcast.viewers === 1 ? '1 pessoa assistindo' : `${st.broadcast.viewers} pessoas assistindo`}</span>
          <AudioToggles audio={st.broadcast.audio} onMic={(on) => live.setMic(on)} onDesktop={(on) => live.setDesktop(on)} />
          <span className="spacer" />
          <button type="button" className="secondary" onClick={fullscreen} title="Tela cheia">⛶</button>
          <button type="button" className="danger" onClick={() => live.stop()}>⏹ Parar transmissão</button>
        </div>
      </div>
    );
  }
  if (m.from === me) return <div className="live-block ended">🔴 Você iniciou uma transmissão em outra aba ou aparelho.</div>;
  if (w?.status === 'live') {
    return (
      <div className="live-block">
        <video ref={video} autoPlay playsInline onClick={fullscreen} title="Clique para tela cheia" />
        <div className="live-bar">
          <b>🔴 Ao vivo · {m.from}</b>
          <span className="spacer" />
          <button type="button" className="secondary" onClick={fullscreen} title="Tela cheia">⛶</button>
          <button type="button" className="secondary" onClick={() => live.leave(media.id)}>✕ Sair</button>
        </div>
      </div>
    );
  }
  if (w?.status === 'connecting') return <div className="live-block ended"><i className="reproc-spinner" /> Conectando à transmissão de {m.from}…</div>;
  if (w?.status === 'ended') return <div className="live-block ended">⏹ A transmissão de {m.from} terminou.</div>;
  if (w?.status === 'error') {
    return (
      <div className="live-block ended">
        {w.error}
        <button type="button" className="link" onClick={() => { live.leave(media.id); live.watch({ id: media.id, from: m.from, server }); }}>Tentar de novo</button>
      </div>
    );
  }
  return (
    <div className="live-block idle">
      <span>🔴 {m.from} está transmitindo a tela ao vivo</span>
      <button type="button" onClick={() => live.watch({ id: media.id, from: m.from, server })}>▶ Assistir</button>
    </div>
  );
}

const mapsUrl = (lat, lng) => `https://www.google.com/maps?q=${lat},${lng}`;

// Localização no Google Maps: mapa embutido + link para abrir no app/site do Maps
export function LocationCard({ media }) {
  return (
    <div className="loc-card">
      <iframe title="Localização no mapa" loading="lazy" referrerPolicy="no-referrer" src={`${mapsUrl(media.lat, media.lng)}&z=16&output=embed`} />
      <div className="loc-meta">
        <a href={mapsUrl(media.lat, media.lng)} target="_blank" rel="noopener noreferrer">📍 Abrir no Google Maps</a>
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
      <div className="share-box loc-confirm" role="dialog" aria-label="Enviar localização" onClick={(e) => e.stopPropagation()}>
        <h3>Enviar sua localização atual?</h3>
        <LocationCard media={{ lat: loc.lat, lng: loc.lng, acc: loc.acc }} />
        <p className="share-what">Quem estiver na conversa verá este ponto no mapa.</p>
        <div className="paste-actions">
          <button type="button" className="secondary" onClick={onCancel}>Cancelar</button>
          <button type="button" autoFocus onClick={onSend}>📍 Enviar</button>
        </div>
      </div>
    </div>
  );
}
