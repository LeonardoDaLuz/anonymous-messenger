import { useEffect, useRef, useState } from 'react';
import { addSound, listSounds, removeSound } from './sounds.js';
import { claimPlayback, trackPlayback } from './playback.js';

// Sons que já vêm no app (ver public/sounds/LICENSES.txt)
const BUILTIN = [
  { id: 'b-gol', name: '⚽ Gol do Brasil', file: 'gol.mp3', duration: 8 },
  { id: 'b-risada', name: '😂 Risada', file: 'risada.mp3', duration: 8 },
  { id: 'b-suspense', name: '😨 Suspense', file: 'suspense.mp3', duration: 10 },
  { id: 'b-grito', name: '😱 Grito', file: 'grito.mp3', duration: 2 },
  { id: 'b-vitoria', name: '🎉 Vitória', file: 'vitoria.mp3', duration: 2 },
  { id: 'b-soco', name: '👊 Soco', file: 'soco.mp3', duration: 3 },
  { id: 'b-atencao', name: '⚠️ Atenção', file: 'atencao.mp3', duration: 1 },
  { id: 'b-crash', name: '🦊 Crash', file: 'crash.mp3', duration: 17 },
  { id: 'b-despertador', name: '⏰ Despertador', file: 'despertador.mp3', duration: 6 },
  { id: 'b-robo', name: '🤖 Transformers meme', file: 'robo.mp3', duration: 37 },
];
const builtinUrl = (b) => `${import.meta.env.BASE_URL}sounds/${b.file}`;
const withBlob = async (b) => ({ ...b, blob: new Blob([await (await fetch(builtinUrl(b))).arrayBuffer()], { type: 'audio/mpeg' }) });

// Sons prontos: ▶ ouve, o nome envia, 🗑 apaga. "＋" adiciona um arquivo de áudio seu.
export default function SoundPicker({ me, onSend }) {
  const [sounds, setSounds] = useState([]);
  const [error, setError] = useState('');
  const playing = useRef(null);
  const load = () => listSounds(me).then(setSounds).catch(() => setError('Não foi possível abrir seus sons'));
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
    if (!window.confirm(`Apagar o som "${s.name}"?`)) return;
    await removeSound(s.id);
    load();
  };

  return (
    <div className="sound-picker">
      <div className="sound-list">
        {BUILTIN.map((b) => (
          <div key={b.id} className="sound-item">
            <button type="button" className="link" title="Ouvir" aria-label={`Ouvir ${b.name}`} onClick={() => { playing.current?.pause(); playing.current = new Audio(builtinUrl(b)); playing.current.play().catch(() => {}); }}>▶</button>
            <button type="button" className="sound-send" title="Enviar este som" onClick={async () => onSend(await withBlob(b))}>{b.name}<small>{b.duration}s</small></button>
          </div>
        ))}
        {sounds.length > 0 && <hr className="emoji-sep" />}
        {sounds.map((s) => (
          <div key={s.id} className="sound-item">
            <button type="button" className="link" title="Ouvir" aria-label={`Ouvir ${s.name}`} onClick={() => preview(s)}>▶</button>
            <button type="button" className="sound-send" title="Enviar este som" onClick={() => onSend(s)}>{s.name}<small>{Math.round(s.duration)}s</small></button>
            <button type="button" className="link danger" title="Apagar" aria-label={`Apagar ${s.name}`} onClick={() => del(s)}>🗑</button>
          </div>
        ))}
        
      </div>
      {error && <p className="gif-note error">{error}</p>}
      <label className="chip sound-add">＋ Adicionar meu som<input type="file" accept="audio/*" multiple hidden onChange={add} /></label>
    </div>
  );
}
