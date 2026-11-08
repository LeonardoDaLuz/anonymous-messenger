// Transcrições em andamento, fora do componente do chat: sair da conversa (ou trocar de canal) desmonta o chat,
// mas a transcrição continua e, ao voltar, o áudio ainda aparece como "Transcrevendo…".
const pending = new Set();
const subs = new Set();
let snap = new Set();
const emit = () => { snap = new Set(pending); subs.forEach((f) => f()); };

export const transcribingStore = {
  subscribe(f) { subs.add(f); return () => subs.delete(f); },
  get: () => snap,
};

export async function trackTranscription(id, job) {
  pending.add(id);
  emit();
  try { await job(); } finally { pending.delete(id); emit(); }
}
