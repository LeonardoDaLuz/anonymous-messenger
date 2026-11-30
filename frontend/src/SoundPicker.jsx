import { useEffect, useRef, useState } from 'react';
import { addSound, listSounds, removeSound } from './sounds.js';
import { claimPlayback, trackPlayback } from './playback.js';

// Sons que já vêm no app (ver public/sounds/LICENSES.txt)
const BUILTIN = [
  { id: 'b-gol', name: '⚽ Goal', file: 'gol.mp3', duration: 8 },
  { id: 'b-risada', name: '😂 Laugh', file: 'risada.mp3', duration: 8 },
  { id: 'b-suspense', name: '😨 Suspense', file: 'suspense.mp3', duration: 10 },
  { id: 'b-grito', name: '😱 Scream', file: 'grito.mp3', duration: 2 },
  { id: 'b-vitoria', name: '🎉 Victory', file: 'vitoria.mp3', duration: 2 },
  { id: 'b-soco', name: '👊 Punch', file: 'soco.mp3', duration: 3 },
  { id: 'b-atencao', name: '⚠️ Warning', file: 'atencao.mp3', duration: 1 },
  { id: 'b-crash', name: '🦊 Crash', file: 'crash.mp3', duration: 17 },
  { id: 'b-despertador', name: '⏰ Alarm clock', file: 'despertador.mp3', duration: 6 },
  { id: 'b-robo', name: '🤖 Transformers meme', file: 'robo.mp3', duration: 37 },
  { id: 'b-interstellar-caution', name: '🚀 Interstellar - No time for caution', file: 'interstellar-caution.mp3', duration: 199 },
  { id: 'b-interstellar-mountains', name: '🌊 Interstellar - Mountains', file: 'interstellar-mountains.mp3', duration: 145 },
  { id: 'b-majin-buu', name: '🐉 DBZ Majin boo - Good premonitions', file: 'majin-buu.mp3', duration: 35 },
  { id: 'b-cell-game', name: '🐉 DBZ Cell Game', file: 'cell-game.mp3', duration: 17 },
  { id: 'b-cell-heat', name: '🐉 DBZ Cell Saga - Heat of battle', file: 'cell-heat.mp3', duration: 29 },
  { id: 'b-cell-relentless', name: '🐉 DBZ Cell - Relentless battle', file: 'cell-relentless.mp3', duration: 27 },
];
const builtinUrl = (b) => `${import.meta.env.BASE_URL}sounds/${b.file}`;
const withBlob = async (b) => ({ ...b, blob: new Blob([await (await fetch(builtinUrl(b))).arrayBuffer()], { type: 'audio/mpeg' }) });

// Sons prontos: ▶ ouve, o nome envia, 🗑 apaga. "＋" adiciona um arquivo de áudio seu.
export default function SoundPicker({ me, onSend }) {
  const [sounds, setSounds] = useState([]);
  const [error, setError] = useState('');
  const playing = useRef(null);
  const load = () => listSounds(me).then(setSounds).catch(() => setError('Could not open your sounds'));
  useEffect(() => { load(); return () => playing.current?.pause(); }, [me]);

  const add = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    setError('');
    for (const f of files) {
      try { await addSound(me, f); } catch (err) { setError(`${f.name}: ${err.message}`); }
    }
    load();
  };
  const preview = (s) => {
    playing.current?.pause();
    const url = URL.createObjectURL(s.blob);
    const a = new Audio(url);
    a.onended = () => URL.revokeObjectURL(url);
    playing.current = a;
    trackPlayback(a);
    claimPlayback(a); // pausa o que estiver tocando no chat
    a.play().catch(() => {});
  };
  const del = async (s) => {
    if (!window.confirm(`Delete the sound "${s.name}"?`)) return;
    await removeSound(s.id);
    load();
  };

  return (
    <div className="sound-picker">
      <div className="sound-list">
        {BUILTIN.map((b) => (
          <div key={b.id} className="sound-item">
            <button type="button" className="link" title="Listen" aria-label={`Listen to ${b.name}`} onClick={() => { playing.current?.pause(); playing.current = new Audio(builtinUrl(b)); playing.current.play().catch(() => {}); }}>▶</button>
            <button type="button" className="sound-send" title="Send this sound" onClick={async () => onSend(await withBlob(b))}>{b.name}<small>{b.duration}s</small></button>
          </div>
        ))}
        {sounds.length > 0 && <hr className="emoji-sep" />}
        {sounds.map((s) => (
          <div key={s.id} className="sound-item">
            <button type="button" className="link" title="Listen" aria-label={`Listen to ${s.name}`} onClick={() => preview(s)}>▶</button>
            <button type="button" className="sound-send" title="Send this sound" onClick={() => onSend(s)}>{s.name}<small>{Math.round(s.duration)}s</small></button>
            <button type="button" className="link danger" title="Delete" aria-label={`Delete ${s.name}`} onClick={() => del(s)}>🗑</button>
          </div>
        ))}
        
      </div>
      {error && <p className="gif-note error">{error}</p>}
      <label className="chip sound-add">＋ Add my sound<input type="file" accept="audio/*" multiple hidden onChange={add} /></label>
    </div>
  );
}
