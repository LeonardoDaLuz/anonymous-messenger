// Configurações globais do usuário (valem para todas as conversas), guardadas neste navegador.
const key = (me) => `am:settings:${me}`;
const DEFAULTS = { notifyOnline: false, busy: false }; // "Notificar quando amigo entra": começa desativada
export function loadSettings(me) {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(key(me))) || {}) }; } catch { return { ...DEFAULTS }; }
}
export function saveSettings(me, s) {
  try { localStorage.setItem(key(me), JSON.stringify(s)); } catch {}
}

// Transcrições refeitas de áudios de OUTRAS pessoas (não dá para editar a mensagem delas): ficam só neste navegador.
const okey = (me) => `am:tr-override:${me}`;
export function loadTranscriptOverrides(me) { try { return JSON.parse(localStorage.getItem(okey(me))) || {}; } catch { return {}; } }
export function saveTranscriptOverrides(me, map) {
  const keys = Object.keys(map);
  for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete map[k]; // guarda as 300 mais recentes
  try { localStorage.setItem(okey(me), JSON.stringify(map)); } catch {}
}

// Avisos de "entrou online": cada amigo só gera um aviso por hora, para quem fica oscilando não encher de notificações.
const ONLINE_COOLDOWN_MS = 60 * 60 * 1000;
const nkey = (me) => `am:online-notified:${me}`;
const readMap = (me) => { try { return JSON.parse(localStorage.getItem(nkey(me))) || {}; } catch { return {}; } };
export const shouldNotifyOnline = (me, login, now = Date.now()) => now - (readMap(me)[login] || 0) >= ONLINE_COOLDOWN_MS;
// só marca depois que o aviso realmente apareceu (se falhar, a próxima entrada ainda pode avisar)
export function markNotifiedOnline(me, login, now = Date.now()) {
  const map = readMap(me);
  map[login] = now;
  for (const [k, t] of Object.entries(map)) if (now - t > 24 * 60 * 60 * 1000) delete map[k];
  try { localStorage.setItem(nkey(me), JSON.stringify(map)); } catch {}
}
